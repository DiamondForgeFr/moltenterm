// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"
)

// terminal is what the proofs read about the terminal of a session left, each time End asks: whether a human wrote in it,
// and what its agent is doing ("working", "waiting" for an approval, "rest"). The test moves it between two tries.
type terminal struct {
	lock  sync.Mutex
	agent string
	human bool
}

func (m *terminal) setAgent(agent string) {
	m.lock.Lock()
	defer m.lock.Unlock()
	m.agent = agent
}

func (m *terminal) humanTyped() {
	m.lock.Lock()
	defer m.lock.Unlock()
	m.human = true
}

// outcome answers as the live End does, by the same verdict (endVerdict): an agent not at rest is put off, a human's text is
// never closed over (the terminal is his: EndTyped), else it closes.
func (m *terminal) outcome(w *world) func(Found) string {
	return func(found Found) string {
		read := func() (human bool, agent string) {
			m.lock.Lock()
			defer m.lock.Unlock()
			return m.human, m.agent
		}
		outcome, _ := endVerdict(endProbe{
			NoHumanInput: func() bool { human, _ := read(); return !human },
			HumanTyped:   func() bool { human, _ := read(); return human },
			Busy: func() string {
				if _, agent := read(); agent != "rest" {
					return agent
				}
				return ""
			},
		})
		if outcome == EndClosed {
			return w.close(found.BlockId)
		}
		return outcome
	}
}

func (w *world) useTerminal(agent string) *terminal {
	m := &terminal{agent: agent}
	w.lock.Lock()
	defer w.lock.Unlock()
	w.endOutcome = m.outcome(w)
	return m
}

// change says something about the agent changed: the retry that waits for it tries again. It returns once a retry took
// it, so a retry that never waits fails the test.
func (w *world) change(t *testing.T) {
	t.Helper()
	select {
	case w.changes <- struct{}{}:
	case <-time.After(time.Minute):
		t.Fatal("no retry waits for a change of his agent")
	}
}

func (w *world) endCount() int {
	w.lock.Lock()
	defer w.lock.Unlock()
	return len(w.ends)
}

func (w *world) closedBlocks() []string {
	w.lock.Lock()
	defer w.lock.Unlock()
	return append([]string{}, w.closed...)
}

// mutex runs fn with the world locked, for a test that sets what the fakes answer.
func (w *world) mutex(fn func()) {
	w.lock.Lock()
	defer w.lock.Unlock()
	fn()
}

func (w *world) releasedBlocks() []string {
	w.lock.Lock()
	defer w.lock.Unlock()
	return append([]string{}, w.released...)
}

func (w *world) watches() (int, int) {
	w.lock.Lock()
	defer w.lock.Unlock()
	return w.watched, w.unwatched
}

func (w *world) waitEnds(t *testing.T, n int) {
	t.Helper()
	eventually(t, "the close was asked for enough times", func() bool { return w.endCount() >= n })
}

func (s *Service) retries() int {
	s.lock.Lock()
	defer s.lock.Unlock()
	return len(s.ending)
}

func (s *Service) waitNoRetry(t *testing.T) {
	t.Helper()
	eventually(t, "the retry is over", func() bool { return s.retries() == 0 })
}

func (w *world) nobodyWaits(t *testing.T) {
	t.Helper()
	select {
	case w.changes <- struct{}{}:
		t.Fatal("a retry still waits for a change")
	default:
	}
}

// leftBrainstorm makes a brainstorm session, leaves it, and returns its terminal.
func leftBrainstorm(t *testing.T, w *world) (*Service, string) {
	t.Helper()
	s := MakeService(w.env())
	t.Cleanup(s.Stop)
	first := say(s, KindBrainstorm, "an idea")
	s.Leave(context.Background(), KindBrainstorm)
	return s, first.BlockId
}

// #3108: the leave comes seconds after the answer, while his agent still works (its state, or its transcript, has not
// settled yet). The close is put off, not given up: it is asked again when the agent changes, and closes once the agent is
// at rest, with nothing typed in the terminal.
func TestATerminalLeftWhileItsAgentWorksClosesOnceItIsAtRest(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s, block := leftBrainstorm(t, w)
	m := w.useTerminal("working")
	typed := len(w.typedLines())
	if s.End(context.Background(), KindBrainstorm, block) {
		t.Fatal("End closed a terminal whose agent works")
	}
	// The retry tries at once, so that a change since the first try is not lost, then waits for the next change.
	w.waitEnds(t, 2)
	w.change(t)
	w.waitEnds(t, 3)
	if got := w.closedBlocks(); len(got) != 0 {
		t.Fatalf("closed %v while the agent still worked", got)
	}
	m.setAgent("rest")
	w.change(t)
	eventually(t, "the terminal closes once its agent is at rest", func() bool { return slices.Equal(w.closedBlocks(), []string{block}) })
	s.waitNoRetry(t)
	if watched, unwatched := w.watches(); watched != 1 || unwatched != 1 {
		t.Errorf("%d watches started, %d let go: want the one retry's, let go", watched, unwatched)
	}
	if len(w.typedLines()) != typed {
		t.Errorf("typed %v: nothing is typed in a terminal left", w.typedLines())
	}
	w.nobodyWaits(t)
}

