// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// FR-CONV-004 (#3071): the conversation view of a Codex session. The fixtures of testdata/conversation are written by
// hand: invented content in the shape of the rollouts codex-cli 0.163 writes, the one the repository's other Codex
// fixtures follow.

func readCodexConversation(t *testing.T, path string) *Session {
	t.Helper()
	a := MakeCodexAdapter([]string{"/nowhere"})
	s := newConversationSession(a, path, true, true)
	pollConversation(t, a, s, openTestFollower(t, path))
	return s
}

func codexTurns(t *testing.T, name string) []ConvTurn {
	t.Helper()
	return allTurns(t, readCodexConversation(t, fixturePath(name)))
}

func TestCodexConversationTurns(t *testing.T) {
	s := readCodexConversation(t, fixturePath("codex-turns.jsonl"))
	turns := allTurns(t, s)
	if len(turns) != 2 {
		t.Fatalf("turns: %d", len(turns))
	}
	wantShape(t, turns,
		"1 user Add a greeting to hello.go, then run the tests",
		"1 text I will read the file first.\\n\\nThen I will **edit** it.",
		"1 tool exec_command sed -n 1,40p hello.go done",
		"1 tool apply_patch /work/demo/hello.go done",
		"1 tool exec_command go test ./... done",
		"1 text Done. The greeting prints, but one test fails.\\n\\n- `hello.go` changed\\n- run it with `go run hello.go`",
		"2 user Now delete notes.md\\nand tell me what is left",
		"2 tool shell rm notes.md",
	)
	if !turns[0].Ended || turns[0].Interrupted || turns[1].Ended {
		t.Errorf("turn states: %+v %+v", turns[0], turns[1])
	}
	read, patch, run := turns[0].Items[2].Tool, turns[0].Items[3].Tool, turns[0].Items[4].Tool
	if read.Family != ConvFamilyCommand || read.Error || !strings.Contains(read.Result, "func main()") || read.Input != `{"cmd":"sed -n 1,40p hello.go","workdir":"/work/demo"}` {
		t.Errorf("read: %+v", read)
	}
	if patch.Family != ConvFamilyEdit || patch.Added != 1 || patch.Removed != 1 || patch.Path != "/work/demo/hello.go" || len(patch.Edits) != 1 || patch.Files != 1 {
		t.Errorf("a patch carries the edit of the file it changed: %+v", patch)
	}
	if !strings.Contains(patch.Edits[0].Diff, "+\tprintln(\"hello\")") || !strings.Contains(patch.Result, "Success") {
		t.Errorf("the patch keeps its diff and its result: %+v", patch)
	}
	if !run.Error || run.Family != ConvFamilyCommand || !strings.Contains(run.Input, `go test ./...\necho done`) {
		t.Errorf("a command that exited with a code says it failed: %+v", run)
	}
	if !strings.Contains(run.Result, "FAIL\tdemo\t0.012s\ndone\n") || strings.Contains(run.Result, "\x1b") || strings.Contains(run.Result, "evil title") {
		t.Errorf("a result is plain text, its escapes stripped: %q", run.Result)
	}
	last := turns[1].Items[1].Tool
	if last.Done || last.Error || last.Family != ConvFamilyCommand {
		t.Errorf("a call with no result waits for it: %+v", last)
	}
	if got := s.Model(); got != "gpt-5.5-codex" {
		t.Errorf("the model is the turn context's: %q", got)
	}
	if got := s.Effort(); got != "high" {
		t.Errorf("the effort is the turn context's: %q", got)
	}
}

// A message of the developer the task records is the turn's own, and the text of the task it opens is the answer: nothing
// of the CLI's context for the agent shows.
func TestCodexConversationShowsNoContextOfTheCli(t *testing.T) {
	for _, turn := range codexTurns(t, "codex-turns.jsonl") {
		for _, item := range turn.Items {
			if strings.Contains(item.Text, "environment_context") || strings.Contains(item.Text, "/work/demo</cwd>") {
				t.Errorf("the CLI's context shows as a message: %+v", item)
			}
		}
	}
}

