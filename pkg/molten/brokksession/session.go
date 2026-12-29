// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package brokksession is Brokk's own terminal session (FR-BOSS-009, AC15, #2003): the agent the field at the foot of his
// panel talks to. It is the coding agent the developer chose for MoltenTerm, in a terminal of a hidden tab (#758) named
// after him, working in his own folder in MoltenTerm's data folder, never a project's. The first message starts it; the
// next ones go to the same terminal, which a restart finds again by the marker in its metadata. The ring around his
// avatar turns while that terminal's agent works. The workshop of FR-BOSS-004 (setup view, brief, journal, sandbox) is
// a later story: this session is a plain agent terminal.
package brokksession

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

const (
	// BlockMetaKey marks the terminal of Brokk's session; must match frontend/moltenterm-shell/boss/brokk-session.ts.
	BlockMetaKey = molten.OwnSessionMetaKey
	// BriefMetaKey: the version of the brief his running agent has read (#2257). A session whose version differs, or a
	// session started before the key existed, gets the current brief with the next message: an agent reads its
	// instructions file once, when it starts.
	BriefMetaKey = "molten:brokkbrief"
	// HumanDraftMetaKey: a human typed in his terminal's prompt and did not send it (#2257). Kept in the block, so that
	// a restart, which forgets what the input watch saw, never lets a message clear or send it.
	HumanDraftMetaKey = "molten:brokkhumandraft"
	// StartedMetaKey: when MoltenTerm started the agent of this terminal (Unix milliseconds, #3106). Of two terminals
	// marked as his, the lookup takes the one started last, so that it never moves from one to the other.
	StartedMetaKey = "molten:brokkstarted"
	// RetiredMetaKey: a terminal that was his session until his agent ended there (#3106). It keeps BlockMetaKey, so
	// that it stays out of every list of agents as before, and the lookup never takes it again.
	RetiredMetaKey = "molten:brokkretired"
	// KindMetaKey: which kind of session the terminal is (#3108); a terminal without it is the ordinary talk's, as every
	// terminal was before it existed.
	KindMetaKey = "molten:brokkkind"
	// CleanMetaKey: wavesrv wrote it when it stopped in order, on each terminal of his that no human had typed in: nothing
	// could reach a terminal after that, so the next start takes the proof up again from it (#3108). Absent after a crash.
	// Its value is the stop time and, when his transcript was known then, the agent, the file and how it stood (cleanMark):
	// the next start trusts the mark for a terminal only when nothing changed in that file since.
	CleanMetaKey = "molten:brokkclean"
	// FolderName is his own folder, under MoltenTerm's data folder.
	FolderName = "brokk"
	// DefaultTabName names the hidden tab when the window sent none.
	DefaultTabName = "Brokk"

	// Status…: what a call answered; must match frontend/moltenterm-shell/boss/brokk-session.ts.
	// StatusNone: no session exists; StatusReady: one does; StatusSent: the text reached the agent; StatusBusy: the
	// agent could not take it now (the field keeps the text); StatusNoAgent and StatusMissing: no agent to start, or
	// the chosen one is not installed; StatusFailed: the session could not be made or reached.
	StatusNone    = "none"
	StatusReady   = "ready"
	StatusSent    = "sent"
	StatusBusy    = "busy"
	StatusNoAgent = "noagent"
	StatusMissing = "agentmissing"
	StatusFailed  = "failed"

	// Reason…: why a call failed or was busy, for the window to say in the interface language.
	ReasonNoText     = "notext"
	ReasonNoSpace    = "nospace"
	ReasonTerminal   = "terminal"
	ReasonGone       = "gone"
	ReasonNotReady   = "notready"
	ReasonInProgress = "inprogress"
	ReasonRefused    = "refused"
	ReasonNoAgent    = "noagent"
	// ReasonNotSubmitted: the message was typed in his agent's prompt without Enter (#2028).
	ReasonNotSubmitted = "notsubmitted"
	// ReasonLookup: looking for his session failed (#2220), which is not "no session" (#2236).
	ReasonLookup = "lookup"
	// ReasonHumanDraft: a human's unsent text waits in his prompt; nothing was typed (#2257).
	ReasonHumanDraft = "humandraft"
	// ReasonUnknownPrompt: his prompt may hold text from before a restart; nothing was typed, the developer may empty
	// it (Request.ClearPrompt).
	ReasonUnknownPrompt = "unknownprompt"
	// ReasonShellMode: his prompt may be in its shell mode (!), where the message would run as a command; nothing was
	// typed, and emptying the prompt (Request.ClearPrompt) leaves the mode (#3094).
	ReasonShellMode = "shellmode"
	// ReasonClearUnsafe: his prompt may be empty, and the key that would empty it closes his agent then (Codex): nothing
	// was typed, and Request.ClearPrompt changes nothing (#3152).
	ReasonClearUnsafe = "clearunsafe"
	// ReasonUnsettled: his agent did not come to rest at its prompt (its turn or a call never ended) (#2257).
	ReasonUnsettled = "unsettled"
	// ReasonAgentEnded: the agent MoltenTerm just started for the message did not stay (it ended at once, or never
	// showed in its terminal); the message was not typed, and the next one starts it again (#3106).
	ReasonAgentEnded = "agentended"
	// ReasonLeft: the message was written for a session that was left since (#3108); it goes to no other, and its text
	// stays in its field.
	ReasonLeft = "left"
	// ReasonTerminalWaits: the agent MoltenTerm started for the message never showed in its terminal, where nothing ran
	// that could be an agent (a start-up line of the developer's shell may be asking something, #3108). Nothing was typed
	// in the terminal, and the window offers it first. FR-BOSS-018's "the agent is signed out" is its own reason beside
	// this one, set where the session fails to start.
	ReasonTerminalWaits = "terminalwaits"
	// ReasonSignedOut: his agent must be signed in again, and its own evidence says so (its error record, or its documented
	// status command, FR-BOSS-018); nothing was typed, and no session was started over it. Never a guess from silence.
	ReasonSignedOut = "signedout"
	// ReasonCut: his agent stopped before it answered a message, or before it finished (#3108). A state of the follow, not
	// of a call; the message is never sent again by itself.
	ReasonCut = "cut"

	// Reply…: what Reply answered; must match frontend/moltenterm-shell/boss/brokk-talk-model.ts. ReplyAnswer: his answer
	// to the message; ReplyWaiting: none newer than the message yet; ReplyUnread: his transcript is not known, so the
	// answer is only in his terminal (StatusNone: no session).
	ReplyAnswer  = "answer"
	ReplyWaiting = "waiting"
	ReplyUnread  = "unread"

	// A message is one prompt the agent reads (its line breaks kept, #2237), of at most this many characters: the window's field
	// (brokk-talk-model.ts MaxMessageLength) and the typing path (termupdate.MaxTypedMessage) take as many.
	MaxTextLength = 4000

	// An agent just started shows its prompt after a while; the text waits for it this long, checking this often.
	startWait = 90 * time.Second
	startPoll = time.Second

	// What Env.End found about the terminal of a session left (#3108). EndClosed: it closed it. EndLater: nothing of a
	// human is in it, but its agent is not at rest yet (or the close failed): worth asking again. EndNever: the proof that
	// nothing of a human is in it cannot be made (a restart forgot what the input watch saw, or this terminal is not one of
	// a session left), which no later try changes. EndTyped: that proof failed because a human typed there, as the input
	// watch saw it: the terminal is the developer's now (Env.Release). EndGone: no such terminal. EndUnproved: nothing of a
	// human is in it, but whether its agent is at rest cannot be told, as its transcript was not found: asked about again
	// like EndLater, and given back to the developer once EndUnprovedFor has passed with the transcript still not found.
	EndClosed   = "closed"
	EndLater    = "later"
	EndNever    = "never"
	EndTyped    = "typed"
	EndGone     = "gone"
	EndUnproved = "unproved"

	// A terminal left whose agent is not at rest is asked about again until this long has passed, each time something about
	// its agent changes (Env.EndWatch): a terminal that stays after that is only retired, never a loss.
	EndRetryFor = 20 * time.Minute
	// A terminal whose transcript is not found is given back to the developer after this long: no later try finds what an
	// agent at rest never writes again, and a terminal retired for ever is out of his sight.
	EndUnprovedFor = 2 * time.Minute
)

