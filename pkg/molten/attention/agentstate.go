// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentnames"
	"github.com/wavetermdev/waveterm/pkg/molten/subagentwork"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// Agent states (FR-SHELL-011, DS-SHELL-011). wavesrv keeps, per terminal block, the coding agent running in it and
// its state. Sources, from the most to the least precise:
//   - the agent's own hooks, through `molten agent state` (AgentStateSetCommand);
//   - for a Codex pane, hooked or not, the turn records of the rollout its process holds open, which start and end the
//     states of its turns together with the hooks (codexrollout.go);
//   - the attention signals of DS-SHELL-004 (bell, OSC 9, OSC 777): the agent waits for the user, or says it is done;
//   - the shell integration's command lifecycle (OSC 16162 C, D, A): the agent starts, exits, fails;
//   - the pane's output activity (agentactivity.go), for an agent whose hooks never reported in the pane: working
//     while its output keeps coming, idle once it stays quiet; in a hooked pane, only a longer run after the hooks
//     said the turn ended (#2871).
// An agent that started, or that the user answered, may as well sit at its prompt, and nothing would end a guessed
// working state (no turn ends after `/clear`): working comes from a hook, or from output that ends it by stopping.
// Enter typed in a pane whose agent waits (or is done) means the user answered: the dot goes back to idle; a request
// Claude Code's user cancelled ends on its transcript's record of the interruption (agentcancel.go). Nothing is
// read from the screen: the output activity uses only when output comes, never what it says. States live in memory
// only: a restart starts over, as the agents' processes do.

const (
	ShellMarkCommand = "C"
	ShellMarkDone    = "D"
	ShellMarkPrompt  = "A"
	// ShellMarkGeneration: the refresh hook reports the managed environment's generation it applied (FR-SHELL-041).
	ShellMarkGeneration = "MOLTEN"

	// A hook's notification and the agent's own OSC signal for the same event make one notification.
	agentNoticeWindow  = AttentionDedup
	agentLocateTimeout = 5 * time.Second
	agentSigint        = 130
)

const (
	noticeFromSignal = "signal"
	noticeFromHook   = "hook"
)

const (
	sourceCommand = "command"
	sourceHook    = "hook"
	sourceProcess = "process"
)

// ShellMark is one shell integration mark (OSC 16162) wavesrv needs: a command starts (with its command line), ends
// (with its exit code) or the prompt is back.
type ShellMark struct {
	Kind     string
	Cmd      string
	ExitCode *int
	// Gen: the generation of a ShellMarkGeneration mark.
	Gen int
}

var cmd64Regex = regexp.MustCompile(`"cmd64"\s*:\s*"([A-Za-z0-9+/=]*)`)

// ParseShellMark reads an OSC 16162 payload ("16162;C;{"cmd64":"..."}", "16162;D;{"exitcode":0}", "16162;A").
func ParseShellMark(payload string) (ShellMark, bool) {
	rest, found := strings.CutPrefix(payload, "16162;")
	if !found {
		return ShellMark{}, false
	}
	kind, data, _ := strings.Cut(rest, ";")
	switch kind {
	case ShellMarkPrompt:
		return ShellMark{Kind: kind}, true
	case ShellMarkCommand:
		return ShellMark{Kind: kind, Cmd: decodeCmd64(data)}, true
	case ShellMarkDone:
		var d struct {
			ExitCode *int `json:"exitcode"`
		}
		json.Unmarshal([]byte(data), &d)
		return ShellMark{Kind: kind, ExitCode: d.ExitCode}, true
	case ShellMarkGeneration:
		var d struct {
			Gen int `json:"gen"`
		}
		if err := json.Unmarshal([]byte(data), &d); err != nil || d.Gen <= 0 {
			return ShellMark{}, false
		}
		return ShellMark{Kind: kind, Gen: d.Gen}, true
	}
	return ShellMark{}, false
}

// A long command line is cut by the scanner's limit: its JSON no longer parses, but the start of its base64 still
// names the command.
func decodeCmd64(data string) string {
	m := cmd64Regex.FindStringSubmatch(data)
	if m == nil {
		return ""
	}
	enc := m[1]
	if len(enc)%4 != 0 {
		enc = enc[:len(enc)/4*4]
	}
	out, err := base64.StdEncoding.DecodeString(enc)
	if err != nil {
		return ""
	}
	return string(out)
}