func TestCodexConversationImages(t *testing.T) {
	turns := codexTurns(t, "codex-images.jsonl")
	wantShape(t, turns,
		"1 user What is wrong with  and ? [images 1,2]",
		"1 text The first one is cropped.",
		"2 user Now this one [images 3]",
		"2 text That one is fine.",
	)
	if images := turns[0].Items[0].Images; len(images) != 2 || images[0].At == 0 || images[0].At != images[1].At {
		t.Errorf("the images are named by their number and the time of their message, never a path: %+v", images)
	}
	for _, turn := range turns {
		for _, item := range turn.Items {
			if strings.Contains(item.Text, "shot-") || strings.Contains(item.Text, "base64") {
				t.Errorf("a path or a content in a message: %+v", item)
			}
		}
	}
}

func TestCodexConversationInterruptions(t *testing.T) {
	turns := codexTurns(t, "codex-interrupted.jsonl")
	wantShape(t, turns,
		"1 user Run the long benchmark",
		"1 tool exec_command go test -bench . ./...",
		"2 user Never mind, just list the files",
		"2 tool exec_command ls",
		"3 user Actually, show the tree",
		"3 text Here is the tree.",
	)
	if !turns[0].Interrupted || !turns[0].Ended {
		t.Errorf("a task the developer interrupted is interrupted: %+v", turns[0])
	}
	if turns[1].Interrupted || !turns[1].Ended {
		t.Errorf("a task a new message replaced is over, and was not interrupted: %+v", turns[1])
	}
	if turns[2].Interrupted || !turns[2].Ended {
		t.Errorf("turn 3: %+v", turns[2])
	}
}

func TestCodexConversationCompaction(t *testing.T) {
	turns := codexTurns(t, "codex-compact.jsonl")
	wantShape(t, turns,
		"1 user Summarise the module",
		"1 text It parses the config.",
		"2 user Go on",
		"2 compact ",
		"2 text Going on.",
	)
}

func TestCodexConversationUnknownRecords(t *testing.T) {
	a := MakeCodexAdapter([]string{"/nowhere"})
	s := MakeSession()
	s.keepTimeline()
	path := fixturePath("codex-unknown.jsonl")
	pollConversation(t, a, s, openTestFollower(t, path))
	turns := allTurns(t, s)
	wantShape(t, turns,
		"1 user Check the build",
		"1 text Checking.",
		"1 unknown x4",
		"1 text The build is fine.",
	)
	if text := turns[0].Items[2].Text; text != "event entered_review_mode" {
		t.Errorf("an unknown line says what the record is: %q", text)
	}
}

// What nothing reads is shown as a line the terminal answers; what is only bookkeeping (a token count, a streamed copy of a
// message, the begin and end of a call whose own record is read) is not.
func TestCodexConversationQuietRecordsAreNotLines(t *testing.T) {
	for _, turn := range codexTurns(t, "codex-turns.jsonl") {
		for _, item := range turn.Items {
			if item.Kind == ConvUnknown {
				t.Errorf("bookkeeping shows as an unknown line: %+v", item)
			}
		}
	}
}

func TestCodexConversationShowsAForkedHistoryOnce(t *testing.T) {
	turns := codexTurns(t, "codex-resumed.jsonl")
	wantShape(t, turns,
		"1 user List the files",
		"1 tool exec_command ls done",
		"1 text One file: hello.go.",
		"2 user Now count them",
		"2 text One.",
	)
}

