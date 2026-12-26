// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// #3108 (third trial): an answer belongs to the turn its own message opened, whatever the clocks say. His agent takes a
// message typed while the previous turn still ends (its stop hooks run for seconds) at once, and opens the turn of that
// message only afterwards: in between, the clocks cannot tell the answer of the turn before from the answer of the message.

// modelTurn is a turn of the transcript model: opened by a message, answered by the test.
type modelTurn struct {
	index int
	at    int64
	text  string
}

// modelTranscript is his agent's transcript as the reader sees it. A typed line waits in the agent's queue until the test
// opens its turn (startTurn); the test writes the answer (answer) and ends the hooks. refuse says the agent is at work and
// takes no line. replace is a new session file, whose turns count again from the first.
type modelTranscript struct {
	lock   sync.Mutex
	source string
	linked bool
	refuse bool
	turns  []modelTurn
	last   int
	queue  []string
	events []string
}

func (m *modelTranscript) typeLine(line string) TypeOutcome {
	m.lock.Lock()
	defer m.lock.Unlock()
	if m.refuse {
		m.events = append(m.events, "refused")
		return TypeOutcome{Retry: true}
	}
	m.events = append(m.events, "type")
	m.queue = append(m.queue, line)
	return TypeOutcome{Sent: true}
}

func (m *modelTranscript) mark() (TurnMark, bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	m.events = append(m.events, "mark")
	if !m.linked {
		return TurnMark{}, false
	}
	return TurnMark{Source: m.source, Index: m.last, Reused: m.emptyLocked()}, true
}

// emptyLocked: the newest turn holds no text, so the next prompt is written into it (the companion's Session.StartTurn).
func (m *modelTranscript) emptyLocked() bool {
	return len(m.turns) > 0 && m.turns[len(m.turns)-1].text == ""
}

func (m *modelTranscript) read(index int) (Answer, bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	if !m.linked {
		return Answer{}, false
	}
	for i := len(m.turns) - 1; i >= 0; i-- {
		turn := m.turns[i]
		if turn.text == "" || (index > 0 && turn.index != index) {
			continue
		}
		return Answer{Index: turn.index, Rev: 1, At: turn.at, Markdown: turn.text, Source: m.source}, true
	}
	return Answer{}, true
}

func (m *modelTranscript) startTurn(at int64) {
	m.lock.Lock()
	defer m.lock.Unlock()
	if len(m.queue) > 0 {
		m.queue = m.queue[1:]
	}
	if m.emptyLocked() {
		m.turns[len(m.turns)-1].at = at
		return
	}
	m.last++
	m.turns = append(m.turns, modelTurn{index: m.last, at: at})
}

func (m *modelTranscript) answer(text string, at int64) {
	m.lock.Lock()
	defer m.lock.Unlock()
	m.turns[len(m.turns)-1].text = text
	m.turns[len(m.turns)-1].at = at
}

func (m *modelTranscript) set(fn func(m *modelTranscript)) {
	m.lock.Lock()
	defer m.lock.Unlock()
	fn(m)
}

func (m *modelTranscript) replace(source string) {
	m.set(func(m *modelTranscript) {
		m.source, m.turns, m.last, m.queue = source, nil, 0, nil
	})
}

func (m *modelTranscript) eventLog() []string {
	m.lock.Lock()
	defer m.lock.Unlock()
	return slices.Clone(m.events)
}

// readRecord is one reading of his answer by the talk, with what the service answered.
type readRecord struct {
	req   ReplyRequest
	reply Reply
}

// turnHarness is the talk over the real service, over a transcript model and a clock the test moves: the follow and the
// queue of the talk go one step each time the test releases them.
type turnHarness struct {
	t       *testing.T
	svc     *Service
	talk    *Talk
	tr      *modelTranscript
	clock   atomic.Int64
	follows chan struct{}
	queues  chan struct{}
	done    chan struct{}

	lock  sync.Mutex
	reads []readRecord
}

