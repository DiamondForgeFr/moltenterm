// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func contextLine(t *testing.T, v any) string {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

type anyMap = map[string]any

func claudeCall(t *testing.T, id string, name string, input anyMap) string {
	return contextLine(t, anyMap{"type": "assistant", "uuid": "a" + id, "timestamp": "2026-12-01T10:00:00.000Z", "message": anyMap{
		"role": "assistant", "content": []any{anyMap{"type": "tool_use", "id": id, "name": name, "input": input}}}})
}

func claudeResult(t *testing.T, id string, text string, failed bool) string {
	return contextLine(t, anyMap{"type": "user", "uuid": "r" + id, "timestamp": "2026-12-01T10:00:01.000Z", "message": anyMap{
		"role": "user", "content": []any{anyMap{"type": "tool_result", "tool_use_id": id, "content": text, "is_error": failed}}}})
}

func claudeText(t *testing.T, text string, more anyMap) string {
	rec := anyMap{"type": "user", "uuid": "u" + text[:min(len(text), 8)], "timestamp": "2026-12-01T10:00:02.000Z", "cwd": "/work/demo",
		"version": "2.1.358", "message": anyMap{"role": "user", "content": text}}
	for k, v := range more {
		rec[k] = v
	}
	return contextLine(t, rec)
}

func TestClaudeContextFacts(t *testing.T) {
	t.Parallel()
	s := MakeSession()
	a := MakeClaudeAdapter(nil)
	parseLines(t, a, s,
		claudeText(t, "Fix the title", nil),
		claudeCall(t, "1", "Read", anyMap{"file_path": "/work/demo/a.go"}),
		claudeResult(t, "1", "package demo", false),
		claudeCall(t, "2", "Read", anyMap{"file_path": "/work/demo/missing.go"}),
		claudeResult(t, "2", "File does not exist.", true),
		claudeCall(t, "3", "Read", anyMap{"file_path": "/work/demo/b.go"}),
		claudeResult(t, "3", "package demo", false),
		claudeCall(t, "4", "Read", anyMap{"file_path": "/work/demo/a.go"}),
		claudeResult(t, "4", "package demo", false),
		claudeCall(t, "5", "Read", anyMap{"file_path": "/work/demo/later.go"}),
		claudeCall(t, "6", "Skill", anyMap{"skill": "tests"}),
		claudeCall(t, "7", "mcp__docs__search", anyMap{"query": "a private question"}),
		claudeCall(t, "8", "Bash", anyMap{"command": "ls"}),
		claudeText(t, "<command-name>/review</command-name><command-args></command-args>", nil),
	)
	got := s.ContextFacts()
	// The latest read first; a failed read, and one without its result yet, put nothing in the context.
	if want := []string{"/work/demo/a.go", "/work/demo/b.go"}; !slices.Equal(got.Reads, want) {
		t.Errorf("reads %q, want %q", got.Reads, want)
	}
	if !slices.Equal(got.Skills, []string{"tests"}) || !slices.Equal(got.Commands, []string{"review"}) || !slices.Equal(got.Tools, []string{"mcp__docs__search"}) {
		t.Errorf("skills %q, commands %q, tools %q", got.Skills, got.Commands, got.Tools)
	}
	if strings.Contains(fmt.Sprintf("%+v", got), "private question") {
		t.Error("a call's argument is kept")
	}
}

const contextTyped = "<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>"

func printed(text string) string {
	return "<local-command-stdout>" + text + "</local-command-stdout>"
}

func claudeSystem(t *testing.T, id string, content string) string {
	return contextLine(t, anyMap{"type": "system", "subtype": "local_command", "uuid": id, "timestamp": "2026-12-01T10:00:02.000Z", "content": content})
}

