// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

// #3104: the steps of a Codex session as the real trial on codex-cli 0.167.0 recorded them. The records are invented, in
// the shapes measured there: a start-up record, a code-mode script that runs one command, and a question answered.

// codexSimpleScript is the script Codex 0.167.0 writes to run one command.
func codexSimpleScript(cmd string) string {
	args, _ := json.Marshal(map[string]any{"cmd": cmd, "workdir": "/tmp/demo", "yield_time_ms": 10000, "max_output_tokens": 2000})
	return fmt.Sprintf("const r = await tools.exec_command(%s);\ntext(r.output);\n", args)
}

func codexScriptCall(stamp string, callId string, script string) string {
	return fmt.Sprintf(`{"timestamp":%q,"type":"response_item","payload":{"type":"custom_tool_call","status":"completed","call_id":%q,"name":"exec","input":%q}}`, stamp, callId, script)
}

func codexExecution(stamp string, cmd string, output string, exit string) string {
	return fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"item_completed","thread_id":"t1","turn_id":"turn-1","item":{"type":"CommandExecution","id":"exec-1","command":["/bin/zsh","-lc",%q],"cwd":"file:///tmp/demo","parsed_cmd":[{"type":"list_files","cmd":%q,"path":null}],"status":"completed","aggregated_output":%q,"exit_code":%s,"duration":{"secs":0,"nanos":200000000}}}}`,
		stamp, cmd, cmd, output, exit)
}

func codexExecOutput(stamp string, callId string, output string) string {
	return fmt.Sprintf(`{"timestamp":%q,"type":"response_item","payload":{"type":"custom_tool_call_output","call_id":%q,"output":[{"type":"input_text","text":"Script completed\nWall time 0.2 seconds\nOutput:\n"},{"type":"input_text","text":%q}]}}`, stamp, callId, output)
}

const codexTurnOpen = `{"timestamp":"2026-12-01T10:00:01.000Z","type":"event_msg","payload":{"type":"task_started","turn_id":"turn-1","started_at":1764583201}}`

func codexPromptLine(text string) string {
	return fmt.Sprintf(`{"timestamp":"2026-12-01T10:00:01.300Z","type":"event_msg","payload":{"type":"user_message","message":%q}}`, text)
}

// A new session shows nothing for the records Codex writes as it starts; a record really unknown still shows its line.
func TestCodexStartupRecordsAreNotUnknown(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	writeCodexLines(t, path,
		`{"timestamp":"2026-12-01T10:00:00.000Z","type":"session_meta","payload":{"id":"0199c0de-0000-7000-8000-000000003104","cwd":"/tmp/demo","cli_version":"0.167.0"}}`,
		`{"timestamp":"2026-12-01T10:00:00.100Z","type":"response_item","payload":{"type":"additional_tools","role":"developer","tools":[{"name":"exec","description":"Run a script"}]}}`,
		`{"timestamp":"2026-12-01T10:00:00.200Z","type":"world_state","payload":{"full":false}}`,
		`{"timestamp":"2026-12-01T10:00:00.300Z","type":"event_msg","payload":{"type":"thread_settings_applied","thread_id":"t1","thread_settings":{"model":"gpt-demo"}}}`,
	)
	turns := allTurns(t, readCodexConversation(t, path))
	for _, turn := range turns {
		for _, item := range turn.Items {
			if item.Kind == ConvUnknown {
				t.Errorf("a start-up record shows as unknown: %+v", item)
			}
		}
	}
	appendCodexLines(t, path,
		codexTurnOpen,
		codexPromptLine("Hello"),
		`{"timestamp":"2026-12-01T10:00:02.000Z","type":"response_item","payload":{"type":"brand_new_item","role":"developer"}}`,
	)
	turns = allTurns(t, readCodexConversation(t, path))
	wantShape(t, turns, "1 user Hello", "1 unknown x1")
	if turns[0].Items[1].Text != "item brand_new_item" {
		t.Errorf("an unknown record still says what it is: %q", turns[0].Items[1].Text)
	}
}

// Plan mode (codex-cli 0.167.0, the trial's points 5 and 6): the bookkeeping of an answered question and the Plan item show
// nothing, and a proposed plan is shown once, as the assistant's text, without its tags. Another payload of
// retained_context, and tags that do not wrap the whole message, stay as they are.
func TestCodexPlanModeRecords(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	writeCodexLines(t, path,
		codexTurnOpen,
		codexPromptLine("Plan the change"),
		`{"timestamp":"2026-12-01T10:00:02.000Z","type":"retained_context","payload":{"type":"verified_answer","call_id":"call_q","answer":"Dark"}}`,
		`{"timestamp":"2026-12-01T10:00:03.000Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"t1","turn_id":"turn-1","item":{"type":"Plan","id":"turn-1-plan","text":"# Demo plan\n\n1. Change hello.go\n2. Run the tests"}}}`,
		`{"timestamp":"2026-12-01T10:00:03.100Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"<proposed_plan>\n# Demo plan\n\n1. Change hello.go\n2. Run the tests\n</proposed_plan>"}]}}`,
	)
	turns := allTurns(t, readCodexConversation(t, path))
	wantShape(t, turns, "1 user Plan the change", "1 text # Demo plan\\n\\n1. Change hello.go\\n2. Run the tests")
	appendCodexLines(t, path,
		`{"timestamp":"2026-12-01T10:00:04.000Z","type":"retained_context","payload":{"type":"something_else"}}`,
		`{"timestamp":"2026-12-01T10:00:05.000Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Write <proposed_plan> first\n</proposed_plan>"}]}}`,
	)
	turns = allTurns(t, readCodexConversation(t, path))
	items := turns[0].Items
	if len(items) != 4 || items[2].Kind != ConvUnknown || items[2].Text != "record retained_context" {
		t.Fatalf("another retained_context stays unknown: %+v", items)
	}
	if items[3].Text != "Write <proposed_plan> first\n</proposed_plan>" {
		t.Errorf("tags that do not wrap the whole message are text: %q", items[3].Text)
	}
}