func makeTurnHarness(t *testing.T) *turnHarness {
	t.Helper()
	h := &turnHarness{
		t:       t,
		tr:      &modelTranscript{source: "session-a.jsonl#1"},
		follows: make(chan struct{}),
		queues:  make(chan struct{}),
		done:    make(chan struct{}),
	}
	h.clock.Store(30_000)
	w := makeWorld()
	env := w.env()
	env.Now = h.now
	env.Type = func(_ context.Context, _ string, line string, _ TypeOptions) TypeOutcome { return h.tr.typeLine(line) }
	env.ReadAnswer = func(_ string, index int) (Answer, bool) { return h.tr.read(index) }
	env.TurnMark = func(string) (TurnMark, bool) { return h.tr.mark() }
	h.svc = MakeService(env)
	t.Cleanup(h.svc.Stop)
	talkEnv := h.svc.TalkEnvOf()
	reply := talkEnv.Reply
	talkEnv.Reply = func(ctx context.Context, req ReplyRequest) (Reply, bool) {
		got, ok := reply(ctx, req)
		h.lock.Lock()
		defer h.lock.Unlock()
		h.reads = append(h.reads, readRecord{req: req, reply: got})
		return got, ok
	}
	talkEnv.Facts = func(string) TalkFacts { return TalkFacts{} }
	talkEnv.Now = h.now
	talkEnv.Publish = func(int64) {}
	talkEnv.Wait = func(d time.Duration) {
		ch := h.follows
		if d == QueueEvery {
			ch = h.queues
		}
		select {
		case <-ch:
		case <-h.done:
		}
	}
	h.talk = MakeTalk(talkEnv)
	h.svc.UseTalk(h.talk)
	t.Cleanup(func() {
		h.talk.update(func() bool {
			for _, tr := range append(h.talk.followedLocked(), h.talk.replayedLocked()...) {
				tr.stopped = true
			}
			h.talk.sendGen++
			return true
		})
		close(h.done)
	})
	return h
}

func (h *turnHarness) now() time.Time { return time.UnixMilli(h.clock.Load()) }

func (h *turnHarness) at(ms int64) { h.clock.Store(ms) }

func (h *turnHarness) say(text string) {
	h.t.Helper()
	h.talk.Say(TalkSayRequest{Text: text, Origin: "tab-a", WorkspaceId: "ws-1", Name: "Brokk"})
}

func (h *turnHarness) shown() string {
	return shape(h.talk.View().Main)
}