// #3108: an agent that waits for an approval is not at rest. The terminal stays open as long as it waits, and closes once
// the developer answered and the agent came to rest.
func TestATerminalWhoseAgentWaitsForAnApprovalStaysThenClosesOnceAnsweredAndAtRest(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s, block := leftBrainstorm(t, w)
	m := w.useTerminal("waiting")
	s.End(context.Background(), KindBrainstorm, block)
	w.waitEnds(t, 2)
	for i := 0; i < 3; i++ {
		w.change(t)
		w.waitEnds(t, 3+i)
	}
	if got := w.closedBlocks(); len(got) != 0 {
		t.Fatalf("closed %v while the agent waited for an answer", got)
	}
	// Answered, the agent works again: still not at rest.
	m.setAgent("working")
	w.change(t)
	w.waitEnds(t, 6)
	if got := w.closedBlocks(); len(got) != 0 {
		t.Fatalf("closed %v while the agent worked", got)
	}
	m.setAgent("rest")
	w.change(t)
	eventually(t, "the terminal closes once answered and at rest", func() bool { return slices.Equal(w.closedBlocks(), []string{block}) })
	s.waitNoRetry(t)
}

// #3108: both proofs are read again at each try. A human who types in the terminal between two tries keeps it open for good,
// and it stops being his (AC-9): the retry ends at once, the terminal is given back to the developer, and no later change
// asks again.
func TestTextTypedByAHumanBetweenTwoTriesKeepsTheTerminalForGoodAndGivesItBack(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s, block := leftBrainstorm(t, w)
	m := w.useTerminal("working")
	s.End(context.Background(), KindBrainstorm, block)
	w.waitEnds(t, 2)
	if got := w.releasedBlocks(); len(got) != 0 {
		t.Fatalf("released %v while nobody had typed", got)
	}
	m.humanTyped()
	m.setAgent("rest")
	w.change(t)
	s.waitNoRetry(t)
	count := w.endCount()
	if got := w.closedBlocks(); len(got) != 0 {
		t.Fatalf("closed %v: a terminal where a human wrote is never closed", got)
	}
	if got := w.releasedBlocks(); !slices.Equal(got, []string{block}) {
		t.Fatalf("released %v, want the terminal where a human typed given back to him", got)
	}
	w.nobodyWaits(t)
	if watched, unwatched := w.watches(); watched != 1 || unwatched != 1 {
		t.Errorf("%d watches started, %d let go", watched, unwatched)
	}
	// Asked again by another path, it is no terminal of his any more: nothing is asked, nothing is started.
	if s.End(context.Background(), KindBrainstorm, block) || s.retries() != 0 || w.endCount() != count {
		t.Errorf("a terminal given back was asked about again, or a retry started for it")
	}
}

// #3108: the proof that nobody typed cannot be made for a terminal an earlier run opened (EndNever): it is not released,
// since nobody saw a human type there. It stays retired, and no retry waits for it.
func TestATerminalWhoseProofCannotBeMadeStaysRetiredAndIsNotReleased(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s, block := leftBrainstorm(t, w)
	w.mutex(func() { w.endOutcome = func(Found) string { return EndNever } })
	if s.End(context.Background(), KindBrainstorm, block) {
		t.Fatal("End closed a terminal it cannot prove safe")
	}
	if got := w.releasedBlocks(); len(got) != 0 {
		t.Errorf("released %v: no human was seen there", got)
	}
	if got := w.closedBlocks(); len(got) != 0 {
		t.Errorf("closed %v", got)
	}
	if s.retries() != 0 {
		t.Errorf("%d retries for a proof that no later try changes", s.retries())
	}
	if !slices.Equal(w.retiredBlocks(), []string{block}) {
		t.Errorf("retired %v, want the terminal left retired", w.retiredBlocks())
	}
}

