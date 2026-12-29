// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// #3108 (fourth read): the companion writes the next prompt into a turn that holds nothing yet (Session.StartTurn: a turn
// that ended on tool calls only, or the one an interruption opens). The count of turns read before a message then names the
// very turn its answer is written under, and an answer taken only from a turn after the count never shows.

func reuseClaudeLine(kind string, at string, content string) string {
	return `{"type":"` + kind + `","message":{"id":"m-` + at + `","role":"` + kind + `","content":` + content + `},"sessionId":"s1","cwd":"/work/demo","timestamp":"2026-10-04T10:00:` + at + `.000Z"}` + "\n"
}

func reuseTurnEnd(at string) string {
	return `{"type":"system","subtype":"turn_duration","durationMs":1000,"sessionId":"s1","timestamp":"2026-10-04T10:00:` + at + `.000Z"}` + "\n"
}

func reuseMs(t *testing.T, at string) int64 {
	t.Helper()
	ts, err := time.Parse(time.RFC3339Nano, "2026-10-04T10:00:"+at+".000Z")
	if err != nil {
		t.Fatal(err)
	}
	return ts.UnixMilli()
}

type reuseFixture struct {
	reader *answerReader
	block  string
	path   string
}

// makeReuseFixture is the answer reader over a real Claude Code transcript that the test appends to.
func makeReuseFixture(t *testing.T, block string, content string) *reuseFixture {
	t.Helper()
	root := t.TempDir()
	path := filepath.Join(root, "-work-demo", claudeSessionFile)
	writeTranscript(t, path, content)
	adapter := companion.MakeClaudeAdapter([]string{root})
	f := &reuseFixture{block: block, path: path}
	f.reader = &answerReader{
		link: func(string) (string, string, bool) { return "claude", path, true },
		open: func(_ string, opened string) (*companion.SessionReader, error) {
			return companion.OpenAdapterSessionReader(adapter, opened)
		},
	}
	t.Cleanup(func() { f.reader.forget(block) })
	return f
}

func (f *reuseFixture) appendLines(t *testing.T, lines string) {
	t.Helper()
	c := &carriedFixture{path: f.path}
	c.append(t, lines)
}

// requestOf is the request the talk makes for a message typed at sentAt when the transcript stood at mark.
func requestOf(t *testing.T, mark TurnMark, sentAt string) ReplyRequest {
	t.Helper()
	return ReplyRequest{After: reuseMs(t, sentAt) - sentSlack.Milliseconds(), AfterTurn: mark.Index, TurnSource: mark.Source, AfterReused: mark.Reused}
}

// checkAnswerOfTheNextMessage reads the count before a message, appends what its agent writes, and asks whether the latest
// answer is the message's.
func checkAnswerOfTheNextMessage(t *testing.T, f *reuseFixture, sentAt string, next string, want bool) {
	t.Helper()
	mark, ok := f.reader.turnMark(f.block)
	if !ok {
		t.Fatalf("no count of turns")
	}
	f.appendLines(t, next)
	answer, linked := f.reader.read(f.block, 0)
	if !linked || answer.Markdown != "Answer 3." {
		t.Fatalf("latest answer %+v (linked %v)", answer, linked)
	}
	if got := answersTheMessage(requestOf(t, mark, sentAt), answer); got != want {
		t.Errorf("the answer of turn %d against the count %+v: taken %v, want %v", answer.Index, mark, got, want)
	}
}

func TestAnAnswerWrittenIntoATurnThatEndedOnToolCallsOnlyIsTheNextMessages(t *testing.T) {
	t.Parallel()
	f := makeReuseFixture(t, "b-reuse-tools",
		reuseClaudeLine("user", "00", `"message 1"`)+
			reuseClaudeLine("assistant", "01", `[{"type":"text","text":"Answer 1."}]`)+
			reuseTurnEnd("02")+
			reuseClaudeLine("user", "10", `"message 2"`)+
			reuseClaudeLine("assistant", "11", `[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls"}}]`)+
			reuseClaudeLine("user", "12", `[{"type":"tool_result","tool_use_id":"toolu_1","content":"ok"}]`)+
			reuseTurnEnd("13"))
	checkAnswerOfTheNextMessage(t, f, "20",
		reuseClaudeLine("user", "20", `"message 3"`)+
			reuseClaudeLine("assistant", "21", `[{"type":"text","text":"Answer 3."}]`)+
			reuseTurnEnd("22"), true)
}