func TestCodexConversationPlan(t *testing.T) {
	turns := codexTurns(t, "codex-plan.jsonl")
	var plans [][]Todo
	var calls int
	for _, item := range turns[0].Items {
		switch item.Kind {
		case ConvPlan:
			plans = append(plans, item.Plan)
		case ConvTool:
			if item.Tool.Name == "update_plan" {
				calls++
			}
		}
	}
	if len(plans) != 2 || calls != 2 {
		t.Fatalf("the plan is a snapshot for each change, shown once although the call and the event say it: %d plans, %d calls", len(plans), calls)
	}
	if plans[0][0].Text != "Find the typo" || plans[0][0].Status != TodoInProgress || len(plans[0]) != 2 {
		t.Errorf("the first snapshot: %+v", plans[0])
	}
	if plans[1][0].Status != TodoCompleted || plans[1][1].Status != TodoInProgress {
		t.Errorf("the second snapshot: %+v", plans[1])
	}
}

func TestCodexConversationMessageInTheMiddleOfATask(t *testing.T) {
	turns := codexTurns(t, "codex-midtask.jsonl")
	wantShape(t, turns,
		"1 user Refactor the parser",
		"1 tool exec_command grep -rn Parse . done",
		"1 user Also keep the old API",
		"1 text Kept it.",
		"2 user Thanks",
		"2 text You are welcome.",
		"3 text A background task finished.",
	)
	if !turns[0].Ended {
		t.Errorf("a task whose end was never recorded is over when the next one starts: %+v", turns[0])
	}
	if !turns[1].Ended || !turns[2].Ended {
		t.Errorf("turns: %+v %+v", turns[1], turns[2])
	}
}

func TestCodexConversationContext(t *testing.T) {
	s := readCodexConversation(t, fixturePath("codex-context.jsonl"))
	c := s.ContextShare()
	if c == nil || c.Percent != 50 {
		t.Fatalf("the share is the one Codex's own meter leaves of the window: %+v", c)
	}
	if got := MakeSession().ContextShare(); got != nil {
		t.Errorf("a session that says nothing has no share: %+v", got)
	}
}

func TestCodexContextShare(t *testing.T) {
	tests := []struct {
		name         string
		last, window float64
		want         int
		ok           bool
	}{
		{"half", 62000, 112000, 50, true},
		{"the base alone", 12000, 112000, 0, true},
		{"less than the base", 3000, 112000, 0, true},
		{"full", 112000, 112000, 100, true},
		{"over", 200000, 112000, 100, true},
		{"a big window", 130000, 258400, 48, true},
		{"no window", 5000, 0, 0, false},
		{"a window the base takes", 5000, 12000, 0, false},
		{"a count below zero", -1, 112000, 0, false},
	}
	for _, tt := range tests {
		got, ok := codexContextShare(tt.last, tt.window)
		if got != tt.want || ok != tt.ok {
			t.Errorf("%s: %d %v, want %d %v", tt.name, got, ok, tt.want, tt.ok)
		}
	}
}

func TestCodexOutputFailed(t *testing.T) {
	tests := []struct {
		name   string
		output any
		want   bool
	}{
		{"exit 1", "Chunk ID: a\nWall time: 1.0000 seconds\nProcess exited with code 1\nOutput:\nboom", true},
		{"exit 0", "Chunk ID: a\nWall time: 1.0000 seconds\nProcess exited with code 0\nOutput:\nok", false},
		{"still running", "Chunk ID: a\nWall time: 1.0000 seconds\nProcess running with session ID 4\nOutput:\n...", false},
		{"the output says it, the header does not", "Chunk ID: a\nWall time: 1.0000 seconds\nOutput:\nProcess exited with code 3", false},
		{"no header", "Process exited with code 3", true},
		{"json exit 2", `{"output":"x","metadata":{"exit_code":2,"duration_seconds":0.1}}`, true},
		{"json exit 0", `{"output":"x","metadata":{"exit_code":0,"duration_seconds":0.1}}`, false},
		{"json without a code", `{"output":"x"}`, false},
		{"a tool's own text", "Success. Updated the following files:\nM a.go\n", false},
		{"content items", []any{map[string]any{"type": "input_text", "text": "Process exited with code 1\nOutput:\n"}}, true},
		{"nothing", nil, false},
	}
	for _, tt := range tests {
		if got := codexOutputFailed(tt.output); got != tt.want {
			t.Errorf("%s: %v, want %v", tt.name, got, tt.want)
		}
	}
}