type agentRecord struct {
	agent   string
	state   string
	message string
	// signedOut: the error state comes from a report that named a refused sign-in (AgentStateRequest.SignedOut); any
	// other state clears it.
	signedOut bool
	// messageText: message's code when MoltenTerm wrote it (the end of a hold, agenthold.go).
	messageText *uimsg.Text
	since       int64
	// stateSeq: a number no other state change of the app has, so a settled stop (agenthold.go) tells the state it
	// answers from a later one even when the clock gave both the same millisecond.
	stateSeq int64
	version  int64
	// started: when the agent's command started (or its first report came), for the companion's session discovery.
	started int64
	// running: the agent's command still runs (an exited agent keeps its error until the next command).
	running bool
	located bool
	tabId   string
	wsId    string
	// own: the block is Brokk's own session, read with the location.
	own bool
	// source: what made the record (the command line, a hook, the process tree); pid: the agent's process when the
	// process tree found it, and its start time (pidStart, Unix milliseconds) to tell a reused pid apart.
	source   string
	pid      int32
	pidStart int64
	// fromActivity: the working state came from the pane's output activity (agentactivity.go), which also ends it.
	fromActivity bool
	// rollout: the Codex rollout the run's process holds open, read for its turns, hooked or not (codexrollout.go, #3104).
	// rolloutTurn: the turn the working or waiting state is of, as its report, the rollout or an answer named it, and
	// rolloutTurnAt when a report named it; fromRollout: the rollout holds the working state, whose turn's end alone ends it.
	rollout       *rolloutFollow
	fromRollout   bool
	rolloutTurn   string
	rolloutTurnAt int64
	// dialogs: the dialogs a Codex pane may show, oldest first, which alone give its state while there are any
	// (codexdialogs.go). dialogAnswers: how many of them a key answered. dialogChar: when a lone character that may be an
	// answer was typed, 0 when none waits for its confirmation; dialogCharSure: every open dialog takes it. dialogText: text
	// was typed since the last Enter. promptTypedAt: when the developer last typed with no dialog drawn.
	dialogs        []codexDialog
	dialogAnswers  int
	dialogChar     int64
	dialogCharSure bool
	dialogText     bool
	promptTypedAt  int64
	// noTurn: the session started (a Start report: a launch, /clear, a resume) and no report of a turn came since. It
	// has no background job of its own yet, so no turn can start unannounced (#2871): its output, maybe an animated
	// welcome screen that never goes quiet, never means working (#3101).
	noTurn bool
	// waitTranscript, waitOffset: the main session's transcript a report of the wait named, and where an interruption
	// may be written from; cancelUntil: until when (Unix milliseconds) the keys typed during that wait have it read for
	// the request's cancellation; waitTyped: a key typed before a report named it; waitDisarmed: a report of another
	// dialog came (agentcancel.go, #3101). They belong to the waiting state and go with it.
	waitTranscript string
	waitOffset     int64
	cancelUntil    int64
	waitTyped      int64
	waitDisarmed   bool
	// waitSince: from when an interruption counts for the wait (Unix milliseconds): its start, or the start of the turn
	// it came out of when its first report came late. cancelKeyAt: when a key that may cancel a dialog was last typed.
	// hookTurnAt: when the working stretch a hook reported began; an interrupt guessed from a key or the output does
	// not end it, the main session's next report of another state does. waitBack: the wait's read goes back before its
	// first report, so it holds only when no turn follows the interruption.
	waitSince   int64
	cancelKeyAt int64
	hookTurnAt  int64
	waitBack    bool
	// cancelledPath, cancelledEnd, cancelledAt: the request the transcript said was cancelled, where its interruption
	// ends and when it was read; a late report of that wait does not bring it back. Until the state changes, or the
	// main session reports again. interruptedAt: the interruption record's own date, when the turn ended.
	cancelledPath string
	cancelledEnd  int64
	cancelledAt   int64
	interruptedAt int64
	// endedTurns: hook turns whose Stop already came; a late event of one cannot reopen its waiting state.
	endedTurns map[string]bool
	// settings: the run's model and effort level as the agent reported them (#549); a new record starts without.
	settings molten.AgentSettings
	// firstName: the pane's agent name (FR-CONT-014), held from the names allocator while the record lives.
	firstName string
	// project: the project folder of the pane, read with its location (agentnamelocks.go); firstName settles on a name
	// locked for it then. nameUnsaved: firstName is new and still to be kept in the block's meta, which waits for that
	// settling.
	project     string
	nameUnsaved bool
	// lostName: the name the pane remembered and lost to a terminal that held it later (#2626); the developer is told
	// once, with the name the agent ends with.
	lostName string
	// subagents: the sub-agents of the session its hooks reported running (subagents.go, #1092). They are forgotten when
	// the main session's turn ends; what the sub-agents' own files say is in the states' work registry.
	subagents map[string]bool
	// commands: the commands the session left running in the background, by id, with their words and whether each is a
	// service; their ends are read from commandsTranscript after commandsOffset (backgroundcommands.go, #2140, #2583).
	commands           map[string]backgroundCommand
	commandsTranscript string
	commandsOffset     int64
	// commandsStarted: how many commands the pane tracked, to keep the services in the order they started.
	commandsStarted int
	// sessionId: the id of the main session the run's own hooks last reported (sessionlink.go), which
	// names the session that runs now (#2474); a new record starts without.
	sessionId string
	// notifiedAt: when a turn-end notice last came (AgentRunInfo.NotifiedAt); a new record starts without.
	notifiedAt int64
	// What the conversation view's message reads of how the states came (AgentRunInfo, #3070): a new record starts
	// without any. hookedAt, sessionStartAt, endedAt: when the main session's own hooks last reported, started and
	// ended a turn. byHook: the state is a hook's report. answered: the state is the idle an Enter made out of a waiting
	// state. answerPending: a key that answers a dialog was typed while the agent waited, and no hook of the main session
	// has reported since; answerCount: the answers a hook confirmed. answerChar: the pending answer is one lone character,
	// which anything typed after it takes back. waitText: something that is neither Enter nor Escape was typed in this wait,
	// so a lone character no longer counts: it may be text of a field the dialog holds.
	hookedAt, sessionStartAt, endedAt int64
	byHook, answered, answerPending   bool
	answerChar, waitText              bool
	answerCount                       int
	// answerKeyAt: when a key that may answer a dialog was last typed (agentanswer.go, #3203).
	answerKeyAt int64
	// signs: the latest reports that may end a permission request (AgentRunInfo.HookSigns). waiters: the sub-agents that
	// asked something and did not stop since. windowAnsweredAt: when a window last answered the agent's request.
	signs            []molten.AgentHookSign
	waiters          map[string]bool
	windowAnsweredAt int64
	// requests: the permission requests of the run that may still be open in its terminal, as the gate says (openrequests.go).
	requests OpenRequests
	// asked: the transcript read for an interruption of the turn, whatever the state (agentaskedturn.go). mainTranscript: the one
	// the main session's reports last named. turnHookAt: when a hook last said more than the end of a tool. gated: the gate saw a
	// request of the run, so its permission hook is MoltenTerm's and the gate sees them all. enterAt: when Enter was last typed.
	asked          *askedTurn
	mainTranscript string
	turnHookAt     int64
	enterAt        int64
	gated          bool
	// marks, interruption: where the transcript was when the requests in flight began, and the last interruption read in it
	// (interruptplace.go).
	marks        []requestMark
	interruption readInterruption
}

type noticeMark struct {
	at     time.Time
	source string
}

type agentStates struct {
	lock    sync.Mutex
	records map[string]*agentRecord
	// runStarts: the number of each terminal's last run, which no other run of the app has. It outlives the run's record, so
	// a run that is already over is still told from the one before it: neither the first name nor its time changes when an
	// agent is started again in the same pane (#3177).
	runStarts map[string]int64
	runSeq    int64
	// signSeq numbers the signs of every terminal (AgentHookSign.Seq).
	signSeq int64
	// Blocks whose state changed since the publisher's last pass.
	dirty    map[string]bool
	version  int64
	stateSeq int64
	notices  map[string]noticeMark
	panes    map[string]*paneActivity
	// holds: the blocks whose state MoltenTerm owns (agenthold.go, #896).
	holds map[string]*agentHold
	// hookedAgents: the agents whose hooks reported in this run; onHooked is told of each once (agenthookoffer.go).
	hookedAgents map[string]bool
	onHooked     func(agent string)
	// onRunEnd: told when a block's agent run ends (agentintegration.go drops its launcher report).
	onRunEnd func(blockId string)
	// integratedRun: the run got its state hooks from MoltenTerm's launcher (agentintegration.go); called with the
	// lock held, so it must not call back into agentStates.
	integratedRun func(blockId string, run agentRunRecord) bool
	// onSession: told, with the lock held, when a run names its session, which ties the launcher's report to the run
	// after a restart (agentintegrationstore.go, #2663); it must not call back into agentStates.
	onSession func(blockId string, run agentRunRecord)
	wake      chan struct{}
	now       func() time.Time
	// Injected: wavesrv's object store and event bus, replaced in tests.
	locate func(blockId string) (string, string, error)
	// ownBlock: whether the block is Brokk's own session, which no list of agents shows (FR-BOSS-009, AC26).
	ownBlock func(blockId string) bool
	publish  func(info molten.AgentStateInfo)
	// watches: the callers waiting for a block's agent to change (agentwatch.go).
	watches blockWatches
	// afterFlush: told once a flush published states (the agents' count may have changed), off the states' lock; it must
	// not block. Set before the loop starts (StartAgentStates), nil in tests.
	afterFlush func()
	notify     func(blockId string, signal AttentionSignal, kind string)
	// procs: the process-tree watcher (procwatch.go), told when commands start and end; nil in tests.
	procs *procWatcher
	// names: the first names of the app's active agents, one per block with a record (FR-CONT-014). onNamed is told,
	// with the lock held, when a block gets a name it did not have last (to remember it in the block's meta): once the
	// block is located when projectOf is set, since its name may settle on a name locked for its project until then.
	names   *agentnames.Allocator
	onNamed func(blockId string, name string)
	// loadNames reads the names the terminals remember and the locked names, once, before the first agent is named
	// (ensureNames): an agent named earlier could take another terminal's name (#2626). nil in tests that load none.
	loadNames func()
	namesOnce sync.Once
	// onRenamed is told, with the lock held, when a pane's agent got a new name because another terminal kept the
	// name it remembered (#2626).
	onRenamed func(blockId string, old string, name string)
	// projectOf: the project folder of a located block (agentnamelocks.go); nil in tests that name agents with no
	// project. nameStore keeps the locked names, nil when they are not kept (tests); locksLock serializes the changes
	// of the locks with their writing, and onLocks tells the windows.
	projectOf func(blockId string, wsId string) string
	nameStore *agentnames.LockStore
	locksLock sync.Mutex
	onLocks   func()
	// work: what each terminal's sub-agents work on, as their own files say (pkg/molten/subagentwork, #2502). A leaf
	// the companion writes and these states read: it never calls back while it holds its own lock.
	work *subagentwork.Registry
}