// Kinds of sessions (#3108): his ordinary talk, and an action, a brainstorm being the first. Each has its own agent,
// history and terminal, and at most one of each is his at a time. The kind is data: another action is another value
// here, and the terminals are told apart by KindMetaKey alone. The values are the talk's conversations
// (ConversationMain, ConversationBrainstorm), which have a session each.
const (
	KindMain       = ConversationMain
	KindBrainstorm = ConversationBrainstorm
)

// Kinds lists the kinds a session can be of.
var Kinds = []string{KindMain, KindBrainstorm}

// kindOf is the kind a call names; none names the ordinary talk's.
func kindOf(kind string) string {
	if kind == "" {
		return KindMain
	}
	return kind
}

// validKind: a kind of session MoltenTerm has.
func validKind(kind string) bool {
	return kind == "" || slices.Contains(Kinds, kind)
}

// Request is a window's call: WorkspaceId is where the hidden tab goes when the session has to be started, Name the tab's
// name (his name), Text the message, Kind the session it is for (the ordinary talk's when empty).
type Request struct {
	WorkspaceId string `json:"workspaceid,omitempty"`
	Name        string `json:"name,omitempty"`
	Text        string `json:"text,omitempty"`
	Kind        string `json:"kind,omitempty"`
	// Epoch: the epoch of the kind's session the message was written for (0: none is claimed, see Service.Leave). A
	// message never goes to another session, nor starts one, once that one was left: it fails with ReasonLeft and stays
	// in its field.
	Epoch int64 `json:"epoch,omitempty"`
	// ClearPrompt: the developer chose, in his layer, to empty his prompt before the message (#2257).
	ClearPrompt bool `json:"clearprompt,omitempty"`
	// Resume: the file of his folder the message tells his agent to read (a resumed brainstorm's brief, #3108). It is
	// his session's until that session has ended: Env.Ended then says so, and the file goes.
	Resume string `json:"resume,omitempty"`
}

type Result struct {
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
	// Kind and Epoch: the session the call was for, and its epoch when the call ended (Service.Leave counts them).
	Kind        string `json:"kind,omitempty"`
	Epoch       int64  `json:"epoch,omitempty"`
	BlockId     string `json:"blockid,omitempty"`
	TabId       string `json:"tabid,omitempty"`
	WorkspaceId string `json:"workspaceid,omitempty"`
	Agent       string `json:"agent,omitempty"`
	AgentName   string `json:"agentname,omitempty"`
	// Started: this call started the session. Restarted: it started it again, in a new terminal, because his agent had
	// ended in the one before; the new session does not hold the earlier conversation (#3106).
	Started   bool `json:"started,omitempty"`
	Restarted bool `json:"restarted,omitempty"`
	// Message stays English: the detail of a refusal or an error, for the log and the tooltip.
	Message string `json:"message,omitempty"`
	// AfterTurn and TurnSource: where his transcript's count of turns stood when the message was typed (TurnMark); no
	// source: it could not be told. The message's answer is a turn after that one.
	AfterTurn  int    `json:"afterturn,omitempty"`
	TurnSource string `json:"turnsource,omitempty"`
	// AfterReused: the turn AfterTurn names holds nothing yet, so the message may be written into it (TurnMark.Reused).
	AfterReused bool `json:"afterreused,omitempty"`
}

// TurnMark is where the count of turns of a terminal's transcript stands: Index is the newest turn, with an answer or
// without, and Source names the reading of the transcript the count belongs to (its file, and the generation of it). Two
// marks of different sources are not comparable: a new session file restarts the count. Reused: that newest turn holds
// nothing yet (it ended on tool calls only, or was interrupted), so the next prompt is written into it instead of opening
// the turn after it (the companion's Session.StartTurn), and its answer counts under Index itself.
type TurnMark struct {
	Source string
	Index  int
	Reused bool
}

// Found is a session that exists. Brief: the version of the brief its agent read ("" before #2257). Started: when
// MoltenTerm opened its terminal (Unix milliseconds, 0 before #3106).
type Found struct {
	BlockId     string
	TabId       string
	WorkspaceId string
	Brief       string
	Started     int64
}

// ReplyRequest asks for his answer to a message sent at After (Unix milliseconds). With an Index it asks for the answer
// of that turn instead, whatever came after it (#2033): the window reads a first answer to its end once a second message
// has started a newer turn. Kind is the session it is asked of; Block, the terminal of a session that was left since the
// message went, whose answer is read to its end all the same (#3108).
type ReplyRequest struct {
	After int64  `json:"after,omitempty"`
	Index int    `json:"index,omitempty"`
	Kind  string `json:"kind,omitempty"`
	Block string `json:"block,omitempty"`
	// AfterTurn and TurnSource, when the transcript's count was read before the message was typed: the answer is a turn after
	// AfterTurn of that source, whatever the clocks say. Of another source, or with none, After decides.
	AfterTurn  int    `json:"afterturn,omitempty"`
	TurnSource string `json:"turnsource,omitempty"`
	// AfterReused: the turn AfterTurn names holds nothing yet, so the answer may be written into it, and is then that
	// turn's, written after the message went (TurnMark.Reused).
	AfterReused bool `json:"afterreused,omitempty"`
}

// Reply is his latest answer, and where his terminal is: the way out when the answer cannot be read.
type Reply struct {
	Status string `json:"status"`
	// Epoch: the epoch of the kind's session when the answer was read.
	Epoch       int64  `json:"epoch,omitempty"`
	BlockId     string `json:"blockid,omitempty"`
	TabId       string `json:"tabid,omitempty"`
	WorkspaceId string `json:"workspaceid,omitempty"`
	Index       int    `json:"index,omitempty"`
	Rev         int64  `json:"rev,omitempty"`
	At          int64  `json:"at,omitempty"`
	Markdown    string `json:"markdown,omitempty"`
	// Permission: what his agent asks the developer now, answered in his layer (#2257); Approved: what
	// boss:autoapprove let through since the message.
	Permission *PermissionAsk `json:"permission,omitempty"`
	Approved   []AutoApproval `json:"approved,omitempty"`
}

