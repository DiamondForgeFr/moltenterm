// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"path/filepath"
	"regexp"
	"strings"
	"unicode"

	"github.com/wavetermdev/waveterm/pkg/molten/agenthook"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Agent states (FR-SHELL-011, DS-SHELL-011): which coding agent runs in a terminal and what it is doing. wavesrv keeps
// the states (pkg/molten/attention); wsh reports them from the agents' hooks (`molten agent state`). The registry
// below is the list of known agents: adding one is adding a row.
// How each agent draws its UI, for clean copy (gutter glyphs, frames), is the row with the same id in
// frontend/moltenterm-shell/term-copy/agent-copy-profiles.ts.

// must match frontend/moltenterm-shell/agent-state-model.ts
const (
	AgentStateWorking = "working"
	AgentStateWaiting = "waiting"
	AgentStateDone    = "done"
	AgentStateError   = "error"
	AgentStateIdle    = "idle"

	AgentStateEvent      = "molten:agentstate"
	AgentStatesRoute     = "molten:agents"
	AgentStatesCommand   = "moltenagentstates"
	AgentStateSetCommand = "moltenagentstateset"
	// A window tells that the user has seen a done agent (#784): its green mark clears.
	AgentStateSeenCommand = "moltenagentstateseen"
	// A window settles the stop held on a terminal (#1876).
	AgentStopSettleCommand = "moltenagentstopsettle"
	// What each agent was used over the last 7 days: Brokk's usage grid orders its providers and hides the unused ones
	// by it (FR-BOSS-009, AC93 to AC98, #2341).
	AgentUseCommand = "moltenagentuse"
	// How loaded this computer is (#2502): the activity popover's warning, read only while it shows.
	MachineLoadCommand = "moltenmachineload"
	// What this computer takes (#2766, FR-SHELL-161): the budget of heavy work and agents, read by `molten resources` and
	// the windows. Answers pkg/molten/resources.View; read from this computer's windows and local terminals only.
	ResourcesCommand = "moltenresources"
	// Whether one more agent may start without going past that budget (#2770): asked by the windows before they start an
	// agent, answers pkg/molten/resources.StartAdvice. Advice, never a refusal: a window asks the developer and goes on.
	AgentStartAdviceCommand = "moltenagentstartadvice"
	// The heavy-work slots (#2767, FR-SHELL-161): `molten slot run|acquire|release` ask for a place, renew it and give it back.
	// The answers are pkg/molten/resources' SlotStatus and SlotReleased; local terminals only, since a place is held by one
	// of this computer's processes.
	SlotAcquireCommand = "moltenslotacquire"
	SlotRenewCommand   = "moltenslotrenew"
	SlotReleaseCommand = "moltenslotrelease"
	// The developer frees the place of an idle command (#3063, FR-MC-058): answers pkg/molten/resources' FreeResult. The
	// windows only: an agent or a terminal never frees a place, its own included.
	SlotFreeCommand = "moltenslotfree"

	// The last first name a pane's agent had (FR-CONT-014), kept in the block's meta so a session that outlives a
	// restart of MoltenTerm (a durable terminal) gets it back.
	AgentFirstNameMetaKey = "molten:agentfirstname"
	// When the pane's agent last took that name (unix ms): of two terminals that remember the same name, the one that
	// held it last keeps it after a restart (#2626).
	AgentFirstNameAtMetaKey = "molten:agentfirstnameat"
	// The names of the options the pane's agent was started with, never their values (#3177): termupdate.AgentOptions.
	AgentOptionsMetaKey = "molten:agentoptions"

	// The developer's short notes on the agents of a workspace (FR-SHELL-084, #2008), in the workspace's meta by
	// agent terminal ("<block id>", "<block id>/<sub-agent id>"). On the workspace rather than the block because a
	// terminal reads the meta of its own workspace's blocks, and never the workspace's: the note is never the agent's
	// to read. Must match AgentNotesMetaKey in frontend/moltenterm-shell/sidebar/agent-note-model.ts
	AgentNotesMetaKey = "molten:agentnotes"

	AgentMessageMaxLength = 200
	agentIdMaxLength      = 32
)

