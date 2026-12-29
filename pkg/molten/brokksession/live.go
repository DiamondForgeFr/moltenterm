// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"bytes"
	"context"
	"fmt"
	"log"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wavetermdev/waveterm/pkg/jobcontroller"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoice"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/brainstorm"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/keepawake"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/reviewsession"
	"github.com/wavetermdev/waveterm/pkg/molten/spawns"
	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
	"github.com/wavetermdev/waveterm/pkg/wcore"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

const (
	// RouteId is the route the windows call; the commands must match frontend/moltenterm-shell/boss/brokk-session.ts.
	RouteId        = "molten:brokk"
	SessionCommand = "moltenbrokksession"
	SayCommand     = "moltenbrokksay"
	ReplyCommand   = "moltenbrokkreply"
	// SignInCommand and SignedInCommand are in signedout.go.

	findTimeout = 5 * time.Second
	// Say waits for an agent just started: the window waits a little longer than startWait.
	sayTimeout = startWait + 20*time.Second
)

func liveFind(ctx context.Context, kind string) (Found, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, findTimeout)
	defer cancel()
	blocks, err := wstore.DBGetAllObjsByType[*waveobj.Block](ctx, waveobj.OType_Block)
	if err != nil {
		return Found{}, false, err
	}
	block := pickSession(blocks, kind)
	if block == nil {
		return Found{}, false, nil
	}
	watchHumanDraft(block.OID)
	return foundOf(ctx, block), true, nil
}

// liveFindBlock finds a terminal marked as his whether it is retired or not: the session of an answer still coming
// after it was left, and the one to close once its last answer is read.
func liveFindBlock(ctx context.Context, blockId string) (Found, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, findTimeout)
	defer cancel()
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	if err != nil {
		return Found{}, false, err
	}
	if block == nil || block.Meta[BlockMetaKey] != true {
		return Found{}, false, nil
	}
	return foundOf(ctx, block), true, nil
}

func foundOf(ctx context.Context, block *waveobj.Block) Found {
	tabId, _ := wstore.DBFindTabForBlockId(ctx, block.OID)
	workspaceId := ""
	if tabId != "" {
		workspaceId, _ = wstore.DBFindWorkspaceForTabId(ctx, tabId)
	}
	return Found{
		BlockId: block.OID, TabId: tabId, WorkspaceId: workspaceId,
		Brief:   block.Meta.GetString(BriefMetaKey, ""),
		Started: int64(block.Meta.GetFloat(StartedMetaKey, 0)),
	}
}

// kindOfBlock is the kind of session a terminal of his is: none recorded is the ordinary talk's, as every terminal
// was before the kinds existed. Any other value is a kind of its own, never the ordinary talk's.
func kindOfBlock(meta waveobj.MetaMapType) string {
	return kindOf(meta.GetString(KindMetaKey, ""))
}

// pickSession is the session of a kind among the blocks: marked as his, of that kind and not retired; of two, the one
// started last, then the smaller id, so that every lookup gives the same answer whatever order the store lists them in
// (#3106). Two are left marked only when a restart could not retire the old one.
func pickSession(blocks []*waveobj.Block, kind string) *waveobj.Block {
	kind = kindOf(kind)
	var best *waveobj.Block
	for _, block := range blocks {
		if block == nil || block.Meta[BlockMetaKey] != true || block.Meta.GetBool(RetiredMetaKey, false) || kindOfBlock(block.Meta) != kind {
			continue
		}
		if best == nil {
			best = block
			continue
		}
		at, bestAt := block.Meta.GetFloat(StartedMetaKey, 0), best.Meta.GetFloat(StartedMetaKey, 0)
		if at > bestAt || (at == bestAt && block.OID < best.OID) {
			best = block
		}
	}
	return best
}

// liveRetire marks the terminal whose agent ended as no longer his (#3106): his marker stays, so that it keeps out of the
// lists of agents, and so does everything else in it.
func liveRetire(ctx context.Context, blockId string) error {
	ctx, cancel := context.WithTimeout(ctx, findTimeout)
	defer cancel()
	termupdate.WatchOwnPrompt(blockId, nil)
	return wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Block, blockId), waveobj.MetaMapType{RetiredMetaKey: true}, false)
}

// liveAgentEnded: an agent ran in the block and its run record says it ended.
func liveAgentEnded(blockId string) bool {
	run, ok := attention.AgentRun(blockId)
	return ok && !run.Running
}

var humanDrafts = makeDraftRecorder(writeHumanDraft)