// makeAgentStates starts with a registry of its own for what the sub-agents work on; wavesrv's states take the shared
// one (makeDefaultAgentStates), where the companion writes.
func makeAgentStates() *agentStates {
	a := &agentStates{
		records:      map[string]*agentRecord{},
		runStarts:    map[string]int64{},
		dirty:        map[string]bool{},
		notices:      map[string]noticeMark{},
		panes:        map[string]*paneActivity{},
		holds:        map[string]*agentHold{},
		hookedAgents: map[string]bool{},
		names:        agentnames.MakeAllocator(agentnames.Names),
		wake:         make(chan struct{}, 1),
		now:          time.Now,
		work:         subagentwork.MakeRegistry(),
		locate:       locateBlock,
		ownBlock:     ownSessionBlock,
		publish:      publishAgentState,
		notify: func(blockId string, signal AttentionSignal, kind string) {
			go recordAgentNotice(blockId, signal, kind)
		},
	}
	a.work.OnChange(a.workChanged)
	return a
}

var defaultAgentStates = makeDefaultAgentStates()

// Only wavesrv's own states remember hooked agents in the data folder; tests' states do not.
func makeDefaultAgentStates() *agentStates {
	a := makeAgentStates()
	a.onHooked = func(agent string) {
		go rememberHookedAgent(agent)
	}
	a.onRunEnd = func(blockId string) {
		defaultIntegrationReports.runEnded(blockId)
	}
	a.onSession = func(blockId string, run agentRunRecord) {
		defaultIntegrationReports.current(blockId, run, true)
	}
	a.onNamed = func(blockId string, name string) {
		go rememberAgentName(a, blockId)
	}
	a.loadNames = func() {
		loadAgentNameLocks(a)
		loadAgentNames(a)
	}
	a.onRenamed = func(blockId string, old string, name string) {
		go tellAgentRenamed(blockId, old, name)
	}
	a.projectOf = projectOfBlock
	a.onLocks = publishAgentNameLocks
	a.work = subagentwork.Default
	a.work.OnChange(a.workChanged)
	a.integratedRun = func(blockId string, run agentRunRecord) bool {
		rep, ok := defaultIntegrationReports.current(blockId, run, true)
		return ok && rep.ReportsStates()
	}
	return a
}

var defaultProcWatcher = makeDefaultProcWatcher()

func makeDefaultProcWatcher() *procWatcher {
	w := makeProcWatcher(defaultAgentStates)
	defaultAgentStates.procs = w
	return w
}

func (a *agentStates) markDirtyLocked(blockId string) {
	a.version++
	if rec := a.records[blockId]; rec != nil {
		rec.version = a.version
	}
	a.dirty[blockId] = true
	select {
	case a.wake <- struct{}{}:
	default:
	}
}

func (a *agentStates) setStateLocked(blockId string, rec *agentRecord, state string, message string) bool {
	if len(rec.dialogs) > 0 {
		state, message = rec.dialogState(a.now().UnixMilli())
	}
	if rec.state == state && rec.message == message {
		return false
	}
	if rec.state != state {
		rec.signedOut = false
		rec.since = a.now().UnixMilli()
		a.stateSeq++
		rec.stateSeq = a.stateSeq
		rec.fromActivity = false
		rec.fromRollout, rec.rolloutTurn, rec.rolloutTurnAt = false, "", 0
		rec.waitTranscript, rec.waitOffset, rec.cancelUntil, rec.waitTyped, rec.waitDisarmed, rec.waitSince, rec.waitBack = "", 0, 0, 0, false, 0, false
		rec.cancelledPath, rec.cancelledEnd, rec.cancelledAt, rec.interruptedAt = "", 0, 0, 0
		rec.byHook, rec.answered = false, false
	}
	rec.state = state
	rec.message = message
	rec.messageText = nil
	a.markDirtyLocked(blockId)
	return true
}

// putRecordLocked stores a block's new agent record with the block's first name: the one its agent holds when the
// record replaces another (a new run in the same pane keeps it), else one from the allocator. The project of the pane
// is read off this path, with its location: the name is settled and kept in the block's meta then (storeLocation),
// before the record is first published.
func (a *agentStates) putRecordLocked(blockId string, rec *agentRecord) {
	name, fresh := a.names.Take(blockId)
	rec.firstName = name
	a.records[blockId] = rec
	a.runStartedLocked(blockId)
	if !fresh {
		return
	}
	rec.lostName = a.names.Lost(blockId)
	if a.projectOf != nil {
		rec.nameUnsaved = true
		return
	}
	a.nameFinalLocked(blockId, rec)
}

func (a *agentStates) runStartedLocked(blockId string) {
	a.runSeq++
	a.runStarts[blockId] = a.runSeq
}

// AgentRunStarts gives each terminal's last run a number that changes with the run, also once that run is over.
func AgentRunStarts() map[string]int64 {
	return defaultAgentStates.lastRunStarts()
}

func (a *agentStates) lastRunStarts() map[string]int64 {
	a.lock.Lock()
	defer a.lock.Unlock()
	return maps.Clone(a.runStarts)
}

// nameFinalLocked keeps a new final name in the block's meta and tells the developer when it replaces a name another
// terminal kept.
func (a *agentStates) nameFinalLocked(blockId string, rec *agentRecord) {
	if a.onNamed != nil {
		a.onNamed(blockId, rec.firstName)
	}
	if rec.lostName != "" && a.onRenamed != nil && rec.lostName != rec.firstName {
		a.onRenamed(blockId, rec.lostName, rec.firstName)
	}
	rec.lostName = ""
}

// ensureNames loads the names, once, before any agent is named; called before the states' lock is taken.
func (a *agentStates) ensureNames() {
	a.namesOnce.Do(func() {
		if a.loadNames != nil {
			a.loadNames()
		}
	})
}

func (a *agentStates) removeLocked(blockId string) {
	if a.records[blockId] == nil {
		return
	}
	delete(a.records, blockId)
	// Silently: the registry's change handler takes the lock this holds.
	a.work.Discard(blockId)
	a.names.Release(blockId)
	a.markDirtyLocked(blockId)
	if a.onRunEnd != nil {
		a.onRunEnd(blockId)
	}
}

func (a *agentStates) shellMark(blockId string, mark ShellMark) {
	if a.procs == nil {
		a.applyShellMark(blockId, mark)
		return
	}
	a.procs.shellMark(blockId, mark.Kind, func() { a.applyShellMark(blockId, mark) })
}

func (a *agentStates) applyShellMark(blockId string, mark ShellMark) {
	a.ensureNames()
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	switch mark.Kind {
	case ShellMarkCommand:
		agent := molten.MatchAgentCommand(mark.Cmd)
		if agent == "" {
			a.removeLocked(blockId)
			return
		}
		now := a.now().UnixMilli()
		a.putRecordLocked(blockId, &agentRecord{agent: agent, state: molten.AgentStateIdle, since: now, started: now, running: true, source: sourceCommand})
		a.markDirtyLocked(blockId)
	case ShellMarkDone:
		if rec == nil || !rec.running {
			return
		}
		if mark.ExitCode != nil && *mark.ExitCode != 0 && *mark.ExitCode != agentSigint {
			rec.running = false
			rec.forgetDialogs()
			a.setStateLocked(blockId, rec, molten.AgentStateError, fmt.Sprintf("Exited with code %d", *mark.ExitCode))
			return
		}
		a.removeLocked(blockId)
	case ShellMarkPrompt:
		// The prompt without the end of the command (an older shell integration, a killed agent).
		if rec != nil && rec.running {
			a.removeLocked(blockId)
		}
	}
}

