// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"path/filepath"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agenthook"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Agent integration at launch (FR-SHELL-036, DS-SHELL-045 to 048, FR-SHELL-038): in a local MoltenTerm terminal,
// `claude` and `codex` run MoltenTerm's launcher (pkg/molten/agentlaunch), which adds the hooks of this package (and
// Claude Code's status line relay, Codex's notify wrapper) for that run only, through the agent's own per-run
// settings. Nothing of the user's is written (NFR-SHELL-019). The
// launcher tells the pane's agent states what it added (DS-SHELL-051); these names are shared with wsh.

const (
	// Sent by the launcher before it starts the agent, on the agent states route.
	AgentIntegrationReportCommand = "moltenagentintegrationreport"
	// Asked by `molten agent integration status`: the report of the agent running in a block.
	AgentIntegrationStatusCommand = "moltenagentintegrationstatus"

	// What the SessionStart hook of an older agent-states.md runs; a configuration that runs it links its sessions
	// itself.
	agentSessionHookCommand = "molten agent session"
	ClaudeSessionHookEvent  = "SessionStart"

	// The one hook handler of both agents (#988): every state, session and sub-agent hook MoltenTerm gives runs it, and
	// it reads the event from the hook's input. A configuration that runs it is set up.
	agentHookCommand = "molten agent hook"
	// Claude Code's, byte for byte as agent-states.md shows it: an identical handler in the user's settings runs once.
	ClaudeStateHookCommand = `[ -n "$WAVETERM_BLOCKID" ] && molten agent hook --agent claude || true`
	// Codex's. Codex trusts a hook against the hash of its definition, so this text and its timeout must not change
	// from one run or version to the next: a change asks the developer to trust every state hook again in /hooks.
	CodexStateHookCommand = `[ -n "$WAVETERM_BLOCKID" ] && molten agent hook --agent codex || true`
	// Seconds: the handler waits 5 s at most for each of its (at most two) calls to wavesrv.
	CodexStateHookTimeout = 15
	// Kimi Code has no MoltenTerm launcher: this is the command of the qualified persistent config.toml block and manual recipe.
	KimiStateHookCommand = `[ -n "$WAVETERM_BLOCKID" ] && molten agent hook --agent kimi || true`
	KimiStateHookTimeout = 15

	// What the PermissionRequest hook runs (FR-SHELL-063, DS-SHELL-110): it answers allow while the pane's workspace
	// has its coffee on, nothing otherwise. A configuration that runs it answers its prompts itself.
	agentPermissionHookCommand  = "molten agent permission"
	ClaudePermissionHookCommand = `[ -n "$WAVETERM_BLOCKID" ] && molten agent permission --agent claude || true`
	ClaudePermissionHookEvent   = "PermissionRequest"
	// Seconds: the command waits 5 s at most for wavesrv unless the companion holds the request for the developer's
	// answer (#2474, keepawake.GateGrace plus the reply margin), which wavesrv does only while a window shows that
	// terminal's companion. Only a run whose report says HoldsApprovals got this budget: an older run keeps the hook it
	// started with. It is the budget of a Claude Code that is not known to draw its dialog while the hook waits
	// (ClaudeDialogBesideHookVersion): there, a long hold could leave the developer with no prompt at all.
	ClaudePermissionHookTimeout = 130
	// ClaudeDialogBesideHookVersion is the oldest Claude Code tried and seen to draw its permission dialog while the
	// PermissionRequest hook waits, in every permission mode, to take an allow the hook prints later, and to go on at
	// once with an answer typed in the terminal (#3203). Its documentation does not say since when, so an older version,
	// or one the launcher cannot tell, keeps the short budget and the hold that needs a window.
	ClaudeDialogBesideHookVersion = "2.1.358"
	// ClaudeHeldPermissionHookTimeout is that version's budget, in seconds: 12 hours, so that a request asked in the
	// evening is still there to answer the next morning. Claude Code documents no maximum (its default is 600), and the
	// hook costs one waiting process; past it the dialog is still in the terminal, and the card says so.
	ClaudeHeldPermissionHookTimeout = 12 * 60 * 60
	// PermissionHookMargin: what a hold leaves of the hook's budget for the reply and the print, so that the hook always
	// ends before its agent kills it.
	PermissionHookMargin = 3 * time.Second
	// Brokk's own session (#2257, OwnSessionEnvVar in its terminal): its requests wait for the developer's answer in
	// his layer, up to this budget.
	ClaudeOwnSessionPermissionHookTimeout = 600
	// OwnSessionEnvVar marks the terminal of MoltenTerm's own agent session (cmd:env of Brokk's block). It only
	// lengthens that terminal's own hook: wavesrv still checks the caller's block before keeping any request.
	OwnSessionEnvVar = "MOLTENTERM_OWN_SESSION"
	// Codex's PermissionRequest hook (FR-SHELL-064, DS-SHELL-113), the same answer. Codex trusts a hook against the
	// hash of its definition, so this text and its timeout must not change from one run or version to the next: a
	// change asks the developer to trust it again in /hooks.
	CodexPermissionHookCommand = `[ -n "$WAVETERM_BLOCKID" ] && molten agent permission --agent codex || true`
	CodexPermissionHookTimeout = 15
)