// watchHumanDraft keeps in his terminal's metadata whether a human left text in its prompt, so that a restart, which
// forgets what the input watch saw, never lets a message send it (#2257). Asked at each lookup, the first one at
// wavesrv's start: the watch keeps one listener per terminal, and tells it at once of a human's text it already saw.
func watchHumanDraft(blockId string) {
	termupdate.WatchOwnPrompt(blockId, func(foreign bool) {
		humanDrafts.record(blockId, foreign)
	})
}

func writeHumanDraft(blockId string, foreign bool) {
	ctx, cancel := context.WithTimeout(context.Background(), findTimeout)
	defer cancel()
	var value any
	if foreign {
		value = true
	}
	if err := wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Block, blockId), waveobj.MetaMapType{HumanDraftMetaKey: value}, false); err != nil {
		log.Printf("[brokksession] his prompt's draft could not be recorded: %v\n", err)
	}
}

func liveHumanDraft(ctx context.Context, blockId string) bool {
	ctx, cancel := context.WithTimeout(ctx, findTimeout)
	defer cancel()
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	// A block that cannot be read says nothing either way: the input watch alone decides.
	return err == nil && block != nil && block.Meta.GetBool(HumanDraftMetaKey, false)
}

func liveMarkBrief(ctx context.Context, blockId string, version string) error {
	ctx, cancel := context.WithTimeout(ctx, findTimeout)
	defer cancel()
	return wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Block, blockId), waveobj.MetaMapType{BriefMetaKey: version}, false)
}

func liveBrief() (string, string, error) {
	dir, err := liveFolder()
	if err != nil {
		return "", "", err
	}
	return CurrentBrief(dir)
}

// answerReader follows the transcripts of his sessions, as the companion links each to its terminal: one reader per
// terminal (each kind has its own, and so does a session left whose last answer is still read), kept while its
// transcript stays the same, so each call reads only what was appended.
type answerReader struct {
	lock    sync.Mutex
	readers map[string]*transcriptReader
	// stays: why each terminal left stayed open the last time it was asked about (noteStays).
	stays map[string]string
	// inFlight: whether anything of a terminal is in flight for the service or the talk (Service.inFlight), read again with
	// the slow checks, right before a close.
	inFlight func(blockId string) bool
	// carried: the transcripts the stop of the run before carried for the terminals it left (restart.go), used when the
	// companion links none.
	carried map[string]carriedTranscript
	// taken: the terminals of the run before whose clean mark the start took up; looked: those whose job was looked at
	// (jobstate.go).
	taken  map[string]bool
	looked map[string]bool
	// link, verify and open replace the companion's (nil: the companion's own), for the tests; job and look replace the job
	// controller's, and agentOf the run record's (the agent that runs in a terminal, "" when none is known).
	link    func(blockId string) (string, string, bool)
	verify  func(blockId string, agent string, path string) (string, bool)
	open    func(agent string, path string) (*companion.SessionReader, error)
	job     func(blockId string) string
	look    func(blockId string)
	agentOf func(blockId string) string
}

type transcriptReader struct {
	agent  string
	path   string
	reader *companion.SessionReader
}

// pollLocked brings the reader of the block's transcript up to date; nil: the transcript is not known or not readable.
func (a *answerReader) pollLocked(blockId string) *companion.SessionReader {
	agent, path, ok := a.linkedSession(blockId)
	if !ok || path == "" {
		// A restart forgot which transcript his agent's hook reported, and discovery cannot tell it among the sessions of
		// his shared folder: the one the stop carried across is used, once it is checked again (restart.go, carried).
		agent, path, ok = a.carriedSession(blockId)
		if !ok {
			return nil
		}
	}
	if a.readers == nil {
		a.readers = map[string]*transcriptReader{}
	}
	held := a.readers[blockId]
	if held == nil || held.agent != agent || held.path != path {
		if held != nil {
			held.reader.Close()
			delete(a.readers, blockId)
		}
		reader, err := a.openReader(agent, path)
		if err != nil {
			log.Printf("[brokksession] his transcript cannot be read: %v\n", err)
			return nil
		}
		held = &transcriptReader{agent: agent, path: path, reader: reader}
		a.readers[blockId] = held
	}
	if _, err := held.reader.Poll(); err != nil {
		log.Printf("[brokksession] his transcript cannot be read: %v\n", err)
		return nil
	}
	return held.reader
}

// linkedSession, carriedSession and openReader are the companion's: the transcript its hook reported, the one the stop carried
// across a restart (checked again as the companion would), and the reader of a transcript. A test gives its own.
func (a *answerReader) linkedSession(blockId string) (string, string, bool) {
	if a.link != nil {
		return a.link(blockId)
	}
	return companion.LinkedSession(blockId)
}