func (a *agentStates) attention(blockId string, signal AttentionSignal) {
	// Whose dialog a Codex notification tells of depends on the turns its rollout holds by now (codexdialogs.go).
	a.readRolloutNow(blockId)
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil || !rec.running {
		return
	}
	if molten.IsIdlePromptSignal(signal.Title, signal.Message) && (rec.state == molten.AgentStateIdle || rec.state == molten.AgentStateDone) {
		return
	}
	if rec.agent == molten.AgentIdCodex && a.dialogSignalLocked(blockId, rec, signal) {
		return
	}
	state := molten.AttentionAgentState(signal.Title, signal.Message)
	if state == molten.AgentStateWaiting && rec.cancelledPath != "" && a.now().UnixMilli()-rec.cancelledAt <= lateWaitWindow.Milliseconds() {
		// The terminal's own notification of the request the developer cancelled comes as late as its hook; a new
		// request is the hooks' to report, with the transcript that tells them apart (agentcancel.go).
		return
	}
	p := a.panes[blockId]
	// Kimi falls back to BEL for completion when OSC 9 is unavailable; the same BEL may mean an approval or question.
	if signal.TitleCode == molten.NotificationTitleBell && rec.agent == molten.AgentIdKimi && p != nil && p.hookedAgent == rec.agent && rec.state != molten.AgentStateWaiting {
		state = molten.AgentStateDone
	}
	a.setStateLocked(blockId, rec, state, "")
}

// input sees what the user types in a terminal: Enter in a pane whose agent waits (or is done) is an answer. The
// agent's UserPromptSubmit hook, if any, reports working right after. An interrupt key while it works may end its
// turn without any hook (#915): the output activity then judges it (interruptedLocked).
func (a *agentStates) input(blockId string, data []byte) {
	if a.procs != nil && bytes.ContainsAny(data, "\r\n") {
		// Before the states' lock: the watcher's is taken first (lock order: watcher, then agent states).
		a.procs.entered(blockId)
	}
	now := a.now()
	a.lock.Lock()
	defer a.lock.Unlock()
	if rec := a.records[blockId]; rec != nil && rec.agent == molten.AgentIdClaude {
		data = plainKey(data)
	}
	a.typedLocked(blockId, now)
	a.armCancelReadLocked(blockId, now, data)
	a.followInterruptLocked(blockId, now, data)
	a.noteAnswerKeyLocked(blockId, now, data)
	if rec := a.records[blockId]; rec != nil && bytes.ContainsAny(data, "\r\n") {
		rec.enterAt = now.UnixMilli()
	}
	if rec := a.records[blockId]; rec != nil && rec.running && (rec.state == molten.AgentStateWaiting || rec.requests.InFlight) {
		typedInWaitLocked(rec, data)
	}
	if rec := a.records[blockId]; rec != nil && rec.running && rec.agent == molten.AgentIdCodex {
		if len(rec.dialogs) > 0 {
			a.dialogKeyLocked(blockId, rec, data)
			return
		}
		rec.notePromptTyping(now.UnixMilli(), data)
	}
	if isInterruptKey(data) {
		a.interruptedLocked(blockId, now)
		return
	}
	if !bytes.ContainsAny(data, "\r\n") {
		return
	}
	rec := a.records[blockId]
	if rec == nil || !rec.running {
		return
	}
	switch rec.state {
	case molten.AgentStateWaiting:
		// The idle that stands for an answer is not a rest: the agent goes on, or asks the next question, and no hook said so.
		if a.setStateLocked(blockId, rec, molten.AgentStateIdle, "") {
			rec.answered = true
		}
	case molten.AgentStateDone:
		a.setStateLocked(blockId, rec, molten.AgentStateIdle, "")
	}
}

// typedInWaitLocked reads what a person types while the agent waits for an answer. Enter and a lone Escape answer the
// dialog. A lone digit, y or n answers only while nothing else is typed after it before a hook reports: a dialog may hold
// a text field (the words to tell the agent instead, a free answer), where such a character is text and the dialog stays
// open, and a hook of a parallel tool must not take it for an answer. So any further input takes a lone character back,
// and a character typed after other input is never counted: an arrow or Tab may have moved to a field as well as a word may
// have been typed. What is not sure keeps the request in flight (a character that did answer after an arrow is not counted,
// which only refuses a message longer).
func typedInWaitLocked(rec *agentRecord, data []byte) {
	switch {
	case answersByKey(data):
		rec.answerPending, rec.answerChar, rec.waitText = true, false, false
	case rec.answerChar:
		rec.answerPending, rec.answerChar, rec.waitText = false, false, true
	case isAnswerCharacter(data) && !rec.waitText:
		if !rec.answerPending {
			rec.answerPending, rec.answerChar = true, true
		}
	default:
		rec.waitText = true
	}
}

// answersByKey: Enter (alone or ending a paste) or a lone Escape.
func answersByKey(data []byte) bool {
	return bytes.ContainsAny(data, "\r\n") || (len(data) == 1 && data[0] == 0x1b)
}

// isAnswerCharacter: a lone digit or letter that picks an option of a dialog.
func isAnswerCharacter(data []byte) bool {
	if len(data) != 1 {
		return false
	}
	c := data[0]
	return (c >= '1' && c <= '9') || c == 'y' || c == 'Y' || c == 'n' || c == 'N'
}

// seen clears a done agent the user has looked at (#784): green means finished and not seen yet. Only the version the
// window saw is cleared, so a newer turn's done stays; waiting and error never clear by being looked at.
func (a *agentStates) seen(blockId string, version int64) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil || !rec.running || rec.state != molten.AgentStateDone || rec.version != version {
		return false
	}
	return a.setStateLocked(blockId, rec, molten.AgentStateIdle, "")
}

// turnEndRedundant tells whether a turn-end report (Codex's notify, the fallback until its hooks are trusted) comes
// for a pane whose hooks already report this agent's states: their Stop said done, and a second done would come late,
// after the user may have answered (#988).
func (a *agentStates) turnEndRedundant(req molten.AgentStateRequest) bool {
	if !req.TurnEnd {
		return false
	}
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[req.BlockId]
	p := a.panes[req.BlockId]
	return rec != nil && p != nil && p.hookedAgent == rec.agent && p.hookedDone && (req.Agent == "" || req.Agent == rec.agent)
}

