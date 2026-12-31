// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/jobline"
)

// The one hook handler of Claude Code, Codex and Kimi Code (#988, FR-SHELL-036, FR-SHELL-038, FR-CONT-030): the agents
// run their lifecycle hooks with JSON input on stdin (hook_event_name, session_id...), so MoltenTerm gives every event
// the same command, `molten agent hook --agent <id>`, and the event decides what it reports. Codex trusts a hook against
// the hash of its definition: the command text never carries the event.
//
// It prints nothing: the agents may add a hook's standard output to the model's context. The exceptions are
// PreToolUse on a Bash call, answered with the changed call: a sub-agent's plan call named after it (Claude Code,
// pretool.go, #2585) and the heavy commands run through a slot (Claude Code and Codex, heavyhook.go, #2772); and
// SessionStart, answered with who the agent is, and after a compaction or a resume with the plan reminder as well
// (planreminder.go, #2790, #3044).

// must match pkg/molten (checked by its tests)
const (
	CompanionSessionCommand  = "moltencompanionsession"
	CompanionSubagentCommand = "moltencompanionsubagent"

	HookEventSessionStart      = "SessionStart"
	HookEventUserPromptSubmit  = "UserPromptSubmit"
	HookEventPostToolUse       = "PostToolUse"
	HookEventPostToolUseFailed = "PostToolUseFailure"
	HookEventNotification      = "Notification"
	HookEventPermissionRequest = "PermissionRequest"
	HookEventPermissionResult  = "PermissionResult"
	HookEventStop              = "Stop"
	HookEventStopFailure       = "StopFailure"
	HookEventInterrupt         = "Interrupt"
	HookEventSubagentStart     = "SubagentStart"
	HookEventSubagentStop      = "SubagentStop"

	SubagentEventStart = "start"
	SubagentEventStop  = "stop"
)

// A compaction starts a session again in the middle of a turn: it links the session, it changes no state.
const sessionSourceCompact = "compact"

// A PostToolUse input carries the tool's whole output: it is read as a stream, and no further than this.
const maxHookStdin = 16 * 1024 * 1024

// AgentSessionRequest is molten.AgentSessionRequest, as `molten agent hook` sends it at SessionStart.
type AgentSessionRequest struct {
	BlockId   string `json:"blockid"`
	Agent     string `json:"agent,omitempty"`
	Path      string `json:"path"`
	SessionId string `json:"sessionid,omitempty"`
}

// AgentSubagentRequest is molten.AgentSubagentRequest: a sub-agent of the pane's session started or stopped.
type AgentSubagentRequest struct {
	BlockId        string `json:"blockid"`
	Agent          string `json:"agent,omitempty"`
	Event          string `json:"event"`
	SessionId      string `json:"sessionid,omitempty"`
	AgentId        string `json:"agentid,omitempty"`
	AgentType      string `json:"agenttype,omitempty"`
	TranscriptPath string `json:"transcriptpath,omitempty"`
}

// HookArgs are the arguments of `molten agent hook`.
type HookArgs struct {
	Agent string
}

// ParseHookArgs reads `[--agent a]`; ok is false for anything else (help, a mistake to report: wsh's).
func ParseHookArgs(args []string) (HookArgs, bool) {
	var ha HookArgs
	for i := 0; i < len(args); i++ {
		name, value, hasValue := strings.Cut(args[i], "=")
		if name != "--agent" {
			return ha, false
		}
		if !hasValue {
			if i+1 >= len(args) {
				return ha, false
			}
			i++
			value = args[i]
		}
		ha.Agent = value
	}
	if ha.Agent != "" && !ValidAgentId(ha.Agent) {
		return ha, false
	}
	return ha, true
}

// HookCaller sends one request to wavesrv.
type HookCaller func(command string, route string, data any) error

func runHook(ha HookArgs, env Env) (bool, int) {
	token := env.Getenv(jwtVarName)
	if token == "" {
		return false, 0
	}
	blockId := env.Getenv("WAVETERM_BLOCKID")
	if claims, err := ParseTokenClaims(token); err == nil && claims.BlockId != "" {
		blockId = claims.BlockId
	}
	if blockId == "" {
		return false, 0
	}
	input := ReadHookInput(env.Stdin)
	if input.HookEventName == HookEventPreToolUse {
		// Nothing to report: the answer is the changed call, or nothing (pretool.go, heavyhook.go).
		answer := ClaudePreToolUseOutput
		if ha.Agent == codexAgentId {
			answer = CodexPreToolUseOutput
		}
		if out, ok := answer(input, env); ok && env.Stdout != nil {
			env.Stdout.Write(out)
		}
		return true, 0
	}
	// Printed before the reports: a wavesrv that does not answer must not cost the agent its reminder (planreminder.go).
	if out, ok := SessionStartOutput(input, ha.Agent); ok && env.Stdout != nil {
		env.Stdout.Write(out)
	}
	input.Provider = ProviderHostFor(ha.Agent, env.Getenv)
	caller, done := makeHookCaller(token)
	defer done()
	if err := RunHookEvent(input, ha.Agent, blockId, caller); err != nil {
		fmt.Fprintf(env.Stderr, "molten: %v\n", err)
		return true, 1
	}
	return true, 0
}