// The agent ids every package uses for the same agent: states, launch, companion, usage and the agent adapters of
// pkg/molten/agentcontinuity.
const (
	AgentIdClaude   = "claude"
	AgentIdCodex    = "codex"
	AgentIdGemini   = "gemini"
	AgentIdOpenCode = "opencode"
	AgentIdKimi     = "kimi"
	AgentIdQwen     = "qwen"
	// The subscription CLIs of #1680: recognised by their process, no hooks yet.
	AgentIdAntigravity = "antigravity"
	AgentIdCopilot     = "copilot"
	AgentIdCursor      = "cursor"
	AgentIdGrok        = "grok"
	AgentIdVibe        = "vibe"
)

type AgentKind struct {
	Id   string
	Name string
	// The words that start the agent in a shell.
	Commands []string
	// Fragments of a process's executable path or arguments that name the agent when its process name does not
	// (Claude Code's binary is ~/.local/share/claude/versions/<version>; Gemini CLI runs in node).
	ProcessHints []string
	// WorktreesDir: the folder, relative to the project, the agent creates its own worktree agents in; a background
	// agent there was started by a session of this agent in the main checkout (#1463). "" when it has none.
	WorktreesDir string
}

var AgentKinds = []AgentKind{
	{Id: AgentIdClaude, Name: "Claude Code", Commands: []string{"claude"}, ProcessHints: []string{"/claude/versions/", "@anthropic-ai/claude-code", "/bin/claude"}, WorktreesDir: filepath.Join(".claude", "worktrees")},
	{Id: AgentIdCodex, Name: "Codex", Commands: []string{"codex"}, ProcessHints: []string{"@openai/codex", "/bin/codex"}},
	{Id: AgentIdGemini, Name: "Gemini CLI", Commands: []string{"gemini"}, ProcessHints: []string{"@google/gemini-cli", "/bin/gemini"}},
	{Id: AgentIdOpenCode, Name: "OpenCode", Commands: []string{"opencode"}, ProcessHints: []string{"opencode-ai", "/bin/opencode"}},
	// Kimi Code and Qwen Code had cards saying "recognised by their process" without a row here (#1681, fixed by #1680).
	{Id: AgentIdKimi, Name: "Kimi Code", Commands: []string{"kimi"}, ProcessHints: []string{"/kimi-code/", "/bin/kimi"}},
	{Id: AgentIdQwen, Name: "Qwen Code", Commands: []string{"qwen"}, ProcessHints: []string{"@qwen-code/qwen-code", "/bin/qwen"}},
	// #1680, checked against the vendors' docs on 2026-11-01. Cursor CLI's program is `agent` (`cursor-agent` before); its
	// installer keeps the versions in ~/.local/share/cursor-agent/. Mistral Vibe is a Python program (uv tool install
	// mistral-vibe), its process an interpreter of uv's tools/mistral-vibe/ folder.
	{Id: AgentIdAntigravity, Name: "Antigravity CLI", Commands: []string{"agy"}, ProcessHints: []string{"/bin/agy"}},
	{Id: AgentIdCopilot, Name: "GitHub Copilot CLI", Commands: []string{"copilot"}, ProcessHints: []string{"@github/copilot", "/bin/copilot"}},
	{Id: AgentIdCursor, Name: "Cursor CLI", Commands: []string{"agent", "cursor-agent"}, ProcessHints: []string{"/cursor-agent/"}},
	{Id: AgentIdGrok, Name: "Grok Build", Commands: []string{"grok"}, ProcessHints: []string{"/bin/grok"}},
	{Id: AgentIdVibe, Name: "Mistral Vibe", Commands: []string{"vibe"}, ProcessHints: []string{"/mistral-vibe/", "/bin/vibe"}},
}