func TestClaudeContextReportOfTheTranscript(t *testing.T) {
	t.Parallel()
	meta := anyMap{"isMeta": true}
	caveat := claudeText(t, "<local-command-caveat>Do not answer these commands.</local-command-caveat>", meta)
	for name, lines := range map[string][]string{
		"a command's output":        {claudeText(t, contextTyped, nil), claudeText(t, printed(contextScreen), nil)},
		"a command with an option":  {claudeText(t, "<command-name>/context</command-name><command-args>all</command-args>", nil), claudeText(t, printed(contextScreen), nil)},
		"a caveat between":          {claudeText(t, contextTyped, nil), caveat, claudeText(t, printed(contextMarkdown), nil)},
		"a record of the CLI":       {claudeText(t, contextTyped, nil), claudeText(t, printed(""), nil), claudeText(t, contextMarkdown, meta)},
		"system records":            {claudeSystem(t, "s1", contextTyped), claudeSystem(t, "s2", printed(contextMarkdown))},
		"the content's blocks":      {claudeText(t, contextTyped, nil), contextLine(t, anyMap{"type": "user", "uuid": "b1", "timestamp": "2026-12-01T10:00:02.000Z", "message": anyMap{"role": "user", "content": []any{anyMap{"type": "text", "text": printed(contextScreen)}}}})},
		"after an earlier question": {claudeText(t, "How full are you?", nil), claudeCall(t, "1", "Read", anyMap{"file_path": "/a"}), claudeText(t, contextTyped, nil), claudeText(t, printed(contextScreen), nil)},
	} {
		s := MakeSession()
		a := MakeClaudeAdapter(nil)
		parseLines(t, a, s, lines[:len(lines)-1]...)
		before := s.contextRev()
		parseLines(t, a, s, lines[len(lines)-1])
		r := s.ContextFacts().Report
		if r == nil || r.At == 0 || r.Window == 0 {
			t.Errorf("%s: %+v", name, r)
		}
		if s.contextRev() == before {
			t.Errorf("%s: an open block would not ask again", name)
		}
	}
}

// A report is the agent's only right after its own command: anyone can write the same words elsewhere in a transcript.
func TestAReportFromAnywhereElseIsNotBelieved(t *testing.T) {
	t.Parallel()
	meta := anyMap{"isMeta": true}
	typed := claudeText(t, contextTyped, nil)
	answer := contextLine(t, anyMap{"type": "assistant", "uuid": "a9", "timestamp": "2026-12-01T10:00:02.000Z", "message": anyMap{"role": "assistant", "content": []any{anyMap{"type": "text", "text": contextMarkdown}}}})
	for name, lines := range map[string][]string{
		"a message":                             {claudeText(t, contextMarkdown, nil)},
		"a message right after the command":     {typed, claudeText(t, contextMarkdown, nil)},
		"a message that quotes an output":       {claudeText(t, "Look: "+printed(contextMarkdown), nil)},
		"a message made as an output":           {claudeText(t, printed(contextMarkdown), nil)},
		"the same, after the command's own":     {typed, claudeText(t, printed("Not available."), nil), claudeText(t, printed(contextMarkdown), nil)},
		"a message that quotes the command":     {claudeText(t, "Run "+contextTyped, nil), claudeText(t, printed(contextMarkdown), nil)},
		"a message that holds both":             {claudeText(t, contextTyped+printed(contextMarkdown), nil)},
		"another command's output":              {claudeText(t, "<command-name>/kit:status</command-name>", nil), claudeText(t, printed(contextMarkdown), nil)},
		"another command after it":              {typed, claudeText(t, "<command-name>/kit:status</command-name>", nil), claudeText(t, printed(contextMarkdown), nil)},
		"another command, in system records":    {claudeSystem(t, "s1", "<command-name>/kit:status</command-name>"), claudeSystem(t, "s2", printed(contextMarkdown))},
		"a skill's text":                        {claudeCall(t, "1", "Skill", anyMap{"skill": "tests"}), claudeResult(t, "1", "Launching", false), claudeText(t, contextMarkdown, meta)},
		"a skill's text, after the command":     {typed, claudeText(t, printed(""), nil), claudeCall(t, "1", "Skill", anyMap{"skill": "tests"}), claudeText(t, contextMarkdown, meta)},
		"a tool's result":                       {typed, claudeCall(t, "1", "Bash", anyMap{"command": "cat a"}), claudeResult(t, "1", printed(contextMarkdown), false)},
		"the agent's answer":                    {typed, answer},
		"an output after the agent's answer":    {typed, answer, claudeText(t, printed(contextMarkdown), nil)},
		"an output after the developer's words": {typed, claudeText(t, "Go on", nil), claudeText(t, printed(contextMarkdown), nil)},
	} {
		s := MakeSession()
		parseLines(t, MakeClaudeAdapter(nil), s, lines...)
		if r := s.ContextFacts().Report; r != nil {
			t.Errorf("%s was believed: %+v", name, r)
		}
	}
}