// report applies a hook's report; it returns the notification to raise, if any.
func (a *agentStates) report(req molten.AgentStateRequest) (*AttentionSignal, string, error) {
	if !molten.ValidAgentState(req.State) {
		return nil, "", fmt.Errorf("unknown state %q (working, waiting, done, error or idle)", req.State)
	}
	if req.Agent != "" && !molten.ValidAgentId(req.Agent) {
		return nil, "", fmt.Errorf("invalid agent name %q", req.Agent)
	}
	if len(req.Subagent) > maxSubagentIdLength {
		return nil, "", fmt.Errorf("invalid sub-agent id")
	}
	message := molten.CleanAgentMessage(req.Message)
	// The transcript is read before the lock is taken (backgroundcommands.go).
	ends := a.commandEnds(req)
	startSize := int64(-1)
	if req.BackgroundTask != "" && req.Subagent == "" {
		startSize = transcriptSize(req.Transcript)
	}
	waitSize := int64(-1)
	if req.State == molten.AgentStateWaiting && req.Subagent == "" && req.WaitFor == "" {
		waitSize = transcriptSize(req.Transcript)
	}
	a.ensureNames()
	if req.State == molten.AgentStateDone && req.Subagent == "" {
		a.readRolloutNow(req.BlockId)
	}
	// Whether a wait is the late one of a cancelled request is read off the lock; a cancellation that came meanwhile
	// has it read again, once (agentcancel.go).
	late := a.lateWait(req)
	signal, kind, stale, err := a.reportLocked(req, message, ends, startSize, waitSize, late, true)
	if !stale {
		return signal, kind, err
	}
	late = a.lateWait(req)
	signal, kind, _, err = a.reportLocked(req, message, ends, startSize, waitSize, late, false)
	return signal, kind, err
}

// reportLocked applies a report with what was read of the transcripts. stale: the cancellation late was read against
// changed before the lock was taken, and nothing was applied; with retry false, the wait is then taken as not late.
func (a *agentStates) reportLocked(req molten.AgentStateRequest, message string, ends *commandEnds, startSize int64, waitSize int64, late lateRead, retry bool) (*AttentionSignal, string, bool, error) {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[req.BlockId]
	if late.checked && !late.matches(rec) {
		if retry {
			return nil, "", true, nil
		}
		late.late = false
	}
	signal, kind, err := a.applyReportLocked(req, rec, message, ends, startSize, waitSize, late.late)
	return signal, kind, false, err
}

func (a *agentStates) applyReportLocked(req molten.AgentStateRequest, rec *agentRecord, message string, ends *commandEnds, startSize int64, waitSize int64, late bool) (*AttentionSignal, string, error) {
	if rec == nil {
		if req.Agent == "" {
			return nil, "", fmt.Errorf("no agent is known in this terminal: name it with --agent")
		}
		rec = &agentRecord{agent: req.Agent, running: true, started: a.now().UnixMilli(), source: sourceHook}
		a.putRecordLocked(req.BlockId, rec)
	}
	rec.running = true
	previous := rec.state
	if req.Agent != "" && req.Agent != rec.agent {
		rec.agent = req.Agent
		rec.started = a.now().UnixMilli()
		rec.located = false
		rec.source = sourceHook
		rec.pid, rec.pidStart = 0, 0
		a.runStartedLocked(req.BlockId)
		rec.sessionId = ""
		rec.hookedAt, rec.sessionStartAt, rec.endedAt, rec.answerCount, rec.notifiedAt = 0, 0, 0, 0, 0
		rec.byHook, rec.answered, rec.answerPending = false, false, false
		rec.answerChar, rec.waitText = false, false
		rec.signs, rec.waiters, rec.windowAnsweredAt = nil, nil, 0
		rec.requests, rec.asked, rec.gated = OpenRequests{}, nil, false
		rec.mainTranscript, rec.turnHookAt = "", 0
		rec.marks, rec.interruption = nil, readInterruption{}
		rec.settings = molten.AgentSettings{}
		rec.subagents = nil
		rec.endedTurns = nil
		rec.hookTurnAt, rec.cancelKeyAt = 0, 0
		rec.cancelledPath, rec.cancelledEnd, rec.cancelledAt, rec.interruptedAt = "", 0, 0, 0
		a.forgetCommandsLocked(req.BlockId, rec)
		a.dropDialogsLocked(req.BlockId, rec)
		previous = rec.state
		a.markDirtyLocked(req.BlockId)
	}
	if req.Start {
		rec.endedTurns = nil
	}
	if rec.agent == molten.AgentIdKimi && req.TurnId != "" {
		if rec.endedTurns[req.TurnId] {
			return nil, "", nil
		}
		if req.State == molten.AgentStateDone || req.State == molten.AgentStateError {
			if rec.endedTurns == nil {
				rec.endedTurns = map[string]bool{}
			}
			rec.endedTurns[req.TurnId] = true
		}
	}
	a.providerLocked(req, rec)
	if req.TurnEnd {
		rec.notifiedAt = a.now().UnixMilli()
	} else {
		a.hookedLocked(req.BlockId, rec.agent)
		if req.State == molten.AgentStateDone && req.Subagent == "" {
			a.paneLocked(req.BlockId).hookedDone = true
		}
		// Hooks MoltenTerm's launcher added for this run are not the user's: remembering them would hide the hook
		// setup offer once the integration is off (FR-SHELL-040-AC5).
		if a.integratedRun == nil || !a.integratedRun(req.BlockId, rec.runRecord()) {
			a.agentHookedLocked(rec.agent)
		}
	}
	if late && req.Subagent == "" && rec.state == molten.AgentStateIdle && (rec.cancelledPath == req.Transcript || namelessWork(req) && rec.enterAt <= rec.interruptedAt) {
		// Claude Code's Notification for the request the developer already cancelled (agentcancel.go). It is dropped before
		// anything of the turn is noted (noTurn, HookedAt, the answer): its hook says nothing new, and a HookedAt it moved
		// would read as a sign after the cancellation (point 3 of the fourth review of #3102).
		// The command that a late call left in the background still runs, and is followed.
		a.backgroundCommandLocked(req.BlockId, rec, req, startSize)
		return nil, "", nil
	}
	if deadRequestLocked(rec, req) || a.lateReminderLocked(rec, req) {
		return nil, "", nil
	}
	if rolloutLateReportLocked(rec, req) {
		// A late report of a Codex turn its rollout says is over (codexrollout.go, rule 4): it would bring back a state that
		// nothing ends, so it is dropped before anything of it is noted, as the late wait above.
		return nil, "", nil
	}
	if a.dialogReportLocked(req.BlockId, rec, req) {
		if !req.TurnEnd {
			// The state stays the open dialog's, but the main session's hook did report (#3152). Its end is not noted: EndedAt
			// says that no request is left on the screen.
			rec.hookedAt = a.now().UnixMilli()
		}
		return nil, "", nil
	}
	// The question of a sub-agent of Codex shows in the pane's state and is no report of the main session's own.
	ofSubagent := rec.agent == molten.AgentIdCodex && req.WaitFor != ""
	guessed := rec.fromActivity && previous == molten.AgentStateWorking
	// A start that finds a turn its hooks reported (a resume racing the first prompt) has had its turn; any other
	// report is a turn's.
	rec.noTurn = req.Start && req.Subagent == "" && (guessed || (previous != molten.AgentStateWorking && previous != molten.AgentStateWaiting))
	if req.Subagent != "" {
		a.dialogSubagentLocked(req.BlockId, rec, req.Subagent, req.State)
		a.subagentLocked(req.BlockId, rec, req.Subagent, req.State)
		a.noteSubagentHookLocked(rec, req)
		return nil, "", nil
	}
	waiterLocked(rec, req)
	rec.fromActivity = false
	rec.fromRollout, rec.rolloutTurn, rec.rolloutTurnAt = false, "", 0
	if !ofSubagent {
		a.noteHookLocked(rec, req)
	}
	if req.Start || subagentsTurnEnd(req.State) {
		a.forgetSubagentsLocked(req.BlockId, rec)
	}
	if req.Start {
		a.forgetCommandsLocked(req.BlockId, rec)
	}
	a.backgroundCommandLocked(req.BlockId, rec, req, startSize)
	released := a.applyCommandEndsLocked(req.BlockId, rec, ends)
	if req.Start && (previous == molten.AgentStateWorking || previous == molten.AgentStateWaiting) && !guessed {
		// A session started again in the middle of a turn (Codex's /clear while it works, a resume racing the first
		// prompt): the start only makes the states precise. A working state only the output guessed (#3101: Claude Code
		// drawing its first screen, maybe animated, before its SessionStart hook ran) said nothing of a turn: the start
		// shows idle at once, and the session's first turn is its hooks' to report (noTurn).
		return nil, "", nil
	}
	if req.State != molten.AgentStateWaiting {
		rec.cancelledPath, rec.cancelledEnd, rec.cancelledAt, rec.interruptedAt = "", 0, 0, 0
	}
	entered := waitEntry{entered: previous != molten.AgentStateWaiting, turnSince: rec.hookTurnAt}
	switch {
	case req.State == molten.AgentStateWorking:
		if previous != molten.AgentStateWorking || guessed || rec.hookTurnAt == 0 {
			rec.hookTurnAt = a.now().UnixMilli()
		}
	case req.State != molten.AgentStateWaiting:
		rec.hookTurnAt = 0
	}
	if rec.agent == molten.AgentIdCodex && req.State == molten.AgentStateWaiting {
		d := codexDialog{kind: dialogMain, turn: req.TurnId, message: message, hooked: true}
		if req.WaitFor != "" {
			d.kind, d.owner = dialogSub, req.WaitFor
		}
		a.openDialogLocked(req.BlockId, rec, d)
	}
	a.setStateLocked(req.BlockId, rec, req.State, message)
	rec.signedOut = req.State == molten.AgentStateError && req.SignedOut
	a.waitedLocked(rec, req, waitSize, entered)
	a.askedLocked(rec, req)
	if !req.TurnEnd {
		rec.byHook, rec.answered = !ofSubagent, false
	}
	a.rolloutReportedLocked(rec, req)
	if (previous == req.State && !released) || (req.State != molten.AgentStateWaiting && req.State != molten.AgentStateDone) {
		return nil, "", nil
	}
	if req.State == molten.AgentStateDone && (a.heldLocked(req.BlockId) || boundedCommands(rec) > 0 || rec.waitsOpen()) {
		return nil, "", nil
	}
	if !a.allowNoticeLocked(req.BlockId, noticeFromHook) {
		return nil, "", nil
	}
	name := molten.AgentCallName(rec.firstName, rec.agent)
	if req.State == molten.AgentStateWaiting {
		return &AttentionSignal{Title: name + " is waiting for you", Message: message, TitleCode: molten.NotificationTitleAgentWaiting, TitleName: name}, "warning", nil
	}
	return &AttentionSignal{Title: name + " is done", Message: message, TitleCode: molten.NotificationTitleAgentDone, TitleName: name}, "success", nil
}

