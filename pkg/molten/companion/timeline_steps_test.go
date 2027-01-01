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
)

// What the timeline keeps for the steps of the view (FR-CONV-002, AC-2, AC-9): the agent's plan as snapshots, the edits
// of a call with their diffs, the mark of a /clear. The steps themselves are built in the window.

func planLine(item ConvItem) string {
	var parts []string
	for _, todo := range item.Plan {
		parts = append(parts, todo.Status+":"+todo.Text)
	}
	return strings.Join(parts, " | ")
}

func itemsOfKind(turn ConvTurn, kind string) []ConvItem {
	var rtn []ConvItem
	for _, item := range turn.Items {
		if item.Kind == kind {
			rtn = append(rtn, item)
		}
	}
	return rtn
}

func TestTimelinePlanSnapshots(t *testing.T) {
	turns := allTurns(t, readConversation(t, fixturePath("claude-plan.jsonl")))
	if len(turns) != 1 {
		t.Fatalf("turns: %d", len(turns))
	}
	plans := itemsOfKind(turns[0], ConvPlan)
	want := []string{
		"in_progress:Read the code | pending:Rename the greeting | pending:Add a test",
		"completed:Read the code | in_progress:Rename the greeting | pending:Add a test",
		"completed:Read the code | completed:Rename the greeting | in_progress:Add a test",
		"completed:Read the code | completed:Rename the greeting | completed:Add a test",
	}
	if len(plans) != len(want) {
		t.Fatalf("snapshots: %d, want %d", len(plans), len(want))
	}
	for i, plan := range plans {
		if planLine(plan) != want[i] {
			t.Errorf("snapshot %d: %s, want %s", i, planLine(plan), want[i])
		}
		if plan.At == 0 || (i > 0 && plan.At <= plans[i-1].At) {
			t.Errorf("a snapshot is stamped with its record's time, in order: %d after %d", plan.At, plans[i-1].At)
		}
	}
	// The snapshot comes right after the call that made it, in the order of the records: what the agent did between two
	// snapshots is what lies between them.
	var order []string
	for _, item := range turns[0].Items {
		switch item.Kind {
		case ConvTool:
			order = append(order, item.Tool.Name)
		default:
			order = append(order, item.Kind)
		}
	}
	got := strings.Join(order, " ")
	wantOrder := "user text TodoWrite plan Read TodoWrite plan Edit TodoWrite plan Bash TodoWrite plan text"
	if got != wantOrder {
		t.Errorf("items: %s\nwant:  %s", got, wantOrder)
	}
	edits := itemsOfKind(turns[0], ConvTool)[3].Tool
	if edits.Name != "Edit" || len(edits.Edits) != 1 {
		t.Fatalf("the edit call: %+v", edits)
	}
	edit := edits.Edits[0]
	if edit.Path != "/work/demo/hello.go" || edit.Kind != FileUpdated || edit.Added != 3 || edit.Removed != 1 || edit.Cut {
		t.Errorf("the edit: %+v", edit)
	}
	if want := "@@ -1,2 +1,3 @@\n package main\n-func greet() {}\n+func hello() {}\n+\n+var _ = hello\n"; edit.Diff != want {
		t.Errorf("the diff, unified hunks as the transcript records them:\n%q\nwant\n%q", edit.Diff, want)
	}
}