func TestCodexConversationToolFamilies(t *testing.T) {
	families := map[string]string{
		"exec_command": ConvFamilyCommand, "shell": ConvFamilyCommand, "shell_command": ConvFamilyCommand, "local_shell": ConvFamilyCommand,
		"apply_patch": ConvFamilyEdit, "view_image": ConvFamilyRead, "web_search": ConvFamilyWeb, "spawn_agent": ConvFamilyAgent,
		"wait_agent": ConvFamilyAgent, "request_user_input": ConvFamilyAsk, "update_plan": ConvFamilyOther,
		"mcp__demo__lookup": ConvFamilyOther,
		// Claude Code's own, which the same function keeps.
		"Bash": ConvFamilyCommand, "Edit": ConvFamilyEdit, "AskUserQuestion": ConvFamilyAsk,
	}
	for name, want := range families {
		if got := convFamily(name); got != want {
			t.Errorf("%s: %q, want %q", name, got, want)
		}
	}
}

func TestCodexConversationTargets(t *testing.T) {
	tests := []struct {
		tool  string
		input map[string]any
		want  string
	}{
		{"exec_command", map[string]any{"cmd": "go test ./...\necho done"}, "go test ./..."},
		{"shell", map[string]any{"command": []any{"bash", "-lc", "rm notes.md"}}, "rm notes.md"},
		{"shell", map[string]any{"command": []any{"git", "status"}}, "git status"},
		{"exec", map[string]any{"input": codexSimpleScript("ls -la")}, "ls -la"},
		{"exec", map[string]any{"input": "text(await tools.exec_command({cmd: 'ls'}));"}, ""},
		{"exec", map[string]any{"input": "sed -i s/teh/the/ README.md"}, "sed -i s/teh/the/ README.md"},
		{"apply_patch", map[string]any{"input": "*** Begin Patch\n*** Add File: docs/new.md\n+x\n*** End Patch"}, "docs/new.md"},
		{"view_image", map[string]any{"path": "/work/demo/a.png"}, "/work/demo/a.png"},
		{"web_search", map[string]any{"type": "search", "query": "go embed"}, "go embed"},
		{"spawn_agent", map[string]any{"task_name": "audit_reliability"}, "audit_reliability"},
		{"Bash", map[string]any{"command": "ls -la", "description": "List"}, "ls -la"},
		{"Bash", map[string]any{"command": "", "description": "List"}, "List"},
	}
	for _, tt := range tests {
		if got := convTarget(tt.tool, tt.input); got != tt.want {
			t.Errorf("%s %v: %q, want %q", tt.tool, tt.input, got, tt.want)
		}
	}
}

// A web search is one record that is its own result: it is shown done, with what it searched for.
func TestCodexConversationWebSearch(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	writeCodexLines(t, path,
		`{"timestamp":"2026-12-01T10:00:01.000Z","type":"event_msg","payload":{"type":"task_started","turn_id":"turn-1"}}`,
		`{"timestamp":"2026-12-01T10:00:01.100Z","type":"event_msg","payload":{"type":"user_message","message":"Look it up"}}`,
		`{"timestamp":"2026-12-01T10:00:02.000Z","type":"response_item","payload":{"type":"web_search_call","id":"ws_1","status":"completed","action":{"type":"search","query":"go embed directive"}}}`,
		`{"timestamp":"2026-12-01T10:00:02.100Z","type":"event_msg","payload":{"type":"web_search_end","call_id":"ws_1","query":"go embed directive"}}`,
	)
	turns := allTurns(t, readCodexConversation(t, path))
	wantShape(t, turns, "1 user Look it up", "1 tool web_search go embed directive done")
	if turns[0].Items[1].Tool.Family != ConvFamilyWeb {
		t.Errorf("family: %+v", turns[0].Items[1].Tool)
	}
}