// A sub-agent's records in the main rollout (the third trial's 2): the completed CollabAgentToolCall repeats the wait_agent
// step, and the agent_message a sub-agent sends the main agent is not the main agent's answer. Both show nothing; a
// CollabAgentToolCall that did not complete keeps its line.
func TestCodexSubagentRecordsInTheMainRollout(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	writeCodexLines(t, path,
		codexTurnOpen,
		codexPromptLine("Ask a helper"),
		`{"timestamp":"2026-12-01T10:00:02.000Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"t1","turn_id":"turn-1","item":{"type":"CollabAgentToolCall","id":"collab-1","tool":"wait","status":"completed"}}}`,
		`{"timestamp":"2026-12-01T10:00:02.100Z","type":"response_item","payload":{"type":"agent_message","author":"sub-1","content":"Message Type: FINAL_ANSWER\nThe file is ready."}}`,
	)
	turns := allTurns(t, readCodexConversation(t, path))
	wantShape(t, turns, "1 user Ask a helper")
	appendCodexLines(t, path,
		`{"timestamp":"2026-12-01T10:00:03.000Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"t1","turn_id":"turn-1","item":{"type":"CollabAgentToolCall","id":"collab-2","tool":"wait","status":"failed"}}}`,
	)
	turns = allTurns(t, readCodexConversation(t, path))
	wantShape(t, turns, "1 user Ask a helper", "1 unknown x1")
}

