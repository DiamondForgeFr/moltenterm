// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// stepClock is the time of a service under test: it moves by one step each time the retry that waits is woken, so that the
// time that passes between two tries is the test's, never the machine's.
type stepClock struct {
	lock sync.Mutex
	now  time.Time
	step time.Duration
}

func makeStepClock() *stepClock {
	return &stepClock{now: time.Unix(1_800_000_000, 0)}
}

func (c *stepClock) Now() time.Time {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.now
}

func (c *stepClock) stepBy(d time.Duration) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.step = d
}

func (c *stepClock) advance() {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.now = c.now.Add(c.step)
}

// serviceOnClock is a service of the world whose time is the clock's, which moves at each wake of a retry.
func serviceOnClock(t *testing.T, w *world, clock *stepClock) *Service {
	t.Helper()
	env := w.env()
	env.Now = clock.Now
	w.mutex(func() { w.onChange = clock.advance })
	s := MakeService(env)
	t.Cleanup(s.Stop)
	return s
}

// #3108 (trial round 3): a terminal marked clean at the stop whose agent is at rest, but whose transcript is not found, cannot
// be proved at rest. It is not closed, and it is not left retired for ever either, out of the developer's sight: once
// EndUnprovedFor has passed with the transcript still not found, it is given back to him as an ordinary terminal.
func TestATerminalWhoseTranscriptIsNeverFoundIsGivenBackOnceTheBoundIsPassed(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	clock := makeStepClock()
	s := serviceOnClock(t, w, clock)
	first := say(s, KindBrainstorm, "an idea")
	s.Leave(context.Background(), KindBrainstorm)
	w.useTerminal(BusyNoTranscript)
	typed := len(w.typedLines())
	if s.End(context.Background(), KindBrainstorm, first.BlockId) {
		t.Fatal("End closed a terminal whose agent cannot be proved at rest")
	}
	// The retry tries at once, which starts the bound; the two changes that follow are inside it.
	w.waitEnds(t, 2)
	clock.stepBy(EndUnprovedFor / 4)
	w.change(t)
	w.waitEnds(t, 3)
	w.change(t)
	w.waitEnds(t, 4)
	clock.stepBy(EndUnprovedFor)
	// A retry that gave the terminal back before the bound would not be there to take this change.
	w.change(t)
	eventually(t, "the terminal is given back", func() bool { return slices.Equal(w.releasedBlocks(), []string{first.BlockId}) })
	s.waitNoRetry(t)
	if got := w.endCount(); got != 5 {
		t.Errorf("asked %d times, want the call, the retry's first try and three changes", got)
	}
	if got := w.closedBlocks(); len(got) != 0 {
		t.Errorf("closed %v: nothing proved its agent at rest", got)
	}
	if len(w.typedLines()) != typed {
		t.Errorf("typed %v: nothing is typed in a terminal left", w.typedLines())
	}
	w.nobodyWaits(t)
	if watched, unwatched := w.watches(); watched != 1 || unwatched != 1 {
		t.Errorf("%d watches started, %d let go", watched, unwatched)
	}
}

// #3108 (fourth read): an agent with no transcript reader at all never has a transcript to find. Where nobody typed by hand,
// its terminal stays hidden and retired, as it was before the give-back: the tab is not opened among the developer's views
// two minutes after every new talk. It is not asked about again either, nothing a retry reads would change.
func TestATerminalWhoseAgentHasNoReaderAndWhereNobodyTypedStaysHiddenAndRetired(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s, block := leftBrainstorm(t, w)
	w.useTerminal(BusyNoReader)
	if s.End(context.Background(), KindBrainstorm, block) {
		t.Fatal("End closed a terminal whose agent cannot be proved at rest")
	}
	s.waitNoRetry(t)
	if got := w.releasedBlocks(); len(got) != 0 {
		t.Errorf("released %v: nobody typed there, and its tab would open unasked", got)
	}
	if got := w.closedBlocks(); len(got) != 0 {
		t.Errorf("closed %v: nothing proved its agent at rest", got)
	}
	if got := w.retiredBlocks(); !slices.Equal(got, []string{block}) {
		t.Errorf("retired %v, want the terminal retired and out of sight", got)
	}
	if got := w.endCount(); got != 1 {
		t.Errorf("asked %d times, want one: no later try changes what an agent with no reader does", got)
	}
	w.nobodyWaits(t)
}