// noteHookLocked keeps what the conversation view's message reads of a main session's hook report (AgentRunInfo): when it
// came, whether it started the session or ended a turn, and whether it confirms an answer a person typed in the dialog the
// agent was waiting on. A turn-end notice is not a hook of the pane.
func (a *agentStates) noteHookLocked(rec *agentRecord, req molten.AgentStateRequest) {
	if req.TurnEnd {
		return
	}
	now := a.now().UnixMilli()
	rec.hookedAt = now
	switch {
	case namelessWork(req):
		rec.turnHookAt = max(rec.turnHookAt, rec.enterAt)
	case req.State != molten.AgentStateWaiting && !endOfToolOnly(req):
		rec.turnHookAt = now
	}
	if req.WaitFor == "" && validTranscript(req.Transcript) {
		nameTranscriptLocked(rec, req.Transcript)
	}
	if req.Start {
		rec.sessionStartAt = now
		rec.waitText = false
		rec.waiters = nil
		return
	}
	if req.State == molten.AgentStateDone || req.State == molten.AgentStateError {
		rec.endedAt = now
		rec.waitText = false
	}
	sign := molten.AgentHookSign{ToolCall: req.ToolCall, Worked: req.State == molten.AgentStateWorking}
	if rec.answerPending && req.State != molten.AgentStateWaiting {
		rec.answerPending, rec.answerChar = false, false
		rec.answerCount++
		sign.Answered = true
	}
	a.noteSignLocked(rec, sign)
}

// allowNotice tells whether a notification for the block may be raised now: not when the other source (a hook, or
// the agent's own signal) raised one for the same moment.
func (a *agentStates) allowNotice(blockId string, source string) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	return a.allowNoticeLocked(blockId, source)
}

func (a *agentStates) allowNoticeLocked(blockId string, source string) bool {
	now := a.now()
	last, ok := a.notices[blockId]
	if ok && last.source != source && now.Sub(last.at) < agentNoticeWindow {
		return false
	}
	a.notices[blockId] = noticeMark{at: now, source: source}
	return true
}

func (a *agentStates) forget(blockId string) {
	a.forgetRecord(blockId)
	if a.procs != nil {
		a.procs.forget(blockId)
	}
}

func (a *agentStates) forgetRecord(blockId string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	delete(a.notices, blockId)
	delete(a.panes, blockId)
	delete(a.holds, blockId)
	a.removeLocked(blockId)
	a.names.Forget(blockId)
	delete(a.runStarts, blockId)
}

// processAgent applies what the process tree says of a terminal (procwatch.go). found: the agent running in its
// foreground, if any; its state is unknown, idle until a signal. A hook's agent is kept; a command line's guess gives
// way to the process actually running.
func (a *agentStates) processAgent(blockId string, found molten.AgentProcess, ok bool) {
	a.ensureNames()
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if !ok {
		// A hook's agent the tree found (pid) and no longer finds exited (#1920): a shell without the integration
		// marks no end of command, and the hooks of an agent that is gone never report again.
		if rec != nil && rec.running && (rec.source == sourceProcess || rec.pid != 0) {
			a.removeLocked(blockId)
		}
		return
	}
	if rec != nil && rec.running {
		// The same agent in a new process, with no command seen in between, is a new run (a block command restarted).
		newProcess := rec.source == sourceProcess && rec.pid != 0 && rec.pid != found.Pid
		if (rec.agent == found.Agent && !newProcess) || rec.source == sourceHook {
			if rec.pid != 0 && (rec.pid != found.Pid || rec.pidStart != found.StartMs) {
				a.dropDialogsLocked(blockId, rec)
				a.runStartedLocked(blockId)
			}
			rec.pid, rec.pidStart = found.Pid, found.StartMs
			return
		}
	}
	now := a.now().UnixMilli()
	started := found.StartMs
	if started <= 0 || started > now {
		started = now
	}
	a.putRecordLocked(blockId, &agentRecord{agent: found.Agent, state: molten.AgentStateIdle, since: now, started: started, running: true, source: sourceProcess, pid: found.Pid, pidStart: found.StartMs})
	a.markDirtyLocked(blockId)
}