// A command Codex runs through its code-mode script shows the command, its output once and how it ended.
func TestCodexExecStepShowsTheCommand(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	writeCodexLines(t, path,
		codexTurnOpen,
		codexPromptLine("Run ls -la"),
		codexScriptCall("2026-12-01T10:00:02.000Z", "call_ls", codexSimpleScript("ls -la")),
	)
	turns := allTurns(t, readCodexConversation(t, path))
	wantShape(t, turns, "1 user Run ls -la", "1 tool exec ls -la")
	appendCodexLines(t, path,
		codexExecution("2026-12-01T10:00:02.200Z", "ls -la", "total 0\nhello.go\n", "0"),
		codexExecOutput("2026-12-01T10:00:02.300Z", "call_ls", "total 0\nhello.go\n"),
	)
	s := readCodexConversation(t, path)
	turns = allTurns(t, s)
	wantShape(t, turns, "1 user Run ls -la", "1 tool exec ls -la done")
	call := turns[0].Items[1].Tool
	if call.Family != ConvFamilyCommand || call.Error || strings.Count(call.Result, "hello.go") != 1 {
		t.Errorf("the command's output, once, and its result: %+v", call)
	}
	if strings.Contains(call.Target, "tools.") || strings.Contains(call.Target, "const") {
		t.Errorf("the step never shows Codex's script as the command: %q", call.Target)
	}
	if got := s.CommandCounts(); got["ls"] != 1 || got["const"] != 0 {
		t.Errorf("the session counts the command, not the script: %+v", got)
	}
}

// The output of a step is the command's, without code mode's wrapping ("Script completed / Wall time / Output:", the
// trial's point 4), when the wrapping is the exact shape; any other first part is kept, being the output itself.
func TestCodexExecOutputDropsTheScriptWrapping(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	writeCodexLines(t, path,
		codexTurnOpen,
		codexPromptLine("Three commands"),
		codexScriptCall("2026-12-01T10:00:02.000Z", "call_a", codexSimpleScript("ls")),
		codexExecOutput("2026-12-01T10:00:02.300Z", "call_a", "hello.go\n"),
		codexScriptCall("2026-12-01T10:00:03.000Z", "call_b", codexSimpleScript("pwd")),
		`{"timestamp":"2026-12-01T10:00:03.300Z","type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"call_b","output":"Script completed\nWall time 12 seconds\nOutput:\n/tmp/demo\n"}}`,
		codexScriptCall("2026-12-01T10:00:04.000Z", "call_c", codexSimpleScript("cat notes.txt")),
		`{"timestamp":"2026-12-01T10:00:04.300Z","type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"call_c","output":[{"type":"input_text","text":"Script completed\nWall time soon\nOutput:\n"},{"type":"input_text","text":"notes\n"}]}}`,
	)
	turns := allTurns(t, readCodexConversation(t, path))
	a, b, c := turns[0].Items[1].Tool, turns[0].Items[2].Tool, turns[0].Items[3].Tool
	if strings.Contains(a.Result, "Script completed") || strings.TrimSpace(a.Result) != "hello.go" {
		t.Errorf("a list's header part is dropped: %q", a.Result)
	}
	if strings.Contains(b.Result, "Wall time") || strings.TrimSpace(b.Result) != "/tmp/demo" {
		t.Errorf("a text's header is dropped: %q", b.Result)
	}
	if !strings.Contains(c.Result, "Wall time soon") {
		t.Errorf("another shape is kept as it is: %q", c.Result)
	}
}