// #3108 (fourth read): where a human may have typed, the terminal is his: the give-back stays for an agent with no reader.
func TestATerminalWhoseAgentHasNoReaderAndWhereAHumanTypedIsGivenBackOnceTheBoundIsPassed(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	clock := makeStepClock()
	s := serviceOnClock(t, w, clock)
	first := say(s, KindBrainstorm, "an idea")
	s.Leave(context.Background(), KindBrainstorm)
	m := w.useTerminal(BusyNoReader)
	m.humanTyped()
	s.End(context.Background(), KindBrainstorm, first.BlockId)
	w.waitEnds(t, 2)
	clock.stepBy(EndUnprovedFor / 4)
	w.change(t)
	w.waitEnds(t, 3)
	if got := w.releasedBlocks(); len(got) != 0 {
		t.Fatalf("released %v before the bound passed", got)
	}
	clock.stepBy(EndUnprovedFor)
	w.change(t)
	eventually(t, "the terminal a human typed in is given back", func() bool { return slices.Equal(w.releasedBlocks(), []string{first.BlockId}) })
	s.waitNoRetry(t)
	if got := w.closedBlocks(); len(got) != 0 {
		t.Errorf("closed %v", got)
	}
}

// #3108 (fourth read): the reader tells an agent with no reader at all from a transcript that is not found yet.
func TestAnAgentWithNoTranscriptReaderIsToldApartFromATranscriptNotFound(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name  string
		agent string
		want  string
	}{
		{"an agent with no reader at all", "another-agent", BusyNoReader},
		{"an agent with a reader, its transcript not found", molten.AgentIdClaude, BusyNoTranscript},
		{"another agent with a reader", molten.AgentIdCodex, BusyNoTranscript},
		{"a third agent with a reader", molten.AgentIdKimi, BusyNoTranscript},
		{"an agent that is not known", "", BusyNoTranscript},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			reader := &answerReader{
				link:    func(string) (string, string, bool) { return "", "", false },
				agentOf: func(string) string { return tc.agent },
			}
			if got := reader.agentBusy("b-no-reader"); got != tc.want {
				t.Errorf("busy %q, want %q", got, tc.want)
			}
		})
	}
}

// #3108 (trial round 3): the transcript turns up before the bound: the terminal closes, it is not given back.
func TestATerminalWhoseTranscriptTurnsUpClosesInsteadOfBeingGivenBack(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	clock := makeStepClock()
	s := serviceOnClock(t, w, clock)
	first := say(s, KindBrainstorm, "an idea")
	s.Leave(context.Background(), KindBrainstorm)
	m := w.useTerminal(BusyNoTranscript)
	s.End(context.Background(), KindBrainstorm, first.BlockId)
	w.waitEnds(t, 2)
	clock.stepBy(EndUnprovedFor / 2)
	w.change(t)
	w.waitEnds(t, 3)
	m.setAgent("rest")
	w.change(t)
	eventually(t, "the terminal closes", func() bool { return slices.Equal(w.closedBlocks(), []string{first.BlockId}) })
	s.waitNoRetry(t)
	if got := w.releasedBlocks(); len(got) != 0 {
		t.Errorf("released %v: its agent was proved at rest", got)
	}
}