var agentIdRegex = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)
var envAssignRegex = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*=`)

// Environment assignments before the command, quoted values included (as in frontend/app/view/term/osc-handlers.ts).
var leadingEnvRegex = regexp.MustCompile(`^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)*`)

// Wrappers that run the command that follows them.
var commandPrefixes = map[string]bool{"env": true, "exec": true, "command": true, "time": true, "nohup": true, "caffeinate": true}

func FindAgentKind(id string) *AgentKind {
	for i := range AgentKinds {
		if AgentKinds[i].Id == id {
			return &AgentKinds[i]
		}
	}
	return nil
}

func AgentDisplayName(id string) string {
	if kind := FindAgentKind(id); kind != nil {
		return kind.Name
	}
	return id
}

// AgentCallName is how a sentence names a session's agent: its first name (FR-CONT-014), else the agent's name.
func AgentCallName(firstName string, id string) string {
	if firstName != "" {
		return firstName
	}
	return AgentDisplayName(id)
}

// AgentLabel is how a list names a session's agent: "Jérôme · Claude Code", the agent's name alone without a first
// name. Must match agentLabel in frontend/moltenterm-shell/agent-state-model.ts.
func AgentLabel(firstName string, id string) string {
	if firstName == "" {
		return AgentDisplayName(id)
	}
	return firstName + " · " + AgentDisplayName(id)
}

// ValidAgentId accepts the registry's ids and any short lowercase name a hook reports for an agent the registry
// does not know yet.
func ValidAgentId(id string) bool {
	return len(id) <= agentIdMaxLength && agentIdRegex.MatchString(id)
}

func ValidAgentState(state string) bool {
	switch state {
	case AgentStateWorking, AgentStateWaiting, AgentStateDone, AgentStateError, AgentStateIdle:
		return true
	}
	return false
}

// AgentStateUrgency orders the states a tab or a workspace shows: waiting, then error, then working, then done.
func AgentStateUrgency(state string) int {
	switch state {
	case AgentStateWaiting:
		return 4
	case AgentStateError:
		return 3
	case AgentStateWorking:
		return 2
	case AgentStateDone:
		return 1
	}
	return 0
}

// MatchAgentCommand returns the agent a shell command line starts, or "": in each of its commands (`clear; claude`,
// `cd app && codex`), the first word after environment assignments and wrappers (env, exec, time...), by base name,
// so /usr/local/bin/claude and `npx codex` match too.
func MatchAgentCommand(cmdline string) string {
	for _, segment := range splitCommandLine(cmdline) {
		if id := matchSimpleCommand(segment); id != "" {
			return id
		}
	}
	return ""
}

// splitCommandLine cuts a command line into its commands at ;, &, &&, || and newlines, outside quotes. A pipeline
// stays one command, known by its first word: an agent fed by a pipe (`cat x | claude -p`) is a one-shot run. A
// comment ends the line.
func splitCommandLine(cmdline string) []string {
	var rtn []string
	var cur strings.Builder
	var quote rune
	escaped := false
	atWordStart := true
	flush := func() {
		if s := strings.TrimSpace(cur.String()); s != "" {
			rtn = append(rtn, s)
		}
		cur.Reset()
		atWordStart = true
	}
	runes := []rune(cmdline)
	for i := 0; i < len(runes); i++ {
		r := runes[i]
		switch {
		case escaped:
			escaped = false
		case quote != 0:
			if r == quote {
				quote = 0
			} else if r == '\\' && quote == '"' {
				escaped = true
			}
		case r == '\\':
			escaped = true
		case r == '"' || r == '\'':
			quote = r
		case r == ';' || r == '&' || r == '\n':
			flush()
			continue
		case r == '|' && i+1 < len(runes) && runes[i+1] == '|':
			i++
			flush()
			continue
		case r == '#' && atWordStart:
			flush()
			return rtn
		}
		cur.WriteRune(r)
		atWordStart = unicode.IsSpace(r)
	}
	flush()
	return rtn
}

func matchSimpleCommand(segment string) string {
	line := strings.TrimLeft(strings.TrimSpace(segment), "({ \t")
	if line == "" || strings.HasPrefix(line, "#") {
		return ""
	}
	line = leadingEnvRegex.ReplaceAllString(line, "")
	for _, word := range strings.Fields(line) {
		word = strings.Trim(strings.TrimRight(word, ")}"), `"'`)
		if envAssignRegex.MatchString(word) || strings.HasPrefix(word, "-") {
			continue
		}
		if commandPrefixes[word] || word == "npx" || word == "bunx" || word == "pnpx" {
			continue
		}
		base := filepath.Base(word)
		for _, kind := range AgentKinds {
			for _, c := range kind.Commands {
				if base == c {
					return kind.Id
				}
			}
		}
		if id := matchAgentPackage(word); id != "" {
			return id
		}
		return ""
	}
	return ""
}