// CompanionPermissionGrace is how long a permission request waits for the developer's answer in the companion before it
// goes back to the agent's own prompt (#2474): at most this, and at most what the hook's budget allows (Codex's is the
// short one, which its trust in /hooks fixes).
const CompanionPermissionGrace = 2 * time.Minute

// Kinds of what the launcher adds to a run.
const (
	IntegrationStateHooks = "statehooks"
	IntegrationSession    = "sessionlink"
	IntegrationStatusLine = "statusline"
	// The molten-browser MCP server (FR-SHELL-037): added, or skipped as the user's own.
	IntegrationBrowser = "browser"
	// Claude Code's permission to read the pictures of `molten browser` (#3044): the folder MoltenTerm keeps them in, read
	// only, added to the run's settings so that the agent's own file reader does not stop at every screenshot.
	IntegrationBrowserPictures = "browserpictures"
	// Codex's notify, run through `molten agent notify` around the user's own (FR-SHELL-038).
	IntegrationNotify = "notify"
	// The PermissionRequest hook that answers the agent's prompts while a coffee holds (FR-SHELL-063).
	IntegrationCoffeeApproval = "coffeeapproval"
	// Codex's own terminal notifications for what waits for the user, sent as OSC 9 whatever the focus (#988).
	IntegrationNotifications = "notifications"
	// A project whose folder holds its code repository (FR-SHELL-105): the folder as an extra working directory, the
	// start note, and the run started in the repository (#1777).
	IntegrationProjectFolder = "projectfolder"
	IntegrationProjectNote   = "projectnote"
	IntegrationProjectStart  = "projectstart"
)

// IntegrationItem is one thing added to a run, or left out (Reason says why, in plain words). NameText and ReasonText
// are their codes for the companion (#656); the English is what `molten agent integration status` prints.
type IntegrationItem struct {
	Kind       string      `json:"kind"`
	Name       string      `json:"name"`
	NameText   *uimsg.Text `json:"nametext,omitempty"`
	Reason     string      `json:"reason,omitempty"`
	ReasonText *uimsg.Text `json:"reasontext,omitempty"`
}

// AgentIntegrationReport is what the launcher tells of one run. StepAside: nothing was added, and why.
type AgentIntegrationReport struct {
	BlockId  string `json:"blockid"`
	Agent    string `json:"agent"`
	RealPath string `json:"realpath"`
	Pid      int    `json:"pid,omitempty"`
	// ConfigDir is the configuration folder the run really uses (CLAUDE_CONFIG_DIR, CODEX_HOME, as the launcher sees them,
	// a typed CLAUDE_CONFIG_DIR=… claude included): "" when the variable is unset, so the agent's default folder. Nil for
	// an agent with no such variable and for a report from a launcher that did not say (#2687).
	ConfigDir *string `json:"configdir,omitempty"`
	Settings  string  `json:"settings,omitempty"`
	McpConfig string  `json:"mcpconfig,omitempty"`
	// Args: the arguments added before the user's when the run gets no file (Codex's -c overrides).
	Args    []string          `json:"args,omitempty"`
	Added   []IntegrationItem `json:"added,omitempty"`
	Skipped []IntegrationItem `json:"skipped,omitempty"`
	// TurnedOff: the skills and the MCP servers the developer turned off for this agent and the run was started without
	// (#3041); KeptOn: those the launcher could not turn off, with the reason.
	TurnedOff []AgentPartOff `json:"turnedoff,omitempty"`
	KeptOn    []AgentPartOff `json:"kepton,omitempty"`
	// HoldsApprovals: the run's PermissionRequest hook has the budget to wait for the developer's answer in the companion
	// (#2474). Set by the launcher; a run started before it existed, or whose hook is the user's own, has none.
	HoldsApprovals bool `json:"holdsapprovals,omitempty"`
	// ApprovalBudget: the seconds the run's settings give that hook when its dialog stays in the terminal while the hook
	// waits (#3203), so that a permission request is held with no window showing the terminal. 0: held only while one does.
	ApprovalBudget int `json:"approvalbudget,omitempty"`
	// ReadsPrompt: the run's editor is MoltenTerm's helper, so its prompt can be read and rewritten (#3197). A run started
	// before it existed has none.
	ReadsPrompt bool `json:"readsprompt,omitempty"`
	// Generation: the number of what the launcher gave the run (agentlaunch.Generation, #3240). A run started before it
	// existed has none.
	Generation int    `json:"generation,omitempty"`
	StepAside  string `json:"stepaside,omitempty"`
	// StepAsideText: StepAside's code for the companion (#656).
	StepAsideText *uimsg.Text `json:"stepasidetext,omitempty"`
	// At, in Unix milliseconds: set by wavesrv when it receives the report.
	At int64 `json:"at,omitempty"`
}