func TestCodexExecStepFailsOnItsExitCode(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	writeCodexLines(t, path,
		codexTurnOpen,
		codexPromptLine("Run the tests"),
		codexScriptCall("2026-12-01T10:00:02.000Z", "call_a", codexSimpleScript("go test ./...")),
		codexScriptCall("2026-12-01T10:00:02.010Z", "call_b", codexSimpleScript("go vet ./...")),
		// Ended in another order than they started: each end goes to the call of its own command.
		codexExecution("2026-12-01T10:00:03.000Z", "go vet ./...", "", "0"),
		codexExecution("2026-12-01T10:00:04.000Z", "go test ./...", "FAIL\n", "1"),
		codexExecOutput("2026-12-01T10:00:04.100Z", "call_a", "FAIL\n"),
		codexExecOutput("2026-12-01T10:00:04.200Z", "call_b", ""),
	)
	turns := allTurns(t, readCodexConversation(t, path))
	test, vet := turns[0].Items[1].Tool, turns[0].Items[2].Tool
	if !test.Done || !test.Error || test.Target != "go test ./..." {
		t.Errorf("a command that exited with 1 failed: %+v", test)
	}
	if !vet.Done || vet.Error || vet.Target != "go vet ./..." {
		t.Errorf("the other command did not: %+v", vet)
	}
}

// Two calls open at once on the same command: which one an exit code is of is not known, so neither gets a failed mark
// from it (the review's E); each keeps its own output. One open alone, after them, is paired again.
func TestCodexSameCommandTwiceGetsNoGuessedExit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	writeCodexLines(t, path,
		codexTurnOpen,
		codexPromptLine("Run it twice"),
		codexScriptCall("2026-12-01T10:00:02.000Z", "call_a", codexSimpleScript("make check")),
		codexScriptCall("2026-12-01T10:00:02.010Z", "call_b", codexSimpleScript("make check")),
		codexExecution("2026-12-01T10:00:03.000Z", "make check", "", "2"),
		codexExecution("2026-12-01T10:00:03.500Z", "make check", "", "0"),
		codexExecOutput("2026-12-01T10:00:04.100Z", "call_a", "ok\n"),
		codexExecOutput("2026-12-01T10:00:04.200Z", "call_b", "ok\n"),
		codexScriptCall("2026-12-01T10:00:05.000Z", "call_c", codexSimpleScript("make check")),
		codexExecution("2026-12-01T10:00:06.000Z", "make check", "", "2"),
		codexExecOutput("2026-12-01T10:00:06.100Z", "call_c", "fail\n"),
	)
	turns := allTurns(t, readCodexConversation(t, path))
	for i, item := range turns[0].Items[1:3] {
		if !item.Tool.Done || item.Tool.Error {
			t.Errorf("call %d: no failed mark from an exit that may be the other's: %+v", i, item.Tool)
		}
	}
	if c := turns[0].Items[3].Tool; !c.Done || !c.Error {
		t.Errorf("a call open alone is paired with its exit: %+v", c)
	}
}

// A script of another shape is never guessed at: its step says no command, and no command's end is given to it.
func TestCodexExecOfAnotherShapeIsNotGuessed(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	script := "const a = await tools.exec_command({\"cmd\":\"ls\"});\nconst b = await tools.exec_command({\"cmd\":\"rm -rf build\"});\ntext(a.output + b.output);\n"
	writeCodexLines(t, path,
		codexTurnOpen,
		codexPromptLine("Two commands"),
		codexScriptCall("2026-12-01T10:00:02.000Z", "call_two", script),
		codexExecution("2026-12-01T10:00:02.200Z", "ls", "", "2"),
		codexExecOutput("2026-12-01T10:00:02.300Z", "call_two", "done"),
	)
	s := readCodexConversation(t, path)
	turns := allTurns(t, s)
	call := turns[0].Items[1].Tool
	if call.Target != "" || call.Error || !call.Done || call.Result == "" {
		t.Errorf("a script of another shape says no command and keeps its output: %+v", call)
	}
	if got := s.CommandCounts(); got["const"] != 0 || got["rm"] != 0 {
		t.Errorf("a script of another shape counts no command: %+v", got)
	}
}

