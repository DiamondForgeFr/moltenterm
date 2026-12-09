// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package sessions

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

type fakeBuild struct {
	lock      sync.Mutex
	builds    int
	sessions  []molten.DurableSession
	published []molten.DurableSessionsData
	// inner, when set, makes the list of each build.
	inner func() (molten.DurableSessionsData, error)
}

func (f *fakeBuild) build() (molten.DurableSessionsData, error) {
	f.lock.Lock()
	f.builds++
	inner := f.inner
	out := make([]molten.DurableSession, len(f.sessions))
	copy(out, f.sessions)
	f.lock.Unlock()
	if inner != nil {
		return inner()
	}
	return molten.DurableSessionsData{Sessions: out}, nil
}

func (f *fakeBuild) publish(data molten.DurableSessionsData) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.published = append(f.published, data)
}

func (f *fakeBuild) set(sessions ...molten.DurableSession) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.sessions = sessions
}

func (f *fakeBuild) counts() (int, int) {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.builds, len(f.published)
}

func TestModelPublishesOnlyChanges(t *testing.T) {
	f := &fakeBuild{}
	f.set(molten.DurableSession{Id: "a", LastOutputAt: 1})
	m := MakeModel(f.build, f.publish)

	if builds, _ := f.counts(); builds != 0 {
		t.Fatalf("the first build is lazy")
	}
	first, _ := m.Snapshot()
	if first.Version != 1 {
		t.Fatalf("first version: %d", first.Version)
	}
	m.Snapshot()
	if builds, published := f.counts(); builds != 1 || published != 1 {
		t.Fatalf("a snapshot after the first reuses it: builds=%d published=%d", builds, published)
	}

	same, _ := m.Rebuild()
	if _, published := f.counts(); published != 1 || same.Version != 1 {
		t.Fatalf("nothing changed: no publish (published=%d version=%d)", published, same.Version)
	}

	f.set(molten.DurableSession{Id: "a", LastOutputAt: 2})
	if again, _ := m.Rebuild(); again.Version != 1 {
		t.Fatalf("output a few seconds later is not news: version %d", again.Version)
	}
	f.set(molten.DurableSession{Id: "a", LastOutputAt: 1 + outputSlack.Milliseconds()})
	next, _ := m.Rebuild()
	if _, published := f.counts(); published != 2 || next.Version != 2 {
		t.Fatalf("new output: published=%d version=%d", published, next.Version)
	}
	f.set()
	gone, _ := m.Rebuild()
	if gone.Version != 3 || len(gone.Sessions) != 0 {
		t.Fatalf("versions only grow: %+v", gone)
	}
}

// modelRun is a model whose loop runs on a test clock, with a build that counts.
type modelRun struct {
	t      *testing.T
	f      *fakeBuild
	m      *Model
	clock  *testClock
	cancel context.CancelFunc
	done   chan struct{}
}

// runModel starts the loop with the model's own periods, unless tick says another one, and returns once the loop has
// armed its ticker: a clock moved before that would start the ticks from the later time. A build makes the list inner
// returns, when there is one.
func runModel(t *testing.T, tick time.Duration, inner func() (molten.DurableSessionsData, error)) *modelRun {
	t.Helper()
	f := &fakeBuild{inner: inner}
	m := MakeModel(f.build, f.publish)
	clock := makeTestClock()
	m.clock = clock
	if tick != 0 {
		m.tick = tick
	}
	ctx, cancel := context.WithCancel(context.Background())
	r := &modelRun{t: t, f: f, m: m, clock: clock, cancel: cancel, done: make(chan struct{})}
	go func() {
		defer close(r.done)
		m.Run(ctx)
	}()
	t.Cleanup(r.stop)
	eventually(t, "the loop arms its ticker", func() bool { return clock.waiting() == 1 })
	return r
}

// stop ends the loop and waits for it: a build under way has finished when it returns.
func (r *modelRun) stop() {
	r.cancel()
	<-r.done
}

func (r *modelRun) waitBuilds(n int) {
	r.t.Helper()
	eventually(r.t, fmt.Sprintf("%d builds", n), func() bool {
		builds, _ := r.f.counts()
		return builds >= n
	})
}

// waitMerging returns once the loop has taken an event and waits out its merge window.
func (r *modelRun) waitMerging() {
	r.t.Helper()
	eventually(r.t, "the loop merges an event", func() bool { return r.clock.waiting() == 2 })
}

