// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// What the Codex adapter tells the conversation's timeline (FR-CONV-004, #3071): the same calls the Claude Code adapter
// makes, from Codex's own records. Each one does nothing while no conversation view holds the session, so a rollout nobody
// reads as a conversation pays nothing for them. What the adapter does not know shows as "Shown in the terminal", never as
// something else.

// ReadsConversation: the conversation view shows a Codex session (agentcontinuity: the conversation feature).
func (a *CodexAdapter) ReadsConversation() bool {
	return true
}

// Records of Codex that carry nothing the conversation shows: bookkeeping, the streaming of text that the finished record
// repeats, and the begin and end of what a call record already tells. An event or an item that is in none of these lists
// and is not read is shown as a line the terminal answers: a type of a later version is not lost in silence.
var codexQuietEvents = map[string]bool{
	"agent_message": true, "agent_message_delta": true, "agent_message_content_delta": true,
	"agent_reasoning": true, "agent_reasoning_delta": true, "agent_reasoning_raw_content": true,
	"agent_reasoning_raw_content_delta": true, "agent_reasoning_section_break": true,
	"reasoning_content_delta": true, "reasoning_raw_content_delta": true,
	"token_count": true, "thread_settings_applied": true, "session_configured": true,
	"mcp_startup_update": true, "mcp_startup_complete": true, "turn_diff": true,
	"hook_started": true, "hook_completed": true, "thread_name_updated": true, "item_started": true,
	"background_event": true, "exec_command_begin": true, "exec_command_end": true,
	"exec_command_output_delta": true, "terminal_interaction": true, "patch_apply_end": true,
	"view_image_tool_call": true, "mcp_tool_call_begin": true, "mcp_tool_call_end": true,
	"web_search_begin": true, "web_search_end": true, "plan_update": true, "plan_delta": true,
	"exec_approval_request": true, "apply_patch_approval_request": true, "request_user_input": true,
	"collab_agent_spawn_begin": true, "collab_agent_spawn_end": true, "collab_agent_interaction_begin": true,
	"collab_agent_interaction_end": true, "collab_waiting_begin": true, "collab_waiting_end": true,
	"collab_close_begin": true, "collab_close_end": true, "collab_resume_begin": true, "collab_resume_end": true,
	"shutdown_complete": true,
}

var codexQuietItems = map[string]bool{
	"reasoning": true, "ghost_snapshot": true, "other": true,
}

var codexQuietCompleted = map[string]bool{
	"AgentMessage": true, "Reasoning": true, "CommandExecution": true, "McpToolCall": true, "WebSearch": true,
	"FileChange": true, "UserMessage": true, "SubAgentActivity": true,
	"TodoList": true, "todo_list": true, "todoList": true,
}

// noteCallId tells the timeline a record it shows at most once, by the call it belongs to: a rollout that repeats the
// records it carries over (a forked or resumed session) is shown once.
func (a *CodexAdapter) noteCallId(s *Session, kind string, id string) {
	s.NoteRecordPart(kind, id)
}

// codexConvImages numbers the images of a message by the placeholders of its text, as FindImages reads them.
func codexConvImages(text string, at int64) []ConvImage {
	numbers := imageNumbers(text)
	if len(numbers) == 0 {
		return nil
	}
	rtn := make([]ConvImage, 0, min(len(numbers), convMaxImages))
	for _, n := range numbers {
		if len(rtn) >= convMaxImages {
			break
		}
		rtn = append(rtn, ConvImage{N: n, At: at})
	}
	return rtn
}

// codexOutputContent is what a call's output record holds as the tool's output: a string, a list of content items, or
// the object a version wraps them in.
func codexOutputContent(output any) any {
	if wrapped, ok := output.(map[string]any); ok {
		for _, key := range []string{"content", "output", "body"} {
			if v, ok := wrapped[key]; ok {
				return v
			}
		}
		return nil
	}
	return output
}

var codexExitCodeRegex = regexp.MustCompile(`^Process exited with code (-?\d+)$`)

// codexOutputFailed tells a command's output that says it failed, in the two forms Codex words it: the header of
// exec_command's ("Process exited with code N" before its "Output:" line) and the JSON of the older shell tool
// ({"metadata": {"exit_code": N}}). Any other output says nothing of it, and is never called a failure.
func codexOutputFailed(content any) bool {
	text := convResultText(content)
	if strings.HasPrefix(text, "{") {
		var parsed struct {
			Metadata struct {
				ExitCode *float64 `json:"exit_code"`
			} `json:"metadata"`
		}
		return json.Unmarshal([]byte(text), &parsed) == nil && parsed.Metadata.ExitCode != nil && *parsed.Metadata.ExitCode != 0
	}
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "Output:" {
			return false
		}
		if m := codexExitCodeRegex.FindStringSubmatch(line); m != nil {
			code, err := strconv.Atoi(m[1])
			return err == nil && code != 0
		}
	}
	return false
}

// The context window of Codex's own meter: its interface counts the window less a fixed base (the prompt and tools that
// every turn carries), and the tokens of the last request less that same base (tui/src/token_usage.rs and
// tui/src/chatwidget/status_controls.rs of openai/codex). The share the view shows is what that meter does not leave.
const codexContextBaseline = 12000

// codexContextShare is the share of the context window a request of lastTokens tokens used, in whole percent; false when
// the window is unknown or too small to count.
func codexContextShare(lastTokens float64, window float64) (int, bool) {
	if window <= codexContextBaseline || lastTokens < 0 {
		return 0, false
	}
	effective := window - codexContextBaseline
	used := math.Max(lastTokens-codexContextBaseline, 0)
	left := math.Max(effective-used, 0)
	leftPercent := math.Min(math.Max(math.Round(left/effective*100), 0), 100)
	return int(100 - leftPercent), true
}

// noteContext keeps the share of the context window a token_count event says the session uses: the last request's tokens
// against the model's window. An event that holds neither (the first one has no info) leaves the share as it was.
func (a *CodexAdapter) noteContext(ev map[string]any, s *Session) {
	info := obj(ev, "info")
	last, ok := num(obj(info, "last_token_usage"), "total_tokens")
	if !ok {
		return
	}
	window, ok := num(info, "model_context_window")
	if !ok {
		return
	}
	if percent, ok := codexContextShare(last, window); ok {
		s.SetContextShare(percent)
	}
}
