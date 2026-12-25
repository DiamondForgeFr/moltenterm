// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentcontinuity

import (
	"fmt"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The compatibility matrix (FR-AGC-001, DS-AGC-001): for every known agent, how each MoltenTerm feature works with
// it. The capabilities above say what the agent's CLI offers; the features say what MoltenTerm does with them. Both
// are declared by the agent's adapter, or by its PlannedAgent entry while it has none, and checked together when the
// registry is built: this is the one list the CLI, the route and the interface read (no second table elsewhere).
// Source of the cells: the audit of #1681 (develop 389f41535); a live run (FR-AGC-007) will date each cell with the
// agent version and model it was checked with.

// MatrixAsOf is when the matrix was last checked against the code and the agents' documentation (NFR-AGC-002).
const MatrixAsOf = "2026-12-26"

// TriedAsOf is when the tried levels below were last written by hand (FR-AGC-001, #2167). It is the developer's own
// experience with each agent, not something the code measures: change it with the levels.
const TriedAsOf = "2026-11-10"

// How much an agent has been tried with MoltenTerm.
const (
	// TriedDaily: used every day while MoltenTerm is built.
	TriedDaily = "daily"
	// TriedTested: tried, less than the daily one.
	TriedTested = "tested"
	// TriedLittle: set up and detected, but little used so far.
	TriedLittle = "little"
)

var validTried = []string{TriedDaily, TriedTested, TriedLittle}

// TriedLevels is how much each registered agent has been tried, by agent id. Every agent of the registry has one,
// adapter or not (checkTried refuses the registry otherwise): a new agent cannot ship without saying so.
var TriedLevels = map[string]string{
	molten.AgentIdClaude:      TriedDaily,
	molten.AgentIdCodex:       TriedTested,
	molten.AgentIdGemini:      TriedLittle,
	molten.AgentIdKimi:        TriedLittle,
	molten.AgentIdQwen:        TriedLittle,
	molten.AgentIdOpenCode:    TriedLittle,
	molten.AgentIdAntigravity: TriedLittle,
	molten.AgentIdCopilot:     TriedLittle,
	molten.AgentIdCursor:      TriedLittle,
	molten.AgentIdGrok:        TriedLittle,
	molten.AgentIdVibe:        TriedLittle,
}

// How a feature works with an agent.
const (
	// LevelNative: through the agent's own hooks or files, wired by MoltenTerm.
	LevelNative = "native"
	// LevelAdapted: through launch options, a translated format or a workaround.
	LevelAdapted = "adapted"
	// LevelProcessOnly: MoltenTerm knows the agent only from its process or its terminal.
	LevelProcessOnly = "process-only"
	LevelNone        = "none"
)

// Why a feature is not native.
const (
	ReasonNoAdapter       = "noadapter"
	ReasonNoHooks         = "nohooks"
	ReasonNoMcp           = "nomcp"
	ReasonNoSkills        = "noskills"
	ReasonNotDetected     = "notdetected"
	ReasonAgentSpecific   = "agentspecific"
	ReasonModelUnverified = "modelunverified"
	// ReasonProvider: the agent runs behind another provider, which does not offer it (FR-AGC-008).
	ReasonProvider = "provider"
)

// The MoltenTerm features of the matrix (the rows of the #1681 audit).
const (
	FeatDetect       = "detect"
	FeatState        = "state"
	FeatHooksOffer   = "hooksoffer"
	FeatLauncher     = "launcher"
	FeatUsage        = "usage"
	FeatStatusLine   = "statusline"
	FeatApprovals    = "approvals"
	FeatTurnNotify   = "turnnotify"
	FeatBrowserMcp   = "browsermcp"
	FeatInstructions = "instructions"
	FeatHandoff      = "handoff"
	FeatSignature    = "signature"
	FeatMaterials    = "materials"
	FeatFilePanel    = "filepanel"
	FeatGuides       = "guides"
	FeatModParts     = "modparts"
	FeatResume       = "resume"
	FeatBriefing     = "briefing"
	FeatEffort       = "effort"
	FeatCommands     = "commands"
	FeatCompanion    = "companion"
	// The conversation view (FR-CONV-001..004, epic #3067): reading the session, answering from it, writing from it.
	FeatConversation       = "conversation"
	FeatConversationAnswer = "conversationanswer"
	FeatConversationWrite  = "conversationwrite"
	FeatRunner             = "runner"
	FeatBrokkSignIn        = "brokksignin"
	FeatReviewSession      = "reviewsession"
	FeatOnboarding         = "onboarding"
	FeatWorktreeName       = "worktreename"
	FeatTermCopy           = "termcopy"
	FeatBusyClose          = "busyclose"
	FeatFileGive           = "filegive"
)

var validLevels = []string{LevelNative, LevelAdapted, LevelProcessOnly, LevelNone}
var validReasons = []string{ReasonNoAdapter, ReasonNoHooks, ReasonNoMcp, ReasonNoSkills, ReasonNotDetected, ReasonAgentSpecific, ReasonModelUnverified, ReasonProvider}

// FeatureInfo is one MoltenTerm feature. Requires: the agent capabilities it cannot be native or adapted without.
type FeatureInfo struct {
	Id       string   `json:"id"`
	Name     string   `json:"name"`
	Requires []string `json:"requires,omitempty"`
}

// AllFeatures lists the features in the order molten agent list --features shows them.
var AllFeatures = []FeatureInfo{
	{Id: FeatDetect, Name: "Process detection"},
	{Id: FeatState, Name: "Precise state (working, waiting, done)", Requires: []string{CapHooks}},
	{Id: FeatHooksOffer, Name: "Set up hooks offer", Requires: []string{CapHooks}},
	{Id: FeatLauncher, Name: "Launcher integration, nothing of the user's edited"},
	{Id: FeatUsage, Name: "Plan usage gauges", Requires: []string{CapQuota}},
	{Id: FeatStatusLine, Name: "Status line relay", Requires: []string{CapHooks}},
	{Id: FeatApprovals, Name: "Coffee approvals (answer permissions)", Requires: []string{CapHooks}},
	{Id: FeatTurnNotify, Name: "End of turn notification", Requires: []string{CapHooks}},
	{Id: FeatBrowserMcp, Name: "molten-browser MCP server (browser, list_agents, send_to_agent): an adapter of the molten browser commands", Requires: []string{CapMcp}},
	{Id: FeatInstructions, Name: "MoltenTerm instructions: who the agent is (first name, signature) at every start by the SessionStart hook; materials, files and bookmarks by the MCP server or the mt-browser skill", Requires: []string{CapHooks}},
	{Id: FeatHandoff, Name: "Handoffs and first names"},
	{Id: FeatSignature, Name: "Commit and PR signature"},
	{Id: FeatMaterials, Name: "Materials (molten material add)"},
	{Id: FeatFilePanel, Name: "Driven file panel (molten files)"},
	{Id: FeatGuides, Name: "/mt-morph, mods, /mt-pipeline, /mt-bug, /mt-browser"},
	{Id: FeatModParts, Name: "Agent parts of a mod"},
	{Id: FeatResume, Name: "Linked session, resume, Continue with", Requires: []string{CapResume}},
	{Id: FeatBriefing, Name: "Briefing at launch", Requires: []string{CapBriefing}},
	{Id: FeatEffort, Name: "Effort and model", Requires: []string{CapModels}},
	{Id: FeatCommands, Name: "Agent commands and permission modes"},
	{Id: FeatCompanion, Name: "Companion (session, recap, sub-agents)", Requires: []string{CapTranscript}},
	{Id: FeatConversation, Name: "Conversation view: the session read from its transcript, in the terminal's place", Requires: []string{CapTranscript}},
	{Id: FeatConversationAnswer, Name: "Conversation view: answering the agent's permission requests and questions", Requires: []string{CapHooks}},
	{Id: FeatConversationWrite, Name: "Conversation view: writing a message to the agent, typed into its terminal behind the checks of its state"},
	{Id: FeatRunner, Name: "Agent that runs tasks (AI review, release notes, Mission Control)", Requires: []string{CapInitialPrompt}},
	{Id: FeatBrokkSignIn, Name: "Brokk says when his agent must be signed in again, and opens its sign-in (the agent's own error record or documented status command)"},
	{Id: FeatReviewSession, Name: "Review session (molten-review MCP, read-only)", Requires: []string{CapMcp}},
	{Id: FeatOnboarding, Name: "First-run card and install"},
	{Id: FeatWorktreeName, Name: "Agent name in a worktree"},
	{Id: FeatTermCopy, Name: "Copy from the terminal"},
	{Id: FeatBusyClose, Name: "Busy agent guard on close"},
	{Id: FeatFileGive, Name: "Files given from the file panel, typed into the prompt with the developer's instruction"},
}

// FeatureSupport is one cell. Reason: why it is not native (required for process-only and none); Note: how it works
// or what is missing (required for adapted); Adapter: the code that delivers it, relative to pkg/molten (FS/ is
// frontend/moltenterm-shell); Issue: the ticket that changes it.
type FeatureSupport struct {
	Level   string `json:"level"`
	Reason  string `json:"reason,omitempty"`
	Note    string `json:"note,omitempty"`
	Adapter string `json:"adapter,omitempty"`
	Issue   string `json:"issue,omitempty"`
}

// AgentFeatures is one agent's row. Adapter: the agent has an agentcontinuity adapter. Profile: its guide and catalog
// profile id (molten.AgentProfiles, the onboarding catalog), which differs from Id for some agents ("claude-code");
// GuideCall: how the agent calls a molten guide, {name} the guide's name (FR-AGC-003: the interface reads both here).
// Command: the program that starts it, which tells the agent of a launcher preset (FR-AGC-004). Tried: how much the
// agent has been tried with MoltenTerm (TriedLevels), dated by FeatureMatrix.TriedAsOf.
type AgentFeatures struct {
	Id        string                    `json:"id"`
	Name      string                    `json:"name"`
	Adapter   bool                      `json:"adapter"`
	Profile   string                    `json:"profile,omitempty"`
	Command   string                    `json:"command,omitempty"`
	GuideCall string                    `json:"guidecall,omitempty"`
	Tried     string                    `json:"tried,omitempty"`
	Features  map[string]FeatureSupport `json:"features"`
}

// ProviderFeatures is the row of an agent run behind another provider (FR-AGC-008 AC-3): Claude Code talking to GLM
// or MiniMax through ANTHROPIC_BASE_URL. Agent is the agent's row it starts from, Provider the name
// molten.AgentProviders gives; the cells say what is wrong or missing behind that provider.
type ProviderFeatures struct {
	Agent    string                    `json:"agent"`
	Provider string                    `json:"provider"`
	Name     string                    `json:"name"`
	Features map[string]FeatureSupport `json:"features"`
}

// FeatureMatrix is what molten agent list --features --json prints and the molten:agentfeatures route answers.
// Providers: the rows of agents run behind another provider, apart from Agents so that no list offers them as agents.
// TriedAsOf: when the agents' tried levels were written, which is not AsOf.
type FeatureMatrix struct {
	AsOf      string             `json:"asof"`
	TriedAsOf string             `json:"triedasof,omitempty"`
	Features  []FeatureInfo      `json:"features"`
	Agents    []AgentFeatures    `json:"agents"`
	Providers []ProviderFeatures `json:"providers,omitempty"`
}

// FindFeature returns a feature of AllFeatures, or nil.
func FindFeature(id string) *FeatureInfo {
	for i := range AllFeatures {
		if AllFeatures[i].Id == id {
			return &AllFeatures[i]
		}
	}
	return nil
}

// Matrix is every known agent's row: the adapters in registration order, then the planned agents.
func (r *Registry) Matrix() FeatureMatrix {
	rtn := FeatureMatrix{AsOf: MatrixAsOf, TriedAsOf: TriedAsOf, Features: slices.Clone(AllFeatures)}
	for _, a := range r.Adapters() {
		row := AgentFeatures{Id: a.Id(), Name: a.Name(), Adapter: true, Tried: TriedLevels[a.Id()], Features: a.Features()}
		rtn.Agents = append(rtn.Agents, withGuideProfile(row, a.Executable()))
	}
	for _, p := range PlannedAgents {
		row := AgentFeatures{Id: p.Id, Name: p.Name, Tried: TriedLevels[p.Id], Features: copyFeatures(p.Features)}
		rtn.Agents = append(rtn.Agents, withGuideProfile(row, p.Executable))
	}
	for _, p := range ProviderRows {
		if a := r.Find(p.Agent); a != nil {
			rtn.Providers = append(rtn.Providers, providerRow(a, p.Provider))
		}
	}
	return rtn
}

// withGuideProfile sets the agent's program and finds its guide profile by it, the one name both lists share.
func withGuideProfile(row AgentFeatures, executable string) AgentFeatures {
	row.Command = executable
	for _, p := range molten.AgentProfiles {
		if executable == "" || p.Executable != executable {
			continue
		}
		row.Profile = p.Id
		row.GuideCall, _, _ = strings.Cut(p.Invocation, " ")
		return row
	}
	return row
}

// checkFeatures refuses a row that leaves a feature out, declares an unknown one, level or reason, misses the reason,
// note or adapter its level needs, or makes a feature work without a capability it requires. caps is nil for a
// planned agent, which has no adapter and so nothing native.
func checkFeatures(id string, features map[string]FeatureSupport, caps map[string]Capability) error {
	for _, info := range AllFeatures {
		f, ok := features[info.Id]
		if !ok {
			return fmt.Errorf("agent %s: feature %s not declared", id, info.Id)
		}
		if !slices.Contains(validLevels, f.Level) {
			return fmt.Errorf("agent %s: feature %s has level %q", id, info.Id, f.Level)
		}
		if f.Reason != "" && !slices.Contains(validReasons, f.Reason) {
			return fmt.Errorf("agent %s: feature %s has reason %q", id, info.Id, f.Reason)
		}
		if (f.Level == LevelProcessOnly || f.Level == LevelNone) && f.Reason == "" {
			return fmt.Errorf("agent %s: feature %s is %s without a reason", id, info.Id, f.Level)
		}
		if f.Level == LevelAdapted && strings.TrimSpace(f.Note) == "" {
			return fmt.Errorf("agent %s: feature %s is adapted without a note", id, info.Id)
		}
		if f.Level != LevelNone && strings.TrimSpace(f.Adapter) == "" {
			return fmt.Errorf("agent %s: feature %s is %s without its adapter code", id, info.Id, f.Level)
		}
		if caps == nil && f.Level == LevelNative {
			return fmt.Errorf("agent %s: feature %s is native but the agent has no adapter", id, info.Id)
		}
		if f.Level != LevelNative && f.Level != LevelAdapted {
			continue
		}
		for _, req := range info.Requires {
			if caps != nil && caps[req].Support == SupportUnavailable {
				return fmt.Errorf("agent %s: feature %s is %s but capability %s is unavailable", id, info.Id, f.Level, req)
			}
		}
	}
	if len(features) != len(AllFeatures) {
		return fmt.Errorf("agent %s: unknown features declared", id)
	}
	return nil
}

func copyFeatures(features map[string]FeatureSupport) map[string]FeatureSupport {
	rtn := make(map[string]FeatureSupport, len(features))
	for k, v := range features {
		rtn[k] = v
	}
	return rtn
}

// plannedFeatures is a planned agent's row: the cells given, every other feature none for want of an adapter.
func plannedFeatures(cells map[string]FeatureSupport) map[string]FeatureSupport {
	rtn := make(map[string]FeatureSupport, len(AllFeatures))
	for _, info := range AllFeatures {
		rtn[info.Id] = FeatureSupport{Level: LevelNone, Reason: ReasonNoAdapter}
	}
	for k, v := range cells {
		rtn[k] = v
	}
	return rtn
}

// Brokk starts only an agent that has a read-only non-interactive form (agentchoice.QuickPrintArgv: Claude Code and Codex),
// so no other agent is ever his, and nothing reads whether it is signed out (FR-BOSS-018, AC-7).
var notBrokksAgent = FeatureSupport{Level: LevelNone, Reason: ReasonAgentSpecific, Note: "Brokk never starts this agent (it has no read-only non-interactive form), so there is no sign-out of his to recognise"}

// Cells every agent known from its process shares, adapter or not.
var processDetected = FeatureSupport{Level: LevelProcessOnly, Reason: ReasonNoAdapter, Note: "process name and path hints of molten.AgentKinds", Adapter: "agentstate.go (AgentKinds), agentproc.go"}
var processState = FeatureSupport{Level: LevelProcessOnly, Reason: ReasonNoHooks, Note: "working and idle from the terminal's activity; molten agent state --agent <id> also accepts it", Adapter: "attention/procwatch.go"}
var processHandoff = FeatureSupport{Level: LevelProcessOnly, Reason: ReasonNoMcp, Note: "receives a brief typed into its terminal; sends only with molten agent send", Adapter: "agenthandoff/brief.go"}
var processWorktreeName = FeatureSupport{Level: LevelProcessOnly, Reason: ReasonNoAdapter, Note: "named from its process", Adapter: "agentstate.go, mission/upcoming_attribution.go"}
var shellBusyClose = FeatureSupport{Level: LevelProcessOnly, Reason: ReasonNoHooks, Note: "the shell integration's running command; works for any program", Adapter: "FS/busy-close-model.ts"}

// fileGive is one cell for every agent MoltenTerm can type into: the same message, typed by the same guarded path
// (a bracketed paste with no key in it), whatever the agent; only the agent's own prompt rules (its shell mode) differ,
// and termupdate owns them. An agent with no adapter is never typed into, so its cell is none.
var fileGive = FeatureSupport{Level: LevelAdapted, Note: "the files' paths and the developer's instruction are typed into the prompt as one paste, the same text and the same checks for every agent with an adapter; the agent's own prompt rules (its shell mode, an unsent draft) decide whether it is also sent", Adapter: "filegive/filegive.go, termupdate/shareline.go"}

var claudeFeatures = map[string]FeatureSupport{
	FeatDetect:             {Level: LevelNative, Note: "process name, versioned binary path", Adapter: "agentstate.go (AgentKinds), agentproc.go"},
	FeatState:              {Level: LevelNative, Note: "SessionStart, UserPromptSubmit, PostToolUse, Notification, Stop and Subagent hooks", Adapter: "agentintegration.go, agenthook/hook.go"},
	FeatHooksOffer:         {Level: LevelNative, Note: "snippet for ~/.claude/settings.json", Adapter: "agenthooks.go, attention/agenthookoffer.go"},
	FeatLauncher:           {Level: LevelNative, Note: "--settings and --mcp-config for the run", Adapter: "agentlaunch/claude.go, agentlaunch/claudemcp.go"},
	FeatUsage:              {Level: LevelNative, Note: "status line rate_limits, then OAuth usage", Adapter: "usage/claudestatusline.go, usage/adapters.go"},
	FeatStatusLine:         {Level: LevelNative, Note: "statusLine wrapped by molten agent statusline -- <cmd>", Adapter: "agentstatusline.go, agentlaunch/claude.go"},
	FeatApprovals:          {Level: LevelNative, Note: "PermissionRequest hook to molten agent permission", Adapter: "agentintegration.go, keepawake/approve.go"},
	FeatTurnNotify:         {Level: LevelNative, Note: "Stop and Notification hooks", Adapter: "cmd/wsh/cmd/wshcmd-molten-agentnotify.go"},
	FeatBrowserMcp:         {Level: LevelAdapted, Note: "stdio server molten mcp browser added for the run with --mcp-config; every tool is also a molten browser command, which carries on when the server dropped (a stdio server that stopped is not restarted)", Adapter: "mcpbrowser/agenttools.go, mcpbrowser/cli.go, agentlaunch/claudemcp.go"},
	FeatInstructions:       {Level: LevelAdapted, Note: "who the agent is (its first name, read with molten agent whoami, and how it signs) is said by the SessionStart hook of the run's --settings at every start, with no MCP server and no skill to load; the name itself comes with the server's instructions, since it is given once the agent started; materials, files and bookmarks come with the server's instructions, or from the mt-browser skill when the server dropped; no hook when disableAllHooks or managed hooks only", Adapter: "agenthook/planreminder.go (IdentityReminder), agentlaunch/claude.go, mcpbrowser/agenttools.go (AgentInstructions), agentdocs/mt-browser.md"},
	FeatHandoff:            {Level: LevelNative, Note: "send through the MCP or molten agent send; the brief is typed into the receiver's terminal", Adapter: "agenthandoff/brief.go, agentnames/agentnames.go"},
	FeatSignature:          {Level: LevelAdapted, Note: "molten agent whoami --trailer and sign-pr, which the SessionStart hook tells the agent at every start; model and effort from the companion", Adapter: "agentsign/agentsign.go, agenthook/planreminder.go"},
	FeatMaterials:          {Level: LevelAdapted, Note: "molten material add, known from the MCP instructions", Adapter: "materials/guard.go"},
	FeatFilePanel:          {Level: LevelAdapted, Note: "molten files, known from the guides and the MCP instructions", Adapter: "cmd/wsh/cmd/wshcmd-molten-files.go, filesearch"},
	FeatGuides:             {Level: LevelNative, Note: "Claude skills (/mt-morph)", Adapter: "agents.go, agentguides.go"},
	FeatModParts:           {Level: LevelNative, Note: "CLAUDE_CODE_PLUGIN_DIRS, .claude-plugin", Adapter: "agentparts/agentparts.go"},
	FeatResume:             {Level: LevelNative, Note: "--resume <id>, --continue", Adapter: "agentcontinuity/claude.go, companion/resume.go"},
	FeatBriefing:           {Level: LevelNative, Note: "--append-system-prompt-file", Adapter: "agentcontinuity/claude.go"},
	FeatEffort:             {Level: LevelNative, Note: "types /effort; Claude's models", Adapter: "agentcontinuity/effort.go, termupdate/agenteffort.go"},
	FeatCommands:           {Level: LevelNative, Note: "command table and permission modes", Adapter: "FS/command-panel/agent-commands.ts, termupdate/agentinputwatch.go"},
	FeatCompanion:          {Level: LevelNative, Note: "transcripts in ~/.claude/projects", Adapter: "companion/adapter.go, companion/roots.go"},
	FeatConversation:       {Level: LevelNative, Note: "the transcript's records are the view's turns, read to their end and paged", Adapter: "companion/conversation.go, companion/timeline.go, companion/claude.go"},
	FeatConversationAnswer: {Level: LevelNative, Note: "a permission request and AskUserQuestion are held for the view by the PermissionRequest hook of the run, which the developer's answer or the terminal ends; 'Answer in the terminal' is always there", Adapter: "keepawake/gate.go, keepawake/gateroute.go, keepawake/approveroute.go"},
	FeatConversationWrite:  {Level: LevelAdapted, Note: "typed into the terminal behind six checks read again before each key (foreground run, state, no dialog, no work unless it queues, empty prompt, no request in flight or menu open); its commands are the table of its documentation, never run on a real session before experiment E5 of #3070", Adapter: "termupdate/conversation.go, termupdate/agentinputwatch.go"},
	FeatRunner:             {Level: LevelNative, Note: "claude -p", Adapter: "agentchoice/agentchoice.go"},
	FeatBrokkSignIn:        {Level: LevelNative, Note: "two records, both read from Claude Code's documentation of 2026-12-26 and not yet measured on a real signed-out session: the StopFailure hook's error type authentication_failed (any other type, an answer's words or silence are never taken for a sign-out), and claude auth status, whose exit code 1 is not logged in and 0 always logged in (its output is never kept); a start is refused only when the status says it in wavesrv's environment and again run the way his terminal runs the agent, so a token or key exported by his startup files is never refused; the sign-in opened is the account of his session (FR-ACCT-002)", Adapter: "agenthook/signedout.go, onboarding/signinverdict.go, brokksession/signedout.go"},
	FeatReviewSession:      {Level: LevelNative, Note: "--strict-mcp-config, --allowedTools mcp__molten-review, --disallowedTools", Adapter: "reviewsession/command.go, agentlaunch/review.go"},
	FeatOnboarding:         {Level: LevelNative, Note: "catalog entry from its guide profile", Adapter: "onboarding/agents.go"},
	FeatWorktreeName:       {Level: LevelNative, Note: "its own .claude/worktrees folder", Adapter: "agentstate.go (WorktreesDir), mission/upcoming_attribution.go"},
	FeatTermCopy:           {Level: LevelNative, Note: "margin glyphs, /copy", Adapter: "FS/term-copy/agent-copy-profiles.ts"},
	FeatBusyClose:          {Level: LevelNative, Note: "the agent's state", Adapter: "FS/busy-close-model.ts"},
	FeatFileGive:           fileGive,
}

var codexFeatures = map[string]FeatureSupport{
	FeatDetect:             {Level: LevelNative, Note: "process name and path hints", Adapter: "agentstate.go (AgentKinds), agentproc.go"},
	FeatState:              {Level: LevelAdapted, Note: "notify reports done; the state hooks given with -c hooks.* run once the developer trusted them in /hooks; waiting from the PermissionRequest hook and Codex's notifications", Adapter: "agentlaunch/codexhooks.go, agentintegration.go"},
	FeatHooksOffer:         {Level: LevelNative, Note: "snippet for config.toml", Adapter: "agenthooks.go, attention/agenthookoffer.go"},
	FeatLauncher:           {Level: LevelAdapted, Note: "-c notify, -c mcp_servers, -c hooks.* and -c tui.notifications for the run", Adapter: "agentlaunch/codex.go, agentlaunch/codexhooks.go"},
	FeatUsage:              {Level: LevelAdapted, Note: "token_count of the session log, then codex app-server", Adapter: "usage/codexappserver.go, usage/adapters.go"},
	FeatStatusLine:         {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "the status line relay is Claude Code's; Codex's usage comes from its session log"},
	FeatApprovals:          {Level: LevelAdapted, Note: "PermissionRequest hook given with -c, running once trusted in /hooks", Adapter: "agentlaunch/codexpermission.go, keepawake/approve.go"},
	FeatTurnNotify:         {Level: LevelAdapted, Note: "notify payload", Adapter: "cmd/wsh/cmd/wshcmd-molten-agentnotify.go"},
	FeatBrowserMcp:         {Level: LevelAdapted, Note: "-c mcp_servers.molten-browser for the run; every tool is also a molten browser command, which carries on when the server dropped", Adapter: "mcpbrowser/agenttools.go, mcpbrowser/cli.go, agentlaunch/codex.go"},
	FeatInstructions:       {Level: LevelAdapted, Note: "who the agent is (its first name, read with molten agent whoami, and how it signs) is said by the SessionStart hook given with -c hooks.*, which Codex runs once the developer trusted it in /hooks, with no MCP server and no skill to load; before that trust, and with the hook off, only the server's instructions (name included) and the mt-browser skill carry it; materials, files and bookmarks come the same way", Adapter: "agenthook/planreminder.go (IdentityReminder), agentlaunch/codexhooks.go, mcpbrowser/agenttools.go (AgentInstructions), agentdocs/mt-browser.md"},
	FeatHandoff:            {Level: LevelAdapted, Note: "send through the MCP or a reply line (sandbox); the brief is typed into the receiver's terminal", Adapter: "agenthandoff/brief.go, agentnames/agentnames.go"},
	FeatSignature:          {Level: LevelAdapted, Note: "molten agent whoami --trailer and sign-pr, which the SessionStart hook tells the agent once trusted", Adapter: "agentsign/agentsign.go, agenthook/planreminder.go"},
	FeatMaterials:          {Level: LevelAdapted, Note: "molten material add, known from the MCP instructions", Adapter: "materials/guard.go"},
	FeatFilePanel:          {Level: LevelAdapted, Note: "molten files, known from the guides and the MCP instructions", Adapter: "cmd/wsh/cmd/wshcmd-molten-files.go, filesearch"},
	FeatGuides:             {Level: LevelAdapted, Note: "skills in ~/.agents/skills, called $mt-morph", Adapter: "agents.go, agentguides.go"},
	FeatModParts:           {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "a mod's agent parts are Claude Code plugins"},
	FeatResume:             {Level: LevelNative, Note: "codex resume <id>, codex fork", Adapter: "agentcontinuity/codex.go, companion/resume.go"},
	FeatBriefing:           {Level: LevelNative, Note: "-c developer_instructions", Adapter: "agentcontinuity/codex.go"},
	FeatEffort:             {Level: LevelAdapted, Note: "keyboard shortcuts, levels from the models cache", Adapter: "agentcontinuity/effort.go, termupdate/agenteffort.go"},
	FeatCommands:           {Level: LevelAdapted, Note: "local command table, no permission modes", Adapter: "FS/command-panel/agent-commands.ts"},
	FeatCompanion:          {Level: LevelAdapted, Note: "$CODEX_HOME/sessions, whose rollout format is undocumented", Adapter: "companion/adapter.go, companion/roots.go"},
	FeatConversation:       {Level: LevelAdapted, Note: "the rollout of $CODEX_HOME/sessions, whose format is undocumented: messages, answers, commands, patches, plan, images, interruptions, compaction, sub-agents, the model and the context share Codex's own meter leaves; a record it does not know shows as a line that says so, and what the rollout does not hold (a dialog, a menu, the message a sub-agent is given, an image's content) stays in the terminal", Adapter: "companion/conversation.go, companion/codex.go, companion/codexconv.go", Issue: "#3071"},
	FeatConversationAnswer: {Level: LevelAdapted, Note: "a permission request is answered from the view only through MoltenTerm's PermissionRequest hook, which Codex runs once the developer trusted it in /hooks (MoltenTerm never trusts it for them); without it the request shows in the terminal and the view says so with the way there; Codex's own questions (request_user_input) are never held and are answered in the terminal", Adapter: "keepawake/gate.go, keepawake/gateroute.go, agentlaunch/codexpermission.go", Issue: "#3071"},
	FeatConversationWrite:  {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "writing stays in the terminal: no menu or dialog of Codex's screen can be told open from MoltenTerm, a request is seen only if the developer trusted the hook, its documented slash commands are not listed, and what it does with a message typed while it works or with an image pasted was never tried on a real session", Issue: "#3071"},
	FeatRunner:             {Level: LevelNative, Note: "codex exec -", Adapter: "agentchoice/agentchoice.go"},
	FeatBrokkSignIn:        {Level: LevelAdapted, Note: "its status command only: codex login status prints Not logged in and exits 1 (codex-rs cli/src/login.rs, read 2026-12-26), and exits 1 too when it could not check, which says nothing; a start is refused only when the status says it in wavesrv's environment and again run the way his terminal runs the agent. A turn the server refused while the local login still looks valid is not recognised: its protocol names an unauthorized error, but no wire form of it was measured, so none is read; the message then keeps its ordinary failure", Adapter: "onboarding/signinverdict.go, brokksession/signedout.go"},
	FeatReviewSession:      {Level: LevelAdapted, Note: "--sandbox read-only", Adapter: "reviewsession/command.go, agentlaunch/review.go"},
	FeatOnboarding:         {Level: LevelNative, Note: "catalog entry from its guide profile", Adapter: "onboarding/agents.go"},
	FeatWorktreeName:       {Level: LevelProcessOnly, Reason: ReasonAgentSpecific, Note: "Codex has no worktree folder of its own; named from its process", Adapter: "agentstate.go, mission/upcoming_attribution.go"},
	FeatTermCopy:           {Level: LevelAdapted, Note: "margin glyphs of its profile", Adapter: "FS/term-copy/agent-copy-profiles.ts"},
	FeatBusyClose:          {Level: LevelNative, Note: "the agent's state", Adapter: "FS/busy-close-model.ts"},
	FeatFileGive:           fileGive,
}

var geminiFeatures = plannedFeatures(map[string]FeatureSupport{
	FeatBrokkSignIn:  notBrokksAgent,
	FeatDetect:       processDetected,
	FeatState:        processState,
	FeatHandoff:      processHandoff,
	FeatGuides:       {Level: LevelAdapted, Note: "TOML commands", Adapter: "agents.go, agentguides.go"},
	FeatOnboarding:   {Level: LevelAdapted, Note: "catalog entry from its guide profile, shown only when found: Antigravity CLI replaces it for individual accounts", Adapter: "onboarding/agents.go", Issue: "#1680"},
	FeatWorktreeName: processWorktreeName,
	FeatTermCopy:     {Level: LevelAdapted, Note: "margin glyphs of its profile", Adapter: "FS/term-copy/agent-copy-profiles.ts"},
	FeatBusyClose:    shellBusyClose,
})

var kimiFeatures = map[string]FeatureSupport{
	FeatDetect:             {Level: LevelNative, Note: "process name and path hints of molten.AgentKinds, since #1680", Adapter: "agentstate.go (AgentKinds), agentproc.go", Issue: "#1680"},
	FeatState:              {Level: LevelNative, Note: "managed or manual hooks for prompts, tools, permissions, stop, failure, interruption and sub-agents", Adapter: "agentintegration.go, agenthook/hook.go"},
	FeatHooksOffer:         {Level: LevelNative, Note: "explicitly approved managed config.toml block qualified on Kimi Code 2.7.2, update/drift detection with the differences listed and safe removal; an unqualified version writes after confirmation, only a known incompatible one is read-only; manual TOML fallback", Adapter: "agenthooks.go, kimihooks.go, attention/agenthookoffer.go"},
	FeatLauncher:           {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "Kimi Code has no per-run hook injection; the qualified managed block is persistent and applies from the next Kimi start"},
	FeatUsage:              {Level: LevelAdapted, Note: "experimental read of Kimi Code's official but undocumented managed-usage endpoint, verified 2.6.3 at 3cc88fad51f53796fa8db5db59cd283bc0de57db; official .com and .ai file-backed managed configurations", Adapter: "usage/kimioauth.go, usage/kimioauthfetch.go, usage/kimicredentials.go, usage/adapters.go"},
	FeatStatusLine:         {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "the status line relay is Claude Code's"},
	FeatApprovals:          {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "Kimi's PermissionRequest hook is observation-only; MoltenTerm reports waiting but never answers it"},
	FeatTurnNotify:         {Level: LevelNative, Note: "Stop, StopFailure and Interrupt hooks", Adapter: "agenthook/hook.go, cmd/wsh/cmd/wshcmd-molten-agentnotify.go"},
	FeatBrowserMcp:         {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "MCP is documented, but no per-run molten-browser server is added and this Story does not write MCP configuration; Kimi Code drives the browser with the molten browser commands, which the mt-browser skill teaches"},
	FeatInstructions:       {Level: LevelAdapted, Note: "no per-run injection: who the agent is (its first name, read with molten agent whoami, and how it signs) is said by the SessionStart hook of the managed hooks block, once the developer accepted the hooks offer; without it, nothing reaches an agent that does not load the mt-browser skill (/skill:mt-browser), which also carries materials, files and bookmarks", Adapter: "agenthook/planreminder.go (IdentityReminder), kimihooks.go, agentdocs/mt-browser.md, agents.go"},
	FeatHandoff:            {Level: LevelAdapted, Note: "send with molten agent send; the brief is typed into the receiver's terminal", Adapter: "agenthandoff/brief.go, agentnames/agentnames.go"},
	FeatSignature:          {Level: LevelAdapted, Note: "molten agent whoami --trailer and sign-pr, which the SessionStart hook tells the agent once the hooks offer is accepted; model and effort from the companion", Adapter: "agentsign/agentsign.go, agenthook/planreminder.go"},
	FeatMaterials:          {Level: LevelAdapted, Note: "molten material add, known from the guides", Adapter: "materials/guard.go"},
	FeatFilePanel:          {Level: LevelAdapted, Note: "molten files, known from the guides", Adapter: "cmd/wsh/cmd/wshcmd-molten-files.go, filesearch"},
	FeatGuides:             {Level: LevelAdapted, Note: "Kimi skill (/skill:mt-morph)", Adapter: "agents.go, agentguides.go"},
	FeatModParts:           {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "generic mod agent parts are #1497, not this integration"},
	FeatResume:             {Level: LevelNative, Note: "kimi --session <id>, kimi --continue", Adapter: "agentcontinuity/kimi.go, companion/resume.go"},
	FeatBriefing:           {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "no per-run briefing channel is wired; #333 owns briefing delivery"},
	FeatEffort:             {Level: LevelAdapted, Note: "configured model aliases and -m; /model is Kimi's picker, effort is replayed but not set", Adapter: "agentcontinuity/kimi.go"},
	FeatCommands:           {Level: LevelAdapted, Note: "verified local command table; /permission opens Kimi's own picker, no generic permission modes", Adapter: "FS/command-panel/agent-commands.ts, termupdate/agentinputwatch.go"},
	FeatCompanion:          {Level: LevelAdapted, Note: "read-only state.json, session index and internal wire.jsonl replay; incompatible records fall back to terminal-only", Adapter: "companion/adapter.go, companion/kimi.go"},
	FeatConversation:       {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "the view reads the sessions of Claude Code and Codex; Kimi's wire.jsonl feeds the companion only, so its session stays in its terminal"},
	FeatConversationAnswer: {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "Kimi's PermissionRequest hook is observation-only: MoltenTerm reports waiting but never answers it"},
	FeatConversationWrite:  {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "no conversation view of Kimi's session to write from: its terminal takes the messages"},
	FeatRunner:             {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "kimi -p has stream-json but automatic permissions and automatic writes; no read-only PrintArgv or QuickPrintArgv"},
	FeatBrokkSignIn:        notBrokksAgent,
	FeatReviewSession:      {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "no read-only non-interactive review command is wired; generic approved headless execution is #1488"},
	FeatOnboarding:         {Level: LevelNative, Note: "catalog entry and current Kimi Code repository", Adapter: "onboarding/agents.go, onboarding/agentfacts.go"},
	FeatWorktreeName:       {Level: LevelProcessOnly, Reason: ReasonAgentSpecific, Note: "Kimi has no worktree folder of its own; named from its process", Adapter: "agentstate.go, mission/upcoming_attribution.go"},
	FeatTermCopy:           {Level: LevelNone, Reason: ReasonAgentSpecific, Note: "no Kimi terminal copy profile is declared"},
	FeatBusyClose:          {Level: LevelNative, Note: "the agent's precise hook state", Adapter: "FS/busy-close-model.ts"},
	FeatFileGive:           fileGive,
}

var qwenFeatures = plannedFeatures(map[string]FeatureSupport{
	FeatBrokkSignIn:  notBrokksAgent,
	FeatDetect:       processDetected,
	FeatState:        processState,
	FeatHandoff:      processHandoff,
	FeatGuides:       {Level: LevelAdapted, Note: "Markdown custom commands in ~/.qwen/commands", Adapter: "agents.go, agentguides.go"},
	FeatOnboarding:   {Level: LevelAdapted, Note: "catalog entry from its guide profile", Adapter: "onboarding/agents.go"},
	FeatWorktreeName: processWorktreeName,
	FeatBusyClose:    shellBusyClose,
})

// The subscription CLIs of #1680 (Antigravity CLI, Copilot CLI, Cursor CLI, Grok Build, Mistral Vibe) share a row:
// recognised by their process, guides as skills in their user folder, a catalog card with a sign-in step.
var subscriptionCliFeatures = plannedFeatures(map[string]FeatureSupport{
	FeatBrokkSignIn:  notBrokksAgent,
	FeatDetect:       processDetected,
	FeatState:        processState,
	FeatHandoff:      processHandoff,
	FeatGuides:       {Level: LevelAdapted, Note: "skills in the agent's user folder, called /mt-morph with the request said in words", Adapter: "agents.go, agentguides.go"},
	FeatOnboarding:   {Level: LevelAdapted, Note: "catalog entry from its guide profile, sign-in read from the credentials file the vendor documents", Adapter: "onboarding/agents.go"},
	FeatWorktreeName: processWorktreeName,
	FeatBusyClose:    shellBusyClose,
})

var openCodeFeatures = plannedFeatures(map[string]FeatureSupport{
	FeatBrokkSignIn:  notBrokksAgent,
	FeatDetect:       processDetected,
	FeatState:        processState,
	FeatHandoff:      processHandoff,
	FeatGuides:       {Level: LevelNone, Reason: ReasonNoSkills, Note: "no molten guides profile"},
	FeatWorktreeName: processWorktreeName,
	FeatTermCopy:     {Level: LevelAdapted, Note: "margin glyphs of its profile", Adapter: "FS/term-copy/agent-copy-profiles.ts"},
	FeatBusyClose:    shellBusyClose,
})

// ProviderRows are the agents run behind another provider the matrix describes (FR-AGC-008 AC-3): the providers
// #1680's recipes set up behind Claude Code. molten.AgentProviders recognises more; their runs are named and their
// gauges hidden the same way, but only these rows were checked against the providers' documentation.
var ProviderRows = []struct{ Agent, Provider string }{
	{molten.AgentIdClaude, "GLM"},
	{molten.AgentIdClaude, "MiniMax"},
}

// providerCells is what changes behind a provider: Anthropic's plan gauges do not apply and nothing reads the
// provider's own usage; the models and effort levels offered are Anthropic's, which the provider maps to its own.
var providerCells = map[string]FeatureSupport{
	FeatUsage:  {Level: LevelNone, Reason: ReasonProvider, Note: "Anthropic's plan gauges do not apply behind the provider and its own usage is not read: the gauges are hidden for the run"},
	FeatEffort: {Level: LevelAdapted, Reason: ReasonModelUnverified, Note: "the models and effort levels offered are Anthropic's; the provider maps them to its own models", Adapter: "agentcontinuity/effort.go, agentstate.go (Provider)"},
}

// providerRow is the agent's row with the provider's cells.
func providerRow(a AgentAdapter, provider string) ProviderFeatures {
	features := copyFeatures(a.Features())
	for k, v := range providerCells {
		features[k] = v
	}
	return ProviderFeatures{Agent: a.Id(), Provider: provider, Name: fmt.Sprintf("%s via %s", a.Name(), provider), Features: features}
}
