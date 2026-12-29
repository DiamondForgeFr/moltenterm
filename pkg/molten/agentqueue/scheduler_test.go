// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"context"
	"slices"
	"sync"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2986 (FR-MC-055): the developer's priorities order the launches through a Scheduler the runner is given. Without one the
// queue is what it was, which the other tests of the package prove unchanged.

// fakeScheduler orders by the ids it is given, holds the launches it is told to, and notes what it is told.
type fakeScheduler struct {
	lock    sync.Mutex
	order   []string
	waits   map[string]bool
	started []string
	ticks   int
	held    map[string]bool
}

func makeFakeScheduler(order ...string) *fakeScheduler {
	return &fakeScheduler{order: order, waits: map[string]bool{}, held: map[string]bool{}}
}

func (s *fakeScheduler) Order(waiting []Launch, lastStart map[string]int64, held func(Launch) bool) []Launch {
	s.lock.Lock()
	defer s.lock.Unlock()
	for _, l := range waiting {
		if held != nil && held(l) {
			s.held[l.Id] = true
		}
	}
	rtn := slices.Clone(waiting)
	slices.SortStableFunc(rtn, func(a Launch, b Launch) int {
		return slices.Index(s.order, a.Id) - slices.Index(s.order, b.Id)
	})
	return rtn
}

func (s *fakeScheduler) Waits(l Launch) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.waits[l.Id]
}

func (s *fakeScheduler) Started(l Launch) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.started = append(s.started, l.Id)
}

func (s *fakeScheduler) Tick(ctx context.Context) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.ticks++
}

func (s *fakeScheduler) hold(id string) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.waits[id] = true
}

func (s *fakeScheduler) release(id string) {
	s.lock.Lock()
	defer s.lock.Unlock()
	delete(s.waits, id)
}

func (s *fakeScheduler) startedIds() []string {
	s.lock.Lock()
	defer s.lock.Unlock()
	return slices.Clone(s.started)
}

func (s *fakeScheduler) tickCount() int {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.ticks
}

// forgetHeld clears what was told of the held launches: until a pass has asked GitHub, every launch waits for its ticket.
func (s *fakeScheduler) forgetHeld() {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.held = map[string]bool{}
}

func (s *fakeScheduler) wasHeld(id string) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.held[id]
}

func fixtureWith(t *testing.T, s Scheduler) *fixture {
	t.Helper()
	f := makeFixture(t)
	f.scheduler = s
	f.open()
	return f
}

func TestTheSchedulerOrdersTheLaunchesAndTheQueueStartsThemInItsOrder(t *testing.T) {
	t.Parallel()
	s := makeFakeScheduler()
	f := fixtureWith(t, s)
	f.budget.set(2, "", "")
	proj := f.project("alpha")
	a, b := f.add(proj, 1), f.add(proj, 2)
	s.order = []string{b.Id, a.Id}
	f.tick()
	if got := f.launcher.started(); !slices.Equal(got, []string{b.Id, a.Id}) {
		t.Fatalf("started %v, want the scheduler's order", got)
	}
	if got := s.startedIds(); !slices.Equal(got, []string{b.Id, a.Id}) {
		t.Fatalf("the scheduler was told of %v", got)
	}
	if s.tickCount() == 0 {
		t.Fatal("the scheduler is told at each pass")
	}
}

func TestTheSnapshotIsInTheSchedulersOrder(t *testing.T) {
	t.Parallel()
	s := makeFakeScheduler()
	f := fixtureWith(t, s)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	proj := f.project("alpha")
	a, b, c := f.add(proj, 1), f.add(f.project("beta"), 2), f.add(proj, 3)
	s.order = []string{c.Id, a.Id, b.Id}
	var got []string
	for _, row := range f.runner.Snapshot("").Launches {
		got = append(got, row.Id)
		if row.Position != len(got) {
			t.Errorf("%s is at %d in a list where it is number %d", row.Id, row.Position, len(got))
		}
	}
	if !slices.Equal(got, []string{c.Id, a.Id, b.Id}) {
		t.Fatalf("snapshot = %v", got)
	}
}

func TestALaunchTheSchedulerHoldsStartsNothingAndItsRowSaysWhy(t *testing.T) {
	t.Parallel()
	s := makeFakeScheduler()
	f := fixtureWith(t, s)
	f.budget.set(2, "", "")
	proj := f.project("alpha")
	a, b := f.add(proj, 1), f.add(f.project("beta"), 2)
	s.order = []string{a.Id, b.Id}
	s.hold(a.Id)
	f.tick()
	if got := f.launcher.started(); !slices.Equal(got, []string{b.Id}) {
		t.Fatalf("the first launch waits for a run that finishes work and the next goes: %v", got)
	}
	if row := f.row(a.Id); row.State != StateWaiting || row.Why != WhyFinishing || row.Position != 1 {
		t.Fatalf("the held launch keeps its place and says why: %+v", row)
	}

	s.release(a.Id)
	f.tick()
	if got := f.launcher.started(); !slices.Equal(got, []string{b.Id, a.Id}) {
		t.Fatalf("once the run has its place the launch starts: %v", got)
	}
}