// ReportsStates tells whether what was added reports the agent's states (Claude Code's hooks, Codex's notify
// wrapper): the hook setup offer then has nothing to bring. A run that only got the browser server still gets it.
func (r AgentIntegrationReport) ReportsStates() bool {
	if !r.Integrated() {
		return false
	}
	for _, it := range r.Added {
		if it.Kind == IntegrationStateHooks || it.Kind == IntegrationNotify {
			return true
		}
	}
	return false
}

// RelaysStatusLine tells whether the run got the status line relay, which gives the plan usage gauges their values:
// the companion then has no setup to show (FR-SHELL-040-AC6).
func (r AgentIntegrationReport) RelaysStatusLine() bool {
	if !r.Integrated() {
		return false
	}
	for _, it := range r.Added {
		if it.Kind == IntegrationStatusLine {
			return true
		}
	}
	return false
}

// Integrated tells whether anything was added to the run.
func (r AgentIntegrationReport) Integrated() bool {
	return r.StepAside == "" && len(r.Added) > 0
}

// What a running agent's integration is, for the share menu and the settings (#947): RunIntegration* says whether
// the run got MoltenTerm's integration, RunBrowser* whether it got the browser server.
const (
	AgentIntegrationRunsCommand = "moltenagentintegrationruns"

	RunIntegrationOn      = "on"
	RunIntegrationOff     = "off"
	RunIntegrationUnknown = "unknown"

	RunBrowserAdded   = "added"
	RunBrowserSkipped = "skipped"
	RunBrowserNone    = "none"
	RunBrowserUnknown = "unknown"
)

// AgentIntegrationRun is one running agent's integration. Must match frontend/moltenterm-shell/agent-integration-runs.ts.
type AgentIntegrationRun struct {
	BlockId     string `json:"blockid"`
	Agent       string `json:"agent"`
	Integration string `json:"integration"`
	Browser     string `json:"browser"`
	// BrowserReason: why the launcher left the browser server out (Browser skipped), in English and by its code.
	BrowserReason     string      `json:"browserreason,omitempty"`
	BrowserReasonText *uimsg.Text `json:"browserreasontext,omitempty"`
	// The account the run really uses (FR-ACCT-007, #2687): the folder its launcher reported mapped to an account, or the
	// account its shell started on when no launcher reported. AccountUnknown: a folder that matches no account.
	AccountId      string `json:"accountid,omitempty"`
	ConfigDir      string `json:"configdir,omitempty"`
	AccountSource  string `json:"accountsource,omitempty"`
	AccountUnknown bool   `json:"accountunknown,omitempty"`
}

type AgentIntegrationRuns struct {
	Runs []AgentIntegrationRun `json:"runs"`
}

// RunOfReport is what a launcher's report tells of its run.
func RunOfReport(r AgentIntegrationReport) AgentIntegrationRun {
	rtn := AgentIntegrationRun{BlockId: r.BlockId, Agent: r.Agent, Integration: RunIntegrationOff, Browser: RunBrowserNone}
	if !r.Integrated() {
		return rtn
	}
	rtn.Integration = RunIntegrationOn
	for _, it := range r.Added {
		if it.Kind == IntegrationBrowser {
			rtn.Browser = RunBrowserAdded
			return rtn
		}
	}
	for _, it := range r.Skipped {
		if it.Kind == IntegrationBrowser {
			rtn.Browser = RunBrowserSkipped
			rtn.BrowserReason = it.Reason
			rtn.BrowserReasonText = it.ReasonText
		}
	}
	return rtn
}