// minIdleGap is the shortest time a list may go without being built when no event comes (#2853).
const minIdleGap = 30 * time.Second

// A build costs a database read, a stat per session and a read of the process table: with no event, the list is built
// once per safety tick and no more. The loop is not told its period: the model's own is what is measured.
func TestModelWithNoEventRebuildsOnlyOnTheSafetyTick(t *testing.T) {
	t.Parallel()

	t.Run("nothing before the gap", func(t *testing.T) {
		t.Parallel()
		r := runModel(t, 0, nil)
		r.clock.advance(minIdleGap - time.Millisecond)
		r.stop()
		if builds, _ := r.f.counts(); builds != 0 || r.clock.firedCount() != 0 {
			t.Fatalf("%v with no event: %d builds, %d timers fired", minIdleGap-time.Millisecond, builds, r.clock.firedCount())
		}
	})

	t.Run("one build per tick", func(t *testing.T) {
		t.Parallel()
		r := runModel(t, 0, nil)
		r.clock.advance(safetyTick)
		r.waitBuilds(1)
		r.clock.advance(safetyTick - time.Millisecond)
		if got := r.clock.firedCount(); got != 1 {
			t.Fatalf("the second tick fired %v early: %d timers fired", time.Millisecond, got)
		}
		r.clock.advance(time.Millisecond)
		r.waitBuilds(2)
		r.stop()
		if builds, _ := r.f.counts(); builds != 2 {
			t.Fatalf("a minute with no event: %d builds, want 2", builds)
		}
	})
}

// An event is not left to the safety tick: it rebuilds once its merge window has passed.
func TestModelEventRebuildsWithinTheMergeWindow(t *testing.T) {
	t.Parallel()
	r := runModel(t, 0, nil)
	r.m.Trigger()
	r.waitMerging()

	r.clock.advance(triggerCoalesce - time.Millisecond)
	if got := r.clock.firedCount(); got != 0 {
		t.Fatalf("the merge window ended %v early: %d timers fired", time.Millisecond, got)
	}
	r.clock.advance(time.Millisecond)
	r.waitBuilds(1)
	r.stop()
	builds, published := r.f.counts()
	if builds != 1 || published != 1 {
		t.Fatalf("an event: %d builds, %d published, want 1 and 1", builds, published)
	}
	if got := r.clock.firedCount(); got != 1 {
		t.Fatalf("only the merge window ran out, not the safety tick: %d timers fired", got)
	}
}

func TestModelMergesEventsOfOneWindow(t *testing.T) {
	t.Parallel()
	r := runModel(t, 0, nil)
	r.m.Trigger()
	r.waitMerging()
	for i := 0; i < 4; i++ {
		r.m.Trigger()
	}
	r.clock.advance(triggerCoalesce)
	r.waitBuilds(1)
	r.stop()
	if builds, _ := r.f.counts(); builds != 1 {
		t.Fatalf("five events within the window: %d builds", builds)
	}
}

// Events that come right after a build (a shell changing folder updates its pane several times a second) wait until
// minBuildInterval has passed since it.
func TestModelSpacesEventBuilds(t *testing.T) {
	t.Parallel()
	r := runModel(t, 0, nil)
	r.m.Trigger()
	r.waitMerging()
	r.clock.advance(triggerCoalesce)
	r.waitBuilds(1)

	r.m.Trigger()
	r.waitMerging()
	r.clock.advance(minBuildInterval - time.Millisecond)
	if got := r.clock.firedCount(); got != 1 {
		t.Fatalf("the second event was built %v early: %d timers fired", time.Millisecond, got)
	}
	r.clock.advance(time.Millisecond)
	r.waitBuilds(2)
	r.stop()
}

// The loop on the system clock: an event builds after its merge window.
func TestModelBuildsOnATrigger(t *testing.T) {
	f := &fakeBuild{}
	m := MakeModel(f.build, f.publish)
	m.coalesce = time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		m.Run(ctx)
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
	m.Trigger()
	eventually(t, "the event builds", func() bool {
		builds, _ := f.counts()
		return builds >= 1
	})
}

// The loop on the system clock: the ticker ticks.
func TestModelTicks(t *testing.T) {
	f := &fakeBuild{}
	m := MakeModel(f.build, f.publish)
	m.tick = 20 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		m.Run(ctx)
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
	// No trigger is sent: only the tick can build, so three builds prove it ticks (#2120, load-proof).
	eventually(t, "the tick builds three times", func() bool {
		builds, _ := f.counts()
		return builds >= 3
	})
}