func TestAnAnswerWrittenIntoTheTurnAnInterruptionOpenedIsTheNextMessages(t *testing.T) {
	t.Parallel()
	f := makeReuseFixture(t, "b-reuse-interrupt",
		reuseClaudeLine("user", "00", `"message 1"`)+
			reuseClaudeLine("assistant", "01", `[{"type":"text","text":"Answer 1."}]`)+
			reuseTurnEnd("02")+
			reuseClaudeLine("user", "10", `"message 2"`)+
			reuseClaudeLine("assistant", "11", `[{"type":"text","text":"Answer 2 so far"}]`)+
			reuseClaudeLine("user", "12", `[{"type":"text","text":"[Request interrupted by user]"}]`))
	checkAnswerOfTheNextMessage(t, f, "20",
		reuseClaudeLine("user", "20", `"message 3"`)+
			reuseClaudeLine("assistant", "21", `[{"type":"text","text":"Answer 3."}]`)+
			reuseTurnEnd("22"), true)
}

// Control: after an answered turn the next message opens a turn of its own, and its answer is a turn after the count.
func TestAnAnswerAfterAnAnsweredTurnIsTheNextMessagesAsItWas(t *testing.T) {
	t.Parallel()
	f := makeReuseFixture(t, "b-reuse-control",
		reuseClaudeLine("user", "00", `"message 1"`)+
			reuseClaudeLine("assistant", "01", `[{"type":"text","text":"Answer 1."}]`)+
			reuseTurnEnd("02")+
			reuseClaudeLine("user", "10", `"message 2"`)+
			reuseClaudeLine("assistant", "11", `[{"type":"text","text":"Answer 2."}]`)+
			reuseTurnEnd("13"))
	checkAnswerOfTheNextMessage(t, f, "20",
		reuseClaudeLine("user", "20", `"message 3"`)+
			reuseClaudeLine("assistant", "21", `[{"type":"text","text":"Answer 3."}]`)+
			reuseTurnEnd("22"), true)
}

// The stale answer of an ordinary turn is still refused, though the clock alone would take it: the count says its turn held
// text when the message was typed, so the message is written into no turn that holds it.
func TestTheStaleAnswerOfAnOrdinaryTurnIsStillRefusedWhenTheClockWouldTakeIt(t *testing.T) {
	t.Parallel()
	f := makeReuseFixture(t, "b-reuse-stale",
		reuseClaudeLine("user", "10", `"message 2"`)+
			reuseClaudeLine("assistant", "11", `[{"type":"text","text":"Answer 3."}]`)+
			reuseTurnEnd("12"))
	mark, ok := f.reader.turnMark(f.block)
	if !ok || mark.Reused {
		t.Fatalf("count %+v (%v): the newest turn holds its answer, so the next prompt opens another", mark, ok)
	}
	answer, linked := f.reader.read(f.block, 0)
	if !linked || answer.Markdown != "Answer 3." {
		t.Fatalf("latest answer %+v (linked %v)", answer, linked)
	}
	req := requestOf(t, mark, "12")
	if answer.At < req.After {
		t.Fatalf("the clock alone would refuse it (answer at %d, after %d): the test says nothing", answer.At, req.After)
	}
	if answersTheMessage(req, answer) {
		t.Errorf("the answer of turn %d is taken for a message typed after it", answer.Index)
	}
}

func TestTheCountSaysWhetherItsNewestTurnHoldsNothing(t *testing.T) {
	t.Parallel()
	f := makeReuseFixture(t, "b-reuse-mark", reuseClaudeLine("user", "00", `"message 1"`))
	for _, tc := range []struct {
		name   string
		append string
		index  int
		reused bool
	}{
		{"a prompt and nothing else", "", 1, true},
		{"a call and its result", reuseClaudeLine("assistant", "01", `[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls"}}]`) + reuseClaudeLine("user", "02", `[{"type":"tool_result","tool_use_id":"toolu_1","content":"ok"}]`) + reuseTurnEnd("03"), 1, true},
		{"its answer", reuseClaudeLine("assistant", "04", `[{"type":"text","text":"Answer 1."}]`) + reuseTurnEnd("05"), 1, false},
		{"a prompt after the answer", reuseClaudeLine("user", "10", `"message 2"`), 2, true},
	} {
		f.appendLines(t, tc.append)
		mark, ok := f.reader.turnMark(f.block)
		if !ok || mark.Index != tc.index || mark.Reused != tc.reused {
			t.Errorf("%s: count %+v (%v), want turn %d, reused %v", tc.name, mark, ok, tc.index, tc.reused)
		}
	}
}