func (a *answerReader) carriedSession(blockId string) (string, string, bool) {
	carried, ok := a.carried[blockId]
	if !ok {
		return "", "", false
	}
	verify := companion.CarriedSession
	if a.verify != nil {
		verify = a.verify
	}
	resolved, ok := verify(blockId, carried.agent, carried.path)
	if !ok {
		return "", "", false
	}
	return carried.agent, resolved, true
}

func (a *answerReader) openReader(agent string, path string) (*companion.SessionReader, error) {
	if a.open != nil {
		return a.open(agent, path)
	}
	return companion.OpenSessionReader(agent, path)
}

// forget lets go of the transcript of a terminal that is closed.
func (a *answerReader) forget(blockId string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	delete(a.carried, blockId)
	delete(a.taken, blockId)
	delete(a.looked, blockId)
	delete(a.stays, blockId)
	if held := a.readers[blockId]; held != nil {
		held.reader.Close()
		delete(a.readers, blockId)
	}
}

// atRest: his transcript is known, its last turn ended and no call of his agent waits for its result, so his agent
// sits at its prompt: neither on a question, nor generating between two calls (#2257).
func (a *answerReader) atRest(blockId string) bool {
	rest, found := a.restState(blockId)
	return found && rest
}

// restState reads the transcript of a terminal: whether its last turn ended with no call pending, and whether the
// transcript was found at all (an agent whose transcript is not found says nothing of its rest).
func (a *answerReader) restState(blockId string) (rest bool, found bool) {
	a.lock.Lock()
	defer a.lock.Unlock()
	reader := a.pollLocked(blockId)
	if reader == nil {
		return false, false
	}
	return reader.PendingCalls() == 0 && !reader.TurnOpen(), true
}

func (a *answerReader) read(blockId string, index int) (Answer, bool) {
	a.lock.Lock()
	defer a.lock.Unlock()
	reader := a.pollLocked(blockId)
	if reader == nil {
		return Answer{}, false
	}
	view, found := reader.AnswerAt(index)
	if !found {
		return Answer{}, true
	}
	return Answer{Index: view.Index, Rev: view.Rev, At: view.At, Markdown: view.Markdown, Source: turnSourceOf(reader)}, true
}

// turnSourceOf names the reading of a transcript that its turn indexes count in: the file, and the generation of the reading,
// which changes when the file is replaced or truncated.
func turnSourceOf(reader *companion.SessionReader) string {
	return fmt.Sprintf("%s#%d", reader.Path, reader.Generation())
}

// turnMarkCatchUp bounds the polls that read a long transcript to its end before its count of turns is trusted.
const turnMarkCatchUp = 32

// turnMark is the count of turns of a terminal's transcript, read to its end. It is not told when the transcript is not
// linked or cannot be read to its end, and the message then falls back on the clock (Service.Reply).
func (a *answerReader) turnMark(blockId string) (TurnMark, bool) {
	a.lock.Lock()
	defer a.lock.Unlock()
	reader := a.pollLocked(blockId)
	if reader == nil {
		return TurnMark{}, false
	}
	for range turnMarkCatchUp {
		if reader.CaughtUp() {
			latest, reused := reader.LatestTurnState()
			return TurnMark{Source: turnSourceOf(reader), Index: latest, Reused: reused}, true
		}
		if _, err := reader.Poll(); err != nil {
			return TurnMark{}, false
		}
	}
	return TurnMark{}, false
}

// liveEnd closes the terminal of a session left, when two things are proved: nothing a human wrote is in it (the input
// watch saw every input of the terminal since it was opened, and all of it was MoltenTerm's own), and its agent has ended
// or is at rest (its state is neither working nor waiting, background work included, and its transcript shows its last
// turn ended with no call pending). Any doubt leaves the terminal as it is, retired (#3108, AC-9). Both are read at each
// call, right before the close. A terminal where a human may have written is never closed, and is not asked about again
// (that proof only ever fails for good): where the input watch saw a human type it is the developer's now (EndTyped, which
// the service gives back to him), where it could only not tell (a restart forgot what it saw) it stays as it is, retired
// (EndNever). One whose agent is not at rest yet is asked about again (EndLater).
func (a *answerReader) liveEnd(ctx context.Context, found Found) string {
	outcome, reason := endVerdict(endProbe{
		NoHumanInput: func() bool { return termupdate.NoHumanInput(found.BlockId, found.Started) },
		HumanTyped:   func() bool { return termupdate.HumanTyped(found.BlockId) },
		Busy:         func() string { return a.busyReason(found.BlockId) },
	})
	if reason != "" {
		a.noteStays(found.BlockId, reason)
	}
	if outcome != EndClosed {
		return outcome
	}
	ctx, cancel := context.WithTimeout(ctx, findTimeout)
	defer cancel()
	if err := wcore.CloseAgentTerminal(ctx, found.BlockId); err != nil {
		log.Printf("[brokksession] a terminal left could not be closed: %v\n", err)
		return EndLater
	}
	a.forget(found.BlockId)
	return EndClosed
}