type AgentIntegrationStatusRequest struct {
	BlockId string `json:"blockid"`
}

// AgentIntegrationStatus answers `molten agent integration status`: Found is false when no launcher reported for the
// agent that runs in the block now.
type AgentIntegrationStatus struct {
	Found  bool                    `json:"found"`
	Report *AgentIntegrationReport `json:"report,omitempty"`
}

// AgentHookEntry is one of the hooks MoltenTerm gives an agent for its states, its session and its sub-agents.
type AgentHookEntry struct {
	Event string
	// Matcher: what the hook's group matches, "" for every occurrence (Notification: the types that wait, #784).
	Matcher string
	Command string
	// Timeout in seconds, 0 for the agent's default.
	Timeout int
}

// The hook events Claude Code and Codex share, in the order agent-states.md lists them. Codex has no Notification
// event: its waiting comes from its PermissionRequest hook and its terminal notifications (FR-SHELL-038).
var agentHookEvents = []string{
	agenthook.HookEventSessionStart, agenthook.HookEventUserPromptSubmit, agenthook.HookEventPostToolUse,
	agenthook.HookEventNotification, agenthook.HookEventStop, agenthook.HookEventSubagentStart, agenthook.HookEventSubagentStop,
}

// Kimi Code 2.6.3's documented observation events, unchanged in 2.7.2 (#2543). PermissionRequest is observation-only there, so this handler only
// reports the wait; it never answers it. Unknown events remain a no-op in agenthook.RunHookEvent.
var kimiHookEvents = []string{
	agenthook.HookEventSessionStart, agenthook.HookEventUserPromptSubmit, agenthook.HookEventPostToolUse,
	agenthook.HookEventPostToolUseFailed, agenthook.HookEventPermissionRequest, agenthook.HookEventPermissionResult,
	agenthook.HookEventStop, agenthook.HookEventStopFailure, agenthook.HookEventInterrupt,
	agenthook.HookEventSubagentStart, agenthook.HookEventSubagentStop,
}

// AgentStateHooks lists the hooks of agent-states.md for an agent (claude, codex), nil for another: one command for
// every event, the launcher's and the setup offer's alike, so a pasted copy is the same handler.
func AgentStateHooks(agent string) []AgentHookEntry {
	var command string
	timeout := 0
	events := agentHookEvents
	switch agent {
	case AgentIdClaude:
		command = ClaudeStateHookCommand
	case AgentIdCodex:
		command, timeout = CodexStateHookCommand, CodexStateHookTimeout
	case AgentIdKimi:
		command, timeout, events = KimiStateHookCommand, KimiStateHookTimeout, kimiHookEvents
	default:
		return nil
	}
	var rtn []AgentHookEntry
	for _, event := range events {
		entry := AgentHookEntry{Event: event, Command: command, Timeout: timeout}
		if event == agenthook.HookEventNotification {
			if agent != AgentIdClaude {
				continue
			}
			entry.Matcher = agenthook.ClaudeWaitingNotificationMatcher
		}
		rtn = append(rtn, entry)
	}
	return rtn
}

// IsAgentStateHookCommand tells whether a hook command reports agent states (`molten agent hook`, or any variant of
// an older agent-states.md's `molten agent state`).
func IsAgentStateHookCommand(command string) bool {
	return strings.Contains(command, agentStateHookCommand) || strings.Contains(command, agentHookCommand)
}

// AgentStateHookCovers tells whether a user's hook command for an event reports what MoltenTerm's own would, so the
// launcher leaves the event to it. An older `molten agent state` on Claude Code's PostToolUse or Stop does not: it
// never reads the hook's input, where a command left running in the background and the transcript telling its end
// are (#2140), so MoltenTerm's handler runs next to it.
func AgentStateHookCovers(agent string, event string, command string) bool {
	if agent == AgentIdClaude && (event == agenthook.HookEventPostToolUse || event == agenthook.HookEventStop) {
		return strings.Contains(command, agentHookCommand)
	}
	return IsAgentStateHookCommand(command)
}

// IsAgentHookCommand tells whether a hook command runs `molten agent hook`, the handler of every event.
func IsAgentHookCommand(command string) bool {
	return strings.Contains(command, agentHookCommand)
}

// IsAgentSessionHookCommand tells whether a hook command links the session (`molten agent hook`, or an older
// `molten agent session`).
func IsAgentSessionHookCommand(command string) bool {
	return strings.Contains(command, agentSessionHookCommand) || strings.Contains(command, agentHookCommand)
}