// The rule on its own.
func TestAnAnswerOfTheCountsOwnTurnIsTheMessagesOnlyWhenThatTurnHeldNothingAndTheAnswerIsNew(t *testing.T) {
	t.Parallel()
	answer := Answer{Index: 2, At: 40_760, Markdown: "answer", Source: "a.jsonl#1"}
	for _, tc := range []struct {
		name string
		req  ReplyRequest
		want bool
	}{
		{"the turn of the count, which held nothing, written after the message", ReplyRequest{After: 39_000, AfterTurn: 2, TurnSource: "a.jsonl#1", AfterReused: true}, true},
		{"the turn of the count, which held nothing, written before the message", ReplyRequest{After: 41_000, AfterTurn: 2, TurnSource: "a.jsonl#1", AfterReused: true}, false},
		{"the turn of the count, which held its answer", ReplyRequest{After: 39_000, AfterTurn: 2, TurnSource: "a.jsonl#1"}, false},
		{"an earlier turn than the count, whatever the count says of its newest", ReplyRequest{After: 39_000, AfterTurn: 3, TurnSource: "a.jsonl#1", AfterReused: true}, false},
		{"a turn after the count", ReplyRequest{After: 99_000, AfterTurn: 1, TurnSource: "a.jsonl#1", AfterReused: true}, true},
		{"another file: the clock decides, allowed", ReplyRequest{After: 40_000, AfterTurn: 9, TurnSource: "b.jsonl#1", AfterReused: true}, true},
		{"another file: the clock decides, refused", ReplyRequest{After: 41_000, AfterTurn: 2, TurnSource: "b.jsonl#1", AfterReused: true}, false},
	} {
		if got := answersTheMessage(tc.req, answer); got != tc.want {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.want)
		}
	}
}

// The service tells the count, and whether it holds nothing, with the message that was sent.
func TestTheMessageCarriesWhetherTheTurnOfItsCountHeldNothing(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.openFirstTurn()
	h.at(41_500)
	first := h.svc.Say(context.Background(), Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "message 2", Kind: KindMain})
	if first.Status != StatusSent || first.AfterTurn != 1 || first.AfterReused {
		t.Fatalf("result %+v, want the count of turn 1, which holds its answer", first)
	}
	h.tr.startTurn(42_000)
	h.at(60_000)
	second := h.svc.Say(context.Background(), Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "message 3", Kind: KindMain})
	if second.Status != StatusSent || second.AfterTurn != 2 || !second.AfterReused {
		t.Errorf("result %+v, want the count of turn 2, which holds nothing", second)
	}
}

// Message 2's turn ends on tool calls only, so message 3 is written into that same turn, as the companion does: its answer
// shows under it.
func TestTheTalkShowsTheAnswerWrittenIntoATurnThatHeldNothing(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.openFirstTurn()

	h.at(41_500)
	h.say("message 2")
	h.until("message 2 is shown", func() bool { return strings.Contains(h.shown(), "you:message 2") })
	h.tr.startTurn(42_000)
	h.until("message 2 ends with no reply", func() bool { return h.talk.View().State.Phase == PhaseNoReply })

	h.at(60_000)
	h.say("message 3")
	h.until("message 3 is shown", func() bool { return strings.Contains(h.shown(), "you:message 3") })
	h.tr.startTurn(60_100)
	h.at(63_000)
	h.tr.answer("answer 3", 63_000)
	h.until("answer 3 shows", func() bool { return strings.HasSuffix(h.shown(), "you:message 3 | brokk:answer 3") })
	h.noAnswerOfAnEarlierTurn()
}