// Of the two forms of one report, the one that lists more stays, whatever their order.
func TestContextReportKeepsTheOneThatListsMore(t *testing.T) {
	t.Parallel()
	short := "Context Usage\n76k/200k tokens (38%)\nMessages: 40k tokens (20%)\n"
	for _, texts := range [][]string{{contextMarkdown, short}, {short, contextMarkdown}} {
		s := MakeSession()
		s.noteContextAsked(true)
		s.NoteContextOutput(printed(texts[0]), false, 1)
		s.NoteContextOutput(texts[1], true, 1)
		if r := s.ContextFacts().Report; r == nil || len(r.ToolRows) != 2 {
			t.Errorf("%+v", r)
		}
	}
}

func TestCompactionEmptiesWhatWasRead(t *testing.T) {
	t.Parallel()
	s := MakeSession()
	a := MakeClaudeAdapter(nil)
	parseLines(t, a, s,
		claudeCall(t, "1", "Read", anyMap{"file_path": "/work/demo/a.go"}), claudeResult(t, "1", "x", false),
		claudeCall(t, "2", "Read", anyMap{"file_path": "/work/demo/b.go"}), claudeResult(t, "2", "x", false),
		claudeCall(t, "3", "Skill", anyMap{"skill": "tests"}),
		claudeText(t, contextTyped, nil), claudeText(t, printed(contextMarkdown), nil),
		contextLine(t, anyMap{"type": "system", "subtype": "compact_boundary", "uuid": "c1", "timestamp": "2026-12-01T10:00:03.000Z", "content": "Conversation compacted"}),
		claudeCall(t, "4", "Read", anyMap{"file_path": "/work/demo/c.go"}), claudeResult(t, "4", "x", false),
	)
	got := s.ContextFacts()
	if !slices.Equal(got.Reads, []string{"/work/demo/c.go"}) || got.ReadsBefore != 2 || got.Compactions == 0 || got.Report != nil {
		t.Errorf("reads %q, before %d, report %+v", got.Reads, got.ReadsBefore, got.Report)
	}
	if !slices.Equal(got.Skills, []string{"tests"}) {
		t.Errorf("a skill used earlier in the conversation is still a used one: %q", got.Skills)
	}
}

// Codex: a skill the developer names comes as a fragment of his message, and a server's tool is a call by its name.
func TestCodexContextFacts(t *testing.T) {
	t.Parallel()
	s := MakeSession()
	item := func(payload anyMap) string {
		return contextLine(t, anyMap{"timestamp": "2026-12-01T10:00:00.000Z", "type": "response_item", "payload": payload})
	}
	parseLines(t, MakeCodexAdapter(nil), s,
		item(anyMap{"type": "message", "role": "user", "content": []any{anyMap{"type": "input_text", "text": "<skill>\n<name>tests</name>\n<path>/s/tests/SKILL.md</path>\nBody\n</skill>"}}}),
		item(anyMap{"type": "message", "role": "user", "content": []any{anyMap{"type": "input_text", "text": "Explain <skill><name>nothing</name></skill>"}}}),
		item(anyMap{"type": "function_call", "name": "mcp__docs__search", "call_id": "c1", "arguments": `{"query":"a private question"}`}),
		item(anyMap{"type": "function_call", "namespace": "mcp__db", "name": "query", "call_id": "c2", "arguments": "{}"}),
		item(anyMap{"type": "function_call", "name": "shell", "call_id": "c3", "arguments": `{"command":["cat","a.go"]}`}),
	)
	got := s.ContextFacts()
	if !slices.Equal(got.Skills, []string{"tests"}) || !slices.Equal(got.Tools, []string{"mcp__docs__search", "mcp__db__query"}) {
		t.Errorf("skills %q, tools %q", got.Skills, got.Tools)
	}
	if len(got.Reads) != 0 {
		t.Errorf("a shell command was read as a file: %q", got.Reads)
	}
}