// The message a sub-agent is spawned with is encrypted by Codex and is never shown, nor decoded: the call shows who it
// started and what it is called, as an agent call.
func TestCodexConversationSubagentCallHidesItsMessage(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	at := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	writeCodexLines(t, path,
		codexTurnEvent(at, "task_started"),
		fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"user_message","message":"Audit it"}}`, codexStamp(at.Add(time.Second))),
		codexSpawnCall(at.Add(2*time.Second), "call_spawn", "audit_reliability", "sf-fix", ""),
		codexSpawnOutput(at.Add(3*time.Second), "call_spawn", "/root/audit_reliability"),
	)
	s := readCodexConversation(t, path)
	turns := allTurns(t, s)
	call := turns[0].Items[1].Tool
	if call.Family != ConvFamilyAgent || call.Target != "audit_reliability" || !call.Done {
		t.Errorf("an agent call: %+v", call)
	}
	if strings.Contains(call.Input, codexSubSecret) || strings.Contains(call.Result, codexSubSecret) {
		t.Errorf("the message a sub-agent is given is never shown: %+v", call)
	}
	if subs := s.Subagents(); len(subs) != 1 {
		t.Errorf("the sub-agent the call starts is the session's: %+v", subs)
	}
}

// The question tool of Codex: its questions show as the question tool's do, and its answers, keyed by the questions' ids,
// are read back (#3104).
func TestCodexConversationQuestion(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	call := `{"timestamp":"2026-12-01T10:00:02.000Z","type":"response_item","payload":{"type":"function_call","name":"request_user_input","arguments":"{\"questions\":[{\"id\":\"q1\",\"header\":\"Scope\",\"question\":\"Which package should change?\",\"options\":[{\"label\":\"core\",\"description\":\"The core\"}]}]}","call_id":"call_q"}}`
	lines := []string{
		`{"timestamp":"2026-12-01T10:00:01.000Z","type":"event_msg","payload":{"type":"task_started","turn_id":"turn-1"}}`,
		`{"timestamp":"2026-12-01T10:00:01.100Z","type":"event_msg","payload":{"type":"user_message","message":"Plan the change"}}`,
		call,
	}
	writeCodexLines(t, path, lines...)
	turns := allTurns(t, readCodexConversation(t, path))
	ask := turns[0].Items[1].Tool
	if ask.Family != ConvFamilyAsk || ask.Done || len(ask.Asked) != 1 || ask.Asked[0].Question != "Which package should change?" {
		t.Fatalf("a question that waits: %+v", ask)
	}
	appendCodexLines(t, path, `{"timestamp":"2026-12-01T10:00:09.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"call_q","output":"{\"answers\":{\"q1\":{\"answers\":[\"core\"]}}}"}}`)
	turns = allTurns(t, readCodexConversation(t, path))
	ask = turns[0].Items[1].Tool
	if !ask.Done || ask.Error || len(ask.Asked) != 1 || !ask.Asked[0].Answered || ask.Asked[0].Answer != "core" {
		t.Errorf("an answered question shows its answer: %+v", ask)
	}
}

func TestCodexConversationLargeOutputIsOnlyTheCallItEnds(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	big := strings.Repeat("x", largeRecordBytes+10)
	writeCodexLines(t, path,
		`{"timestamp":"2026-12-01T10:00:01.000Z","type":"event_msg","payload":{"type":"task_started","turn_id":"turn-1"}}`,
		`{"timestamp":"2026-12-01T10:00:01.100Z","type":"event_msg","payload":{"type":"user_message","message":"Dump the log"}}`,
		`{"timestamp":"2026-12-01T10:00:02.000Z","type":"response_item","payload":{"type":"function_call","name":"exec_command","arguments":"{\"cmd\":\"cat big.log\"}","call_id":"call_big"}}`,
		`{"timestamp":"2026-12-01T10:00:03.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"call_big","output":"`+big+`"}}`,
	)
	turns := allTurns(t, readCodexConversation(t, path))
	call := turns[0].Items[1].Tool
	if !call.Done || !call.TooLarge || call.Result != "" {
		t.Errorf("an output too large to read ends its call and says so: %+v", call)
	}
}

