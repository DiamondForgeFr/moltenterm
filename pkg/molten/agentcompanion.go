// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

// The agent companion (FR-SHELL-018, DS-SHELL-019): wavesrv follows the transcript of the agent running in a
// terminal (pkg/molten/companion) and the companion view shows it. These names are shared with wsh, whose
// `molten agent session` reports a session's transcript from the agent's hook.

// must match frontend/moltenterm-shell/companion/companion-model.ts
const (
	CompanionRoute          = "molten:companion"
	CompanionEvent          = "molten:companion"
	CompanionOpenCommand    = "moltencompanionopen"
	CompanionCloseCommand   = "moltencompanionclose"
	CompanionPickCommand    = "moltencompanionpick"
	CompanionAnswerCommand  = "moltencompanionanswer"
	CompanionDiffCommand    = "moltencompaniondiff"
	CompanionSessionCommand = "moltencompanionsession"
	CompanionUsageCommand   = "moltencompanionusage"
	// A sub-agent's last message and transcript, for its card (FR-SHELL-104).
	CompanionSubagentDetailCommand = "moltencompanionsubagentdetail"
	// A pasted image of the session's transcript, for the chip of its "[Image #N]" placeholder (#2455).
	CompanionImageCommand = "moltencompanionimage"
	// The sessions of a block's folder, its current one first: the companion's history.
	CompanionSessionsCommand = "moltencompanionsessions"
	// Show or hide plan usage for the agent of a block (FR-SHELL-027).
	CompanionUsageGaugesCommand = "moltencompanionusagegauges"
	// Turn the agent's experimental usage source on (after its confirmation) or off (FR-SHELL-028).
	CompanionUsageExperimentalCommand = "moltencompanionusageexperimental"
	// The Context block (FR-LRN-009, #3041): what fills the agent's context, a skill or a server turned off or on for the
	// agent's next start, and back to what the running one was started with.
	CompanionContextCommand       = "moltencompanioncontext"
	CompanionContextSwitchCommand = "moltencompanioncontextswitch"
	CompanionContextUndoCommand   = "moltencompanioncontextundo"
	// The plan usage of the whole app, without a block: Brokk's weekly usage (#2074).
	CompanionUsageGlobalCommand = "moltencompanionusageglobal"
	// The plan gauges of a block, when its status line relay brings new windows.
	CompanionUsageEvent = "molten:companionusage"
	// What `molten agent statusline` sends: the rate limit windows of Claude Code's status line input.
	AgentStatusLineCommand = "moltenagentstatusline"
	// What `molten agent plan` sends: a change of the plan its agent publishes, or a read of it (#2430).
	CompanionPlanCommand = "moltencompanionplan"
	// What `molten agent hook` sends at SubagentStart and SubagentStop (#988).
	CompanionSubagentCommand = "moltencompanionsubagent"
	// The conversation view (FR-CONV-002): the window leases the block as a conversation and asks for the turns that
	// changed since the revision it holds; the last lease is ended by the close. The event tells it, with no text of the
	// session, that a look is due.
	ConversationCommand      = "moltenconversation"
	ConversationCloseCommand = "moltenconversationclose"
	ConversationEvent        = "molten:conversation"
	// The turns before the oldest one the window holds (AC-5): the conversation of a long session is paged back from its
	// end, a window of the transcript at a time, and nothing of the page stays in wavesrv.
	ConversationEarlierCommand = "moltenconversationearlier"
	// The whole of a request the conversation shows, and the picture of one of its comments (FR-CONV-007): read when its
	// entry unfolds.
	ConversationRequestCommand = "moltenconversationrequest"
	ConversationPictureCommand = "moltenconversationpicture"
	// Whether a terminal can show its agent's conversation in its own place (FR-CONV-001): the window asks when the
	// block's agent changes, and the answer carries no text of the session.
	ConversationAvailableCommand = "moltenconversationavailable"
	// The look a terminal's agent shows in (FR-CONV-001), "terminal" or "conversation": a key of the block's meta that the
	// window writes alone, so that no agent opens or closes its own conversation. must match
	// frontend/moltenterm-shell/conversation/look-model.ts
	ConversationLookMetaKey = "molten:look"

	SubagentEventStart = "start"
	SubagentEventStop  = "stop"
)

// AgentSubagentRequest is what an agent's SubagentStart or SubagentStop hook reports, for both agents (#988): which
// sub-agent of the pane's session started or stopped. TranscriptPath (at stop: the sub-agent's own transcript) is what
// the agent says, never checked here: a reader validates it as a reported session path first.
type AgentSubagentRequest struct {
	BlockId        string `json:"blockid"`
	Agent          string `json:"agent,omitempty"`
	Event          string `json:"event"`
	SessionId      string `json:"sessionid,omitempty"`
	AgentId        string `json:"agentid,omitempty"`
	AgentType      string `json:"agenttype,omitempty"`
	TranscriptPath string `json:"transcriptpath,omitempty"`
}

// SubagentSessionError is the error of a session reported by id that is a sub-agent's: `molten agent notify` then
// reports no turn end either, since the pane's own agent is still at work.
const SubagentSessionError = "this session is a sub-agent's"

// SessionNotFoundError is the error of a session reported by id that has no transcript: `molten agent notify` says so with
// the turn end it reports (AgentStateRequest.SessionUnknown), since Codex's hidden turns run in a thread with none (#3104).
const SessionNotFoundError = "no transcript was found for this session id"

// AgentSessionRequest is what `molten agent session` reports: the transcript of the agent's session in a block.
// SessionId, when Path is empty: the agent's session id, which its companion adapter resolves to the transcript
// (Codex's notify payload carries the thread id, not the rollout's path: `molten agent notify`).
type AgentSessionRequest struct {
	BlockId   string `json:"blockid"`
	Agent     string `json:"agent,omitempty"`
	Path      string `json:"path"`
	SessionId string `json:"sessionid,omitempty"`
}

// AgentPlanRequest is what `molten agent plan` sends (#2430): the operation on the plan of the agent in a block, and
// its arguments. Op is one of the plan operations of pkg/molten/agentplan; Steps, Index and Text are read by the
// operations that take them. The companion keeps the plan for the session the block shows.
//
// A sub-agent's shell inherits its lead's terminal, so the block alone names the lead (#2585). Subagent: the
// sub-agent the call comes from, as Claude Code's PreToolUse hook input names it (agent_id; `molten agent hook` adds
// it to the call). Thread: the CODEX_THREAD_ID of the call's shell, which Codex sets per thread, a sub-agent's being
// its own. Either one keeps the call off the lead's plan.
type AgentPlanRequest struct {
	BlockId  string   `json:"blockid"`
	Op       string   `json:"op"`
	Steps    []string `json:"steps,omitempty"`
	Index    int      `json:"index,omitempty"`
	Text     string   `json:"text,omitempty"`
	Subagent string   `json:"subagent,omitempty"`
	Thread   string   `json:"thread,omitempty"`
}