func matchAgentPackage(word string) string {
	for _, kind := range AgentKinds {
		for _, hint := range kind.ProcessHints {
			if strings.HasPrefix(hint, "@") && strings.HasPrefix(word, hint) {
				return kind.Id
			}
		}
	}
	return ""
}

// The words an agent's notification uses when its turn is over rather than when it needs an answer.
var doneWordsRegex = regexp.MustCompile(`(?i)\b(complete|completed|finished|done)\b`)

// AttentionAgentState reads what an attention signal (DS-SHELL-004) says about a running agent: done when its text
// says the turn is over, waiting otherwise (a bell, a question, a permission request). Claude Code's "waiting for
// your input", a minute after a turn ended, asks nothing: done (#784).
func AttentionAgentState(title string, message string) string {
	if doneWordsRegex.MatchString(title+" "+message) || IsIdlePromptSignal(title, message) {
		return AgentStateDone
	}
	return AgentStateWaiting
}

// IsIdlePromptSignal tells whether an attention signal is Claude Code's idle reminder, which follows a turn that
// already ended: it must not turn an agent the user has seen back to done.
func IsIdlePromptSignal(title string, message string) bool {
	return agenthook.IsIdlePromptMessage(title + " " + message)
}

// CleanAgentMessage keeps a reported message printable and short.
func CleanAgentMessage(message string) string {
	var b strings.Builder
	for _, r := range message {
		if unicode.IsControl(r) {
			r = ' '
		}
		b.WriteRune(r)
	}
	clean := strings.Join(strings.Fields(b.String()), " ")
	if len([]rune(clean)) > AgentMessageMaxLength {
		clean = string([]rune(clean)[:AgentMessageMaxLength-1]) + "…"
	}
	return clean
}