// IsAgentPermissionHookCommand tells whether a hook command answers permission requests through MoltenTerm.
func IsAgentPermissionHookCommand(command string) bool {
	return strings.Contains(command, agentPermissionHookCommand)
}

// HasCoffeeApproval tells whether the run got the PermissionRequest hook of the coffee approvals.
func (r AgentIntegrationReport) HasCoffeeApproval() bool {
	if r.StepAside != "" {
		return false
	}
	for _, it := range r.Added {
		if it.Kind == IntegrationCoffeeApproval {
			return true
		}
	}
	return false
}

// CanHoldApprovals tells whether the run's hook may wait for the developer's answer in the companion (#2474).
func (r AgentIntegrationReport) CanHoldApprovals() bool {
	return r.StepAside == "" && r.HoldsApprovals && r.HasCoffeeApproval()
}

// ApprovalHoldWithoutWindow is the longest a permission request of the run is held whether or not a window shows the
// terminal (#3203), 0 for a run that needs one.
func (r AgentIntegrationReport) ApprovalHoldWithoutWindow() time.Duration {
	if r.Agent != AgentIdClaude || !r.CanHoldApprovals() {
		return 0
	}
	return max(time.Duration(r.ApprovalBudget)*time.Second-PermissionHookMargin, 0)
}

// CoffeeApprovalSkipped is why the launcher left the hook out of the run, "" when it did not say.
func (r AgentIntegrationReport) CoffeeApprovalSkipped() string {
	if r.StepAside != "" {
		return r.StepAside
	}
	for _, it := range r.Skipped {
		if it.Kind == IntegrationCoffeeApproval {
			return it.Reason
		}
	}
	return ""
}

// CoffeeApprovalSkippedText is CoffeeApprovalSkipped's code, nil when it has none.
func (r AgentIntegrationReport) CoffeeApprovalSkippedText() *uimsg.Text {
	if r.StepAside != "" {
		return r.StepAsideText
	}
	for _, it := range r.Skipped {
		if it.Kind == IntegrationCoffeeApproval {
			return it.ReasonText
		}
	}
	return nil
}

// IsStatusLineRelayCommand tells whether a status line command already runs the relay.
func IsStatusLineRelayCommand(command string) bool {
	return strings.Contains(command, agentStatusLineRelay)
}

// ClaudeConfigDir is Claude Code's user folder: CLAUDE_CONFIG_DIR, else ~/.claude.
func ClaudeConfigDir(env AgentEnv) string {
	return claudeConfigDir(env)
}

// ClaudeManagedSettingsPath is the managed settings file an administrator may deploy.
func ClaudeManagedSettingsPath() string {
	return claudeManagedSettings()
}

// ClaudeSettingsLevel is one settings file Claude Code may read, with its level: user, project or local.
type ClaudeSettingsLevel struct {
	Path  string
	Level string
}

const (
	ClaudeLevelUser    = "user"
	ClaudeLevelProject = "project"
	ClaudeLevelLocal   = "local"
)

// ClaudeUserProjectLocalFiles lists the user, project and local settings of a session started in cwd, highest level
// first: the project's local then shared files (nearest folder first), then the user's.
func ClaudeUserProjectLocalFiles(env AgentEnv, cwd string) []ClaudeSettingsLevel {
	var rtn []ClaudeSettingsLevel
	all := claudeSettingsFiles(env, cwd)
	if len(all) > 3 {
		project := all[3:]
		for i := 0; i+1 < len(project); i += 2 {
			rtn = append(rtn, ClaudeSettingsLevel{Path: project[i+1], Level: ClaudeLevelLocal}, ClaudeSettingsLevel{Path: project[i], Level: ClaudeLevelProject})
		}
	}
	userDir := claudeConfigDir(env)
	return append(rtn,
		ClaudeSettingsLevel{Path: filepath.Join(userDir, "settings.local.json"), Level: ClaudeLevelUser},
		ClaudeSettingsLevel{Path: filepath.Join(userDir, "settings.json"), Level: ClaudeLevelUser})
}

// DisplayHomePath shows a path under the home folder with ~.
func DisplayHomePath(env AgentEnv, path string) string {
	return displayHomePath(env, path)
}

// CodexHome is Codex's user folder: CODEX_HOME, else ~/.codex.
func CodexHome(env AgentEnv) string {
	return codexHome(env)
}

// GuideProfileOfAgent maps an agent id (claude) to the profile of its molten guides (claude-code), or "".
func GuideProfileOfAgent(agent string) string {
	return guideProfileOfAgent(agent)
}