// until lets the talk read once more, again and again, until cond holds: a deadline only bounds a failing run.
func (h *turnHarness) until(what string, cond func() bool) {
	h.t.Helper()
	deadline := time.Now().Add(time.Minute)
	for !cond() {
		if time.Now().After(deadline) {
			h.t.Fatalf("never: %s (shown %q)", what, h.shown())
		}
		select {
		case h.follows <- struct{}{}:
		case h.queues <- struct{}{}:
		default:
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func (h *turnHarness) readings() []readRecord {
	h.lock.Lock()
	defer h.lock.Unlock()
	return slices.Clone(h.reads)
}

// readTwice waits until the talk has read, twice more, the answer of the message that was sent at this time (the time its
// readings ask for, which is the clock when it was sent less the slack): what the readings found is then in the record.
func (h *turnHarness) readTwice(after int64) {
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
	h.until("the readings of the message sent at "+time.UnixMilli(after).UTC().Format("05.000"), func() bool { return count() >= before+2 })
}

// noAnswerOfAnEarlierTurn is the rule over every reading: an answer given to a message whose count of turns was read is of
// a turn after that count, or of the count's own turn when it held nothing and the message is written into it.
func (h *turnHarness) noAnswerOfAnEarlierTurn() {
	h.t.Helper()
	for _, rec := range h.readings() {
		if rec.req.TurnSource == "" || rec.req.Index > 0 || rec.reply.Status != ReplyAnswer || rec.reply.Index > rec.req.AfterTurn || (rec.req.AfterReused && rec.reply.Index == rec.req.AfterTurn) {
			continue
		}
		h.t.Errorf("the answer of turn %d (%q) was given to a message sent after turn %d", rec.reply.Index, rec.reply.Markdown, rec.req.AfterTurn)
	}
}

const turnFinal = "you:message 1 | brokk:answer 1 | you:message 2 | brokk:answer 2 | you:message 3 | brokk:answer 3"

// openFirstTurn sends message 1 into a session that starts with it, and has it answered at 40.76 s.
func (h *turnHarness) openFirstTurn() {
	h.t.Helper()
	h.at(36_000)
	h.say("message 1")
	h.tr.set(func(m *modelTranscript) { m.linked = true })
	h.tr.startTurn(36_100)
	h.at(40_760)
	h.tr.answer("answer 1", 40_760)
	h.until("answer 1 shows", func() bool { return strings.Contains(h.shown(), "brokk:answer 1") })
}

// The trial: message 2 is sent just after answer 1, and his agent runs its stop hooks for six seconds before the turn of
// message 2 opens; message 3 follows the same way after answer 2. Each answer is shown under its own message.
func TestEachAnswerIsShownUnderTheMessageWhoseTurnItIs(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.openFirstTurn()

	h.at(41_500)
	h.say("message 2")
	h.readTwice(39_500)
	if got := h.shown(); got != "you:message 1 | brokk:answer 1 | you:message 2" {
		t.Fatalf("shown %q: message 2 shows the answer of turn 1 before its own turn opened", got)
	}

	h.at(46_800)
	h.tr.startTurn(47_000)
	h.at(50_590)
	h.tr.answer("answer 2", 50_590)
	h.until("answer 2 shows", func() bool { return strings.Contains(h.shown(), "brokk:answer 2") })

	h.at(51_000)
	h.say("message 3")
	h.readTwice(49_000)
	if got := h.shown(); got != "you:message 1 | brokk:answer 1 | you:message 2 | brokk:answer 2 | you:message 3" {
		t.Fatalf("shown %q: message 3 shows the answer of turn 2 before its own turn opened", got)
	}

	h.at(56_610)
	h.tr.startTurn(56_610)
	h.at(60_750)
	h.tr.answer("answer 3", 60_750)
	h.until("answer 3 shows", func() bool { return h.shown() == turnFinal })
	h.noAnswerOfAnEarlierTurn()
}

// Message 3 is typed while message 2 has not opened its turn yet: the count read for it is the same as message 2's, and its
// answer is still a turn after message 2's.
func TestAMessageTypedBeforeTheMessageBeforeItOpenedItsTurnHasTurnsOfItsOwn(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.openFirstTurn()

	h.at(41_500)
	h.say("message 2")
	h.at(42_500)
	h.say("message 3")
	h.until("message 3 is shown", func() bool { return strings.Contains(h.shown(), "you:message 3") })

	h.at(46_800)
	h.tr.startTurn(47_000)
	h.at(50_590)
	h.tr.answer("answer 2", 50_590)
	h.readTwice(40_500)
	if got := h.shown(); strings.Contains(got, "answer 2") {
		t.Fatalf("shown %q: the answer of turn 2 was given to message 3, which is of turn 3", got)
	}

	h.at(56_610)
	h.tr.startTurn(56_610)
	h.at(60_750)
	h.tr.answer("answer 3", 60_750)
	h.until("answer 3 shows under message 3", func() bool { return strings.HasSuffix(h.shown(), "you:message 3 | brokk:answer 3") })
	h.noAnswerOfAnEarlierTurn()
}

// A message his agent refuses while it works waits in his window and goes once it is free, through the stop hooks: its answer
// is the one of its turn.
func TestAMessageWaitingThroughTheStopHooksGetsItsOwnAnswer(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.openFirstTurn()

	h.tr.set(func(m *modelTranscript) { m.refuse = true })
	h.at(41_500)
	h.say("message 2")
	h.at(43_785)
	h.until("the first retry is refused", func() bool {
		return slices.Contains(h.tr.eventLog(), "refused") && h.talk.View().State.Phase == PhaseQueued
	})
	h.at(46_900)
	h.tr.set(func(m *modelTranscript) { m.refuse = false })
	h.until("message 2 is taken", func() bool { return strings.Contains(h.shown(), "you:message 2") })
	h.tr.startTurn(47_000)
	h.at(50_590)
	h.tr.answer("answer 2", 50_590)
	h.until("answer 2 shows", func() bool { return strings.HasSuffix(h.shown(), "you:message 2 | brokk:answer 2") })
	h.noAnswerOfAnEarlierTurn()
}

// A transcript that was not linked when the message was typed gives no count: the answer written after the message is read
// by the clock, as it was, and never refused for ever.
func TestAnAnswerIsShownWhenTheTranscriptWasNotLinkedWhenTheMessageWasTyped(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.openFirstTurn()
	h.tr.set(func(m *modelTranscript) { m.linked = false })

	h.at(41_500)
	h.say("message 2")
	h.until("message 2 is shown", func() bool { return strings.Contains(h.shown(), "you:message 2") })
	h.at(47_000)
	h.tr.startTurn(47_000)
	h.at(50_590)
	h.tr.answer("answer 2", 50_590)
	h.tr.set(func(m *modelTranscript) { m.linked = true })
	h.until("answer 2 shows", func() bool { return strings.HasSuffix(h.shown(), "you:message 2 | brokk:answer 2") })
	for _, rec := range h.readings() {
		if rec.req.After == 39_500 && rec.req.TurnSource != "" {
			t.Errorf("a count was named for a message typed with no transcript linked: %+v", rec.req)
		}
	}
}

// A new session file counts its turns from the first: the count read before the message names the old file, so the answer
// of the new one is read by the clock and never refused for ever.
func TestAnAnswerIsShownWhenTheTurnCountRestartedWithANewSessionFile(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.openFirstTurn()
	h.at(41_500)
	h.say("message 2")
	h.until("message 2 is shown", func() bool { return strings.Contains(h.shown(), "you:message 2") })

	h.tr.replace("session-b.jsonl#1")
	h.at(47_000)
	h.tr.startTurn(47_000)
	h.at(50_590)
	h.tr.answer("answer 2", 50_590)
	h.until("answer 2 shows", func() bool { return strings.HasSuffix(h.shown(), "you:message 2 | brokk:answer 2") })
}

// A message his agent takes into the turn already running opens no turn of its own: it does not wait for ever for a later
// turn, it ends as a message whose answer never comes, and says so.
func TestAMessageTakenIntoTheRunningTurnEndsWithNoReply(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.openFirstTurn()
	h.at(41_500)
	h.say("message 2")
	h.until("message 2 ends with no reply", func() bool {
		return strings.Contains(h.shown(), "you:message 2") && h.talk.View().State.Phase == PhaseNoReply
	})
	h.noAnswerOfAnEarlierTurn()
}

// The count is read right before the line is typed, and the message that is sent carries it.
func TestTheCountOfTurnsIsReadRightBeforeTheLineIsTyped(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.openFirstTurn()
	h.at(41_500)
	got := h.svc.Say(context.Background(), Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "message 2", Kind: KindMain})
	if got.Status != StatusSent || got.AfterTurn != 1 || got.TurnSource != "session-a.jsonl#1" {
		t.Fatalf("result %+v, want the count of turn 1 of his transcript", got)
	}
	log := h.tr.eventLog()
	if n := len(log); n < 2 || log[n-2] != "mark" || log[n-1] != "type" {
		t.Errorf("events %v: the count must be read right before the line is typed", log)
	}
}

// A newer brief goes before the message in the same typed line: the count is read before that line too.
func TestTheCountOfTurnsIsReadWhenABriefIsTypedBeforeTheMessage(t *testing.T) {
	t.Parallel()
	h := makeTurnHarness(t)
	h.svc.env.Brief = func() (string, string, error) { return "2", "BRIEF 2", nil }
	h.openFirstTurn()
	h.at(41_500)
	got := h.svc.Say(context.Background(), Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "message 2", Kind: KindMain})
	if got.Status != StatusSent || got.AfterTurn != 1 || got.TurnSource == "" {
		t.Fatalf("result %+v, want the count of turn 1 with the brief typed before the message", got)
	}
	h.tr.set(func(m *modelTranscript) {
		if len(m.queue) == 0 || !strings.Contains(m.queue[len(m.queue)-1], "BRIEF 2") {
			t.Errorf("queue %v: the brief was not typed with the message", m.queue)
		}
	})
}

// The rule of the service on its own: a count of the same reading decides; another reading, or none, leaves the clock.
func TestTheLatestAnswerIsTheMessagesOnlyWhenItsTurnIsAfterTheCount(t *testing.T) {
	t.Parallel()
	answer := Answer{Index: 2, At: 40_760, Markdown: "answer", Source: "a.jsonl#1"}
	for _, tc := range []struct {
		name string
		req  ReplyRequest
		want bool
	}{
		{"a turn after the count", ReplyRequest{After: 99_000, AfterTurn: 1, TurnSource: "a.jsonl#1"}, true},
		{"the turn of the count", ReplyRequest{After: 1_000, AfterTurn: 2, TurnSource: "a.jsonl#1"}, false},
		{"an earlier turn, though the clock allows it", ReplyRequest{After: 1_000, AfterTurn: 3, TurnSource: "a.jsonl#1"}, false},
		{"another file: the clock decides, allowed", ReplyRequest{After: 40_000, AfterTurn: 9, TurnSource: "b.jsonl#1"}, true},
		{"another file: the clock decides, refused", ReplyRequest{After: 41_000, AfterTurn: 0, TurnSource: "b.jsonl#1"}, false},
		{"another reading of the file", ReplyRequest{After: 40_000, AfterTurn: 9, TurnSource: "a.jsonl#2"}, true},
		{"no count: the clock decides, allowed", ReplyRequest{After: 40_000}, true},
		{"no count: the clock decides, refused", ReplyRequest{After: 41_000}, false},
	} {
		if got := answersTheMessage(tc.req, answer); got != tc.want {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.want)
		}
	}
}
