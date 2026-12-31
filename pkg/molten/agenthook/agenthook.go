// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package agenthook is the cheap path of the agents' hooks (FR-PERF-012, DS-PERF-011). Claude Code's hooks run
// `molten agent state` after every tool call and its status line runs `molten agent statusline` after every message:
// up to one process a second per busy agent. wsh links nearly all of MoltenTerm, and starting it costs more than the
// hook's work, so `molten` is a small program of its own (cmd/molten) that runs these two commands with this package
// and hands every other command to wsh. wsh runs them with this package too.
//
// This package imports the standard library only, and pkg/molten/jobline, which does too: whatever it imports, every
// hook run starts.
package agenthook

// must match pkg/molten (checked by its tests)
const (
	AgentStatesRoute       = "molten:agents"
	AgentStateSetCommand   = "moltenagentstateset"
	CompanionRoute         = "molten:companion"
	AgentStatusLineCommand = "moltenagentstatusline"

	AgentStateWorking = "working"
	AgentStateWaiting = "waiting"
	AgentStateDone    = "done"
	AgentStateError   = "error"
	AgentStateIdle    = "idle"

	agentIdMaxLength = 32
)

// AgentStateRequest is molten.AgentStateRequest, as `molten agent state` and `molten agent hook` send it
// (FR-SHELL-011).
type AgentStateRequest struct {
	BlockId string `json:"blockid"`
	State   string `json:"state"`
	Agent   string `json:"agent,omitempty"`
	Message string `json:"message,omitempty"`
	TurnEnd bool   `json:"turnend,omitempty"`
	Start   bool   `json:"start,omitempty"`
	TurnId  string `json:"turnid,omitempty"`
	// Subagent: the report is a sub-agent's (its agent_id), not the pane's main session's (#1092).
	Subagent string `json:"subagent,omitempty"`
	// Provider: the host Claude Code talks to when it is not Anthropic's (FR-AGC-008, provider.go); a start report
	// without one says the run talks to Anthropic.
	Provider string `json:"provider,omitempty"`
	// BackgroundTask, BackgroundDescription, Transcript: a command left running in the background and where its end is
	// told (backgroundtask.go, #2140). The main session's working and done reports carry Transcript too: it links the
	// pane again after a wavesrv restart (#2142). BackgroundService: the command is a service, a program that runs
	// until it is stopped (jobline.IsService, #2583).
	BackgroundTask        string `json:"backgroundtask,omitempty"`
	BackgroundDescription string `json:"backgrounddescription,omitempty"`
	BackgroundService     bool   `json:"backgroundservice,omitempty"`
	Transcript            string `json:"transcript,omitempty"`
	// SessionId: the hook's session_id, for the main session's reports (#2474).
	SessionId string `json:"sessionid,omitempty"`
	// WaitFor: a waiting report is a sub-agent's question (its agent_id), shown in the pane like the main session's
	// own (#3101); its Transcript is left empty.
	WaitFor string `json:"waitfor,omitempty"`
	// Opened: the wait comes from the hook that runs as the dialog opens (PermissionRequest), never late.
	Opened bool `json:"opened,omitempty"`
	// SignedOut: the error report says the agent refused its sign-in (signedout.go, FR-BOSS-018).
	SignedOut bool `json:"signedout,omitempty"`
	// ToolCall: the tool call this report is the end of (toolcall.go, #3203). Reminder: the wait comes from the notification
	// Claude Code sends once a permission dialog has been up for a few seconds.
	ToolCall string `json:"toolcall,omitempty"`
	Reminder bool   `json:"reminder,omitempty"`
}

// ValidAgentState and ValidAgentId accept what molten.ValidAgentState and molten.ValidAgentId accept, without a
// regular expression to compile at start.
func ValidAgentState(state string) bool {
	switch state {
	case AgentStateWorking, AgentStateWaiting, AgentStateDone, AgentStateError, AgentStateIdle:
		return true
	}
	return false
}

// ValidAgentId: lowercase letters, digits and dashes, not starting with a dash, at most 32 bytes.
func ValidAgentId(id string) bool {
	if id == "" || len(id) > agentIdMaxLength || id[0] == '-' {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '-' {
			return false
		}
	}
	return true
}