// AgentStateRequest is a state report. TurnEnd: the report comes from a source that only sees turns end (the Codex
// notify wrapper of the launcher, `molten agent notify`), not from the user's hooks: the pane's output activity keeps
// giving working, and the hook setup offer does not count the agent as set up. Start: the agent's SessionStart hook
// (`molten agent hook`, #988): the pane's states are precise from now on, and it shows State (idle) unless the agent
// is working or waiting.
type AgentStateRequest struct {
	BlockId string `json:"blockid"`
	State   string `json:"state"`
	Agent   string `json:"agent,omitempty"`
	Message string `json:"message,omitempty"`
	TurnEnd bool   `json:"turnend,omitempty"`
	Start   bool   `json:"start,omitempty"`
	// TurnId identifies the hook's turn when the agent provides one; a completed turn rejects its late state reports.
	TurnId string `json:"turnid,omitempty"`
	// Subagent: the report is about a sub-agent of the pane's session (its agent_id, #1092), never the main session's
	// state: working means it runs, done that it stopped.
	Subagent string `json:"subagent,omitempty"`
	// Provider: the host Claude Code talks to when it is not Anthropic's (FR-AGC-008); a Start report without one says
	// the run talks to Anthropic, another report without one changes nothing.
	Provider string `json:"provider,omitempty"`
	// BackgroundTask: the main session left a command running in the background (Claude Code's backgroundTaskId,
	// #2140), BackgroundDescription its words. BackgroundService: the command is a service (a program that runs until
	// it is stopped, pkg/molten/jobline, #2583): it never keeps the agent working. Transcript: the session's transcript,
	// where its end is told; a hook's working or done report of the main session carries it too, and links a pane the
	// companion has no report for (#2142: a wavesrv restart forgets the SessionStart reports).
	BackgroundTask        string `json:"backgroundtask,omitempty"`
	BackgroundDescription string `json:"backgrounddescription,omitempty"`
	BackgroundService     bool   `json:"backgroundservice,omitempty"`
	Transcript            string `json:"transcript,omitempty"`
	// SessionId: the agent's id for the main session the report is about (its hook's session_id). It tells which
	// session runs now, so that what the developer sets for a session (#2474) is never taken for another's.
	// With TurnEnd, it is the thread whose turn ended, which may not be the pane's session (attention/codexrollout.go).
	SessionId string `json:"sessionid,omitempty"`
	// SessionUnknown: that thread has no transcript (SessionNotFoundError), as Codex's hidden turns have none (#3104).
	SessionUnknown bool `json:"sessionunknown,omitempty"`
	// WaitFor: a waiting report is a question of that sub-agent (its agent_id), which the pane shows waiting like the
	// main session's own; it never names the main session's transcript, and the pane's wait is then not ended by the
	// main session's interruption alone (#3101). A waiting report of the main session carries its Transcript.
	WaitFor string `json:"waitfor,omitempty"`
	// Opened: a waiting report from the hook that runs as the dialog opens (PermissionRequest, `molten agent
	// permission`): a new request, never the late notification of one already cancelled.
	Opened bool `json:"opened,omitempty"`
	// SignedOut: the error report says the agent refused its sign-in (Claude Code's StopFailure with the error type
	// authentication_failed, FR-BOSS-018). Only that fact is carried: the hook's error text may hold anything.
	SignedOut bool `json:"signedout,omitempty"`
	// ToolCall: the tool call of Claude Code this report is the end of, as agenthook.ToolCallKey tells it from another: it
	// ends the permission request that asked for that very call (#3203).
	ToolCall string `json:"toolcall,omitempty"`
	// Reminder: the waiting report comes from the notification Claude Code sends once a permission dialog has been up for
	// a few seconds, so it says nothing of a dialog that has just been answered (#3203).
	Reminder bool `json:"reminder,omitempty"`
}

// AgentHookSign is a report of a terminal's Claude Code that may end one of its permission requests (keepawake/flight.go,
// #3203). Seq numbers the signs of every terminal, growing; At is when it came, Unix milliseconds.
type AgentHookSign struct {
	Seq int64
	At  int64
	// Subagent: the sub-agent that reported, "" for the main session.
	Subagent string
	// ToolCall: the call that ended. Stopped: the sub-agent stopped. Answered: the report confirms an answer typed in the
	// terminal, which AgentRunInfo.Answered counts too. Worked: the report says that session, or sub-agent, is at work.
	ToolCall string
	Stopped  bool
	Answered bool
	Worked   bool
}

// AgentStateSeenRequest: the window showed the block's done agent, at Version of its state.
type AgentStateSeenRequest struct {
	BlockId string `json:"blockid"`
	Version int64  `json:"version"`
}