// liveRelease is Env.Release: the terminal where a human typed becomes an ordinary terminal of the developer's. It takes
// no focus and changes no view, and what it keeps of his session (the draft the human typed, the brief) goes with it. It
// keeps one key, ReleasedSessionMetaKey, set in the write that drops his marker: the requests of its agent stay the
// developer's to answer in the terminal, never a coffee's (a terminal cannot write that key, the meta guard refuses it).
func (a *answerReader) liveRelease(ctx context.Context, found Found) error {
	ctx, cancel := context.WithTimeout(ctx, findTimeout)
	defer cancel()
	if err := releaseTerminal(ctx, found.BlockId); err != nil {
		log.Printf("[brokksession] a terminal where a human typed could not be given back: %v\n", err)
		return err
	}
	a.forget(found.BlockId)
	return nil
}

func releaseTerminal(ctx context.Context, blockId string) error {
	blockKeys := []string{BlockMetaKey, KindMetaKey, StartedMetaKey, RetiredMetaKey, BriefMetaKey, HumanDraftMetaKey, CleanMetaKey}
	return wcore.ReleaseAgentTerminal(ctx, blockId, blockKeys, waveobj.MetaMapType{molten.ReleasedSessionMetaKey: true}, []string{BlockMetaKey})
}

// busyReason says why a terminal of a session left is not to be closed nor given back now ("" when it may): a message is on
// its way into it or followed, a request of its agent waits for the developer, or its agent is not at rest.
func (a *answerReader) busyReason(blockId string) string {
	if a.inFlight != nil && a.inFlight(blockId) {
		return "a message of it is on its way, or its answer is followed or not saved yet"
	}
	if permits := ownPermits.Load(); permits != nil && permits.Pending(blockId) != nil {
		return "a request of its agent waits for the developer"
	}
	return a.agentBusy(blockId)
}

// agentBusy says why the agent of a terminal is not known to be at rest ("" when it is): no agent runs in the terminal any
// more, or the one that does is at rest.
func (a *answerReader) agentBusy(blockId string) string {
	if a.terminalGone(blockId) {
		return ""
	}
	if run, ok := attention.AgentRun(blockId); ok && !run.Running {
		return ""
	}
	for _, info := range attention.AgentStatesSnapshot() {
		if info.BlockId != blockId {
			continue
		}
		if info.State == molten.AgentStateWorking || info.State == molten.AgentStateWaiting {
			return "its agent's state is " + info.State
		}
	}
	rest, found := a.restState(blockId)
	if !found {
		if a.noReader(blockId) {
			return BusyNoReader
		}
		return BusyNoTranscript
	}
	if !rest {
		return "its transcript does not show its last turn ended"
	}
	return ""
}

// noReader: the agent that runs in the terminal is known and has no transcript reader at all, so its transcript is never
// found. An agent that is not known says nothing of it.
func (a *answerReader) noReader(blockId string) bool {
	agent := ""
	if a.agentOf != nil {
		agent = a.agentOf(blockId)
	} else if run, ok := attention.AgentRun(blockId); ok {
		agent = run.Agent
	}
	return agent != "" && companion.AdapterFor(agent) == nil
}

// noteStays logs why a terminal left stays open, each time the reason is not the one logged last for it: the tries that
// follow a change of its agent would repeat the same line.
func (a *answerReader) noteStays(blockId string, reason string) {
	a.lock.Lock()
	if a.stays == nil {
		a.stays = map[string]string{}
	}
	same := a.stays[blockId] == reason
	a.stays[blockId] = reason
	a.lock.Unlock()
	if !same {
		log.Printf("[brokksession] a terminal left stays open for now: %s\n", reason)
	}
}

// liveResumesEnded takes away the resume briefs of a session that has ended: nothing reads them any more.
func liveResumesEnded(blockId string, files []string) {
	if err := brainstorm.RemoveResumeFiles(filepath.Join(wavebase.GetWaveDataDir(), FolderName), files); err != nil {
		log.Printf("[brokksession] the resume brief of a session that ended could not be removed: %v\n", err)
	}
}