// waitFor polls until cond holds without letting the talk read: what it waits for is done by the talk's own goroutines, and
// the message before stays followed, as it is when the next one comes right after it.
func (h *turnHarness) waitFor(what string, cond func() bool) {
	h.t.Helper()
	deadline := time.Now().Add(time.Minute)
	for !cond() {
		if time.Now().After(deadline) {
			h.t.Fatalf("never: %s (shown %q)", what, h.shown())
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// readTwiceOrShown waits until the talk has read, twice more, the answer of the message whose readings ask for after, or until
// the exchange shows want: a wrong answer is then found shown, and not waited for to the deadline.
func (h *turnHarness) readTwiceOrShown(after int64, want string) {
	h.t.Helper()
	count := func() int {
		n := 0
		for _, rec := range h.readings() {
			if rec.req.After == after && rec.req.Index <= 0 {
				n++
			}
		}
		return n
	}
	before := count()
	h.until("two more readings, or "+want, func() bool { return strings.Contains(h.shown(), want) || count() >= before+2 })
}

// Message 2's turn ends on tool calls only, so the next prompt is written into it. Message 3 is typed, then message 4 before
// message 3's prompt reached the transcript (his stop hooks still run, the model keeps the line in his queue until
// startTurn). Both counts were read while turn 2 held nothing. Message 3's prompt lands in turn 2 and is answered there, and
// message 4 opens turn 3: message 3's answer is never shown as message 4's, and message 4's own answer is.
func TestTheAnswerOfTheMessageBeforeIsNotTakenFromTheTurnItWasWrittenInto(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.openFirstTurn()

	h.at(41_500)
	h.say("message 2")
	h.until("message 2 is shown", func() bool { return strings.Contains(h.shown(), "you:message 2") })
	h.tr.startTurn(42_000)
	h.until("message 2 ends with no reply", func() bool { return h.talk.View().State.Phase == PhaseNoReply })

	h.at(60_000)
	h.say("message 3")
	h.waitFor("message 3 is shown", func() bool { return strings.Contains(h.shown(), "you:message 3") })
	h.at(60_500)
	h.say("message 4")
	h.waitFor("message 4 is shown", func() bool { return strings.Contains(h.shown(), "you:message 4") })

	h.at(61_000)
	h.tr.startTurn(61_000)
	h.at(62_000)
	h.tr.answer("answer 3", 62_000)
	h.readTwiceOrShown(58_500, "brokk:answer 3")
	if got := h.shown(); strings.Contains(got, "you:message 4 | brokk:answer 3") {
		t.Fatalf("shown %q: the answer of message 3 is shown as message 4's", got)
	}

	h.at(63_000)
	h.tr.startTurn(63_000)
	h.at(64_000)
	h.tr.answer("answer 4", 64_000)
	h.until("answer 4 shows under message 4", func() bool { return strings.HasSuffix(h.shown(), "you:message 4 | brokk:answer 4") })
	h.noAnswerOfAnEarlierTurn()
}

// The reuse is lost only by a message typed behind one that is written into the same empty turn and has no answer yet. Each
// row is the message before (its count, whether it was marked as written into it, the turn of its answer when read), the
// count of the next message as its own reading gave it, and the count it is held to.
func TestTheNextMessageLosesTheReuseOnlyBehindAnUnansweredMessageWrittenIntoTheSameEmptyTurn(t *testing.T) {
	t.Parallel()
	const source = "session-a.jsonl#1"
	rows := []struct {
		name        string
		prior       tracked
		source      string
		afterTurn   int
		afterReused bool
		wantTurn    int
		wantReused  bool
	}{
		{"the message before is written into that empty turn and has no answer: the next is not", tracked{afterTurn: 2, afterReused: true, turnSource: source}, source, 2, true, 2, false},
		{"the message before opened a turn of its own that is still empty: the next is written into it", tracked{afterTurn: 1, turnSource: source}, source, 2, true, 2, true},
		{"the message before has its answer read: nothing changes", tracked{afterTurn: 2, afterReused: true, turnSource: source, turn: 2}, source, 2, true, 2, true},
		{"a turn opened since the message before was sent: the count read is kept", tracked{afterTurn: 2, afterReused: true, turnSource: source}, source, 3, true, 3, true},
		{"the count is of another reading: the count read is kept", tracked{afterTurn: 2, afterReused: true, turnSource: "session-b.jsonl#1"}, source, 2, true, 2, true},
		{"the message before has not opened its turn yet: the next is past it", tracked{afterTurn: 1, turnSource: source}, source, 1, false, 2, false},
	}
	for _, row := range rows {
		t.Run(row.name, func(t *testing.T) {
			t.Parallel()
			turn, reused := row.prior.countOfTheNext(row.source, row.afterTurn, row.afterReused)
			if turn != row.wantTurn || reused != row.wantReused {
				t.Errorf("count (%d, reused %v), want (%d, reused %v)", turn, reused, row.wantTurn, row.wantReused)
			}
		})
	}
}