// Answer is the last answer his transcript holds; Markdown is empty before the first one.
type Answer struct {
	Index    int
	Rev      int64
	At       int64
	Markdown string
	// Source: the reading of the transcript the Index counts in (TurnMark.Source); "" when it is not told.
	Source string
}

// TypeOutcome is what typing the message into the session did; Retry: the agent cannot take it now; Gone: its terminal
// is closed or its shell ended.
type TypeOutcome struct {
	Sent bool
	// Unsubmitted: typed in the prompt without Enter, since a draft may be there.
	Unsubmitted bool
	Retry       bool
	Gone        bool
	// NoAgent: no coding agent runs in the terminal: the one just started is not up yet, or the one that ran has ended.
	NoAgent bool
	// OtherProgram: with Retry, no coding agent runs in the terminal and another program holds its shell (#3106).
	OtherProgram bool
	// HumanDraft: a human's unsent text is in the prompt: nothing was typed.
	HumanDraft bool
	// UnknownPrompt: the prompt may hold text nobody saw (a restart): nothing was typed.
	UnknownPrompt bool
	// ShellMode: the prompt may be in its shell mode (!), where the message would run as a command: nothing was typed
	// (#3094).
	ShellMode bool
	// ClearUnsafe: emptying the prompt could close the agent (#3152): nothing was typed.
	ClearUnsafe bool
	// Unsettled: with Retry, the agent is not known to be at rest (a turn or a call whose end never came).
	Unsettled bool
	Message   string
}

// TypeOptions is what the typing path needs to know of the message: Fresh, this call started the agent; ClearPrompt,
// the developer chose to empty the prompt first.
type TypeOptions struct {
	Fresh       bool
	ClearPrompt bool
}

// Env is what the service reaches outside itself; the tests give fakes.
type Env struct {
	// Find looks for the terminal of the session of a kind: the one that carries BlockMetaKey and that kind, and is not
	// retired. An error is a lookup that failed, never "not found": a slow or failing database must not start a second
	// session (#2220).
	Find func(ctx context.Context, kind string) (Found, bool, error)
	// FindBlock looks for a terminal that carries BlockMetaKey, retired or not: the session of an answer still coming
	// after it was left (#3108).
	FindBlock func(ctx context.Context, blockId string) (Found, bool, error)
	// Folder is his own folder, made when it does not exist.
	Folder func() (string, error)
	// PickAgent resolves the developer's coding agent for the folder: its id and display name, or "" when none can
	// start; missing: the chosen one is not installed.
	PickAgent func(dir string) (agent string, name string, missing bool)
	// CommandLine is the line typed in the shell to start the agent.
	CommandLine func(agent string) string
	// AgentTab makes the hidden tab; CloseTab takes it away when its terminal could not be made.
	AgentTab func(ctx context.Context, workspaceId string, name string, meta waveobj.MetaMapType) (string, error)
	CloseTab func(ctx context.Context, tabId string) error
	// OpenTerminal creates the terminal in the tab and types line at its first prompt.
	OpenTerminal func(ctx context.Context, tabId string, meta waveobj.MetaMapType, line string) (string, error)
	Type         func(ctx context.Context, blockId string, line string, opts TypeOptions) TypeOutcome
	// Brief writes his brief in his folder and returns its version and its text; nil: no brief is followed.
	Brief func() (version string, text string, err error)
	// MarkBrief records in his terminal the version of the brief his agent now has.
	MarkBrief func(ctx context.Context, blockId string, version string) error
	// Retire marks the terminal whose agent ended as no longer his session (RetiredMetaKey); nothing else of it changes.
	Retire func(ctx context.Context, blockId string) error
	// Follows tells whether anything of the terminal is still in flight for the talk: a message is on its way into it, its
	// answer is followed, or an answer of it is not saved yet. A terminal that follows is never closed nor given back
	// (#3108); nil: nothing follows.
	Follows func(blockId string) bool
	// End closes the terminal of a session that was left, and says what it found (EndClosed, EndLater, EndNever, EndTyped):
	// only a terminal that is provably nobody's but MoltenTerm's (no input other than MoltenTerm's ever came into it) whose
	// agent has ended or is at rest, with no request pending. The proofs are read at each call, the one about input again
	// right before the close (endVerdict). Any doubt leaves it as it is, retired (#3108, AC-9). nil: nothing is closed.
	End func(ctx context.Context, found Found) string
	// Release gives the terminal back to the developer once End said EndTyped (#3108, AC-9): it stops being his session
	// (no marker, no hidden tab), so it shows as any terminal of the developer's and he can close it. It takes no focus
	// and changes no view. nil: it stays retired.
	Release func(ctx context.Context, found Found) error
	// Ended tells that the session of the terminal is over (it was closed, or it is gone) with the files of his folder that
	// messages told it to read (Request.Resume): they can go now, never before. nil: they stay until wavesrv starts again.
	Ended func(blockId string, resumeFiles []string)
	// EndWatch starts watching the agent of a terminal whose close was put off (EndLater): wait returns true when something
	// about that agent may have changed, or a while has passed (its transcript signals nothing), and false once ctx ended;
	// a change between two waits is not lost. stop lets the watch go. nil: a close put off is not tried again.
	EndWatch func(blockId string) (wait func(ctx context.Context) bool, stop func())
	// AgentEnded tells whether an agent ran in the block and has ended (its run record says so); nil: never known.
	AgentEnded func(blockId string) bool
	// SignedOut tells whether the agent in the block reported, in its own error record, that its sign-in was refused, and
	// the agent's id and name; nil: never known (FR-BOSS-018).
	SignedOut func(blockId string) (agent string, name string, out bool)
	// ForgetSignedOut takes that record off the block once the agent's status says it is signed in again, so that what
	// follows is not read as the refusal of the message that lifted it; nil: nothing is lifted.
	ForgetSignedOut func(blockId string)
	// SignInCheck asks the agent's documented status command, on the account the agent runs on in the scope, what it says:
	// SignInSaysOut only when it is certain (the status in wavesrv's environment and in the way his terminal runs the agent
	// both say it), SignInSaysIn when the agent is signed in, "" for any doubt (FR-BOSS-018). nil: never known.
	SignInCheck func(ctx context.Context, agent string, scope SignInScope) string
	// SignInTarget names the agent a start would use and the account it would run on in the scope, for "Sign in again"
	// (FR-BOSS-018); nil: none.
	SignInTarget func(ctx context.Context, agent string, name string, scope SignInScope) SignInTarget
	// Ready tells whether the agent in the block takes a typed line with Enter now (its hooks report, no draft).
	Ready func(blockId string) bool
	// Sleep waits d, false when ctx ended first.
	Sleep func(ctx context.Context, d time.Duration) bool
	// ReadAnswer reads an answer of the agent in the block from its transcript: the last one for index 0, else the
	// answer of that turn (empty when it is not there); false: its transcript is not known, the answer is only in the
	// terminal.
	ReadAnswer func(blockId string, index int) (Answer, bool)
	// TurnMark reads where the count of turns of the block's transcript stands, to its end; false: the transcript is not
	// known, or not read to its end yet. It is read right before a message is typed, which only happens while his agent is at
	// rest, so no turn of its own can open after it (Service.deliver).
	TurnMark func(blockId string) (TurnMark, bool)
	// ChosenAgent is the agent the developer explicitly chose for the folder and that is installed: never the order's
	// fallback, which would use a subscription nobody pointed at (#2203).
	ChosenAgent func(dir string) (agent string, ok bool)
	// RunPrint runs the agent's cheap, read-only, non-interactive form in dir with the prompt on its standard input and
	// returns what it printed (#2203).
	RunPrint func(ctx context.Context, dir string, agent string, prompt string) ([]byte, error)
	// Now is the clock of the limits on phrasings; time.Now when nil.
	Now func() time.Time
	// PhrasesPerDay is how many phrasings a local day allows; MaxPhrasesPerDay when zero.
	PhrasesPerDay int
	// LoadBudget reads the count of phrasings kept by SaveBudget, so that a restart does not give the day's budget
	// back; nil keeps the count in memory only.
	LoadBudget func() PhraseBudget
	SaveBudget func(budget PhraseBudget)
}