type AgentStateInfo struct {
	BlockId     string `json:"blockid"`
	TabId       string `json:"tabid,omitempty"`
	WorkspaceId string `json:"workspaceid,omitempty"`
	Agent       string `json:"agent,omitempty"`
	AgentName   string `json:"agentname,omitempty"`
	// FirstName: the session's first name, unique among the app's active agents (FR-CONT-014).
	FirstName string `json:"firstname,omitempty"`
	// Project: the project folder the agent's terminal belongs to (ProjectDirOf), "" when it is in none or its
	// terminal is not local. NameLockedFor: the project folder FirstName is locked for (#2324), "" when it is not.
	Project       string `json:"project,omitempty"`
	NameLockedFor string `json:"namelockedfor,omitempty"`
	State         string `json:"state,omitempty"`
	Message       string `json:"message,omitempty"`
	// MessageText: Message's code when MoltenTerm holds the state (#896), the window words it; nil for the agent's own
	// words.
	MessageText *uimsg.Text `json:"messagetext,omitempty"`
	Since       int64       `json:"since,omitempty"`
	// Started: when the agent's run started, in Unix milliseconds; the tab names its longest-running agent (#1033).
	Started int64 `json:"started,omitempty"`
	Version int64 `json:"version"`
	// Hooked: this agent's hooks reported in this run of MoltenTerm, in any terminal (the hook setup offer, #221).
	Hooked bool `json:"hooked,omitempty"`
	// Model, ModelName, Effort: the run's model and effort level as the agent last reported them (#549: Claude Code's
	// status line, Codex's last turn), "" when unknown; never a guess.
	Model     string `json:"model,omitempty"`
	ModelName string `json:"modelname,omitempty"`
	Effort    string `json:"effort,omitempty"`
	// ModelUnavailable: the agent refused its latest turn because Model is not available to the signed-in account
	// (#2076); the header's model is then the way out, the Model choice.
	ModelUnavailable bool `json:"modelunavailable,omitempty"`
	// Provider, ProviderName: the host the run talks to when it is not Anthropic's and how MoltenTerm names it
	// (FR-AGC-008: "GLM", else the host), "" for Anthropic. Anthropic's plan gauges, models and effort levels do not
	// apply to such a run. NativeProvider names the agent's own provider then ("Anthropic"), for the windows to say
	// what does not apply.
	Provider       string `json:"provider,omitempty"`
	ProviderName   string `json:"providername,omitempty"`
	NativeProvider string `json:"nativeprovider,omitempty"`
	// Subagents: how many sub-agents of the session run now, as its hooks report them (#1092). Background: State is
	// working only because of them, the main session's prompt is idle (or done) and takes a message.
	Subagents  int  `json:"subagents,omitempty"`
	Background bool `json:"background,omitempty"`
	// Work: the sub-agents that work now as their own files say (#2502), with the background jobs they wait for. It
	// counts the ones that wait on their own tests or build after the lead's turn ended, which its hooks forgot:
	// Subagents is at least its length.
	Work []SubagentWork `json:"work,omitempty"`
	// Asking: the sub-agents, by their own id, whose permission request waits for the developer's answer (#3211), absent
	// when none does or when the agent does not say who asked.
	Asking []string `json:"asking,omitempty"`
	// Services: the services the session left running in the background (#2583), one entry each, in the order they
	// started: the words the agent gave the command, "" for one it gave none. A service is not work: it never makes
	// State working, whatever its entry says.
	Services []string `json:"services,omitempty"`
	// Cleared: the block has no agent any more.
	Cleared bool `json:"cleared,omitempty"`
	// Own: the block is Brokk's own session (OwnSessionMetaKey): the windows keep it out of every list of agents.
	Own bool `json:"own,omitempty"`
	// Settled (#1876): the agent stopped for a decision, MoltenTerm held that stop (State would be waiting), and
	// someone decided it: State is idle and this says who and why.
	Settled *AgentSettled `json:"settled,omitempty"`
}

// AgentSettled is a stop question someone settled (#1876). By is the settler's first name, "" for the developer; Note
// one line of why; At when, in Unix milliseconds.
type AgentSettled struct {
	By   string `json:"by,omitempty"`
	Note string `json:"note,omitempty"`
	At   int64  `json:"at"`
}

// AgentStopSettleRequest settles the stop held on a terminal: the developer's own click in a window (the route is
// the windows' only), or the lead's `molten agent decision settle` through the handoff route. Note is cleaned and cut
// to AgentSettleNoteMax.
type AgentStopSettleRequest struct {
	BlockId string `json:"blockid"`
	By      string `json:"by,omitempty"`
	Note    string `json:"note,omitempty"`
}

// The results of settling a stop (AgentStopSettleResult.Status).
const (
	AgentSettleDone = "settled"
	// None: the terminal holds no stop that waits for the developer.
	AgentSettleNone = "none"
	// OwnPrompt: the agent itself waits on a prompt of its terminal; only answering it there moves it.
	AgentSettleOwnPrompt = "ownprompt"

	AgentSettleNoteMax = 200
)

type AgentStopSettleResult struct {
	Status string `json:"status"`
}