// endRetryEvery is how often a terminal left whose close was put off is asked about again when nothing about its agent
// changed: its transcript signals nothing, and the state of its agent may have settled before the transcript did.
const endRetryEvery = 5 * time.Second

// liveEndWatch is Env.EndWatch: the agent's state changes wake the retry, and so does the passing of endRetryEvery.
func liveEndWatch(blockId string) (func(ctx context.Context) bool, func()) {
	changed, stop := attention.WatchAgentState(blockId)
	wait := func(ctx context.Context) bool {
		timer := time.NewTimer(endRetryEvery)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return false
		case <-changed:
		case <-timer.C:
		}
		return ctx.Err() == nil
	}
	return wait, stop
}

func liveFolder() (string, error) {
	dir := filepath.Join(wavebase.GetWaveDataDir(), FolderName)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if err := WriteBrief(dir); err != nil {
		log.Printf("[brokksession] his brief could not be written: %v\n", err)
	}
	return dir, nil
}

func livePickAgent(dir string) (string, string, bool) {
	choice := agentchoice.Resolve(dir, "")
	if choice.Agent == "" || agentchoice.QuickPrintArgv(choice.Agent, dir) == nil {
		return "", choice.ChosenName, choice.Missing
	}
	return choice.Agent, molten.AgentDisplayName(choice.Agent), false
}

func liveChosenAgent(dir string) (string, bool) {
	choice := agentchoice.Resolve(dir, "")
	if !choice.Explicit() || choice.Missing || choice.Agent == "" || agentchoice.QuickPrintArgv(choice.Agent, dir) == nil {
		return "", false
	}
	return choice.Agent, true
}

// liveRunPrint runs the agent's quick, read-only form with the login shell's PATH, since a window opened from the
// desktop has a bare one. Nothing is printed on a terminal; stderr is kept for the error.
func liveRunPrint(ctx context.Context, dir string, agent string, prompt string) ([]byte, error) {
	argv := agentchoice.QuickPrintArgv(agent, dir)
	if argv == nil {
		return nil, fmt.Errorf("%s has no non-interactive form", agent)
	}
	path := molten.LoginPath()
	program := molten.LookPathIn(argv[0], path)
	if program == "" {
		return nil, fmt.Errorf("%s is not on the login PATH", argv[0])
	}
	cmd := spawns.Command(ctx, program, argv[1:]...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "PATH="+path)
	cmd.Stdin = strings.NewReader(prompt)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return nil, fmt.Errorf("%s: %s", argv[0], msg)
	}
	return stdout.Bytes(), nil
}

// liveType types into his own session through termupdate's path for it (#2257): the developer's text whole (#2236),
// submitted, and never stacked over what an earlier try left; a human's text in his prompt is never touched.
func (a *answerReader) liveType(ctx context.Context, blockId string, line string, opts TypeOptions) TypeOutcome {
	facts := termupdate.OwnPromptFacts{
		HumanTyped:     liveHumanDraft(ctx, blockId),
		AtRest:         func() bool { return a.atRest(blockId) },
		Fresh:          opts.Fresh,
		ClearConfirmed: opts.ClearPrompt,
	}
	out := termupdate.TypeOwnMessage(ctx, blockId, line, facts)
	if out.Result == termupdate.InputSent {
		return TypeOutcome{Sent: true, Unsubmitted: !out.Submitted, Message: out.Message}
	}
	switch out.Reason {
	case termupdate.InputReasonNotForeground:
		// With no agent named, no coding agent runs in the terminal and out.Program holds its shell (#3106); with one, a
		// program the agent runs holds it, or the agent left the foreground while the line was typed.
		return TypeOutcome{Retry: true, OtherProgram: out.Agent == "" && out.Program != "", Message: out.Message}
	case termupdate.InputReasonWorking, termupdate.InputReasonWaiting, termupdate.InputReasonBusy:
		return TypeOutcome{Retry: true, Message: out.Message}
	case termupdate.InputReasonUnsettled:
		return TypeOutcome{Retry: true, Unsettled: true, Message: out.Message}
	case termupdate.InputReasonHumanDraft:
		return TypeOutcome{HumanDraft: true, Message: out.Message}
	case termupdate.InputReasonUnknownPrompt:
		return TypeOutcome{UnknownPrompt: true, Message: out.Message}
	case termupdate.InputReasonShellMode:
		return TypeOutcome{ShellMode: true, Message: out.Message}
	case termupdate.InputReasonClearUnsafe:
		return TypeOutcome{ClearUnsafe: true, Message: out.Message}
	case termupdate.InputReasonTerminalGone:
		return TypeOutcome{Gone: true, Message: out.Message}
	case termupdate.InputReasonNoAgent:
		return TypeOutcome{NoAgent: true, Message: out.Message}
	}
	return TypeOutcome{Message: out.Message}
}

