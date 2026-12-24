// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The plan of a turn (FR-CONV-002, AC-2, AC-9) is the tasks the turn created or changed: the list the agent holds carries
// tasks over from earlier turns, and the same turn must show the same steps read whole, read from a transcript's tail
// and read as a page of earlier turns, wherever the window starts.

const planSession = "c0000040-0000-0000-0000-000000000040"

// planTranscript writes the records of a session turn by turn: a message, the agent's plan calls and text, the end of
// the turn. Each turn is padded with a text of pad bytes so that a window of a few kilobytes starts inside one.
type planTranscript struct {
	b       strings.Builder
	n       int
	pad     int
	offsets []int64
}

func (p *planTranscript) stamp() string {
	p.n++
	return fmt.Sprintf("2026-12-06T%02d:%02d:%02d.000Z", (p.n/3600)%24, (p.n/60)%60, p.n%60)
}

func (p *planTranscript) record(kind string, message any, extra string) {
	raw, _ := json.Marshal(message)
	stamp := p.stamp()
	fmt.Fprintf(&p.b, `{"type":%q,"message":%s,%s"uuid":"r%d","sessionId":%q,"timestamp":%q}`+"\n", kind, raw, extra, p.n, planSession, stamp)
}

func (p *planTranscript) turn(text string) {
	p.offsets = append(p.offsets, int64(p.b.Len()))
	p.record("user", map[string]any{"role": "user", "content": text}, "")
}

func (p *planTranscript) say(text string) {
	p.record("assistant", map[string]any{"role": "assistant", "content": []any{map[string]any{"type": "text", "text": text}}}, "")
}

func (p *planTranscript) call(id string, name string, input map[string]any) {
	p.record("assistant", map[string]any{"role": "assistant", "id": "m" + id, "content": []any{map[string]any{"type": "tool_use", "id": id, "name": name, "input": input}}}, "")
}