// #3108: a release that fails (the store did not answer) is asked about again, like a close that failed, and goes through
// once it can.
func TestAReleaseThatFailsIsTriedAgain(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s, block := leftBrainstorm(t, w)
	m := w.useTerminal("rest")
	m.humanTyped()
	w.mutex(func() { w.releaseErr = errors.New("the store did not answer") })
	s.End(context.Background(), KindBrainstorm, block)
	eventually(t, "the release failed twice, once by the call and once by the retry", func() bool {
		tries := 0
		w.mutex(func() { tries = w.releaseTries })
		return tries >= 2
	})
	if got := w.releasedBlocks(); len(got) != 0 {
		t.Fatalf("released %v while the store failed", got)
	}
	w.mutex(func() { w.releaseErr = nil })
	w.change(t)
	eventually(t, "the terminal is given back", func() bool { return slices.Equal(w.releasedBlocks(), []string{block}) })
	s.waitNoRetry(t)
}

// #3108 (review): the close of a terminal left does not wait behind a start of the same kind, which holds the kind's claim
// for as long as his agent takes to come up. The two touch different terminals.
func TestTheCloseOfATerminalLeftDoesNotWaitForAStartOfTheSameKind(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s := MakeService(w.env())
	t.Cleanup(s.Stop)
	first := say(s, KindBrainstorm, "an idea")
	s.Leave(context.Background(), KindBrainstorm)
	w.mutex(func() { w.closes = true })
	opening, letGo := make(chan struct{}), make(chan struct{})
	w.mutex(func() {
		w.afterOpen = func(string) {
			close(opening)
			<-letGo
		}
	})
	started := make(chan Result, 1)
	go func() { started <- say(s, KindBrainstorm, "another idea") }()
	t.Cleanup(func() {
		select {
		case <-letGo:
		default:
			close(letGo)
		}
		<-started
	})
	select {
	case <-opening:
	case <-time.After(time.Minute):
		t.Fatal("the start never began")
	}
	closed := make(chan bool, 1)
	go func() { closed <- s.End(context.Background(), KindBrainstorm, first.BlockId) }()
	select {
	case ok := <-closed:
		if !ok {
			t.Errorf("the terminal left was not closed")
		}
	case <-time.After(time.Minute):
		t.Fatal("the close waited for the start of the same kind")
	}
	if !slices.Equal(w.closedBlocks(), []string{first.BlockId}) {
		t.Errorf("closed %v, want the terminal left", w.closedBlocks())
	}
}

// #3108 (review): the one terminal End never closes is the kind's current session.
func TestTheCurrentSessionIsNeverClosedByEnd(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s := MakeService(w.env())
	t.Cleanup(s.Stop)
	first := say(s, KindBrainstorm, "an idea")
	w.mutex(func() { w.closes = true })
	if s.End(context.Background(), KindBrainstorm, first.BlockId) {
		t.Fatal("End closed the session of its kind that is still his")
	}
	if got := w.closedBlocks(); len(got) != 0 || w.endCount() != 0 {
		t.Errorf("closed %v, asked %d times: the current session is not asked about", got, w.endCount())
	}
}

// #3108: the service stops while a retry waits: the retry ends, its watch is let go, nothing is asked afterwards and no
// retry starts any more.
func TestTheServiceStoppingEndsTheRetryThatWaits(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s, block := leftBrainstorm(t, w)
	w.useTerminal("working")
	s.End(context.Background(), KindBrainstorm, block)
	w.waitEnds(t, 2)
	eventually(t, "the retry waits", func() bool { watched, _ := w.watches(); return watched == 1 && s.retries() == 1 })
	stopped := make(chan struct{})
	go func() {
		s.Stop()
		close(stopped)
	}()
	select {
	case <-stopped:
	case <-time.After(time.Minute):
		t.Fatal("Stop did not end the retry that waits")
	}
	if s.retries() != 0 {
		t.Errorf("%d retries after Stop", s.retries())
	}
	if watched, unwatched := w.watches(); watched != 1 || unwatched != 1 {
		t.Errorf("%d watches started, %d let go: the watch of a retry must go with it", watched, unwatched)
	}
	count := w.endCount()
	s.End(context.Background(), KindBrainstorm, block)
	if s.retries() != 0 || w.endCount() != count+1 {
		t.Errorf("a retry started after Stop, or End asked more than once: %d ends (was %d)", w.endCount(), count)
	}
	if watched, _ := w.watches(); watched != 1 {
		t.Errorf("%d watches: a stopped service watches nothing", watched)
	}
}