func (a *agentStates) infoLocked(blockId string, rec *agentRecord) molten.AgentStateInfo {
	info := molten.AgentStateInfo{
		BlockId:          blockId,
		TabId:            rec.tabId,
		WorkspaceId:      rec.wsId,
		Agent:            rec.agent,
		AgentName:        molten.AgentDisplayName(rec.agent),
		FirstName:        rec.firstName,
		Project:          rec.project,
		NameLockedFor:    a.names.LockedFor(rec.firstName),
		State:            rec.state,
		Message:          rec.message,
		MessageText:      rec.messageText,
		Since:            rec.since,
		Started:          rec.started,
		Version:          rec.version,
		Hooked:           a.hookedAgents[rec.agent],
		Model:            rec.settings.Model,
		ModelName:        rec.settings.ModelName,
		Effort:           rec.settings.Effort,
		Own:              rec.own,
		ModelUnavailable: rec.settings.ModelUnavailable,
	}
	if rec.settings.Provider != "" {
		info.Provider = rec.settings.Provider
		info.ProviderName = molten.ProviderDisplayName(rec.settings.Provider)
		info.NativeProvider = molten.NativeProviderName(rec.agent)
	}
	a.heldInfoLocked(blockId, rec, &info)
	a.subagentsInfo(blockId, rec, &info)
	openRequestInfo(rec, &info)
	info.Asking = rec.askingSubagents(a.now().UnixMilli())
	return info
}

// setSettings records what an agent reports of its run's model and effort (#549) for the block's running agent of
// that id; a report for another agent, or a block without one, changes nothing.
func (a *agentStates) setSettings(blockId string, agent string, settings molten.AgentSettings) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil || !rec.running || rec.agent != agent || rec.settings == settings {
		return false
	}
	rec.settings = settings
	a.markDirtyLocked(blockId)
	return true
}

// providerLocked records the provider a Claude Code report names (FR-AGC-008). A start report tells the run's
// provider, none for Anthropic; a later report may only name one (a user's own `molten agent state` hooks never
// send a start).
func (a *agentStates) providerLocked(req molten.AgentStateRequest, rec *agentRecord) {
	if rec.agent != molten.AgentIdClaude || req.Subagent != "" || req.TurnEnd {
		return
	}
	host := molten.CleanProviderHost(req.Provider)
	if !req.Start && host == "" {
		return
	}
	if rec.settings.Provider == host {
		return
	}
	rec.settings.Provider = host
	a.markDirtyLocked(req.BlockId)
}

// clearEffort forgets the run's effort level: MoltenTerm just changed it and the agent has not reported the new one.
func (a *agentStates) clearEffort(blockId string, agent string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil || rec.agent != agent || rec.settings.Effort == "" {
		return
	}
	rec.settings.Effort = ""
	a.markDirtyLocked(blockId)
}

// agentHookedLocked notes the first report of an agent's hooks: every terminal running it is published again, so
// their headers drop the hook setup offer.
func (a *agentStates) agentHookedLocked(agent string) {
	if a.hookedAgents[agent] {
		return
	}
	a.hookedAgents[agent] = true
	for blockId, rec := range a.records {
		if rec.agent == agent {
			a.markDirtyLocked(blockId)
		}
	}
	if a.onHooked != nil {
		a.onHooked(agent)
	}
}

func (a *agentStates) isAgentHooked(agent string) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	return a.hookedAgents[agent]
}

func (a *agentStates) snapshot() []molten.AgentStateInfo {
	a.lock.Lock()
	defer a.lock.Unlock()
	rtn := make([]molten.AgentStateInfo, 0, len(a.records))
	for blockId, rec := range a.records {
		rtn = append(rtn, a.infoLocked(blockId, rec))
	}
	sort.Slice(rtn, func(i, j int) bool { return rtn[i].BlockId < rtn[j].BlockId })
	return rtn
}

type pendingState struct {
	blockId string
	info    molten.AgentStateInfo
	locate  bool
}

func (a *agentStates) takeDirty() []pendingState {
	a.lock.Lock()
	defer a.lock.Unlock()
	var rtn []pendingState
	for blockId := range a.dirty {
		rec := a.records[blockId]
		if rec == nil {
			rtn = append(rtn, pendingState{blockId: blockId, info: molten.AgentStateInfo{BlockId: blockId, Version: a.version, Cleared: true}})
			continue
		}
		rtn = append(rtn, pendingState{blockId: blockId, info: a.infoLocked(blockId, rec), locate: !rec.located})
	}
	a.dirty = map[string]bool{}
	sort.Slice(rtn, func(i, j int) bool { return rtn[i].info.Version < rtn[j].info.Version })
	return rtn
}

// storeLocation keeps where the block is for the rest of its agent's run (a new run looks again: the pane may have
// moved to another tab), with the project of its pane. The agent's name settles on a name locked for that project when
// one is free (#2324), and a new name is kept in the block's meta now that it is final. It gives the name and the
// project its name is locked for back, "" for a record that ended meanwhile.
func (a *agentStates) storeLocation(blockId string, tabId string, wsId string, own bool, project string) (name string, lockedFor string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil {
		return "", ""
	}
	rec.tabId, rec.wsId, rec.own, rec.located, rec.project = tabId, wsId, own, true, project
	settled, changed := a.names.Settle(blockId, project)
	if settled != "" {
		rec.firstName = settled
	}
	if changed || rec.nameUnsaved {
		a.nameFinalLocked(blockId, rec)
	}
	rec.nameUnsaved = false
	return rec.firstName, a.names.LockedFor(rec.firstName)
}

// flush publishes the blocks that changed, in the order they changed. The location is looked up once per agent run,
// off the output path.
func (a *agentStates) flush() {
	pending := a.takeDirty()
	for _, p := range pending {
		if p.locate {
			tabId, wsId, err := a.locate(p.blockId)
			if err == nil {
				own := a.ownBlock != nil && a.ownBlock(p.blockId)
				project := ""
				if a.projectOf != nil {
					project = a.projectOf(p.blockId, wsId)
				}
				name, lockedFor := a.storeLocation(p.blockId, tabId, wsId, own, project)
				p.info.TabId, p.info.WorkspaceId, p.info.Own, p.info.Project = tabId, wsId, own, project
				if name != "" {
					p.info.FirstName, p.info.NameLockedFor = name, lockedFor
				}
			}
		}
		a.publish(p.info)
		a.watches.notify(p.blockId)
	}
	if len(pending) > 0 && a.afterFlush != nil {
		a.afterFlush()
	}
}

func (a *agentStates) run() {
	defer func() {
		panichandler.PanicHandler("molten:agentStates", recover())
	}()
	for range a.wake {
		a.flush()
	}
}

func locateBlock(blockId string) (string, string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), agentLocateTimeout)
	defer cancel()
	tabId, err := wstore.DBFindTabForBlockId(ctx, blockId)
	if err != nil {
		return "", "", err
	}
	wsId, err := wstore.DBFindWorkspaceForTabId(ctx, tabId)
	if err != nil {
		return tabId, "", nil
	}
	return tabId, wsId, nil
}

// ownSessionBlock tells whether the block carries Brokk's marker (FR-BOSS-009, AC26).
func ownSessionBlock(blockId string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), agentLocateTimeout)
	defer cancel()
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	return err == nil && block != nil && molten.IsOwnSession(block.Meta)
}

func publishAgentState(info molten.AgentStateInfo) {
	scopes := []string{waveobj.MakeORef(waveobj.OType_Block, info.BlockId).String()}
	if info.WorkspaceId != "" {
		scopes = append(scopes, waveobj.MakeORef(waveobj.OType_Workspace, info.WorkspaceId).String())
	}
	wps.Broker.Publish(wps.WaveEvent{Event: molten.AgentStateEvent, Scopes: scopes, Data: info})
}

// TerminalInput is called with what the user sends to a terminal (blockcontroller.SendInput).
func TerminalInput(blockId string, data []byte) {
	defaultAgentStates.inputTold(blockId, data)
	defaultTermObservers.notify(true, blockId, data)
}

