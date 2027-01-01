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

// additional_tools: the tools a session is given as it starts (codex-cli 0.167, a developer item), once per session.
// agent_message: what a sub-agent sends the main agent ("Message Type: FINAL_ANSWER ..."), which is no answer of the main
// agent's; the sub-agent's row and the wait_agent step show it.
var codexQuietItems = map[string]bool{
	"reasoning": true, "ghost_snapshot": true, "other": true, "additional_tools": true, "agent_message": true,
}

// codexExecTool is Codex's code-mode tool: a custom_tool_call whose input is a script that calls Codex's other tools
// (tools.exec_command, ...). Until codex-cli 0.163 its input was a command line.
const codexExecTool = "exec"

var (
	// The script Codex writes to run one command and give back its output (codex-cli 0.167.0):
	// `const r = await tools.exec_command({"cmd":"ls -la","workdir":"/tmp/demo",...});\ntext(r.output);\n`. Only this
	// shape is read as that command: the script is data, never evaluated, and any other shape is not guessed at.
	codexExecScriptRegex = regexp.MustCompile(`(?s)^\s*const ([A-Za-z_$][A-Za-z0-9_$]*) = await tools\.exec_command\((\{.*\})\);\s*text\(([A-Za-z_$][A-Za-z0-9_$]*)\.output\);\s*$`)
	// A script calls a tool of Codex's: what marks a script apart from the command line of the older versions.
	codexScriptCallRegex = regexp.MustCompile(`\btools\.[A-Za-z_][A-Za-z0-9_]*\(`)
)

// codexExecCommand reads the arguments of the one exec_command a code-mode script runs, when the script is the simple
// shape that runs it and gives back its output, with a command; false for any other script.
func codexExecCommand(script string) (map[string]any, bool) {
	m := codexExecScriptRegex.FindStringSubmatch(script)
	if m == nil || m[1] != m[3] {
		return nil, false
	}
	var args map[string]any
	if json.Unmarshal([]byte(m[2]), &args) != nil {
		return nil, false
	}
	if cmd, ok := args["cmd"].(string); !ok || strings.TrimSpace(cmd) == "" {
		return nil, false
	}
	return args, true
}

// codexExecTarget is what a code-mode call's line says: the command a simple script runs, nothing for a script of
// another shape (its code is not a command, and what it runs is not known), the command line of an older version.
func codexExecTarget(input string) string {
	if args, ok := codexExecCommand(input); ok {
		return convTargetLine(shellLine(args))
	}
	if codexScriptCallRegex.MatchString(input) {
		return ""
	}
	return convTargetLine(input)
}

// codexExecShellLine is the command line a code-mode call counts for the session's commands: the simple script's
// command, the input of an older version, nothing for another script.
func codexExecShellLine(input string) string {
	if args, ok := codexExecCommand(input); ok {
		return shellLine(args)
	}
	if codexScriptCallRegex.MatchString(input) {
		return ""
	}
	return input
}

// noteCommandExecution gives the end of a command Codex ran (an item_completed CommandExecution: command, exit_code) to
// the code-mode call that ran it. Its aggregated_output is not shown: the call's own output says it already, once.
func (a *CodexAdapter) noteCommandExecution(item map[string]any, s *Session) {
	tl := s.Timeline()
	if tl == nil {
		return
	}
	code, ok := num(item, "exit_code")
	if !ok || code != math.Trunc(code) {
		return
	}
	tl.commandExit(shellLine(map[string]any{"command": item["command"]}), int(code))
}

// codexAnswers reads the answers of Codex's question tool from its output: {"answers": {<question id>: {"answers":
// [<label or text>, ...]}}}, each question's answers joined. Anything else is no answer.
func codexAnswers(content any) map[string]string {
	text := strings.TrimSpace(convResultText(content))
	if !strings.HasPrefix(text, "{") {
		return nil
	}
	var parsed struct {
		Answers map[string]struct {
			Answers []any `json:"answers"`
		} `json:"answers"`
	}
	if json.Unmarshal([]byte(text), &parsed) != nil || parsed.Answers == nil {
		return nil
	}
	rtn := map[string]string{}
	for id, q := range parsed.Answers {
		var parts []string
		for _, a := range q.Answers {
			if s, ok := a.(string); ok && strings.TrimSpace(s) != "" {
				parts = append(parts, s)
			}
		}
		if len(parts) > 0 {
			rtn[id] = strings.Join(parts, ", ")
		}
	}
	return rtn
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

// codexConvImages numbers the images of a message by the placeholders of its text, as ImageRecord reads them.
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

const (
	codexPlanOpen  = "<proposed_plan>"
	codexPlanClose = "</proposed_plan>"
)

// codexPlanText drops the tags plan mode wraps a proposed plan in (codex-cli 0.167): only when the message is the plan,
// the opening tag on its first line and the closing one on its last, each alone. Any other use of the words is text.
func codexPlanText(text string) string {
	lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
	if len(lines) < 2 || strings.TrimSpace(lines[0]) != codexPlanOpen || strings.TrimSpace(lines[len(lines)-1]) != codexPlanClose {
		return text
	}
	return strings.Join(lines[1:len(lines)-1], "\n")
}

// codexScriptHeaderRegex is the wrapping code mode puts before a script's output (#3104), in the exact shape codex-cli
// 0.167.0 wrote it; any other first part is the output itself.
var codexScriptHeaderRegex = regexp.MustCompile(`^Script completed\nWall time \d+(\.\d+)? seconds\nOutput:\n$`)

// codexScriptOutput drops code mode's wrapping from a script's output: a first text part of the exact header shape, or
// that header at the start of a text. The output is shown as the command printed it, once.
func codexScriptOutput(content any) any {
	switch v := content.(type) {
	case []any:
		if len(v) == 0 {
			return content
		}
		first, ok := v[0].(map[string]any)
		if !ok || str(first, "type") != "input_text" || !codexScriptHeaderRegex.MatchString(str(first, "text")) {
			return content
		}
		return v[1:]
	case string:
		cut := 0
		for range 3 {
			next := strings.IndexByte(v[cut:], '\n')
			if next < 0 {
				return content
			}
			cut += next + 1
		}
		if !codexScriptHeaderRegex.MatchString(v[:cut]) {
			return content
		}
		return v[cut:]
	}
	return content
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