func liveSleep(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// sessionCommandLine starts his agent in a mode that asks before acting, whatever the developer's own default is (a
// bypass default would give him full reach, #2220). Codex keeps its sandbox to his folder and asks to step out of it.
// The other agents of the catalog have no flag MoltenTerm knows to be the asking one: they start in their own default.
func sessionCommandLine(agent string) string {
	switch agent {
	case molten.AgentIdClaude:
		return reviewsession.CommandLine(agent, []string{"--permission-mode", "default"})
	case molten.AgentIdCodex:
		return reviewsession.CommandLine(agent, []string{"--sandbox", "workspace-write", "--ask-for-approval", "on-request"})
	}
	return reviewsession.CommandLine(agent, nil)
}

// Live is wavesrv's service: the agent choice, the hidden tabs of the agents MoltenTerm starts and the guarded path that
// types a prompt into an agent.
func Live() *Service {
	return liveWith(earlierRun{})
}

// readerOf is the answer reader of a wavesrv that took up the run before: the transcripts its stop carried for the terminals
// it left, and which of them it took up (restart.go).
func readerOf(earlier earlierRun) *answerReader {
	return &answerReader{carried: earlier.transcripts, taken: maps.Clone(earlier.clean)}
}

// liveWith is Live with what the stop of the run before left (restart.go).
func liveWith(earlier earlierRun) *Service {
	reader := readerOf(earlier)
	svc := MakeService(Env{
		Find:        liveFind,
		FindBlock:   liveFindBlock,
		Folder:      liveFolder,
		PickAgent:   livePickAgent,
		CommandLine: sessionCommandLine,
		AgentTab: func(ctx context.Context, workspaceId string, name string, meta waveobj.MetaMapType) (string, error) {
			return wcore.CreateAgentTab(ctx, workspaceId, name, meta, true)
		},
		CloseTab: wcore.CloseAgentTab,
		OpenTerminal: func(ctx context.Context, tabId string, meta waveobj.MetaMapType, line string) (string, error) {
			return reviewsession.OpenTerminal(ctx, tabId, "", meta, line)
		},
		Type:       reader.liveType,
		Brief:      liveBrief,
		MarkBrief:  liveMarkBrief,
		Retire:     liveRetire,
		End:        reader.liveEnd,
		Release:    reader.liveRelease,
		Ended:      liveResumesEnded,
		EndWatch:   liveEndWatch,
		AgentEnded: liveAgentEnded,

		SignedOut:       liveSignedOut,
		ForgetSignedOut: attention.ForgetSignedOut,
		SignInCheck:     liveSignInCheck,
		SignInTarget:    liveSignInTarget,

		Ready:      termupdate.AgentTakesLine,
		Sleep:      liveSleep,
		ReadAnswer: reader.read,
		TurnMark:   reader.turnMark,

		ChosenAgent: liveChosenAgent,
		RunPrint:    liveRunPrint,
		LoadBudget:  liveLoadBudget,
		SaveBudget:  liveSaveBudget,
	})
	reader.inFlight = svc.inFlight
	return svc
}

var startOnce sync.Once

// ownTalk is his conversation, for the permission broker to tell the sessions left that are still followed.
var ownTalk atomic.Pointer[Talk]

// ownPermits is the broker of his agent's requests, for the close of a terminal to wait for one that is pending.
var ownPermits atomic.Pointer[PermitBroker]

// Start registers the route the windows talk to Brokk's session on; wavesrv calls it once, from Mission Control's start.
func Start() {
	startOnce.Do(func() {
		titles := brainstorm.LiveTitles
		savedTitles.Store(&titles)
		// The proof that nothing a human wrote is in a terminal of the run before is carried over before wavesrv takes any
		// input, and its terminals are looked at once the input watch runs (restart.go).
		earlier := readEarlierRun()
		svc := liveWith(earlier)
		// No session of the run before is used again, so none of their resume briefs is read: they all go, the file every
		// resume used to share included (#3108).
		if err := brainstorm.SweepResumes(filepath.Join(wavebase.GetWaveDataDir(), FolderName)); err != nil {
			log.Printf("[brokksession] the resume briefs of an earlier run could not be removed: %v\n", err)
		}
		permits := livePermits()
		ownPermits.Store(permits)
		svc.UsePermits(permits)
		env := svc.TalkEnvOf()
		env.Facts = liveTalkFacts
		env.Publish = liveTalkPublish
		env.Instance = newPermitId()
		talk := MakeTalk(env)
		ownTalk.Store(talk)
		svc.UseTalk(talk)
		permits.OnChange(talk.AsksChanged)
		keepawake.UseOwnSessionAsker(permits.Ask)
		if _, err := localroute.Register(wshutil.DefaultRouter, svc.route()); err != nil {
			log.Printf("[brokksession] route not started: %v\n", err)
		}
		// His terminal is looked for at once, so that the watch of his prompt starts with wavesrv, not with the first
		// window that asks (#2257).
		go findAtStart()
		go svc.sweep(earlier, termupdate.Running, jobcontroller.Started)
	})
}

// liveTalkFacts reads his agent's state as the windows read it (brokk-watch.ts): working, background work included;
// waiting for the developer; his prompt taken by his own turn or a wait, not by work handed to the background.
func liveTalkFacts(blockId string) TalkFacts {
	ended := liveAgentEnded(blockId)
	_, name, signedOut := liveSignedOut(blockId)
	for _, info := range attention.AgentStatesSnapshot() {
		if info.BlockId != blockId {
			continue
		}
		working := info.State == molten.AgentStateWorking
		waiting := info.State == molten.AgentStateWaiting
		return TalkFacts{Working: working, Waiting: waiting, PromptBusy: !info.Background && (working || waiting), Ended: ended, SignedOut: signedOut, AgentName: name}
	}
	return TalkFacts{Ended: ended, SignedOut: signedOut, AgentName: name}
}

// liveTalkPublish tells the windows the talk changed: the revision only, never its text, so that no subscriber outside
// the windows reads his conversation (the route lets in the windows and Electron main only).
func liveTalkPublish(rev int64) {
	wps.Broker.Publish(wps.WaveEvent{Event: TalkEvent, Data: talkSignal{Rev: rev}})
}

type talkSignal struct {
	Rev int64 `json:"rev"`
}

func findAtStart() {
	defer func() {
		panichandler.PanicHandler("molten:brokksession:findatstart", recover())
	}()
	for _, kind := range Kinds {
		if _, _, err := liveFind(context.Background(), kind); err != nil {
			log.Printf("[brokksession] his %s session could not be looked for at start: %v\n", kind, err)
		}
	}
}

// route lets in the windows and Electron main only (#2220): a program or an agent in a terminal would otherwise start
// his session and type into it, read his conversation, or spend the developer's subscription on phrasings.
func (s *Service) route() localroute.Route {
	return localroute.Route{
		Id:     RouteId,
		Policy: localroute.Policy{Default: localroute.AllowUi},
		Handler: func(ctx context.Context, command string, _ localroute.Caller, data any) (any, error) {
			return s.handle(ctx, command, data)
		},
	}
}

// logUntaken leaves a line for a message his agent did not take: the window words the reason, and without this line a
// failure leaves no trace in the log (#2236). Never the text of the message.
func logUntaken(rtn Result) {
	if rtn.Status == StatusSent {
		return
	}
	log.Printf("[brokksession] a message was not taken as sent: %s %s: %s\n", rtn.Status, rtn.Reason, rtn.Message)
}

func (s *Service) handle(ctx context.Context, command string, data any) (any, error) {
	var req Request
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return nil, err
	}
	switch command {
	case SessionCommand, SayCommand, SignInCommand:
		if !validKind(kindOf(req.Kind)) {
			return nil, fmt.Errorf("there is no session of the kind %q", req.Kind)
		}
	}
	switch command {
	case SessionCommand:
		return s.Session(ctx, req.Kind), nil
	case SayCommand:
		ctx, cancel := context.WithTimeout(ctx, sayTimeout)
		defer cancel()
		rtn := s.Say(ctx, req)
		logUntaken(rtn)
		return rtn, nil
	case ReplyCommand:
		var reply ReplyRequest
		if err := utilfn.ReUnmarshal(&reply, data); err != nil {
			return nil, err
		}
		if !validKind(kindOf(reply.Kind)) {
			return nil, fmt.Errorf("there is no session of the kind %q", reply.Kind)
		}
		ctx, cancel := context.WithTimeout(ctx, findTimeout)
		defer cancel()
		rtn := s.Reply(ctx, reply)
		// The window counts a reading that failed as one, as it does a call that failed; "none" would end the exchange.
		if rtn.Status == StatusFailed {
			return nil, fmt.Errorf("his session could not be looked for")
		}
		return rtn, nil
	case SignInCommand:
		ctx, cancel := context.WithTimeout(ctx, findTimeout)
		defer cancel()
		return s.SignInOf(ctx, req.Kind, req.WorkspaceId), nil
	case SignedInCommand:
		ctx, cancel := context.WithTimeout(ctx, findTimeout)
		defer cancel()
		s.SignedIn(ctx)
		return struct{}{}, nil
	case PhraseCommand:
		var phrase PhraseRequest
		if err := utilfn.ReUnmarshal(&phrase, data); err != nil {
			return nil, err
		}
		return s.Phrase(ctx, phrase), nil
	case PermitCommand:
		var permit PermitRequest
		if err := utilfn.ReUnmarshal(&permit, data); err != nil {
			return nil, err
		}
		if s.talk != nil {
			return s.talk.Permit(permit), nil
		}
		if s.permits == nil {
			return PermitResult{Status: PermitGone}, nil
		}
		return s.permits.Answer(permit), nil
	case TalkCommand:
		if s.talk == nil {
			return nil, fmt.Errorf("his conversation is not kept")
		}
		return s.talk.View(), nil
	case TalkSayCommand:
		var say TalkSayRequest
		if err := utilfn.ReUnmarshal(&say, data); err != nil {
			return nil, err
		}
		if s.talk == nil {
			return nil, fmt.Errorf("his conversation is not kept")
		}
		return s.talk.Say(say), nil
	case TalkOpCommand:
		var op TalkOpRequest
		if err := utilfn.ReUnmarshal(&op, data); err != nil {
			return nil, err
		}
		if s.talk == nil {
			return nil, fmt.Errorf("his conversation is not kept")
		}
		return s.talk.Op(op)
	}
	return nil, fmt.Errorf("unknown Brokk session command %q", command)
}