// AgentSettings is a run's model and effort level as its agent reports them (#549); "" fields are unknown. Provider:
// the host a Claude Code run talks to when it is not Anthropic's (FR-AGC-008), "" for Anthropic.
type AgentSettings struct {
	Model     string
	ModelName string
	Effort    string
	Provider  string
	// ModelUnavailable: the agent refused its latest turn because the model is not available to the signed-in
	// account (#2076, Codex's model_not_found), and no turn or model change came since.
	ModelUnavailable bool
}

// AgentRunInfo is what the agent companion (DS-SHELL-019) needs of a block's agent: which one, and since when it runs.
type AgentRunInfo struct {
	BlockId string
	Agent   string
	// Started, in Unix milliseconds.
	Started int64
	Running bool
	// State: the main session's, never its sub-agents' (#1092): a handoff is typed when it is neither working nor
	// waiting, sub-agents running or not. A sub-agent's permission request still open in the terminal makes it waiting
	// (HeldState).
	State string
	// Subagents: how many sub-agents of the session run now (#1092).
	Subagents int
	// StateSince: when the agent entered State, in Unix milliseconds.
	StateSince int64
	// Pid: the agent's process, when the process tree found it in a local terminal (0 otherwise); PidStartMs tells a
	// reused pid apart. The keep-awake reads its tree's CPU to see background work (#493).
	Pid        int32
	PidStartMs int64
	// Settings: the model and effort level the agent last reported for this run.
	Settings AgentSettings
	// FirstName: the session's first name (FR-CONT-014).
	FirstName string
	// SessionId: the id of the session the agent's own hooks reported last in this run ("" before its first report):
	// what an autonomous mode must be set for (#2474).
	SessionId string
	// SignedOut: the run's state is an error its agent's own hook named a refused sign-in (AgentStateRequest.SignedOut).
	// It goes with that state: any other state clears it.
	SignedOut bool
	// NotifiedAt: when a turn-end notice (Codex's notify program) last came in this run, in Unix milliseconds (0: never).
	// It is no hook of the session's, so HookedAt does not count it; a Codex that only notifies is past the questions it
	// asks as it starts all the same (#3152).
	NotifiedAt int64
	// What the conversation view's message reads of how this run's states came (FR-CONV-003, #3070). HookedAt: when the
	// main session's own hooks last reported in this record (a sub-agent's report is not one), 0 before the first: a pane
	// that was hooked by an earlier run of the agent has none for this one. SessionStartAt: when the main session's start
	// was reported. StateByHook: State is what a hook of the main session reported, not a guess from keys or output.
	// StateAnswered: State is the idle that an Enter made out of a waiting state, so the agent may be working or ask
	// again: it is not a state to type into. StartKnown: Started is the start of the run itself (the command or the
	// process), not the moment a hook first reported. Answered: how many dialogs a person answered in the terminal and the
	// agent's own hook confirmed afterwards, which ends one permission request in flight each (keepawake/flight.go).
	// EndedAt: when the main session's hook last reported done or an error, 0 for none.
	HookedAt       int64
	SessionStartAt int64
	StateByHook    bool
	StateAnswered  bool
	StartKnown     bool
	Answered       int
	EndedAt        int64
	// AnswerKeyAt: when a key that may answer a dialog (Enter, Escape, Shift+Tab, Ctrl+C, a lone digit, y or n) was last typed
	// in Claude Code's terminal, 0 for never. It ends a request held beside its dialog at once (#3203), long before a hook
	// confirms the answer. HookSigns: the latest reports of its hooks that may end a request, the oldest first; never changed
	// in place.
	AnswerKeyAt int64
	HookSigns   []AgentHookSign
	// HeldState, HeldSince: the main session's own state and since when, while State says waiting for a permission request
	// that is still open in the terminal (#3203); "" when State is its own.
	HeldState string
	HeldSince int64
}

// OwnState is the main session's own state, and since when, whatever request another dialog waits for.
func (r AgentRunInfo) OwnState() (string, int64) {
	if r.HeldState != "" {
		return r.HeldState, r.HeldSince
	}
	return r.State, r.StateSince
}