// #3108 (trial round 3): the bound is of a transcript that was not found, not of an agent that works. A working agent is never
// given back, and a try that finds it working starts the bound again.
func TestTheBoundOfAnUnprovedTerminalStartsOverWhenItsAgentIsSeenWorking(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	clock := makeStepClock()
	s := serviceOnClock(t, w, clock)
	first := say(s, KindBrainstorm, "an idea")
	s.Leave(context.Background(), KindBrainstorm)
	m := w.useTerminal(BusyNoTranscript)
	s.End(context.Background(), KindBrainstorm, first.BlockId)
	w.waitEnds(t, 2)

	// Past the bound since the first try, but its agent is working at that try: never given back.
	m.setAgent("working")
	clock.stepBy(EndUnprovedFor * 3 / 2)
	w.change(t)
	w.waitEnds(t, 3)

	// The transcript is not found again, a bound and a half after the first try: the bound started over at this try, so it
	// does not hold yet.
	m.setAgent(BusyNoTranscript)
	clock.stepBy(EndUnprovedFor * 3 / 2)
	w.change(t)
	w.waitEnds(t, 4)
	clock.stepBy(EndUnprovedFor / 2)
	w.change(t)
	w.waitEnds(t, 5)
	if got := w.releasedBlocks(); len(got) != 0 {
		t.Fatalf("released %v: the bound had started over", got)
	}

	clock.stepBy(EndUnprovedFor)
	w.change(t)
	eventually(t, "the terminal is given back once the bound that started over is passed", func() bool {
		return slices.Equal(w.releasedBlocks(), []string{first.BlockId})
	})
	s.waitNoRetry(t)
}

// #3108 (trial round 3): a terminal is never given back while a message of it is on its way: the answer would be lost.
func TestATerminalIsNeverGivenBackWhileAMessageIsOnItsWay(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s := MakeService(w.env())
	t.Cleanup(s.Stop)
	first := say(s, KindBrainstorm, "an idea")
	s.Leave(context.Background(), KindBrainstorm)
	done := s.markTyping(first.BlockId)
	if s.giveBack(first.BlockId) {
		t.Fatal("a terminal was given back while a message was being typed into it")
	}
	if got := w.releasedBlocks(); len(got) != 0 {
		t.Fatalf("released %v", got)
	}
	done()
	if !s.giveBack(first.BlockId) {
		t.Fatal("the terminal was not given back once nothing was on its way")
	}
	if got := w.releasedBlocks(); !slices.Equal(got, []string{first.BlockId}) {
		t.Errorf("released %v", got)
	}
}

// #3108 (trial round 3): the restart's own path. A terminal of the run before, marked clean, whose transcript cannot be found
// is retired, then given back once the bound is passed; it is never closed, and never left retired for ever.
func TestTheSweepGivesBackATerminalMarkedCleanWhoseTranscriptIsNotFound(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	clock := makeStepClock()
	s := serviceOnClock(t, w, clock)
	block := ownBlock("b-marked", KindMain, nil)
	w.mutex(func() {
		w.sessions = append(w.sessions, &worldSession{kind: KindMain, found: Found{BlockId: block.OID, TabId: "tab-b-marked", Started: 100}})
	})
	w.useTerminal(BusyNoTranscript)
	s.sweep(earlierRun{blocks: []*waveobj.Block{block}, clean: map[string]bool{block.OID: true}}, alwaysReady, alwaysReady)
	w.waitEnds(t, 2)
	if got := w.releasedBlocks(); len(got) != 0 {
		t.Fatalf("released %v before the bound passed", got)
	}
	if got := w.retiredBlocks(); !slices.Equal(got, []string{block.OID}) {
		t.Fatalf("retired %v: the terminal of the run before is retired first", got)
	}
	clock.stepBy(EndUnprovedFor)
	w.change(t)
	eventually(t, "the terminal of the run before is given back", func() bool { return slices.Equal(w.releasedBlocks(), []string{block.OID}) })
	s.waitNoRetry(t)
	if got := w.closedBlocks(); len(got) != 0 {
		t.Errorf("closed %v", got)
	}
}