// makeHookCaller dials wavesrv on the first request only (most events need one) and keeps the connection for the
// next; every request has its own deadline.
func makeHookCaller(token string) (HookCaller, func()) {
	var c *Client
	call := func(command string, route string, data any) error {
		deadline := time.Now().Add(stateTimeout)
		if c == nil {
			var err error
			if c, err = Dial(token, deadline); err != nil {
				return err
			}
		}
		_, err := c.Call(command, route, data, deadline)
		return err
	}
	return call, func() {
		if c != nil {
			c.Close()
		}
	}
}

// RunHookEvent reports what one hook event means for the pane: its state, its session, its sub-agents. An event it
// does not know reports nothing.
func RunHookEvent(input HookInput, agent string, blockId string, call HookCaller) error {
	// A hook fired inside a sub-agent carries its agent_id (#1092): its work is the sub-agent's, the main session's
	// prompt may be idle. An input without agent_id is the main session's, whatever the agent.
	subagent := func(s string) error {
		return call(AgentStateSetCommand, AgentStatesRoute, AgentStateRequest{BlockId: blockId, State: s, Agent: agent, Subagent: input.AgentId, ToolCall: input.toolCall(agent)})
	}
	waiting := func() error {
		req := AgentStateRequest{BlockId: blockId, State: AgentStateWaiting, Agent: agent, Message: input.Message, TurnId: input.TurnId,
			Opened:   input.HookEventName == HookEventPermissionRequest,
			Reminder: input.HookEventName == HookEventNotification && input.NotificationType == notificationPermission}
		WaitOf(&req, input.AgentId, input.TranscriptPath)
		return call(AgentStateSetCommand, AgentStatesRoute, req)
	}
	switch input.HookEventName {
	case HookEventSessionStart:
		return sessionStart(input, agent, blockId, call)
	case HookEventUserPromptSubmit, HookEventPostToolUse, HookEventPostToolUseFailed, HookEventPermissionResult:
		if agent == claudeAgentId && input.HookEventName == HookEventPostToolUseFailed && input.Interrupted {
			// An abort may have ended the turn, which no Stop hook then says: working would stay.
			return nil
		}
		if input.AgentId != "" {
			return subagent(AgentStateWorking)
		}
		if input.HookEventName == HookEventPostToolUse && input.BackgroundTaskId != "" {
			return call(AgentStateSetCommand, AgentStatesRoute, AgentStateRequest{
				BlockId: blockId, State: AgentStateWorking, Agent: agent, BackgroundTask: input.BackgroundTaskId,
				BackgroundDescription: input.ToolDescription, BackgroundService: jobline.IsService(input.ToolCommand),
				Transcript: absPath(input.TranscriptPath), TurnId: input.TurnId, SessionId: input.SessionId, ToolCall: input.toolCall(agent),
			})
		}
		// The transcript rides with the state (#2142): a wavesrv restarted since SessionStart links the pane again
		// from it, without a request of its own.
		return call(AgentStateSetCommand, AgentStatesRoute, AgentStateRequest{BlockId: blockId, State: AgentStateWorking, Agent: agent, Transcript: absPath(input.TranscriptPath), TurnId: input.TurnId, SessionId: input.SessionId, ToolCall: input.toolCall(agent)})
	case HookEventNotification:
		// A sub-agent's question too: it shows in the main session's terminal, which waits for the developer.
		if !ClaudeNotificationWaits(input) {
			return nil
		}
		return waiting()
	case HookEventPermissionRequest:
		return waiting()
	case HookEventStop, HookEventInterrupt:
		if input.AgentId != "" {
			return subagent(AgentStateDone)
		}
		return call(AgentStateSetCommand, AgentStatesRoute, AgentStateRequest{BlockId: blockId, State: AgentStateDone, Agent: agent, Transcript: absPath(input.TranscriptPath), TurnId: input.TurnId, SessionId: input.SessionId})
	case HookEventStopFailure:
		return call(AgentStateSetCommand, AgentStatesRoute, AgentStateRequest{
			BlockId: blockId, State: AgentStateError, Agent: agent, Message: input.Message, TurnId: input.TurnId,
			SignedOut: SignInRefused(agent, input.ErrorKind),
		})
	case HookEventSubagentStart, HookEventSubagentStop:
		return subagentEvent(input, agent, blockId, call)
	}
	return nil
}