// A clipped or malformed record never breaks the view.
func TestCodexExecStepsSurviveBrokenRecords(t *testing.T) {
	tests := []struct {
		name   string
		script string
	}{
		{"cut in the middle", codexSimpleScript("ls -la")[:40]},
		{"arguments that are not JSON", "const r = await tools.exec_command({cmd: 'ls'});\ntext(r.output);\n"},
		{"another variable printed", "const r = await tools.exec_command({\"cmd\":\"ls\"});\ntext(q.output);\n"},
		{"no command", "const r = await tools.exec_command({\"workdir\":\"/tmp\"});\ntext(r.output);\n"},
		{"a command that is not text", "const r = await tools.exec_command({\"cmd\":[\"ls\"]});\ntext(r.output);\n"},
		{"empty", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "rollout.jsonl")
			writeCodexLines(t, path,
				codexTurnOpen,
				codexPromptLine("Go"),
				codexScriptCall("2026-12-01T10:00:02.000Z", "call_x", tt.script),
				`{"timestamp":"2026-12-01T10:00:02.100Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","command":"ls","exit_code":"one"}}}`,
				`{"timestamp":"2026-12-01T10:00:02.150Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","command":{"a":1},"exit_code":1.5}}}`,
				`{"timestamp":"2026-12-01T10:00:02.160Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution"}}}`,
				codexExecOutput("2026-12-01T10:00:02.200Z", "call_x", "ok"),
			)
			turns := allTurns(t, readCodexConversation(t, path))
			call := turns[0].Items[1].Tool
			if !call.Done || call.Error || call.Target != "" {
				t.Errorf("a script that is not the simple shape names no command: %+v", call)
			}
		})
	}
}

// An answered question shows its answer, by its id; an answer for another id, or none, is not claimed.
func TestCodexQuestionAnswers(t *testing.T) {
	call := `{"timestamp":"2026-12-01T10:00:02.000Z","type":"response_item","payload":{"type":"function_call","name":"request_user_input","call_id":"call_q","arguments":"{\"questions\":[{\"id\":\"button_color\",\"header\":\"Colour\",\"question\":\"Which colour for the button?\",\"options\":[{\"label\":\"Blue (Recommended)\",\"description\":\"Matches the theme\"}]},{\"id\":\"size\",\"header\":\"Size\",\"question\":\"Which size?\",\"options\":[]},{\"header\":\"Name\",\"question\":\"Which name?\"}]}"}}`
	tests := []struct {
		name   string
		output string
		want   []string
	}{
		{"answered", `{\"answers\":{\"button_color\":{\"answers\":[\"Blue (Recommended)\"]}}}`, []string{"Blue (Recommended)", "", ""}},
		{"two answers of one question", `{\"answers\":{\"size\":{\"answers\":[\"Small\",\"Wide\"]}}}`, []string{"", "Small, Wide", ""}},
		{"an id it did not ask", `{\"answers\":{\"other\":{\"answers\":[\"Red\"]}}}`, []string{"", "", ""}},
		{"no id: never matched", `{\"answers\":{\"\":{\"answers\":[\"Ghost\"]}}}`, []string{"", "", ""}},
		{"not answers", `aborted by user after 6.7s`, []string{"", "", ""}},
		{"malformed", `{\"answers\":{\"button_color\":{\"answers\":\"Blue\"}}}`, []string{"", "", ""}},
		{"cut", `{\"answers\":{\"button_color\":{\"ans`, []string{"", "", ""}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "rollout.jsonl")
			writeCodexLines(t, path,
				codexTurnOpen,
				codexPromptLine("Pick a colour"),
				call,
				`{"timestamp":"2026-12-01T10:00:09.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"call_q","output":"`+tt.output+`"}}`,
			)
			turns := allTurns(t, readCodexConversation(t, path))
			ask := turns[0].Items[1].Tool
			if !ask.Done || len(ask.Asked) != 3 {
				t.Fatalf("the questions: %+v", ask)
			}
			for i, want := range tt.want {
				if got := ask.Asked[i]; got.Answer != want || got.Answered != (want != "") {
					t.Errorf("question %d: %+v, want %q", i, got, want)
				}
			}
		})
	}
}