// A call and its result are the same ones whether the rollout was read whole or from the middle of a task.
func TestCodexConversationCallsKeepTheirKeysWhenReadAgain(t *testing.T) {
	path := fixturePath("codex-turns.jsonl")
	first := allTurns(t, readCodexConversation(t, path))
	again := allTurns(t, readCodexConversation(t, path))
	if strings.Join(shape(first), "|") != strings.Join(shape(again), "|") || first[0].Items[3].Key != again[0].Items[3].Key {
		t.Error("a rebuilt timeline has the same keys")
	}
	seen := map[string]bool{}
	for _, turn := range first {
		for _, item := range turn.Items {
			if seen[item.Key] {
				t.Errorf("key %s twice", item.Key)
			}
			seen[item.Key] = true
		}
	}
}

// Nothing of what the timeline wants is made while no conversation holds the session.
func TestCodexConversationCostsNothingWithoutAView(t *testing.T) {
	a := MakeCodexAdapter([]string{"/nowhere"})
	s := MakeSession()
	pollSession(t, a, s, fixturePath("codex-turns.jsonl"))
	if s.Timeline() != nil {
		t.Error("a session builds no timeline unless asked")
	}
	if s.Model() != "gpt-5.5-codex" {
		t.Errorf("the session reads as it did: %q", s.Model())
	}
}

func pollSession(t *testing.T, a Adapter, s *Session, path string) {
	t.Helper()
	pollConversation(t, a, s, openTestFollower(t, path))
}

// Paging back: the turns before one of a Codex rollout are read from the file on its own.
func TestCodexConversationPagesEarlierTurns(t *testing.T) {
	path := fixturePath("codex-turns.jsonl")
	turns := allTurns(t, readCodexConversation(t, path))
	before, ok := turnOffset(turns[1].Key)
	if !ok {
		t.Fatalf("a turn is keyed by an offset: %q", turns[1].Key)
	}
	a := MakeCodexAdapter([]string{"/nowhere"})
	page, err := readTurnsBefore(path, a, before)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Turns) != 1 || page.Earlier || page.Turns[0].Key != turns[0].Key {
		t.Fatalf("the page before the second turn is the first, whole: %+v", page)
	}
	if got := strings.Join(shape(page.Turns), "|"); got != strings.Join(shape(turns[:1]), "|") {
		t.Errorf("the page: %s", got)
	}
}

// A conversation of a block whose agent is Codex: the view reads it as it reads Claude Code's, and an agent whose adapter
// does not read a conversation is left to its terminal, by its adapter and not by its name.
type codexConversationFixture struct {
	m       *Manager
	env     *fakeEnv
	session string
}