// #3108: a retry has a bound. A terminal whose agent never comes to rest is asked about until EndRetryFor has passed, then
// left as it is, retired, with no goroutine waiting for it.
func TestARetryGivesUpWhenItsBoundIsPassed(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	var clock struct {
		sync.Mutex
		now time.Time
	}
	clock.now = time.Unix(1_800_000_000, 0)
	env := w.env()
	env.Now = func() time.Time {
		clock.Lock()
		defer clock.Unlock()
		return clock.now
	}
	s := MakeService(env)
	t.Cleanup(s.Stop)
	first := say(s, KindBrainstorm, "an idea")
	s.Leave(context.Background(), KindBrainstorm)
	w.useTerminal("working")
	s.End(context.Background(), KindBrainstorm, first.BlockId)
	w.waitEnds(t, 2)
	w.change(t)
	w.waitEnds(t, 3)
	// The time passes while the retry waits, so that the try after this change is the one that meets the bound.
	w.lock.Lock()
	w.onChange = func() {
		clock.Lock()
		defer clock.Unlock()
		clock.now = clock.now.Add(EndRetryFor + time.Second)
	}
	w.lock.Unlock()
	w.change(t)
	w.waitEnds(t, 4)
	s.waitNoRetry(t)
	if got := w.endCount(); got != 4 {
		t.Errorf("%d asks, want the last one at the bound and none after", got)
	}
	w.nobodyWaits(t)
	if watched, unwatched := w.watches(); watched != 1 || unwatched != 1 {
		t.Errorf("%d watches started, %d let go", watched, unwatched)
	}
}

// #3108: every path that ends a session asks again. A new talk after the agent ended (renew), a session started across a
// leave and a session of an earlier run (dropLeft) each close the old terminal once its agent is at rest.
func TestEveryPathThatEndsASessionAsksAgainWhileItsAgentIsNotAtRest(t *testing.T) {
	t.Parallel()

	t.Run("a new session after his agent ended", func(t *testing.T) {
		t.Parallel()
		w := makeWorld()
		w.sessions = append(w.sessions, &worldSession{kind: KindMain, found: Found{BlockId: "block-old", TabId: "tab-old", WorkspaceId: "ws-1", Started: ofThisRun}})
		env := w.env()
		typeLine := env.Type
		env.Type = func(ctx context.Context, blockId string, line string, opts TypeOptions) TypeOutcome {
			if blockId == "block-old" {
				return TypeOutcome{NoAgent: true}
			}
			return typeLine(ctx, blockId, line, opts)
		}
		s := MakeService(env)
		t.Cleanup(s.Stop)
		m := w.useTerminal("working")
		got := say(s, KindMain, "hello")
		if got.Status != StatusSent || !got.Restarted || got.BlockId == "block-old" {
			t.Fatalf("got %+v, want the message in a session started again", got)
		}
		w.waitEnds(t, 2)
		m.setAgent("rest")
		w.change(t)
		eventually(t, "the old terminal closes", func() bool { return slices.Equal(w.closedBlocks(), []string{"block-old"}) })
		s.waitNoRetry(t)
	})

	t.Run("a session started across a leave", func(t *testing.T) {
		t.Parallel()
		w := makeWorld()
		s := MakeService(w.env())
		t.Cleanup(s.Stop)
		m := w.useTerminal("working")
		w.afterOpen = func(string) { s.Leave(context.Background(), KindBrainstorm) }
		got := s.Say(context.Background(), Request{WorkspaceId: "ws-1", Text: "idea", Kind: KindBrainstorm, Epoch: 1})
		if got.Reason != ReasonLeft {
			t.Fatalf("got %+v, want the failure of a message for a session left", got)
		}
		w.waitEnds(t, 2)
		m.setAgent("rest")
		w.change(t)
		eventually(t, "the terminal started across the leave closes", func() bool { return slices.Equal(w.closedBlocks(), []string{"block-1"}) })
		s.waitNoRetry(t)
	})

	t.Run("a session of an earlier run", func(t *testing.T) {
		t.Parallel()
		w := makeWorld()
		w.sessions = append(w.sessions, &worldSession{kind: KindMain, found: Found{BlockId: "block-old", TabId: "tab-old", Started: 1}})
		s := MakeService(w.env())
		t.Cleanup(s.Stop)
		m := w.useTerminal("working")
		if got := say(s, KindMain, "hello"); got.Status != StatusSent || got.BlockId == "block-old" {
			t.Fatalf("got %+v, want a new session", got)
		}
		w.waitEnds(t, 2)
		m.setAgent("rest")
		w.change(t)
		eventually(t, "the terminal of the earlier run closes", func() bool { return slices.Equal(w.closedBlocks(), []string{"block-old"}) })
		s.waitNoRetry(t)
	})
}