func TestTheSchedulerIsToldWhichLaunchesNothingMayStartNow(t *testing.T) {
	t.Parallel()
	s := makeFakeScheduler()
	f := fixtureWith(t, s)
	f.budget.set(2, "", "")
	proj := f.project("alpha")
	first := f.add(proj, 1)
	second := f.add(proj, 2, func(r *AddRequest) { r.After = 1 })
	s.forgetHeld()
	f.tick()
	if !s.wasHeld(second.Id) {
		t.Fatal("a launch that follows an unmerged ticket is held: it keeps its place and the order skips it")
	}
	if s.wasHeld(first.Id) {
		t.Fatal("a launch nothing holds was reported as held")
	}
	if got := f.launcher.started(); !slices.Equal(got, []string{first.Id}) {
		t.Fatalf("started %v", got)
	}
}

func TestWithoutASchedulerTheRowsNeverSayFinishing(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(1, "", "")
	proj := f.project("alpha")
	a, b := f.add(proj, 1), f.add(proj, 2)
	f.tick()
	if row := f.row(b.Id); row.Why == WhyFinishing {
		t.Fatalf("%+v", row)
	}
	if got := f.launcher.started(); !slices.Equal(got, []string{a.Id}) {
		t.Fatalf("started %v", got)
	}
}

func TestPinNumbersTheWaitingLaunchesInTheOrderGiven(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	proj := f.project("alpha")
	a, b, c := f.add(proj, 1), f.add(proj, 2), f.add(proj, 3)

	pinned, err := f.runner.Pin([]string{c.Id, a.Id, "unknown"})
	if err != nil || pinned != 2 {
		t.Fatalf("pinned %d, %v: the two launches that wait, not the one nobody knows", pinned, err)
	}
	if got := f.get(c.Id).Pin; got != 1 {
		t.Errorf("the first of the list is pin 1, got %d", got)
	}
	if got := f.get(a.Id).Pin; got != 2 {
		t.Errorf("the second of the list is pin 2, got %d", got)
	}
	if got := f.get(b.Id).Pin; got != 0 {
		t.Errorf("a launch left out is not placed: %d", got)
	}
	stamp := f.get(c.Id).UpdatedAt
	f.clock.advance(1000)
	if _, err := f.runner.Pin([]string{c.Id, a.Id}); err != nil {
		t.Fatal(err)
	}
	if got := f.get(c.Id).UpdatedAt; got != stamp {
		t.Errorf("the same order written again changes nothing: %d then %d", stamp, got)
	}
}

func TestAPinOfALaunchThatStartedIsLeftOut(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(1, "", "")
	proj := f.project("alpha")
	a, b := f.add(proj, 1), f.add(proj, 2)
	f.tick()
	pinned, err := f.runner.Pin([]string{a.Id, b.Id})
	if err != nil || pinned != 1 {
		t.Fatalf("pinned %d, %v: only the launch that waits", pinned, err)
	}
	if got := f.get(a.Id).Pin; got != 0 {
		t.Errorf("the launch that started was placed: %d", got)
	}
}

func TestTheRunnerSaysWhenEachProjectStartedLastAndWhatItHolds(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(1, "", "")
	proj := f.project("alpha")
	a := f.add(proj, 1)
	f.add(proj, 2)
	if len(f.runner.LastStart()) != 0 {
		t.Fatalf("nothing started yet: %v", f.runner.LastStart())
	}
	f.tick()
	if _, ok := f.runner.LastStart()[proj]; !ok {
		t.Fatalf("the project's start is remembered: %v", f.runner.LastStart())
	}
	if got := f.runner.Launches(); len(got) != 2 || got[0].Id != a.Id {
		t.Fatalf("launches = %+v", got)
	}
}

func TestTheMilestoneOfATicketIsKeptWithTheLaunch(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	proj := f.project("alpha")
	f.milestones[proj+"#1"] = "1.2.0"
	a, b := f.add(proj, 1), f.add(proj, 2)
	if got := f.get(a.Id).Milestone; got != "1.2.0" {
		t.Fatalf("milestone = %q, want the one GitHub gave when the launch was added", got)
	}
	f.tick()
	if got := f.get(b.Id).Milestone; got != "" {
		t.Fatalf("a ticket with no milestone has none: %q", got)
	}
	if row := f.row(a.Id); row.Milestone != "1.2.0" {
		t.Fatalf("the window reads it from the row: %+v", row)
	}
	f.milestones[proj+"#1"] = "1.3.0"
	f.milestones[proj+"#2"] = "1.4.0"
	f.clock.advance(2 * ticketRecheck)
	f.tick()
	if got := f.get(a.Id).Milestone; got != "1.3.0" {
		t.Fatalf("a ticket moved to another milestone is read again: %q", got)
	}
	if got := f.get(b.Id).Milestone; got != "1.4.0" {
		t.Fatalf("a ticket given a milestone later is read again: %q", got)
	}
}

func TestAMilestoneIsKeptAsOneShortLine(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	a := f.add(f.project("alpha"), 1)
	got, err := f.store.SetMilestone(a.Id, "  1.2.0\nnext  ")
	if err != nil || got.Milestone != "1.2.0 next" {
		t.Fatalf("milestone = %q, %v", got.Milestone, err)
	}
	if _, err := f.store.SetMilestone("unknown", "x"); err == nil {
		t.Fatal("a launch nobody knows has no milestone")
	}
}