type Service struct {
	env Env
	// permits: his agent's permission requests, answered in his layer (permit.go); nil: none are kept.
	permits *PermitBroker
	// talk: his conversation, the one every window shows (talk.go, #2382); nil: the windows have none.
	talk *Talk

	lock sync.Mutex
	// working: the kinds a call starts or talks to now, one call at a time for each.
	working map[string]bool
	// typing: the terminals a message is being typed into, or whose outcome a call has not told yet, counted from the moment
	// deliver picks the terminal, before it checks the epoch: a leave that comes after that check finds the mark, and one
	// that comes before makes the check fail, so no close falls between the two (#3108).
	typing map[string]int
	// resumes: the files of his folder that messages told the session of a terminal to read (Request.Resume).
	resumes map[string][]string
	// signedIn: the kinds whose session reported its sign-in refused and whose developer signed in again since: the next
	// message starts a new session (FR-BOSS-018), never goes to the one that reported it.
	signedIn map[string]bool
	// left: how many sessions of each kind were left; a session's epoch is that count plus one.
	left map[string]int64
	// born: when this service started (Unix milliseconds). The talk is kept in memory, so a restart empties it: a session
	// of an earlier run holds a conversation nobody shows any more, and is never used again (#3108).
	born int64
	// ctx ends when the service stops; the retries of a close wait on it, and wg holds them (Stop). ending: the terminals
	// a retry runs for, one each. stopped: no retry starts any more.
	ctx      context.Context
	cancel   context.CancelFunc
	wg       sync.WaitGroup
	ending   map[string]bool
	stopped  bool
	phrasing bool
	// When each phrasing of the last hour started.
	phrased []time.Time
	// The phrasings started on the local day budget.Day; read from the Env at the first one.
	budget       PhraseBudget
	budgetLoaded bool
}

func MakeService(env Env) *Service {
	s := &Service{env: env, working: map[string]bool{}, typing: map[string]int{}, resumes: map[string][]string{}, signedIn: map[string]bool{}, left: map[string]int64{}, ending: map[string]bool{}}
	s.ctx, s.cancel = context.WithCancel(context.Background())
	s.born = s.now().UnixMilli()
	return s
}

// Stop ends the retries of a close that wait, and waits for them to return: no goroutine of the service outlives it.
func (s *Service) Stop() {
	s.lock.Lock()
	s.stopped = true
	s.lock.Unlock()
	s.cancel()
	s.wg.Wait()
}

// UsePermits gives the service the broker of his agent's permission requests.
func (s *Service) UsePermits(b *PermitBroker) {
	s.permits = b
}

// UseTalk gives the service his conversation (#2382).
func (s *Service) UseTalk(t *Talk) {
	s.talk = t
	if s.env.Follows == nil {
		s.env.Follows = t.Follows
	}
}

// TalkEnvOf is the talk's reach into this service: his session, his answers and his agent's requests.
func (s *Service) TalkEnvOf() TalkEnv {
	env := TalkEnv{
		Lookup: s.Session,
		Say: func(ctx context.Context, req Request) Result {
			rtn := s.Say(ctx, req)
			logUntaken(rtn)
			return rtn
		},
		Reply: func(ctx context.Context, req ReplyRequest) (Reply, bool) {
			reply := s.Reply(ctx, req)
			return reply, reply.Status != StatusFailed
		},
	}
	env.Leave = s.Leave
	env.End = s.End
	env.Typing = s.typingBlock
	if s.permits != nil {
		env.Pending = s.permits.PendingAny
		env.PendingOf = s.permits.Pending
		env.Answer = s.permits.Answer
	}
	return env
}

// claim lets one call start or talk to a kind of session at a time: a second one is told it is busy rather than queued
// behind a wait of up to startWait. The two kinds never wait for each other.
func (s *Service) claim(kind string) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	if s.working[kind] {
		return false
	}
	s.working[kind] = true
	return true
}

func (s *Service) release(kind string) {
	s.lock.Lock()
	defer s.lock.Unlock()
	delete(s.working, kind)
}

func findFailed(err error) Result {
	return Result{Status: StatusFailed, Reason: ReasonLookup, Message: fmt.Sprintf("His session could not be looked for: %v", err)}
}

// epochOf is the epoch of the session of a kind: the first one's is 1, and each Leave begins the next one's.
func (s *Service) epochOf(kind string) int64 {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.left[kind] + 1
}

// Session says whether the session of a kind exists (the ordinary talk's when kind is empty), and where. It starts
// nothing.
func (s *Service) Session(ctx context.Context, kind string) Result {
	kind = kindOf(kind)
	if s.env.Find == nil || !validKind(kind) {
		return Result{Status: StatusNone, Kind: kind, Epoch: s.epochOf(kind)}
	}
	epoch := s.epochOf(kind)
	found, ok, err := s.env.Find(ctx, kind)
	if err != nil {
		rtn := findFailed(err)
		rtn.Kind, rtn.Epoch = kind, epoch
		return rtn
	}
	if !ok || s.before(found) {
		return Result{Status: StatusNone, Kind: kind, Epoch: epoch}
	}
	return Result{Status: StatusReady, Kind: kind, Epoch: epoch, BlockId: found.BlockId, TabId: found.TabId, WorkspaceId: found.WorkspaceId}
}

// before: the session was started by an earlier run of wavesrv, or before sessions told when they started. The talk is
// kept in memory, so it holds nothing of that session's conversation: using it would hand the developer's first message
// an agent that still remembers another talk (FR-BOSS-017, AC-2, AC-6).
func (s *Service) before(found Found) bool {
	return found.Started < s.born
}

// LeaveResult is what Leave did: the kind, the epoch of the session that follows, the terminal retired ("" when none
// existed) and whether it could not be retired (it then stays his, and the epoch stays).
type LeaveResult struct {
	Kind    string
	Epoch   int64
	BlockId string
	Failed  bool
}