func TestTimelineTaskToolsMakeSnapshots(t *testing.T) {
	turns := allTurns(t, readConversation(t, fixturePath("claude-tasks.jsonl")))
	var got []string
	for _, plan := range itemsOfKind(turns[0], ConvPlan) {
		got = append(got, planLine(plan))
	}
	want := []string{
		"pending:Remove the dead code",
		"pending:Remove the dead code | pending:Update the docs",
		"in_progress:Remove the dead code | pending:Update the docs",
		"completed:Remove the dead code | pending:Update the docs",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("snapshots:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// A list that did not change is not kept twice (the agent repeats it in a reminder), and one that changes all the time
// does not grow the turn without end: the last snapshot moves on.
func TestTimelinePlanSnapshotsAreBounded(t *testing.T) {
	s := MakeSession()
	s.keepTimeline()
	s.SetRecordOffset(0)
	s.NoteUserMessage("go", nil, 1, false)
	todos := func(done int) []Todo {
		list := make([]Todo, 3)
		for i := range list {
			list[i] = Todo{Text: fmt.Sprintf("step %d", i), Status: TodoPending}
			if i < done {
				list[i].Status = TodoCompleted
			}
		}
		return list
	}
	s.SetRecordOffset(10)
	s.recordAt = 2
	s.SetTodos(todos(1))
	s.SetRecordOffset(20)
	s.SetTodos(todos(1))
	if plans := itemsOfKind(allTurns(t, s)[0], ConvPlan); len(plans) != 1 {
		t.Fatalf("the same list twice: %d snapshots", len(plans))
	}
	for i := 0; i < 3*convMaxPlans; i++ {
		s.SetRecordOffset(int64(100 + i))
		s.recordAt = int64(10 + i)
		list := todos(0)
		list[0].Text = fmt.Sprintf("step 0, take %d", i)
		s.SetTodos(list)
	}
	plans := itemsOfKind(allTurns(t, s)[0], ConvPlan)
	if len(plans) != convMaxPlans {
		t.Errorf("the turn holds %d snapshots, want %d", len(plans), convMaxPlans)
	}
	if last := plans[len(plans)-1]; last.Plan[0].Text != fmt.Sprintf("step 0, take %d", 3*convMaxPlans-1) {
		t.Errorf("the last snapshot is the newest list: %q", last.Plan[0].Text)
	}
	// An empty list says nothing: the agent that clears its plan ends it, which the earlier snapshots show.
	s.SetRecordOffset(9000)
	s.SetTodos(nil)
	if after := itemsOfKind(allTurns(t, s)[0], ConvPlan); len(after) != len(plans) {
		t.Error("an empty list is not a snapshot")
	}
}

func TestTimelineEditsKeepTheirDiffs(t *testing.T) {
	s := MakeSession()
	s.keepTimeline()
	s.SetRecordOffset(0)
	s.NoteUserMessage("edit a few files", nil, 1, false)
	s.SetRecordOffset(10)
	s.AddToolCall("c1", "Bash", `{"command":"sed -i x"}`, 2)
	s.SetRecordOffset(20)
	s.NoteToolResult("c1", "done", false)
	for i := 0; i < convMaxEdits+3; i++ {
		s.AddFileEdit(fmt.Sprintf("/work/demo/f%d.go", i), FileUpdated, "@@ -1,1 +1,1 @@\n-a\n+b\n", 3)
	}
	tool := allTurns(t, s)[0].Items[1].Tool
	if len(tool.Edits) != convMaxEdits {
		t.Errorf("a call keeps the diffs of its first %d files: %d", convMaxEdits, len(tool.Edits))
	}
	if tool.Added != convMaxEdits+3 || tool.Removed != convMaxEdits+3 {
		t.Errorf("the counts add up all of them: +%d -%d", tool.Added, tool.Removed)
	}
	if tool.Files != convMaxEdits+3 {
		t.Errorf("the call says how many files it changed, the ones past its kept diffs included: %d", tool.Files)
	}
	if tool.Path != "/work/demo/f0.go" {
		t.Errorf("path: %q", tool.Path)
	}
}

func TestTimelineLongDiffIsCutAtALineEnd(t *testing.T) {
	s := MakeSession()
	s.keepTimeline()
	s.SetRecordOffset(0)
	s.NoteUserMessage("rewrite it", nil, 1, false)
	s.SetRecordOffset(10)
	s.AddToolCall("c1", "Write", `{}`, 2)
	s.SetRecordOffset(20)
	s.NoteToolResult("c1", "done", false)
	var diff strings.Builder
	diff.WriteString("@@ -0,0 +1,2000 @@\n")
	for i := 0; i < 2000; i++ {
		fmt.Fprintf(&diff, "+line %d of the new file, which is long enough to pass the cap\n", i)
	}
	// A hidden character in a diff is a mark, as in the call's input; a terminal escape is gone.
	s.AddFileEdit("/work/demo/new\u202etxt.go", FileAdded, "\x1b[31m"+diff.String(), 3)
	edit := allTurns(t, s)[0].Items[1].Tool.Edits[0]
	if !edit.Cut || len(edit.Diff) > convDiffBytes || !strings.HasSuffix(edit.Diff, "\n") {
		t.Errorf("a diff over the cap is cut at the end of a line: cut %v, %d bytes", edit.Cut, len(edit.Diff))
	}
	for _, line := range strings.Split(strings.TrimSuffix(edit.Diff, "\n"), "\n") {
		if line != "@@ -0,0 +1,2000 @@" && !strings.HasPrefix(line, "+line ") {
			t.Fatalf("a line cut in two: %q", line)
		}
	}
	if edit.Added != 2000 || edit.Removed != 0 {
		t.Errorf("the counts are of the whole diff: +%d -%d", edit.Added, edit.Removed)
	}
	if edit.Path != "/work/demo/new<U+202E>txt.go" || edit.Kind != FileAdded {
		t.Errorf("the path shows its hidden character: %q", edit.Path)
	}
	if strings.Contains(edit.Diff, "\x1b") {
		t.Error("a terminal escape is not in a diff")
	}
}

func TestTimelineClearIsAMarkOfItsOwn(t *testing.T) {
	turns := allTurns(t, readConversation(t, fixturePath("claude-clear.jsonl")))
	wantShape(t, turns,
		"1 user What does the parser do?",
		"1 text It reads the records one by one.",
		"2 clear ",
		"3 user Now explain the writer",
		"3 text It writes them back.",
	)
	if !turns[1].Ended || !turns[0].Ended || turns[2].Ended {
		t.Errorf("the mark is a turn that is over: %+v", turns)
	}
	if len(turns[1].Items) != 1 {
		t.Errorf("the empty output of /clear shows nothing: %+v", turns[1].Items)
	}
}

// A /clear that is the last thing the transcript says leaves no turn that goes on: the agent is not at work on it.
func TestTimelineClearAtTheEndIsOver(t *testing.T) {
	whole, err := os.ReadFile(fixturePath("claude-clear.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(whole)), "\n")
	path := filepath.Join(t.TempDir(), "cleared.jsonl")
	if err := os.WriteFile(path, []byte(strings.Join(lines[:5], "\n")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	turns := allTurns(t, readConversation(t, path))
	wantShape(t, turns,
		"1 user What does the parser do?",
		"1 text It reads the records one by one.",
		"2 clear ",
	)
	if len(turns) != 2 || !turns[1].Ended {
		t.Errorf("the turn of a clear is over as soon as it is made: %+v", turns)
	}
}

func TestTimelineEarlierWhenTheTranscriptWasReadFromItsMiddle(t *testing.T) {
	s := MakeSession()
	s.keepTimeline()
	s.SetRecordOffset(500)
	s.NoteUserMessage("a message in the middle of the file", nil, 1, false)
	if !s.Timeline().Earlier() {
		t.Error("a first record past the start of the file has turns before it")
	}
	whole := MakeSession()
	whole.keepTimeline()
	whole.SetRecordOffset(0)
	whole.NoteUserMessage("the first message", nil, 1, false)
	if whole.Timeline().Earlier() {
		t.Error("a transcript read from its start has nothing before")
	}
}

func TestConvSubagentsListsTheOnesAtWorkFirst(t *testing.T) {
	subs := []SubagentInfo{
		{Id: "a", Description: "audit\x1b[31m the build\u202e", State: SubagentDone, Ended: 9},
		{Id: "b", Description: "run the checks", State: SubagentRunning, Since: 5, Background: true},
		{Id: "c", Description: "fix it", State: SubagentFailed},
	}
	got := convSubagents(subs)
	if len(got) != 3 || got[0].Id != "b" || got[1].Id != "a" || got[2].Id != "c" {
		t.Fatalf("order: %+v", got)
	}
	if got[0].Since != 5 || !got[0].Background || got[1].Ended != 9 {
		t.Errorf("fields: %+v", got)
	}
	if got[1].Description != "audit the build<U+202E>" {
		t.Errorf("the description is plain text, its hidden characters shown: %q", got[1].Description)
	}
	// #3211: the conversation counts the same agents as the companion, so the list drops none.
	many := make([]SubagentInfo, 3*MaxSubagents)
	for i := range many {
		many[i] = SubagentInfo{Id: fmt.Sprintf("s%d", i), AgentId: fmt.Sprintf("a%d", i), State: SubagentDone}
	}
	many[len(many)-1].State = SubagentRunning
	list := convSubagents(many)
	if len(list) != len(many) || list[0].Id != fmt.Sprintf("s%d", len(many)-1) || list[0].AgentId != fmt.Sprintf("a%d", len(many)-1) {
		t.Errorf("a long list keeps every sub-agent, the ones at work first: %d of %d, first %+v", len(list), len(many), list[0])
	}
	if convSubagents(nil) != nil {
		t.Error("no sub-agent, no list")
	}
}

// A background agent found quiet (or settled by its own files) changes no record of the transcript, so no turn changes:
// the strip of sub-agents still has to reach the window, which is told by the key the ping is published on.
func TestConversationKeyMovesWhenASubagentChangesWithNoNewRecord(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	waitConversation(t, f.m, "b1", "conv", 0, ready(2))
	appendFile(t, f.session, `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_sub","name":"Agent","input":{"description":"audit the parser","subagent_type":"reviewer","run_in_background":true}}]},"uuid":"sub1","sessionId":"c0000001-0000-0000-0000-000000000001","timestamp":"2026-12-01T10:01:10.000Z"}`+"\n")
	waitConversation(t, f.m, "b1", "conv", 0, func(v ConversationView) bool {
		return len(v.Subagents) > 0 && v.Subagents[0].State == SubagentRunning
	})
	w := f.m.watcher("b1")
	// The loop may sweep the sub-agents too: whichever settles it, the key and what the window is told move together.
	before, rev := w.conversationKey()
	w.lock.Lock()
	unlock := w.lockSession()
	changed := w.session.QuietSubagents(time.Now().UnixMilli(), nil)
	unlock()
	w.lock.Unlock()
	if !changed {
		after, _ := w.conversationKey()
		if after != before {
			return
		}
		t.Fatal("the sub-agent was settled by the loop, and the key did not move")
	}
	after, afterRev := w.conversationKey()
	if after == before {
		t.Error("a sub-agent that went quiet changes what the window shows: the key must move, or no ping tells it")
	}
	if afterRev != rev {
		t.Errorf("no record was read, so the timeline's revision stays: %d then %d", rev, afterRev)
	}
	got := waitConversation(t, f.m, "b1", "conv", afterRev, func(v ConversationView) bool {
		return len(v.Subagents) > 0 && v.Subagents[0].State == SubagentQuiet
	})
	if len(got.Turns) != 0 {
		t.Errorf("no turn changed, only the sub-agent: %+v", got.Turns)
	}
}

func TestConversationViewHoldsTheSubagents(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	v := waitConversation(t, f.m, "b1", "conv", 0, ready(2))
	if len(v.Subagents) != 0 {
		t.Fatalf("no sub-agent yet: %+v", v.Subagents)
	}
	appendFile(t, f.session, `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_sub","name":"Agent","input":{"description":"audit the parser","subagent_type":"reviewer","run_in_background":true}}]},"uuid":"sub1","sessionId":"c0000001-0000-0000-0000-000000000001","timestamp":"2026-12-01T10:01:10.000Z"}`+"\n")
	got := waitConversation(t, f.m, "b1", "conv", 0, func(v ConversationView) bool { return len(v.Subagents) > 0 })
	sub := got.Subagents[0]
	if sub.Id != "toolu_sub" || sub.Description != "audit the parser" || sub.State != SubagentRunning || !sub.Background || sub.Kind != "reviewer" {
		t.Errorf("the sub-agent: %+v", sub)
	}
}