// Codex calls a server's tool from a script with no call of that name (#3104): the record of the call tells it, in both forms
// a session is kept in. A call the model made itself leaves its name and that record, and counts once.
func TestCodexToolsCalledFromAScript(t *testing.T) {
	t.Parallel()
	s := MakeSession()
	line := func(kind string, payload anyMap) string {
		return contextLine(t, anyMap{"timestamp": "2026-12-01T10:00:00.000Z", "type": kind, "payload": payload})
	}
	made := func(server string, tool string) string {
		return line("event_msg", anyMap{"type": "item_completed", "turn_id": "turn-1", "item": anyMap{"type": "McpToolCall", "id": "i1",
			"server": server, "tool": tool, "arguments": anyMap{"q": "a private question"}, "status": "completed"}})
	}
	parseLines(t, MakeCodexAdapter(nil), s,
		line("response_item", anyMap{"type": "custom_tool_call", "name": "exec", "call_id": "c1", "input": `text(await tools.mcp__team_docs__get_page({"q":"a private question"}));`}),
		made("team.docs", "get-page"),
		line("response_item", anyMap{"type": "function_call", "name": "mcp__db__query", "call_id": "c2", "arguments": "{}"}),
		made("db", "query"),
		line("event_msg", anyMap{"type": "mcp_tool_call_end", "call_id": "c3", "invocation": anyMap{"server": "old", "tool": "list", "arguments": anyMap{}}}),
		made("", "nameless"),
	)
	if got := s.ContextFacts().Tools; !slices.Equal(got, []string{"mcp__team_docs__get_page", "mcp__db__query", "mcp__old__list"}) {
		t.Errorf("tools %q", got)
	}
}

func TestKimiContextFacts(t *testing.T) {
	t.Parallel()
	s := MakeSession()
	s.Cwd = "/work/demo"
	event := func(ev anyMap) string {
		return contextLine(t, anyMap{"type": "context.append_loop_event", "time": 1764583200000, "event": ev})
	}
	call := func(id string, name string, args anyMap) string {
		return event(anyMap{"type": "tool.call", "toolCallId": id, "name": name, "args": args})
	}
	result := func(id string, failed bool) string {
		return event(anyMap{"type": "tool.result", "toolCallId": id, "result": anyMap{"output": "x", "isError": failed}})
	}
	a := MakeKimiAdapter(nil)
	parseLines(t, a, s,
		call("1", "Read", anyMap{"path": "a.go"}), result("1", false),
		call("2", "Read", anyMap{"path": "/work/demo/gone.go"}), result("2", true),
		call("3", "Skill", anyMap{"skill": "tests"}), result("3", false),
		call("4", "mcp__docs__search", anyMap{"query": "x"}), result("4", false),
	)
	got := s.ContextFacts()
	if !slices.Equal(got.Reads, []string{"/work/demo/a.go"}) || !slices.Equal(got.Skills, []string{"tests"}) || !slices.Equal(got.Tools, []string{"mcp__docs__search"}) {
		t.Errorf("reads %q, skills %q, tools %q", got.Reads, got.Skills, got.Tools)
	}
	parseLines(t, a, s, contextLine(t, anyMap{"type": "context.apply_compaction", "time": 1764583300000}))
	if got := s.ContextFacts(); len(got.Reads) != 0 || got.ReadsBefore != 1 {
		t.Errorf("after a compaction: %+v", got)
	}
}

func TestServerOfATool(t *testing.T) {
	t.Parallel()
	keys := []string{mcpKey("docs"), mcpKey("docs__inner"), mcpKey("plugin:kit:db"), mcpKey("claude.ai Files")}
	for tool, want := range map[string]string{
		"mcp__docs__search":              "docs",
		"mcp__docs__inner__search":       "docs__inner",
		"mcp__plugin_kit_db__query":      "plugin_kit_db",
		"mcp__claude_ai_Files__open":     "claude_ai_files",
		"mcp__other__x":                  "",
		"mcp__docsearch__x":              "",
		"Read":                           "",
		"mcp__" + strings.Repeat("_", 9): "",
	} {
		if got := serverOfTool(tool, keys); got != want {
			t.Errorf("%s: %q, want %q", tool, got, want)
		}
	}
}

// A long session's memory stays bounded, and keeps the latest.
func TestContextFactsAreBounded(t *testing.T) {
	t.Parallel()
	s := MakeSession()
	for i := range maxContextReads + 50 {
		id := fmt.Sprintf("c%d", i)
		s.NoteContextRead(id, fmt.Sprintf("/work/%d", i))
		s.noteContextReadDone(id, false)
	}
	for i := range maxPendingReads * 3 {
		s.NoteContextRead(fmt.Sprintf("p%d", i), "/work/pending")
	}
	got := s.ContextFacts()
	if len(got.Reads) != maxContextReads || got.Reads[0] != fmt.Sprintf("/work/%d", maxContextReads+49) {
		t.Errorf("%d reads, the latest %q", len(got.Reads), got.Reads[0])
	}
	if n := len(s.ctx.readCalls); n > maxPendingReads {
		t.Errorf("%d calls are waited for", n)
	}
}