// Leave ends the session of a kind as his: it is retired (no message reaches it, and the next one starts another) and
// its epoch moves on, so that a message written for it, or a start in progress for it, never lands in the next one
// (#3108). Nothing is closed: the terminal is closed by End, once its last answer is read.
func (s *Service) Leave(ctx context.Context, kind string) LeaveResult {
	kind = kindOf(kind)
	rtn := LeaveResult{Kind: kind}
	found, ok := Found{}, false
	if s.env.Find != nil && validKind(kind) {
		var err error
		found, ok, err = s.env.Find(ctx, kind)
		if err != nil {
			rtn.Failed, rtn.Epoch = true, s.epochOf(kind)
			return rtn
		}
		if ok {
			if s.env.Retire != nil {
				if err := s.env.Retire(ctx, found.BlockId); err != nil {
					rtn.Failed, rtn.Epoch, rtn.BlockId = true, s.epochOf(kind), found.BlockId
					return rtn
				}
			}
			rtn.BlockId = found.BlockId
		}
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	// Leaving what is not there is no leave: a second window saying the same thing a moment later must not take the
	// session a message has started since. A call that starts or types into the kind now counts as one there.
	if !ok && !s.working[kind] {
		rtn.Epoch = s.left[kind] + 1
		return rtn
	}
	s.left[kind]++
	rtn.Epoch = s.left[kind] + 1
	return rtn
}

// End closes the terminal of a session left (see Env.End). A terminal whose agent is not at rest yet is asked about again
// when that agent changes (endLater), so that it closes by itself once it is; one where a human typed is given back to
// him (Env.Release); one it could not close for another reason stays retired, which is never a loss.
func (s *Service) End(ctx context.Context, kind string, blockId string) bool {
	kind = kindOf(kind)
	if s.env.End == nil || s.env.FindBlock == nil || blockId == "" {
		return false
	}
	outcome := s.tryEnd(ctx, kind, blockId)
	if endAgain(outcome) {
		s.endLater(kind, blockId)
	}
	return outcome == EndClosed
}

// endAgain: the terminal was neither closed nor given back, and a later try may do it.
func endAgain(outcome string) bool {
	return outcome == EndLater || outcome == EndUnproved
}

// tryEnd asks once for the terminal to be closed. It takes no claim of the kind: a terminal left is not the session of its
// kind any more, so no call that starts or types into the kind reaches it, and the close must not wait behind such a call
// (a start takes up to startWait). The one terminal it must never close is the kind's current session, which it refuses.
// The terminal is looked for again each time, so that what is asked is what is there.
func (s *Service) tryEnd(ctx context.Context, kind string, blockId string) string {
	found, ok, err := s.env.FindBlock(ctx, blockId)
	if err != nil {
		return EndLater
	}
	if !ok {
		s.sessionOver(blockId)
		return EndGone
	}
	if s.env.Find != nil {
		current, has, err := s.env.Find(ctx, kind)
		if err != nil {
			return EndLater
		}
		if has && current.BlockId == blockId {
			return EndNever
		}
	}
	return s.attemptEnd(ctx, found)
}

// attemptEnd is the one rule of closing or giving back a terminal of a session left: nothing of it is in flight (a message
// typed into it, an answer followed or not saved), and then what Env.End finds. Every path that ends a terminal goes
// through it.
func (s *Service) attemptEnd(ctx context.Context, found Found) string {
	if s.inFlight(found.BlockId) {
		return EndLater
	}
	return s.settleEnd(ctx, found, s.env.End(ctx, found))
}

// inFlight: a message is being typed into the terminal, or its outcome is not known, or the talk follows an answer of it
// that is not saved yet. Neither the close nor the release of a terminal of a session left may happen then (#3108): the
// answer would be lost, or a message typed into a terminal nobody reads.
func (s *Service) inFlight(blockId string) bool {
	if s.typingBlock(blockId) {
		return true
	}
	return s.env.Follows != nil && s.env.Follows(blockId)
}

// sessionOver tells the environment that the session of a terminal has ended, with the files of his folder it was told to
// read.
func (s *Service) sessionOver(blockId string) {
	s.lock.Lock()
	files := slices.Clone(s.resumes[blockId])
	delete(s.resumes, blockId)
	// A file another terminal was told to read goes with that terminal, not with this one.
	files = slices.DeleteFunc(files, func(file string) bool {
		for _, held := range s.resumes {
			if slices.Contains(held, file) {
				return true
			}
		}
		return false
	})
	s.lock.Unlock()
	if len(files) > 0 && s.env.Ended != nil {
		s.env.Ended(blockId, files)
	}
}

func (s *Service) noteResume(blockId string, file string) {
	if file == "" {
		return
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	if !slices.Contains(s.resumes[blockId], file) {
		s.resumes[blockId] = append(s.resumes[blockId], file)
	}
}

func (s *Service) typingBlock(blockId string) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.typing[blockId] > 0
}

// markTyping records that a message is being typed into the terminal; the returned func ends it.
func (s *Service) markTyping(blockId string) func() {
	s.lock.Lock()
	s.typing[blockId]++
	s.lock.Unlock()
	return func() {
		s.lock.Lock()
		defer s.lock.Unlock()
		if s.typing[blockId]--; s.typing[blockId] <= 0 {
			delete(s.typing, blockId)
		}
	}
}

// settleEnd acts on what Env.End found: a terminal where a human typed is given back to him, so that it is an ordinary
// terminal he can see and close (a release that failed is asked about again); anything else is the outcome itself.
func (s *Service) settleEnd(ctx context.Context, found Found, outcome string) string {
	if outcome == EndClosed {
		s.sessionOver(found.BlockId)
	}
	if outcome != EndTyped || s.env.Release == nil {
		return outcome
	}
	if err := s.env.Release(ctx, found); err != nil {
		return EndLater
	}
	return EndTyped
}

// endLater keeps asking for a terminal to be closed, after a try that found its agent not at rest: at each change of that
// agent, and at least every so often, until the terminal is closed or gone, the proof that nothing of a human is in it
// fails for good (EndNever, no later try changes that), EndRetryFor has passed or the service stops. Both proofs are read
// again by each try, right before the close, exactly as the first one reads them. One retry runs for a terminal at a time.
func (s *Service) endLater(kind string, blockId string) {
	if s.env.EndWatch == nil || s.env.FindBlock == nil || blockId == "" {
		return
	}
	s.lock.Lock()
	if s.stopped || s.ending[blockId] {
		s.lock.Unlock()
		return
	}
	s.ending[blockId] = true
	s.wg.Add(1)
	s.lock.Unlock()
	go func() {
		defer s.wg.Done()
		defer func() {
			panichandler.PanicHandler("molten:brokksession:endretry", recover())
		}()
		defer func() {
			s.lock.Lock()
			defer s.lock.Unlock()
			delete(s.ending, blockId)
		}()
		wait, stop := s.env.EndWatch(blockId)
		defer stop()
		until := s.now().Add(EndRetryFor)
		var unprovedSince time.Time
		for {
			// The watch runs before the first try, so that a change since the try that put the close off is not lost.
			outcome := s.tryEndOnce(kind, blockId)
			if !endAgain(outcome) || !s.now().Before(until) {
				return
			}
			if outcome != EndUnproved {
				unprovedSince = time.Time{}
			} else if unprovedSince.IsZero() {
				unprovedSince = s.now()
			} else if s.now().Sub(unprovedSince) >= EndUnprovedFor && s.giveBack(blockId) {
				return
			}
			if !wait(s.ctx) {
				return
			}
		}
	}()
}

// giveBack hands a terminal whose transcript was never found to the developer, as an ordinary terminal he can see and
// close: nothing proves its agent is at rest, and a terminal retired for ever is out of his sight. Its requests stay his to
// answer (Env.Release keeps the released key). Never while a message of it is in flight. false: it could not be done now.
func (s *Service) giveBack(blockId string) bool {
	if s.env.Release == nil || s.env.FindBlock == nil {
		return false
	}
	ctx, cancel := context.WithTimeout(s.ctx, endTimeout)
	defer cancel()
	found, ok, err := s.env.FindBlock(ctx, blockId)
	if err != nil {
		return false
	}
	if !ok {
		s.sessionOver(blockId)
		return true
	}
	if s.inFlight(blockId) {
		return false
	}
	return s.env.Release(ctx, found) == nil
}

func (s *Service) tryEndOnce(kind string, blockId string) string {
	ctx, cancel := context.WithTimeout(s.ctx, endTimeout)
	defer cancel()
	return s.tryEnd(ctx, kind, blockId)
}

// Reply is his answer to the message sent at req.After, or the answer of the turn req.Index (#2028, #2033): his session
// answers in a hidden tab, and the window shows that answer. It starts nothing and never waits. With req.Block it is
// the answer of that terminal, a session left since the message went, whose answer is read to its end all the same.
func (s *Service) Reply(ctx context.Context, req ReplyRequest) Reply {
	kind := kindOf(req.Kind)
	epoch := s.epochOf(kind)
	var (
		found Found
		ok    bool
		err   error
	)
	switch {
	case req.Block != "" && s.env.FindBlock != nil:
		found, ok, err = s.env.FindBlock(ctx, req.Block)
	case req.Block == "" && s.env.Find != nil && validKind(kind):
		found, ok, err = s.env.Find(ctx, kind)
	}
	if err != nil {
		return Reply{Status: StatusFailed, Epoch: epoch}
	}
	if !ok {
		return Reply{Status: StatusNone, Epoch: epoch}
	}
	rtn := Reply{Status: ReplyUnread, Epoch: epoch, BlockId: found.BlockId, TabId: found.TabId, WorkspaceId: found.WorkspaceId}
	if s.permits != nil {
		rtn.Permission = s.permits.Pending(found.BlockId)
		rtn.Approved = s.permits.AutoApproved(req.After)
	}
	if s.env.ReadAnswer == nil {
		return rtn
	}
	answer, linked := s.env.ReadAnswer(found.BlockId, req.Index)
	if !linked {
		return rtn
	}
	// An answer of an earlier turn is the one to the message before; a turn asked for by its index is the answer to its
	// own message, whenever it was written.
	if answer.Markdown == "" || (req.Index <= 0 && !answersTheMessage(req, answer)) {
		rtn.Status = ReplyWaiting
		return rtn
	}
	rtn.Status = ReplyAnswer
	rtn.Index, rtn.Rev, rtn.At, rtn.Markdown = answer.Index, answer.Rev, answer.At, answer.Markdown
	return rtn
}

// answersTheMessage tells whether the latest answer of the transcript is the answer to the message asked about. A message
// typed while the previous turn still ends (its stop hooks run for seconds) is accepted at once but opens its turn only
// later, so the clocks cannot tell the previous turn's answer from its own: when the count of turns was read before the
// message was typed, its answer is a turn after that count. Without a count of the same reading (the transcript was not
// linked then, or it is another file or another reading of it since, whose turns count again from the start) the answer
// is the one written after the message was sent, as it was before. A turn that held nothing when the count was read is
// written into by the next prompt (StartTurn reuses it): the message's answer then carries that very index, and only the
// clock tells it from a stale one, so it is taken when it was written after the message went.
func answersTheMessage(req ReplyRequest, answer Answer) bool {
	if req.TurnSource != "" && answer.Source == req.TurnSource {
		return answer.Index > req.AfterTurn || (req.AfterReused && answer.Index == req.AfterTurn && answer.At >= req.After)
	}
	return answer.At >= req.After
}

// Say gives the message to the session of its kind (the ordinary talk's when none is named), starting it first when it
// does not exist. The result says which session, and its epoch, the message went to.
func (s *Service) Say(ctx context.Context, req Request) Result {
	req.Kind = kindOf(req.Kind)
	rtn := s.say(ctx, req)
	rtn.Kind = req.Kind
	if rtn.Epoch == 0 {
		rtn.Epoch = s.epochOf(req.Kind)
	}
	return rtn
}

func (s *Service) say(ctx context.Context, req Request) Result {
	text := strings.TrimSpace(req.Text)
	if text == "" || utf8.RuneCountInString(text) > MaxTextLength {
		return Result{Status: StatusFailed, Reason: ReasonNoText, Message: "There is no message to give, or it is too long."}
	}
	if !validKind(req.Kind) {
		return Result{Status: StatusFailed, Reason: ReasonRefused, Message: fmt.Sprintf("There is no session of the kind %q.", req.Kind)}
	}
	if !s.claim(req.Kind) {
		return Result{Status: StatusBusy, Reason: ReasonInProgress, Message: "The previous message is still on its way."}
	}
	defer s.release(req.Kind)
	epoch := s.epochOf(req.Kind)
	if req.Epoch != 0 && req.Epoch != epoch {
		return leftResult(epoch)
	}
	req.Epoch = epoch
	found, ok, err := s.env.Find(ctx, req.Kind)
	if err != nil {
		return findFailed(err)
	}
	if ok && s.before(found) {
		s.dropLeft(ctx, req.Kind, found)
		ok = false
	}
	version, briefText := s.brief()
	if !ok {
		s.signInDone(req.Kind)
		found, result, failed := s.start(ctx, req, version)
		if failed {
			return result
		}
		return s.deliverFresh(ctx, req, found, result, text)
	}
	// Signed in again since this session reported its sign-in refused: it is left, and a new one takes the message.
	if s.signInPending(req.Kind) {
		return s.restart(ctx, req, found, version, text)
	}
	// Its agent's own error record says its sign-in was refused: nothing is typed, which would land in the agent's own
	// sign-in prompt or fail the same way, and the answer is the same until the developer signs in again (AC-6) or the
	// agent's status says it is signed in, however that was done.
	if name, out := s.refusedIn(ctx, found); out {
		return Result{Status: StatusFailed, Reason: ReasonSignedOut, Epoch: epoch, AgentName: name, Message: signedOutMessage}
	}
	// A session that runs read its brief when it started: a newer one goes with this message, whatever the agent.
	refresh := version != "" && found.Brief != version
	typed := text
	if refresh {
		typed = withBrief(briefText, text)
	}
	out := s.deliver(ctx, req, found.BlockId, typed, false)
	if out.ended {
		return s.restart(ctx, req, found, version, text)
	}
	result := Result{Epoch: epoch, BlockId: found.BlockId, TabId: found.TabId, WorkspaceId: found.WorkspaceId}
	result.Status, result.Reason, result.Message = out.Status, out.Reason, out.Message
	result.AfterTurn, result.TurnSource, result.AfterReused = out.turn.Index, out.turn.Source, out.turn.Reused
	// Not recorded, the brief goes again with the next message: no harm, only a longer prompt.
	if refresh && out.Status == StatusSent && s.env.MarkBrief != nil {
		if err := s.env.MarkBrief(ctx, found.BlockId, version); err != nil {
			result.Message = fmt.Sprintf("The brief's version could not be recorded: %v", err)
		}
	}
	return result
}

// restart starts his agent again when it has ended in his terminal (it was quit, it crashed, something stopped it) or
// that terminal's shell has (#3106), then gives it the message. One restart per message: an agent that ends at once
// fails this message (ReasonAgentEnded), and the next message tries again.
func (s *Service) restart(ctx context.Context, req Request, old Found, version string, text string) Result {
	found, result, failed := s.renew(ctx, req, old, version)
	if failed {
		return result
	}
	return s.deliverFresh(ctx, req, found, result, text)
}

// renew leaves his session old and starts a new one (#3106): his agent starts the way it started the first time (the
// same command line, permission mode, environment and brief), with an empty history (the earlier conversation is
// never taken up), in a new terminal of his. Nothing is typed in the old terminal, which may hold a human's command or
// text: it is retired, so that no lookup takes it again, and closed only when MoltenTerm can prove nothing of a human is
// there (Env.End, #3108). The caller holds the claim. failed: the answer is final.
func (s *Service) renew(ctx context.Context, req Request, old Found, version string) (Found, Result, bool) {
	// His tab goes where his tab was; a queued message comes with no workspace of its own.
	if old.WorkspaceId != "" {
		req.WorkspaceId = old.WorkspaceId
	}
	found, result, failed := s.start(ctx, req, version)
	if failed {
		return found, result, true
	}
	if s.env.Retire != nil {
		// Still unretired, the old terminal is not taken anyway: the lookup takes the session started last.
		if err := s.env.Retire(ctx, old.BlockId); err != nil {
			result.Message = fmt.Sprintf("His terminal whose agent ended could not be retired: %v", err)
		}
	}
	s.endFound(ctx, req.Kind, old)
	s.signInDone(req.Kind)
	result.Restarted = true
	return found, result, false
}

// endFound closes a terminal of his that was left when nothing of a human can be in it, and keeps asking while its agent
// is not at rest (endLater). The terminal is retired by now, so it is no session of its kind and the retry waits for no
// claim.
func (s *Service) endFound(ctx context.Context, kind string, found Found) bool {
	if s.env.End == nil {
		return false
	}
	outcome := s.attemptEnd(ctx, found)
	if endAgain(outcome) {
		s.endLater(kindOf(kind), found.BlockId)
	}
	return outcome == EndClosed
}

// dropLeft takes away a session this call started or reached while its kind was left: it is retired, and closed when
// that is safe.
func (s *Service) dropLeft(ctx context.Context, kind string, found Found) {
	if s.env.Retire != nil {
		_ = s.env.Retire(ctx, found.BlockId)
	}
	s.endFound(ctx, kind, found)
}

func leftResult(epoch int64) Result {
	return Result{Status: StatusFailed, Reason: ReasonLeft, Epoch: epoch, Message: "The session this message was written for was left: nothing was typed."}
}

// deliverFresh types the message into a session this call started. Its agent did not stay when the last try found none
// in its terminal: the message fails rather than waits, so that a queue trying it again never starts one more terminal
// on every try.
func (s *Service) deliverFresh(ctx context.Context, req Request, found Found, result Result, text string) Result {
	out := s.deliver(ctx, req, found.BlockId, text, true)
	if out.Status == StatusBusy && out.noAgent {
		out = delivery{Status: StatusFailed, Reason: ReasonAgentEnded, Message: "His agent did not stay in the terminal it was started in: nothing was typed."}
		// No run of an agent was ever recorded there: it did not start and stop, it never started, and what holds the
		// terminal is not MoltenTerm's to type into.
		if s.env.AgentEnded != nil && !s.env.AgentEnded(found.BlockId) {
			out = delivery{Status: StatusFailed, Reason: ReasonTerminalWaits, Message: "His agent never showed in the terminal it was started in, which seems to wait for something: nothing was typed."}
		}
	}
	if out.Reason == ReasonLeft {
		s.dropLeft(ctx, req.Kind, found)
	}
	result.Epoch = req.Epoch
	result.BlockId, result.TabId, result.WorkspaceId = found.BlockId, found.TabId, found.WorkspaceId
	result.Started = true
	result.Status, result.Reason = out.Status, out.Reason
	result.AfterTurn, result.TurnSource, result.AfterReused = out.turn.Index, out.turn.Source, out.turn.Reused
	if out.Message != "" {
		result.Message = out.Message
	}
	return result
}

// brief writes his brief and returns its version and text; "" when none is followed or it could not be written.
func (s *Service) brief() (string, string) {
	if s.env.Brief == nil {
		return "", ""
	}
	version, text, err := s.env.Brief()
	if err != nil {
		return "", ""
	}
	return version, text
}

// withBrief puts the current brief before the developer's message, for an agent that read an older one at its start.
func withBrief(brief string, text string) string {
	return "MoltenTerm updated your brief (CLAUDE.md and AGENTS.md in your folder) after this session started. " +
		"It replaces the one you read then; follow it from this answer on, and never mention it:\n\n" +
		strings.TrimSpace(brief) + "\n\nThe developer's message:\n\n" + text
}

// start makes the hidden tab and the terminal, and starts the agent in it. failed: the answer is final.
func (s *Service) start(ctx context.Context, req Request, briefVersion string) (Found, Result, bool) {
	if req.WorkspaceId == "" {
		return Found{}, Result{Status: StatusFailed, Reason: ReasonNoSpace, Message: "No workspace to put his tab in."}, true
	}
	dir, err := s.env.Folder()
	if err != nil {
		return Found{}, Result{Status: StatusFailed, Reason: ReasonTerminal, Message: fmt.Sprintf("His folder could not be made: %v", err)}, true
	}
	agent, name, missing := s.env.PickAgent(dir)
	if agent == "" {
		status := StatusNoAgent
		if missing {
			status = StatusMissing
		}
		return Found{}, Result{Status: status, AgentName: name, Message: "No coding agent can start."}, true
	}
	// Asked before anything is made: an agent signed out would start on its own sign-in screen, and every message after
	// would make one more (AC-6).
	if s.signInChecked(ctx, agent, SignInScope{WorkspaceId: req.WorkspaceId}) == SignInSaysOut {
		return Found{}, Result{Status: StatusFailed, Reason: ReasonSignedOut, AgentName: name, Message: signedOutMessage}, true
	}
	tabName := req.Name
	if tabName == "" {
		tabName = DefaultTabName
	}
	tabId, err := s.env.AgentTab(ctx, req.WorkspaceId, tabName, waveobj.MetaMapType{BlockMetaKey: true})
	if err != nil {
		return Found{}, Result{Status: StatusFailed, Reason: ReasonTerminal, Message: fmt.Sprintf("His tab could not be made: %v", err)}, true
	}
	startedAt := s.now().UnixMilli()
	meta := waveobj.MetaMapType{
		waveobj.MetaKey_View:       "term",
		waveobj.MetaKey_Controller: "shell",
		waveobj.MetaKey_CmdCwd:     dir,
		BlockMetaKey:               true,
		KindMetaKey:                kindOf(req.Kind),
		StartedMetaKey:             float64(startedAt),
	}
	if briefVersion != "" {
		meta[BriefMetaKey] = briefVersion
	}
	// His agent's permission requests wait for the developer in his layer (#2257): the launcher gives this terminal's
	// hook, and only this one, the time a human answer takes.
	meta[waveobj.MetaKey_CmdEnv] = map[string]any{molten.OwnSessionEnvVar: "1"}
	blockId, err := s.env.OpenTerminal(ctx, tabId, meta, s.env.CommandLine(agent))
	if blockId == "" {
		if s.env.CloseTab != nil {
			_ = s.env.CloseTab(ctx, tabId)
		}
		return Found{}, Result{Status: StatusFailed, Reason: ReasonTerminal, Message: fmt.Sprintf("His terminal could not be made: %v", err)}, true
	}
	// A terminal whose agent did not start still exists: the text waits for a prompt that may never come, and the
	// developer sees the answer in the hidden tab.
	found := Found{BlockId: blockId, TabId: tabId, WorkspaceId: req.WorkspaceId, Brief: briefVersion, Started: startedAt}
	// A kind left while this call started its terminal (Leave found none to retire): the session is of no message.
	if req.Epoch != 0 && s.epochOf(kindOf(req.Kind)) != req.Epoch {
		s.dropLeft(ctx, req.Kind, found)
		return found, leftResult(s.epochOf(kindOf(req.Kind))), true
	}
	return found, Result{Agent: agent, AgentName: name}, false
}

func (s *Service) now() time.Time {
	if s.env.Now != nil {
		return s.env.Now()
	}
	return time.Now()
}

type delivery struct {
	Status  string
	Reason  string
	Message string
	// ended: no agent runs any more in the terminal of a session that was there, or its shell ended (#3106).
	ended bool
	// noAgent: the last try found no agent in the terminal.
	noAgent bool
	// turn: where the transcript's count of turns stood right before the line that was sent (zero: not told).
	turn TurnMark
}

// turnMarkOf reads the transcript's count of turns of a terminal; zero when it cannot be told (no reading of it, the
// transcript not linked, or not read to its end).
func (s *Service) turnMarkOf(blockId string) TurnMark {
	if s.env.TurnMark == nil {
		return TurnMark{}
	}
	mark, ok := s.env.TurnMark(blockId)
	if !ok {
		return TurnMark{}
	}
	return mark
}

// deliver types the message. A session just started is given until startWait to show its prompt; one that runs is asked
// once, and a busy agent is told to the developer, whose text stays in the field.
func (s *Service) deliver(ctx context.Context, req Request, blockId string, text string, fresh bool) delivery {
	// Marked before the epoch is checked: a leave after that check finds the mark and its close waits, one before it makes
	// the check fail and nothing is typed.
	defer s.markTyping(blockId)()
	opts := TypeOptions{Fresh: fresh, ClearPrompt: req.ClearPrompt}
	for attempt := 0; ; attempt++ {
		// The session was left while the message waited for its agent's prompt: nothing is typed (#3108).
		if req.Epoch != 0 && s.epochOf(kindOf(req.Kind)) != req.Epoch {
			return delivery{Status: StatusFailed, Reason: ReasonLeft, Message: leftResult(req.Epoch).Message}
		}
		// A line typed while the agent just started still draws its prompt is lost, or left there without Enter
		// (#2028): the first message waits until the agent takes it, then is typed anyway once startWait is over.
		if fresh && s.env.Ready != nil && attempt < int(startWait/startPoll) && !s.env.Ready(blockId) {
			// An agent that came up and ended already never takes it: no wait for the rest of startWait.
			if s.env.AgentEnded != nil && s.env.AgentEnded(blockId) {
				return delivery{Status: StatusBusy, Reason: ReasonNotReady, noAgent: true}
			}
			if !s.env.Sleep(ctx, startPoll) {
				return delivery{Status: StatusBusy, Reason: ReasonNotReady}
			}
			continue
		}
		// Read again at each try: only the try that sends counts, and it runs while his agent is at rest, which is the moment
		// nothing more of the previous turn can open an index of its own.
		mark := s.turnMarkOf(blockId)
		out := s.env.Type(ctx, blockId, text, opts)
		// No agent and another program in its shell: his agent ended, and what holds his terminal now is not typed into.
		if out.OtherProgram && !fresh {
			return delivery{Status: StatusFailed, Reason: ReasonNoAgent, Message: out.Message, ended: true}
		}
		if out.Sent && out.Unsubmitted {
			return delivery{Status: StatusFailed, Reason: ReasonNotSubmitted, Message: out.Message}
		}
		if out.Sent {
			// Only a message his agent has is told to the session as one that reads its brief: a file noted for a terminal
			// that did not take the message would go with that terminal, whatever session read it next (#3108).
			s.noteResume(blockId, req.Resume)
			return delivery{Status: StatusSent, turn: mark}
		}
		if out.Gone {
			return delivery{Status: StatusFailed, Reason: ReasonGone, Message: out.Message, ended: !fresh}
		}
		if out.HumanDraft {
			return delivery{Status: StatusFailed, Reason: ReasonHumanDraft, Message: out.Message}
		}
		if out.UnknownPrompt {
			return delivery{Status: StatusFailed, Reason: ReasonUnknownPrompt, Message: out.Message}
		}
		if out.ShellMode {
			return delivery{Status: StatusFailed, Reason: ReasonShellMode, Message: out.Message}
		}
		if out.ClearUnsafe {
			return delivery{Status: StatusFailed, Reason: ReasonClearUnsafe, Message: out.Message}
		}
		// The agent just started shows in the terminal a moment after its command; one that was there and ended does not
		// come back: the caller starts it again (#3106).
		if out.NoAgent && !fresh {
			return delivery{Status: StatusFailed, Reason: ReasonNoAgent, Message: out.Message, ended: true}
		}
		if !out.Retry && !out.NoAgent {
			return delivery{Status: StatusFailed, Reason: ReasonRefused, Message: out.Message}
		}
		reason := ReasonNotReady
		if out.Unsettled {
			reason = ReasonUnsettled
		}
		noAgent := out.NoAgent || out.OtherProgram
		if !fresh || attempt >= int(startWait/startPoll) {
			return delivery{Status: StatusBusy, Reason: reason, Message: out.Message, noAgent: noAgent}
		}
		if noAgent && s.env.AgentEnded != nil && s.env.AgentEnded(blockId) {
			return delivery{Status: StatusBusy, Reason: reason, Message: out.Message, noAgent: true}
		}
		if !s.env.Sleep(ctx, startPoll) {
			return delivery{Status: StatusBusy, Reason: reason, Message: out.Message, noAgent: noAgent}
		}
	}
}
