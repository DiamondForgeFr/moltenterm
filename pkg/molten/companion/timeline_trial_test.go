// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"cmp"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The defects the real trials of #3070 found in the conversation's transcript (#3097), on synthetic records shaped like the
// measured ones.

const trialSession = "c0000010-0000-0000-0000-000000000010"

func trialRecord(body string) string {
	return `{` + body + `,"sessionId":"` + trialSession + `","timestamp":"2026-12-02T10:00:00.000Z"}` + "\n"
}

func trialTranscript(t *testing.T, lines ...string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), trialSession+".jsonl")
	if err := os.WriteFile(path, []byte(strings.Join(lines, "")), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// Defect 4: two calls in one message of the agent, each with its own result, the second a question with its answer. Claude
// Code 2.1.358 writes a call-started record before each call's result, dated after the records that follow it.
func TestTimelineParallelCallsOfOneMessage(t *testing.T) {
	turns := allTurns(t, readConversation(t, fixturePath("claude-parallel-calls.jsonl")))
	wantShape(t, turns,
		"1 user List the files and ask me which one to open",
		"1 tool Bash ls done",
		"1 tool AskUserQuestion  done",
		"1 text I open main.go.",
	)
	if len(turns) != 1 || len(turns[0].Items) != 4 || turns[0].Items[1].Tool == nil || turns[0].Items[2].Tool == nil {
		t.FailNow()
	}
	if msg := turns[0].Items[1].MsgId; msg == "" || turns[0].Items[2].MsgId != msg {
		t.Errorf("both calls carry the message they were made in: %q %q", msg, turns[0].Items[2].MsgId)
	}
	bash, question := turns[0].Items[1].Tool, turns[0].Items[2].Tool
	if bash.Result != "main.go\nnotes.md" {
		t.Errorf("the first call has its own result: %q", bash.Result)
	}
	if len(question.Asked) != 1 || question.Asked[0].Answer != "main.go" || !question.Asked[0].Answered {
		t.Errorf("the question has its own answer: %+v", question.Asked)
	}
}

// Defect 5: the records of the CLI's own book-keeping hold no message and show nothing, whatever their name; a record of a
// type this version does not know that holds a message still says it is shown in the terminal.
func TestTimelineBookKeepingRecordsShowNothing(t *testing.T) {
	lines := []string{trialRecord(`"type":"user","message":{"role":"user","content":"Read the notes"},"uuid":"t1"`)}
	for _, kind := range []string{"session-owner", "tools-used", "api-request-route", "api-request-shape", "api-request-blob",
		"api-request", "data-flow-records", "atis-latch", "call-started", "some-record-of-a-later-version"} {
		lines = append(lines, trialRecord(`"type":"`+kind+`","payload":{"detail":"never shown"}`))
	}
	// Point 12 of the review of #3102: the request sent to the model holds a message with a role and a content, but no uuid.
	for _, role := range []string{"user", "system"} {
		lines = append(lines, `{"type":"api-request-blob","message":{"role":"`+role+`","content":[{"type":"text","text":"never shown"},`+
			`{"type":"tool_addition","name":"never shown"}]},"sessionId":"`+trialSession+`"}`+"\n")
	}
	lines = append(lines,
		trialRecord(`"type":"system","subtype":"local_command","content":"<local-command-stdout>never shown</local-command-stdout>","uuid":"t2"`),
		trialRecord(`"type":"system","subtype":"a_later_notice","uuid":"t3"`),
		trialRecord(`"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"The notes are short."}]},"uuid":"t4"`),
		trialRecord(`"type":"a-later-message","message":{"role":"assistant","content":[{"type":"text","text":"never shown"}]},"uuid":"t5"`),
		// Point 4: a notice with a text of its own, or a level of a problem, says it is shown in the terminal.
		trialRecord(`"type":"system","subtype":"a_later_warning","level":"warning","uuid":"t6"`),
	)
	s := readConversation(t, trialTranscript(t, lines...))
	turns := allTurns(t, s)
	wantShape(t, turns,
		"1 user Read the notes",
		"1 text The notes are short.",
		"1 unknown x2",
	)
	for _, turn := range turns {
		for _, item := range turn.Items {
			if strings.Contains(item.Text, "never shown") {
				t.Errorf("a record's content is never shown: %+v", item)
			}
		}
	}
	if s.Unsupported() {
		t.Error("a transcript with records of the CLI's own is supported")
	}
}

// Defect 6: a message queued while the agent answers stays the last thing of the conversation until the agent takes it.
func TestTimelineQueuedMessageStaysLastUntilTaken(t *testing.T) {
	lines := []string{
		trialRecord(`"type":"user","message":{"role":"user","content":"Write the parser"},"uuid":"q1"`),
		trialRecord(`"type":"queue-operation","operation":"enqueue","content":"and add a test"`),
		trialRecord(`"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"tool_use","id":"toolu_q1","name":"Bash","input":{"command":"ls"}}]},"uuid":"q2"`),
		trialRecord(`"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_q1","content":"parser.go"}]},"uuid":"q3"`),
		trialRecord(`"type":"assistant","message":{"id":"m2","role":"assistant","content":[{"type":"text","text":"The parser reads lines."}]},"uuid":"q4"`),
	}
	path := trialTranscript(t, lines...)
	wantShape(t, allTurns(t, readConversation(t, path)),
		"1 user Write the parser",
		"1 tool Bash ls done",
		"1 text The parser reads lines.",
		"1 queued and add a test",
	)
	appendFile(t, path, trialRecord(`"type":"system","subtype":"turn_duration","durationMs":4000,"uuid":"q5"`)+
		trialRecord(`"type":"queue-operation","operation":"dequeue"`)+
		trialRecord(`"type":"user","message":{"role":"user","content":"and add a test"},"uuid":"q6"`))
	wantShape(t, allTurns(t, readConversation(t, path)),
		"1 user Write the parser",
		"1 tool Bash ls done",
		"1 text The parser reads lines.",
		"2 user and add a test",
	)
}

// A message with an image that waited in the queue is shown once when the agent took it, with its image, whether its record is a text
// or blocks (#3212).
func TestTimelineQueuedMessageWithAnImage(t *testing.T) {
	const words = `[Image #5] look here`
	queued := map[string]string{"queued without its image's name": `look here`}
	for name, taken := range map[string]string{
		"as a text": `"type":"attachment","attachment":{"type":"queued_command","prompt":"` + words + `","imagePasteIds":[5]}`,
		"as blocks": `"type":"attachment","attachment":{"type":"queued_command","prompt":[{"type":"text","text":"` + words +
			`"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AAAA"}}],"imagePasteIds":[5]}`,
		"after the turn": `"type":"user","message":{"role":"user","content":[{"type":"text","text":"` + words +
			`"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AAAA"}}]},"imagePasteIds":[5],"uuid":"q3"`,
		"queued without its image's name": `"type":"attachment","attachment":{"type":"queued_command","prompt":"` + words + `","imagePasteIds":[5]}`,
	} {
		waits := cmp.Or(queued[name], words)
		turns := allTurns(t, readConversation(t, trialTranscript(t,
			trialRecord(`"type":"user","message":{"role":"user","content":"Write the parser"},"uuid":"q1"`),
			trialRecord(`"type":"queue-operation","operation":"enqueue","content":"`+waits+`"`),
			trialRecord(`"type":"queue-operation","operation":"dequeue"`),
			trialRecord(taken),
		)))
		var shown []ConvItem
		for _, turn := range turns {
			for _, item := range turn.Items {
				shown = append(shown, item)
			}
		}
		if len(shown) != 2 || shown[1].Kind != ConvUser || shown[1].Text != "look here" || len(shown[1].Images) != 1 || shown[1].Images[0].N != 5 {
			t.Errorf("%s: %+v", name, shown)
		}
	}
}

// Point 5 of the review of #3102: a queued message the CLI removed goes, and one it dequeued stays where it is, instead of
// following every later turn as waiting for the agent.
func TestTimelineQueuedMessageRemovedOrTakenDoesNotFollow(t *testing.T) {
	lines := []string{
		trialRecord(`"type":"user","message":{"role":"user","content":"Write the parser"},"uuid":"q1"`),
		trialRecord(`"type":"queue-operation","operation":"enqueue","content":"and add a test"`),
		trialRecord(`"type":"queue-operation","operation":"remove"`),
		trialRecord(`"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"The parser reads lines."}]},"uuid":"q2"`),
		trialRecord(`"type":"system","subtype":"turn_duration","durationMs":4000,"uuid":"q3"`),
		trialRecord(`"type":"user","message":{"role":"user","content":"Now the docs"},"uuid":"q4"`),
		trialRecord(`"type":"assistant","message":{"id":"m2","role":"assistant","content":[{"type":"text","text":"Done."}]},"uuid":"q5"`),
	}
	wantShape(t, allTurns(t, readConversation(t, trialTranscript(t, lines...))),
		"1 user Write the parser",
		"1 text The parser reads lines.",
		"2 user Now the docs",
		"2 text Done.",
	)

	lines = []string{
		trialRecord(`"type":"user","message":{"role":"user","content":"Write the parser"},"uuid":"q1"`),
		trialRecord(`"type":"queue-operation","operation":"enqueue","content":"and add a test"`),
		trialRecord(`"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"The parser reads lines."}]},"uuid":"q2"`),
		trialRecord(`"type":"queue-operation","operation":"dequeue"`),
		trialRecord(`"type":"system","subtype":"turn_duration","durationMs":4000,"uuid":"q3"`),
		trialRecord(`"type":"user","message":{"role":"user","content":"Now the docs"},"uuid":"q4"`),
	}
	wantShape(t, allTurns(t, readConversation(t, trialTranscript(t, lines...))),
		"1 user Write the parser",
		"1 text The parser reads lines.",
		"1 queued and add a test",
		"2 user Now the docs",
	)

	// A remove that names a text no queued message holds (a background task's notice, queued too) takes nothing of the
	// developer's (third round of #3097).
	lines = []string{
		trialRecord(`"type":"user","message":{"role":"user","content":"Write the parser"},"uuid":"q1"`),
		trialRecord(`"type":"queue-operation","operation":"enqueue","content":"and add a test"`),
		trialRecord(`"type":"queue-operation","operation":"remove","content":"<task-notification>build finished</task-notification>"`),
		trialRecord(`"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"The parser reads lines."}]},"uuid":"q2"`),
	}
	wantShape(t, allTurns(t, readConversation(t, trialTranscript(t, lines...))),
		"1 user Write the parser",
		"1 text The parser reads lines.",
		"1 queued and add a test",
	)
}

// The same, read as it comes: the delta of the turn gives the order of its items with the queued message last, which is the
// order the window draws.
func TestTimelineQueuedMessageStaysLastInTheDeltas(t *testing.T) {
	s := MakeSession()
	s.keepTimeline()
	s.StartTurn(1)
	s.AddPrompt("Write the parser", 1)
	s.NoteUserMessage("Write the parser", nil, 1, false)
	s.SetRecordOffset(100)
	s.NoteQueue("enqueue", "and add a test", 2)
	all, _, _ := s.Timeline().Turns(0, 1<<30)
	queuedKey := all[0].Items[1].Key
	rev := s.Timeline().Rev()
	s.SetRecordOffset(200)
	s.AddText("The parser reads lines.", 3)
	turns, _, _ := s.Timeline().Turns(rev, 1<<30)
	if len(turns) != 1 || len(turns[0].ItemKeys) != 3 || turns[0].ItemKeys[2] != queuedKey || turns[0].Items[0].Kind != ConvText {
		t.Fatalf("the delta: %+v", turns)
	}
}

// RestUnanswered: the last turn holds the developer's message and nothing of the agent; Claude Code's mark of an interruption
// changes nothing of it, and any record of the agent ends it.
func TestRestUnansweredUntilTheAgentWrites(t *testing.T) {
	root := t.TempDir()
	adapter := MakeClaudeAdapter([]string{root})
	dir := filepath.Join(root, "-work-demo")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	write := func(name string, lines ...string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(strings.Join(lines, "")), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	message := trialRecord(`"type":"user","message":{"role":"user","content":"Fix the title"},"uuid":"r1"`)
	mark := trialRecord(`"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]},"uuid":"r2"`)
	thinking := trialRecord(`"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"thinking","thinking":"..."}]},"uuid":"r3"`)
	text := trialRecord(`"type":"assistant","message":{"id":"m2","role":"assistant","content":[{"type":"text","text":"Looking."}]},"uuid":"r4"`)
	for _, tc := range []struct {
		name  string
		lines []string
		want  string
	}{
		{"the message alone", []string{message}, RestUnanswered},
		{"the message and the mark of a stop", []string{message, mark}, RestUnanswered},
		// Point 6 of the review of #3102: its thinking alone answers nothing.
		{"the agent's thinking", []string{message, thinking}, RestUnanswered},
		{"the agent's thinking, then its text", []string{message, thinking, text}, RestTurn},
		{"the agent's text, then a stop", []string{message, text, mark}, RestTurn},
	} {
		path := write(strings.ReplaceAll(tc.name, " ", "-")+".jsonl", tc.lines...)
		if got := restOfAdapter(adapter, path); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

// newSessionFixture: Claude Code in b1 started a new session in a folder it never ran in: its SessionStart hook reported the
// transcript, whose folder does not exist yet. b2 runs Claude Code in the same folder, in its own session.
func newSessionFixture(t *testing.T) (*Manager, *fakeEnv, string, string) {
	t.Helper()
	root := t.TempDir()
	cwd := t.TempDir()
	dir := filepath.Join(root, ClaudeSlug(cwd))
	started := time.Now().Add(-time.Second).UnixMilli()
	env := &fakeEnv{
		runs: map[string]molten.AgentRunInfo{
			"b1": {BlockId: "b1", Agent: "claude", Started: started, Running: true},
			"b2": {BlockId: "b2", Agent: "claude", Started: started, Running: true},
		},
		cwds:  map[string]string{"b1": cwd, "b2": cwd},
		views: map[string]CompanionView{},
	}
	m := makeTestManager(env, root)
	t.Cleanup(func() {
		for _, id := range m.OpenBlocks() {
			m.ForgetBlock(id)
		}
		m.running.Wait()
	})
	path := filepath.Join(dir, "c0000011-0000-0000-0000-000000000011.jsonl")
	if err := m.ReportSession(molten.AgentSessionRequest{BlockId: "b1", Agent: "claude", Path: path}); err != nil {
		t.Fatalf("the new session's report: %v", err)
	}
	return m, env, dir, path
}

// Defect 7: a new session opens in the view, empty, and takes its first message; once the agent writes it, it is the
// conversation. Only this terminal's own hook report makes it this terminal's session.
func TestANewSessionOpensInTheView(t *testing.T) {
	m, _, dir, path := newSessionFixture(t)
	if a, err := m.ConversationAvailable("b1"); err != nil || a.Status != ConvAvailable {
		t.Fatalf("the new session's terminal: %+v %v", a, err)
	}
	if agent, pending, ok := m.PendingSession("b1"); !ok || agent != "claude" || filepath.Base(pending) != filepath.Base(path) {
		t.Fatalf("the pending session: %q %q %v", agent, pending, ok)
	}
	v := waitConversation(t, m, "b1", "conv", 0, func(v ConversationView) bool { return v.Status != ConvStatusLoading })
	if v.Status != ConvStatusReady || v.Session == nil || len(v.Turns) != 0 || v.Rev == 0 {
		t.Fatalf("the new session's conversation: %+v", v)
	}
	if got := restOfAdapter(MakeClaudeAdapter([]string{filepath.Dir(dir)}), path); got != RestNone {
		t.Fatalf("the look of a session not written yet: %q", got)
	}

	// The other terminal in the same folder: no report of its own, so the session is not its own.
	if _, _, ok := m.PendingSession("b2"); ok {
		t.Fatal("a terminal took another terminal's new session")
	}
	if a, err := m.ConversationAvailable("b2"); err != nil || a.Status == ConvAvailable {
		t.Fatalf("the other terminal has no session of its own yet: %+v %v", a, err)
	}

	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	appendFile(t, path, `{"type":"user","message":{"role":"user","content":"Fix the title"},"uuid":"n1","sessionId":"c0000011-0000-0000-0000-000000000011","cwd":"/work/demo","version":"2.1.358","timestamp":"2026-12-02T10:00:00.000Z"}`+"\n")
	v = waitConversation(t, m, "b1", "conv", 0, ready(1))
	if v.Turns[0].Items[0].Text != "Fix the title" {
		t.Fatalf("the first message: %+v", v.Turns)
	}
}