// TerminalResize is called when a terminal is resized (blockcontroller.SendInput): the redraw that follows is, like
// the echo of what the user types, no output activity.
func TerminalResize(blockId string) {
	defaultAgentStates.resized(blockId)
}

// ReportAgentState applies a report of `molten agent state` for a terminal block; false when it says nothing of the pane's
// own session, so nothing else may be read of it either.
func ReportAgentState(ctx context.Context, req molten.AgentStateRequest) (bool, error) {
	if req.BlockId == "" {
		return false, fmt.Errorf("molten agent state must run in a MoltenTerm terminal")
	}
	// A block with a record is a terminal already checked (records are kept for terminals only and dropped when the
	// block closes): an agent's hooks report every tool call, and the store is read once per run, not every time
	// (FR-PERF-012).
	if _, known := defaultAgentStates.runOf(req.BlockId); !known {
		block, err := wstore.DBGet[*waveobj.Block](ctx, req.BlockId)
		if err != nil {
			return false, err
		}
		if block == nil || block.Meta.GetString(waveobj.MetaKey_View, "") != "term" {
			return false, fmt.Errorf("block %s is not a terminal", req.BlockId)
		}
	}
	applied, err := defaultAgentStates.receiveTold(req)
	if applied && req.State == molten.AgentStateDone {
		turnEnded(req.BlockId)
	}
	return applied, err
}

// receive applies a report and raises its notification. False when nothing of it was read: a turn end the pane's hooks
// told already, or one of another thread than the pane's session (codexrollout.go, rule 8).
func (a *agentStates) receive(req molten.AgentStateRequest) (bool, error) {
	if a.turnEndRedundant(req) || a.foreignTurnEnd(req) {
		return false, nil
	}
	signal, kind, err := a.report(req)
	if err != nil {
		return false, err
	}
	if signal != nil {
		a.notify(req.BlockId, *signal, kind)
	}
	return true, nil
}

// AgentStateSeen clears the block's done agent once a window showed it (#784); it tells whether the state changed.
func AgentStateSeen(req molten.AgentStateSeenRequest) bool {
	return defaultAgentStates.seen(req.BlockId, req.Version)
}

var turnEndLock sync.Mutex
var turnEndListener func(blockId string, agent string)

// SetTurnEndListener is called with every end of turn an agent's hook reports (`molten agent state done`, the Stop
// hook of #318 or Codex's notify): the workspace task checkpoint updates from it (FR-CONT-007).
func SetTurnEndListener(fn func(blockId string, agent string)) {
	turnEndLock.Lock()
	defer turnEndLock.Unlock()
	turnEndListener = fn
}

func getTurnEndListener() func(blockId string, agent string) {
	turnEndLock.Lock()
	defer turnEndLock.Unlock()
	return turnEndListener
}

func turnEnded(blockId string) {
	fn := getTurnEndListener()
	if fn == nil {
		return
	}
	run, ok := defaultAgentStates.runOf(blockId)
	if !ok {
		return
	}
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:agentStates:turnEnd", recover())
		}()
		fn(blockId, run.Agent)
	}()
}

// AgentRun tells which agent runs in a terminal block and since when (the agent companion, DS-SHELL-019).
func AgentRun(blockId string) (molten.AgentRunInfo, bool) {
	return defaultAgentStates.runOf(blockId)
}

// ForgetSignedOut takes the refused sign-in off a terminal's agent record, for an agent whose own status now says it is signed
// in (the developer signed in another way than Brokk's sheet): the next message is not read as the refusal it lifted. The
// state itself stays what the agent reported, and the next report of the agent replaces it.
func ForgetSignedOut(blockId string) {
	defaultAgentStates.forgetSignedOut(blockId)
}

func (a *agentStates) forgetSignedOut(blockId string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	if rec := a.records[blockId]; rec != nil {
		rec.signedOut = false
	}
}

// AgentRuns lists the agents running in every terminal block.
func AgentRuns() []molten.AgentRunInfo {
	return defaultAgentStates.allRuns()
}

func (a *agentStates) runOf(blockId string) (molten.AgentRunInfo, bool) {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil {
		return molten.AgentRunInfo{}, false
	}
	return a.runInfo(blockId, rec), true
}

func (a *agentStates) runInfo(blockId string, rec *agentRecord) molten.AgentRunInfo {
	subagents, _ := a.subagentWorkOf(blockId, rec)
	info := molten.AgentRunInfo{
		BlockId: blockId, Agent: rec.agent, Started: rec.started, Running: rec.running, State: rec.state, StateSince: rec.since,
		Pid: rec.pid, PidStartMs: rec.pidStart, Settings: rec.settings, FirstName: rec.firstName, Subagents: subagents, SessionId: rec.sessionId,
		SignedOut: rec.signedOut,
		HookedAt:  rec.hookedAt, SessionStartAt: rec.sessionStartAt, StateByHook: rec.byHook, StateAnswered: rec.answered,
		StartKnown: rec.source != sourceHook, Answered: rec.answerCount, EndedAt: rec.endedAt,
		NotifiedAt: rec.notifiedAt, AnswerKeyAt: rec.answerKeyAt, HookSigns: rec.signs,
	}
	if rec.waitsOpen() {
		info.HeldState, info.HeldSince = info.State, info.StateSince
		info.State, info.StateSince = molten.AgentStateWaiting, rec.requests.Since
	}
	return info
}

// workChanged republishes a terminal's agent when what its sub-agents work on changed (#2502): the registry tells it
// with no lock held.
func (a *agentStates) workChanged(blockId string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	if a.records[blockId] == nil {
		return
	}
	a.markDirtyLocked(blockId)
}

func (a *agentStates) allRuns() []molten.AgentRunInfo {
	a.lock.Lock()
	defer a.lock.Unlock()
	rtn := make([]molten.AgentRunInfo, 0, len(a.records))
	for blockId, rec := range a.records {
		rtn = append(rtn, a.runInfo(blockId, rec))
	}
	return rtn
}

// SetAgentSettings records the model and effort level a block's agent reports for its run (#549).
func SetAgentSettings(blockId string, agent string, settings molten.AgentSettings) {
	defaultAgentStates.setSettings(blockId, agent, settings)
}

// ClearAgentEffort forgets a block's effort level until its agent reports it again (#549).
func ClearAgentEffort(blockId string, agent string) {
	defaultAgentStates.clearEffort(blockId, agent)
}

func AgentStatesSnapshot() []molten.AgentStateInfo {
	return defaultAgentStates.snapshot()
}

// ForgetBlock drops what is known of a closed block.
// EndAgentRun ends the agent run recorded for a terminal found closed or with its shell ended when something was to be
// typed into it (#1024): no list names that agent any more. The terminal's other state stays.
func EndAgentRun(blockId string) {
	defaultAgentStates.endRun(blockId)
}

func (a *agentStates) endRun(blockId string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	a.removeLocked(blockId)
}

func ForgetBlock(blockId string) {
	defaultAttentionWatcher.forget(blockId)
	defaultAgentStates.forget(blockId)
	defaultIntegrationReports.forget(blockId)
}

var startOnce sync.Once

// StartAgentStates starts the publisher; wavesrv calls it once at startup.
func StartAgentStates() {
	startOnce.Do(func() {
		loadIntegrationReports()
		defaultAgentStates.ensureNames()
		defaultAgentStates.afterFlush = defaultOverBudget.poke
		startResources()
		go defaultAgentStates.run()
		go defaultAgentStates.runSettle()
		startAgentUse()
		defaultProcWatcher.locator = getShellLocator()
		go defaultProcWatcher.run()
	})
}