// orphanVerdict: whether a terminal with this meta is a session left that nobody follows any more (his marker, retired, its
// last answer not followed), and whether nobody typed in it (the proof of Env.End, untouched). Anything else is none.
func orphanVerdict(meta waveobj.MetaMapType, followed bool, untouched func(started int64) bool) (orphan bool, noHumanInput bool) {
	if !molten.IsOwnSession(meta) || !meta.GetBool(RetiredMetaKey, false) || followed {
		return false, false
	}
	return true, untouched(int64(meta.GetFloat(StartedMetaKey, 0)))
}

// livePermits is the broker of his agent's permission requests (#2257), with wavesrv's facts.
func livePermits() *PermitBroker {
	return MakePermitBroker(PermitEnv{
		// Every terminal with his marker is his, retired or not: its requests never take the ordinary path, which a coffee
		// approves on (#3108).
		IsOwn: func(ctx context.Context, blockId string) bool {
			ctx, cancel := context.WithTimeout(ctx, findTimeout)
			defer cancel()
			block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
			return err == nil && block != nil && molten.IsOwnSession(block.Meta)
		},
		Orphan: func(ctx context.Context, blockId string) (bool, bool) {
			ctx, cancel := context.WithTimeout(ctx, findTimeout)
			defer cancel()
			block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
			if err != nil || block == nil {
				return false, false
			}
			talk := ownTalk.Load()
			followed := talk != nil && talk.FollowsBlock(blockId)
			return orphanVerdict(block.Meta, followed, func(started int64) bool { return termupdate.NoHumanInput(blockId, started) })
		},
		AutoApprove: func() bool {
			if !wconfig.GetWatcher().GetFullConfig().Settings.BossAutoApprove {
				return false
			}
			ctx, cancel := context.WithTimeout(context.Background(), findTimeout)
			defer cancel()
			client, err := wstore.DBGetSingleton[*waveobj.Client](ctx)
			// Without the developer's confirmation, as when an agent wrote settings.json by hand, it is off.
			return err == nil && client != nil && AutoApproveOn(true, client.Meta)
		},
		Guard: func(ask PermissionAsk) string {
			return GuardReason(ask, PermitGuardEnv{OwnFolder: filepath.Join(wavebase.GetWaveDataDir(), FolderName)})
		},
		Approvals: MakeApprovalLog(filepath.Join(wavebase.GetWaveDataDir(), FolderName)),
		Moved: func(blockId string, at int64) bool {
			run, ok := attention.AgentRun(blockId)
			return ok && run.State != molten.AgentStateWaiting && run.StateSince > at+permitMovedSlackMs
		},
	})
}