func (p *planTranscript) result(id string, result map[string]any) {
	raw, _ := json.Marshal(result)
	p.record("user", map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": "ok"}}}, `"toolUseResult":`+string(raw)+",")
}

// todoWrite is the whole list, each task "status:text".
func (p *planTranscript) todoWrite(tasks ...string) {
	var todos []any
	for _, task := range tasks {
		status, text, _ := strings.Cut(task, ":")
		todos = append(todos, map[string]any{"content": text, "status": status, "activeForm": text})
	}
	id := fmt.Sprintf("toolu_w%d", p.n)
	p.call(id, "TodoWrite", map[string]any{"todos": todos})
	p.result(id, map[string]any{"ok": true})
}

func (p *planTranscript) taskCreate(taskId string, subject string) {
	id := fmt.Sprintf("toolu_c%d", p.n)
	p.call(id, "TaskCreate", map[string]any{"subject": subject, "description": "x", "activeForm": subject})
	p.result(id, map[string]any{"task": map[string]any{"id": taskId, "subject": subject}})
}

func (p *planTranscript) taskUpdate(taskId string, status string) {
	id := fmt.Sprintf("toolu_u%d", p.n)
	p.call(id, "TaskUpdate", map[string]any{"taskId": taskId, "status": status})
	p.result(id, map[string]any{"success": true})
}

func (p *planTranscript) end() {
	p.say(strings.Repeat("w", p.pad))
	p.record("system", map[string]any{}, `"subtype":"turn_duration","durationMs":1000,`)
}

func (p *planTranscript) write(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "plan.jsonl")
	if err := os.WriteFile(path, []byte(p.b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// planOf is what a turn shows of the agent's plan: one line per snapshot.
func planOf(turn ConvTurn) []string {
	var lines []string
	for _, item := range turn.Items {
		if item.Kind == ConvPlan {
			lines = append(lines, planLine(item))
		}
	}
	return lines
}

func todoTranscript() *planTranscript {
	p := &planTranscript{pad: 1500}
	p.turn("plan it")
	p.todoWrite("pending:A", "pending:B", "pending:C")
	p.todoWrite("in_progress:A", "pending:B", "pending:C")
	p.todoWrite("completed:A", "in_progress:B", "pending:C")
	p.end()
	p.turn("keep going, no plan this time")
	p.end()
	p.turn("go on")
	p.todoWrite("completed:A", "completed:B", "in_progress:C", "pending:D")
	p.end()
	p.turn("one more thing")
	p.end()
	p.turn("and then")
	p.todoWrite("completed:A", "completed:B", "completed:C", "in_progress:D")
	p.end()
	p.turn("finish")
	p.todoWrite("completed:A", "completed:B", "completed:C", "completed:D", "pending:E")
	p.end()
	p.turn("the same list again")
	p.todoWrite("completed:A", "completed:B", "completed:C", "completed:D", "pending:E")
	p.end()
	p.turn("the last one")
	p.todoWrite("completed:A", "completed:B", "completed:C", "completed:D", "in_progress:E")
	p.end()
	return p
}

func TestTimelinePlanOfATurnIsWhatTheTurnChanged(t *testing.T) {
	p := todoTranscript()
	turns := allTurns(t, readConversation(t, p.write(t)))
	want := [][]string{
		{"pending:A | pending:B | pending:C", "in_progress:A | pending:B | pending:C", "completed:A | in_progress:B | pending:C"},
		nil,
		// A is done since the first turn and is not shown again; C was open and this turn starts it.
		{"completed:B | in_progress:C | pending:D"},
		nil,
		{"completed:C | in_progress:D"},
		{"completed:D | pending:E"},
		// E was left open by the turn before, which this one lists again as it is: it changed nothing.
		nil,
		{"in_progress:E"},
	}
	if len(turns) != len(want) {
		t.Fatalf("turns: %d, want %d", len(turns), len(want))
	}
	for i, turn := range turns {
		if got := planOf(turn); strings.Join(got, "\n") != strings.Join(want[i], "\n") {
			t.Errorf("turn %d:\n%s\nwant:\n%s", i, strings.Join(got, "\n"), strings.Join(want[i], "\n"))
		}
	}
}

// The plan of a turn is what its own records say, so a task another turn created is named by the turn that changes it
// only where the transcript says its text.
func TestTimelinePlanOfATurnLeavesTheTasksOfEarlierTurnsOut(t *testing.T) {
	base, err := os.ReadFile(fixturePath("claude-tasks.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	more := `{"type":"system","subtype":"turn_duration","durationMs":1000,"uuid":"sd1","sessionId":"` + planSession + `","timestamp":"2026-12-02T11:00:05.000Z"}` + "\n" +
		`{"type":"user","message":{"role":"user","content":"Now something else"},"uuid":"k2","sessionId":"` + planSession + `","timestamp":"2026-12-02T12:00:00.000Z"}` + "\n" +
		`{"type":"assistant","message":{"id":"m9","role":"assistant","content":[{"type":"tool_use","id":"toolu_c9","name":"TaskCreate","input":{"subject":"A new thing","description":"x","activeForm":"Doing it"}}]},"uuid":"ka9","sessionId":"` + planSession + `","timestamp":"2026-12-02T12:00:01.000Z"}` + "\n" +
		`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_c9","content":"Task #3 created"}]},"toolUseResult":{"task":{"id":"3","subject":"A new thing"}},"uuid":"ku9","sessionId":"` + planSession + `","timestamp":"2026-12-02T12:00:01.500Z"}` + "\n"
	body := string(base)
	if !strings.HasSuffix(body, "\n") {
		body += "\n"
	}
	path := filepath.Join(t.TempDir(), "plan.jsonl")
	if err := os.WriteFile(path, []byte(body+more), 0o600); err != nil {
		t.Fatal(err)
	}
	turns := allTurns(t, readConversation(t, path))
	if len(turns) != 2 {
		t.Fatalf("turns: %d", len(turns))
	}
	if got := planOf(turns[1]); strings.Join(got, "|") != "pending:A new thing" {
		t.Errorf("the second turn shows the task it created, not the two the first one left (one done, one open): %v", got)
	}
	// The same turn, read from where it begins, is the same.
	a := MakeClaudeAdapter([]string{"/nowhere"})
	s := newConversationSession(a, path, false, true)
	f := openTestFollower(t, path)
	f.offset = int64(len(body) + strings.Index(more, `{"type":"user"`))
	pollConversation(t, a, s, f)
	if got := planOf(allTurns(t, s)[0]); strings.Join(got, "|") != "pending:A new thing" {
		t.Errorf("read from its start: %v", got)
	}
}

// A page of earlier turns shows each turn's plan as the whole transcript does, wherever its window begins: a plan that
// began before the window is read back for (the window grows), up to pageWindowPlan.
func testPagedPlanIsTheWholePlan(t *testing.T, p *planTranscript, firstKept int) {
	t.Helper()
	path := p.write(t)
	a := MakeClaudeAdapter([]string{"/nowhere"})
	whole := map[string][]string{}
	for _, turn := range allTurns(t, readConversation(t, path)) {
		whole[turn.Key] = planOf(turn)
	}
	for _, start := range []int64{700, 1600, 2600, 4100} {
		lowerPageWindows(t, start, 1<<20)
		oldPlan := pageWindowPlan
		pageWindowPlan = 1 << 20
		t.Cleanup(func() { pageWindowPlan = oldPlan })
		for k := firstKept; k < len(p.offsets); k++ {
			page, err := readTurnsBefore(path, a, p.offsets[k])
			if err != nil {
				t.Fatal(err)
			}
			for _, turn := range page.Turns {
				want, ok := whole[turn.Key]
				if !ok {
					t.Fatalf("window %d before turn %d: a turn the whole read does not have: %s", start, k, turn.Key)
				}
				if got := planOf(turn); strings.Join(got, "\n") != strings.Join(want, "\n") {
					t.Errorf("window %d before turn %d, turn %s:\n%s\nwhole read:\n%s", start, k, turn.Key, strings.Join(got, "\n"), strings.Join(want, "\n"))
				}
			}
		}
	}
}

func TestPagedPlanIsTheWholePlanOfAList(t *testing.T) {
	testPagedPlanIsTheWholePlan(t, todoTranscript(), 1)
}

func TestPagedPlanIsTheWholePlanOfTasksCreatedBeforeTheWindow(t *testing.T) {
	p := &planTranscript{pad: 1800}
	p.turn("plan it")
	p.taskCreate("1", "Fix the parser")
	p.taskCreate("2", "Update the docs")
	p.end()
	p.turn("a question")
	p.end()
	p.turn("another one")
	p.end()
	p.turn("go on with the parser")
	p.taskUpdate("1", "in_progress")
	p.taskUpdate("1", "completed")
	p.end()
	p.turn("and the docs")
	p.taskUpdate("2", "in_progress")
	p.end()
	p.turn("thanks")
	p.end()
	testPagedPlanIsTheWholePlan(t, p, 2)

	path := p.write(t)
	whole := allTurns(t, readConversation(t, path))
	if got := planOf(whole[3]); strings.Join(got, "|") != "in_progress:Fix the parser|completed:Fix the parser" {
		t.Errorf("the turn that updates a task names it: %v", got)
	}
	// A window too short to reach the tasks' creation, with no leave to read back, cannot name them.
	lowerPageWindows(t, 2000, 1<<20)
	old := pageWindowPlan
	pageWindowPlan = 1
	t.Cleanup(func() { pageWindowPlan = old })
	page, err := readTurnsBefore(path, MakeClaudeAdapter([]string{"/nowhere"}), p.offsets[4])
	if err != nil {
		t.Fatal(err)
	}
	for _, turn := range page.Turns {
		if turn.Key == keyOf(p.offsets[3]) && len(planOf(turn)) != 0 {
			t.Errorf("without the creation of the task in the window its turn has no plan to show: %v", planOf(turn))
		}
	}
}
