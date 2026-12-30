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

func TestClaudeContextReportOfTheTranscript(t *testing.T) {
	t.Parallel()
	for name, line := range map[string]string{
		"a command's output":   claudeText(t, "<local-command-stdout>"+contextScreen+"</local-command-stdout>", nil),
		"a record of the CLI":  claudeText(t, contextMarkdown, anyMap{"isMeta": true}),
		"a system record":      contextLine(t, anyMap{"type": "system", "subtype": "local_command", "uuid": "s1", "timestamp": "2026-12-01T10:00:02.000Z", "content": "<local-command-stdout>" + contextMarkdown + "</local-command-stdout>"}),
		"the content's blocks": contextLine(t, anyMap{"type": "user", "uuid": "b1", "timestamp": "2026-12-01T10:00:02.000Z", "message": anyMap{"role": "user", "content": []any{anyMap{"type": "text", "text": "<local-command-stdout>" + contextScreen + "</local-command-stdout>"}}}}),
	} {
		s := MakeSession()
		before := s.contextRev()
		parseLines(t, MakeClaudeAdapter(nil), s, line)
		r := s.ContextFacts().Report
		if r == nil || r.At == 0 || r.Window == 0 {
			t.Errorf("%s: %+v", name, r)
		}
		if s.contextRev() == before {
			t.Errorf("%s: an open block would not ask again", name)
		}
	}
	// A report the developer pasted in a message is his text, not the agent's word.
	s := MakeSession()
	parseLines(t, MakeClaudeAdapter(nil), s, claudeText(t, contextMarkdown, nil))
	if r := s.ContextFacts().Report; r != nil {
		t.Errorf("a pasted report was believed: %+v", r)
	}
}

// Of the two forms of one report, the one that lists more stays, whatever their order.
func TestContextReportKeepsTheOneThatListsMore(t *testing.T) {
	t.Parallel()
	short := "Context Usage\n76k/200k tokens (38%)\nMessages: 40k tokens (20%)\n"
	for _, texts := range [][]string{{contextMarkdown, short}, {short, contextMarkdown}} {
		s := MakeSession()
		for _, text := range texts {
			s.NoteContextOutput(text, 1)
		}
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
		claudeText(t, "<local-command-stdout>"+contextMarkdown+"</local-command-stdout>", nil),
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