func makeCodexConversationFixture(t *testing.T, fixture string) *codexConversationFixture {
	t.Helper()
	root := t.TempDir()
	cwd := t.TempDir()
	start := time.Now().Add(-time.Hour)
	session := codexRolloutPath(root, start, "0199c0de-0000-7000-8000-000000000001")
	if err := os.MkdirAll(filepath.Dir(session), 0o700); err != nil {
		t.Fatal(err)
	}
	copyConversationFixture(t, fixture, session)
	env := &fakeEnv{
		runs:  map[string]molten.AgentRunInfo{"b1": {BlockId: "b1", Agent: "codex", Started: time.Now().Add(-time.Second).UnixMilli(), Running: true}},
		cwds:  map[string]string{"b1": cwd},
		views: map[string]CompanionView{},
	}
	m := makeTestManager(env, root)
	m.adapterFor = func(agent string) Adapter {
		switch agent {
		case molten.AgentIdCodex:
			return MakeCodexAdapter([]string{root})
		case molten.AgentIdClaude:
			return MakeClaudeAdapter([]string{root})
		case molten.AgentIdKimi:
			return MakeKimiAdapter([]string{root})
		}
		return nil
	}
	f := &codexConversationFixture{m: m, env: env, session: session}
	t.Cleanup(func() {
		for _, id := range m.OpenBlocks() {
			m.ForgetBlock(id)
		}
		m.running.Wait()
	})
	if err := m.ReportSession(molten.AgentSessionRequest{BlockId: "b1", Agent: "codex", Path: session}); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestCodexConversationIsAvailableAndRead(t *testing.T) {
	f := makeCodexConversationFixture(t, "codex-turns.jsonl")
	a, err := f.m.ConversationAvailable("b1")
	if err != nil {
		t.Fatal(err)
	}
	if a.Status != ConvAvailable {
		t.Fatalf("a Codex session linked by its hook is available: %+v", a)
	}
	v := waitConversation(t, f.m, "b1", "conv", 0, ready(2))
	if v.Session == nil || v.Session.Model != "gpt-5.5-codex" || v.Session.Effort != "high" || v.Session.Format != "Codex 0.163.0" {
		t.Errorf("the session line: %+v", v.Session)
	}
	if len(v.Turns) != 2 || len(v.Turns[0].Items) != 6 {
		t.Errorf("the turns: %+v", v.Turns)
	}
}

func TestCodexConversationContextReachesTheWindow(t *testing.T) {
	f := makeCodexConversationFixture(t, "codex-context.jsonl")
	v := waitConversation(t, f.m, "b1", "conv", 0, func(v ConversationView) bool { return v.Status == ConvStatusReady && v.Context != nil })
	if v.Context.Percent != 50 {
		t.Errorf("the share: %+v", v.Context)
	}
	w := f.m.watcher("b1")
	key, _ := w.conversationKey()
	if !strings.HasSuffix(key, "/50") {
		t.Errorf("the key changes with the share, so that the window asks again: %q", key)
	}
}

// Whether the view reads an agent is its adapter's to say.
func TestTheViewReadsTheAgentsWhoseAdapterSaysSo(t *testing.T) {
	m := MakeManager()
	for _, agent := range []string{molten.AgentIdClaude, molten.AgentIdCodex} {
		if !m.readsConversation(agent) || !AgentReadsConversation(agent) {
			t.Errorf("%s: its adapter reads a conversation", agent)
		}
	}
	for _, agent := range []string{molten.AgentIdKimi, molten.AgentIdGemini, "", "someone"} {
		if m.readsConversation(agent) || AgentReadsConversation(agent) {
			t.Errorf("%q: no adapter reads a conversation", agent)
		}
	}
	var none *Manager
	if !none.readsConversation(molten.AgentIdCodex) {
		t.Error("a manager that is not there still tells which adapters read")
	}
	if adapterReadsConversation(nil) {
		t.Error("no adapter, no conversation")
	}
}

func TestOtherAgentsAreLeftToTheirTerminal(t *testing.T) {
	f := makeCodexConversationFixture(t, "codex-turns.jsonl")
	f.env.lock.Lock()
	f.env.runs["b2"] = molten.AgentRunInfo{BlockId: "b2", Agent: "kimi", Running: true}
	f.env.cwds["b2"] = t.TempDir()
	f.env.lock.Unlock()
	a, err := f.m.ConversationAvailable("b2")
	if err != nil {
		t.Fatal(err)
	}
	if a.Status != ConvAgentUnread || a.MessageText == nil || a.MessageText.Code != "conversation.agent" {
		t.Errorf("kimi: %+v", a)
	}
}