// subagentEvent tells the companion which sub-agent started or stopped, and the pane's states that it runs or not
// (#1092). The companion goes first, as before; a failed state report does not cost it the event.
func subagentEvent(input HookInput, agent string, blockId string, call HookCaller) error {
	event, path, s := SubagentEventStart, "", AgentStateWorking
	if input.HookEventName == HookEventSubagentStop {
		event, path, s = SubagentEventStop, input.AgentTranscriptPath, AgentStateDone
	}
	var errs []string
	err := call(CompanionSubagentCommand, CompanionRoute, AgentSubagentRequest{
		BlockId: blockId, Agent: agent, Event: event, SessionId: input.SessionId, AgentId: input.AgentId,
		AgentType: input.AgentType, TranscriptPath: absPath(path),
	})
	if err != nil {
		errs = append(errs, err.Error())
	}
	if input.AgentId != "" {
		req := AgentStateRequest{BlockId: blockId, State: s, Agent: agent, Subagent: input.AgentId}
		if err := call(AgentStateSetCommand, AgentStatesRoute, req); err != nil {
			errs = append(errs, err.Error())
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("%s", strings.Join(errs, "; "))
	}
	return nil
}

// sessionStart links the session (its transcript, else its id) and makes the pane's states precise: a start report
// shows idle unless the agent is already at work (wavesrv keeps working and waiting). The state goes first: the
// companion's answer may take longer, and a failed link must not cost the pane its precise states.
func sessionStart(input HookInput, agent string, blockId string, call HookCaller) error {
	var errs []string
	if input.Source != sessionSourceCompact {
		req := AgentStateRequest{BlockId: blockId, State: AgentStateIdle, Agent: agent, Start: true, Provider: input.Provider, SessionId: input.SessionId}
		if err := call(AgentStateSetCommand, AgentStatesRoute, req); err != nil {
			errs = append(errs, err.Error())
		}
	}
	link := AgentSessionRequest{BlockId: blockId, Agent: agent, Path: absPath(input.TranscriptPath)}
	if link.Path == "" {
		link.SessionId = input.SessionId
	}
	if link.Path != "" || link.SessionId != "" {
		if err := call(CompanionSessionCommand, CompanionRoute, link); err != nil {
			errs = append(errs, err.Error())
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("%s", strings.Join(errs, "; "))
	}
	return nil
}

// WaitOf says whose a waiting report is (#3101): the main session's carries its transcript, where a request cancelled
// at the terminal, which runs no hook, is told; a sub-agent's question names that sub-agent instead. Every report of a
// wait goes through it: this handler's, `molten agent state --stdin` and `molten agent permission`.
func WaitOf(req *AgentStateRequest, agentId string, transcriptPath string) {
	if agentId != "" {
		req.WaitFor, req.Transcript = agentId, ""
		return
	}
	req.Transcript = absPath(transcriptPath)
}

func absPath(path string) string {
	if path == "" {
		return ""
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return path
	}
	return abs
}

// field is where a key of a hook's input is kept, nil for a key that is skipped.
func (input *HookInput) field(key string) *string {
	switch key {
	case "hook_event_name":
		return &input.HookEventName
	case "notification_type":
		return &input.NotificationType
	case "message":
		return &input.Message
	case "session_id":
		return &input.SessionId
	case "turn_id":
		return &input.TurnId
	case "transcript_path":
		return &input.TranscriptPath
	case "source":
		return &input.Source
	case "agent_id":
		return &input.AgentId
	case "agent_type":
		return &input.AgentType
	case "agent_transcript_path":
		return &input.AgentTranscriptPath
	case "error":
		return &input.ErrorKind
	case "tool_name":
		return &input.ToolName
	}
	return nil
}

// ReadHookInput reads a hook's JSON input as a stream: the fields it knows are kept, every other value is skipped,
// so a tool's large output costs no more than reading it. A missing or broken input gives the fields read until then;
// a value that is not a string (null) leaves its field empty.
func ReadHookInput(r io.Reader) HookInput {
	var input HookInput
	if r == nil {
		return input
	}
	dec := json.NewDecoder(io.LimitReader(r, maxHookStdin))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return input
	}
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return input
		}
		key, _ := tok.(string)
		var raw json.RawMessage
		if err := dec.Decode(&raw); err != nil {
			return input
		}
		if dst := input.field(key); dst != nil {
			var s string
			if json.Unmarshal(raw, &s) == nil {
				*dst = s
			}
			continue
		}
		readToolField(&input, key, raw)
	}
	return input
}
