// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

const testDeadline = time.Minute

// tickClock moves one millisecond at every look, so that two requests never ask at the same instant and the broker's
// order of arrival is the test's own.
type tickClock struct {
	lock sync.Mutex
	at   time.Time
}

func (c *tickClock) now() time.Time {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.at = c.at.Add(time.Millisecond)
	return c.at
}

// fakeTimer is a call of After that the test fires when it chooses: nothing here waits for time to pass.
type fakeTimer struct {
	d time.Duration
	f func()
}

// bench is a real broker and a real store with a scheduler on them; the clock, the timers and the views are the test's.
type bench struct {
	t      *testing.T
	broker *resources.Broker
	store  *Store
	sched  *Scheduler
	view   resources.View

	lock      sync.Mutex
	timers    []fakeTimer
	timerSet  chan struct{}
	published []Snapshot
	known     map[string]bool
	milestone func(ctx context.Context, dir string, ticket int) (string, error)
	// proposers are the first names of the agents by the block of their terminal; notices what the notification center was
	// told of the proposals; repo reads the repository of a project.
	proposers map[string]string
	notices   []ProposalNotice
	repo      func(ctx context.Context, dir string) (string, error)
}

func makeBench(t *testing.T, ceiling int) *bench {
	t.Helper()
	b := &bench{t: t, timerSet: make(chan struct{}, 64), known: map[string]bool{projA: true, projB: true, projC: true}}
	clock := &tickClock{at: time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)}
	b.broker = resources.MakeBroker(resources.BrokerConfig{
		Now: clock.now,
		Limits: func(float64) resources.BrokerLimits {
			return resources.BrokerLimits{Max: ceiling, Ceiling: ceiling, Threads: 3, Open: true}
		},
	})
	b.store = MakeStore(priorityFile(t))
	b.store.UseClock(func() time.Time { return storeClock })
	b.view = resources.View{
		Slots:  resources.Slots{Max: ceiling, Ceiling: ceiling, Open: true, Holders: []resources.HeavyRun{}, Queued: []resources.HeavyRun{}},
		Agents: resources.Agents{Max: 6, Available: 1},
	}
	b.sched = MakeScheduler(Env{
		Store:     b.store,
		Broker:    b.broker,
		Resources: func() resources.View { return b.view },
		Known:     func(dir string) bool { return b.known[dir] },
		Milestone: func(ctx context.Context, dir string, ticket int) (string, error) {
			if b.milestone == nil {
				return "", nil
			}
			return b.milestone(ctx, dir, ticket)
		},
		Publish: func(s Snapshot) {
			b.lock.Lock()
			defer b.lock.Unlock()
			b.published = append(b.published, s)
		},
		Proposer: func(blockId string) string {
			b.lock.Lock()
			defer b.lock.Unlock()
			return b.proposers[blockId]
		},
		NoteProposal: func(ctx context.Context, n ProposalNotice) {
			b.lock.Lock()
			defer b.lock.Unlock()
			b.notices = append(b.notices, n)
		},
		Repo: func(ctx context.Context, dir string) (string, error) {
			b.lock.Lock()
			hook := b.repo
			b.lock.Unlock()
			if hook == nil {
				return "", errors.New("no origin")
			}
			return hook(ctx, dir)
		},
		Now: func() time.Time { return storeClock },
		After: func(d time.Duration, f func()) func() bool {
			b.lock.Lock()
			b.timers = append(b.timers, fakeTimer{d: d, f: f})
			b.lock.Unlock()
			select {
			case b.timerSet <- struct{}{}:
			default:
			}
			return func() bool { return true }
		},
	})
	return b
}

// fire runs the timers of the debounce that were set and forgets them. The timer that drops a proposal nobody answered waits
// for expire, or the first event of a shown proposal would drop it.
func (b *bench) fire() int {
	return b.fireWhere(func(d time.Duration) bool { return d < shownKeep })
}

// expire runs the timers that drop a proposal nobody answered in time.
func (b *bench) expire() int {
	return b.fireWhere(func(d time.Duration) bool { return d >= shownKeep })
}

func (b *bench) fireWhere(pick func(d time.Duration) bool) int {
	b.lock.Lock()
	var due, rest []fakeTimer
	for _, timer := range b.timers {
		if pick(timer.d) {
			due = append(due, timer)
			continue
		}
		rest = append(rest, timer)
	}
	b.timers = rest
	b.lock.Unlock()
	for _, timer := range due {
		timer.f()
	}
	return len(due)
}

// pending are the timers of the debounce that wait to be fired.
func (b *bench) pending() []fakeTimer {
	b.lock.Lock()
	defer b.lock.Unlock()
	rtn := []fakeTimer{}
	for _, timer := range b.timers {
		if timer.d < shownKeep {
			rtn = append(rtn, timer)
		}
	}
	return rtn
}

func (b *bench) noticeKinds() []string {
	b.lock.Lock()
	defer b.lock.Unlock()
	kinds := []string{}
	for _, n := range b.notices {
		kinds = append(kinds, n.Kind)
	}
	return kinds
}

func (b *bench) publishedCount() int {
	b.lock.Lock()
	defer b.lock.Unlock()
	return len(b.published)
}

func (b *bench) setPriorities(p Priorities) Priorities {
	b.t.Helper()
	answer := b.sched.SetPriorities(SetRequest{Priorities: p, Base: b.store.Get().UpdatedAt})
	if answer.Status != StatusSaved {
		b.t.Fatalf("the priorities were not saved: %+v", answer)
	}
	return answer.Priorities
}

func (b *bench) holder(pid int32, dir string, ticket int, mods ...func(*resources.SlotRequest)) resources.SlotRequest {
	req := resources.SlotRequest{Holder: resources.Holder{Pid: pid, PidStartMs: 1000 + int64(pid), Kind: "moltenci", Dir: dir, Ticket: ticket}}
	for _, mod := range mods {
		mod(&req)
	}
	return req
}

func finishingRun() func(*resources.SlotRequest) {
	return func(r *resources.SlotRequest) { r.Holder.Finishing = true }
}

func developerRun() func(*resources.SlotRequest) {
	return func(r *resources.SlotRequest) { r.Developer = true }
}

// enter asks the broker for a place and returns its id; granted says whether it holds it at once.
func (b *bench) enter(req resources.SlotRequest) (string, bool) {
	b.t.Helper()
	st := b.broker.Enter(req)
	if st.State != resources.SlotGranted && st.State != resources.SlotWaiting {
		b.t.Fatalf("the broker answered %+v", st)
	}
	return st.Id, st.State == resources.SlotGranted
}

func (b *bench) state(id string) string {
	return b.broker.Status(id).State
}

func (b *bench) waitingIds() []string {
	var rtn []string
	for _, v := range b.broker.Waiting() {
		rtn = append(rtn, v.Id)
	}
	return rtn
}

func equalIds(t *testing.T, got []string, want ...string) {
	t.Helper()
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("ids = %v, want %v", got, want)
	}
}

func launch(id string, dir string, ticket int, seq int64, mods ...func(*agentqueue.Launch)) agentqueue.Launch {
	l := agentqueue.Launch{Id: id, Dir: dir, Ticket: ticket, Seq: seq, State: agentqueue.StateWaiting}
	for _, mod := range mods {
		mod(&l)
	}
	return l
}

func launchIds(list []agentqueue.Launch) []string {
	var rtn []string
	for _, l := range list {
		rtn = append(rtn, l.Id)
	}
	return rtn
}

func TestWithNoPriorityTheBrokerKeepsFirstComeFirstServedAndTheDeveloperFirst(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	hold, granted := b.enter(b.holder(1, projA, 1))
	if !granted {
		t.Fatal("the first request holds the only place")
	}
	first, _ := b.enter(b.holder(2, projB, 2))
	second, _ := b.enter(b.holder(3, projA, 3))
	own, _ := b.enter(b.holder(4, projC, 0, developerRun()))
	equalIds(t, b.waitingIds(), own, first, second)

	b.broker.Release(hold)
	if b.state(own) != resources.SlotGranted || b.state(first) != resources.SlotWaiting || b.state(second) != resources.SlotWaiting {
		t.Fatalf("the developer's own run took the place: %s %s %s", b.state(own), b.state(first), b.state(second))
	}
	b.broker.Release(own)
	if b.state(first) != resources.SlotGranted {
		t.Fatalf("the first to ask is next: %s", b.state(first))
	}
}

func TestThePrioritiesPutTheBrokersQueueInTheirOrder(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	hold, _ := b.enter(b.holder(1, projC, 1))
	inA, _ := b.enter(b.holder(2, projA, 2))
	inB, _ := b.enter(b.holder(3, projB, 3))
	rest, _ := b.enter(b.holder(4, projC, 4))
	b.setPriorities(listOf(project(projB, 0), project(projA, 0)))

	b.broker.Release(hold)
	if b.state(inB) != resources.SlotGranted {
		t.Fatalf("project bravo is the first priority: %s %s %s", b.state(inB), b.state(inA), b.state(rest))
	}
	equalIds(t, b.waitingIds(), inA, rest)
	b.broker.Release(inB)
	if b.state(inA) != resources.SlotGranted {
		t.Fatalf("project alpha is next: %s", b.state(inA))
	}
	b.broker.Release(inA)
	if b.state(rest) != resources.SlotGranted {
		t.Fatalf("the rest comes last: %s", b.state(rest))
	}
}

func TestAFinishingRunGoesBeforeAnotherOfItsPriorityAndTheDeveloperBeforeBoth(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	hold, _ := b.enter(b.holder(1, projA, 1))
	plain, _ := b.enter(b.holder(2, projA, 2))
	finishes, _ := b.enter(b.holder(3, projA, 3, finishingRun()))
	own, _ := b.enter(b.holder(4, projA, 4, developerRun()))
	b.setPriorities(listOf(project(projA, 0)))
	b.broker.Release(hold)
	if b.state(own) != resources.SlotGranted {
		t.Fatalf("the developer's own run is first: %s", b.state(own))
	}
	b.broker.Release(own)
	if b.state(finishes) != resources.SlotGranted || b.state(plain) != resources.SlotWaiting {
		t.Fatalf("the run that finishes work is next: %s %s", b.state(finishes), b.state(plain))
	}
}

func TestWhatRunsIsNeverTakenBackWhateverThePrioritiesSay(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	hold, _ := b.enter(b.holder(1, projC, 1))
	waiting, _ := b.enter(b.holder(2, projA, 2))
	b.setPriorities(listOf(project(projA, 0)))
	b.setPriorities(listOf(project(projB, 0)))
	b.setPriorities(Priorities{Version: FileVersion})
	if b.state(hold) != resources.SlotGranted || b.state(waiting) != resources.SlotWaiting {
		t.Fatalf("a change of the priorities moved a place: %s %s", b.state(hold), b.state(waiting))
	}
}

func TestADragPlacesAWaitingRunInsideItsPriority(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	hold, _ := b.enter(b.holder(1, projA, 1))
	one, _ := b.enter(b.holder(2, projA, 2))
	two, _ := b.enter(b.holder(3, projA, 3))
	three, _ := b.enter(b.holder(4, projA, 4))
	pinned := b.sched.PinSlots([]string{three, two, "unknown"})
	equalIds(t, pinned, three, two)
	b.broker.Release(hold)
	if b.state(three) != resources.SlotGranted {
		t.Fatalf("the run placed first goes first, with no priority set: %s %s %s", b.state(three), b.state(two), b.state(one))
	}
	b.broker.Release(three)
	if b.state(two) != resources.SlotGranted {
		t.Fatalf("the run placed second goes next: %s", b.state(two))
	}
}

func TestAPinIsForgottenOnceTheRunHasItsPlace(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	hold, _ := b.enter(b.holder(1, projA, 1))
	one, _ := b.enter(b.holder(2, projA, 2))
	b.sched.PinSlots([]string{one})
	if b.sched.pinOf(one) != 1 {
		t.Fatal("the pin was not kept")
	}
	b.broker.Release(hold)
	if b.sched.pinOf(one) != 0 {
		t.Fatalf("the pin outlived the wait: %d", b.sched.pinOf(one))
	}
}

func TestEveryChangeWithinTheDebounceIsOneEvent(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	hold, _ := b.enter(b.holder(1, projA, 1))
	b.enter(b.holder(2, projB, 2))
	b.enter(b.holder(3, projA, 3))
	b.broker.Release(hold)
	b.setPriorities(listOf(project(projA, 0)))

	timers := b.pending()
	if len(timers) != 1 || timers[0].d != 250*time.Millisecond {
		t.Fatalf("timers = %+v, want one of 250 ms for all those changes", timers)
	}
	if b.publishedCount() != 0 {
		t.Fatal("nothing is published before the debounce ends")
	}
	if fired := b.fire(); fired != 1 {
		t.Fatalf("fired %d timers", fired)
	}
	if b.publishedCount() != 1 {
		t.Fatalf("published %d events, want 1", b.publishedCount())
	}
	b.enter(b.holder(9, projB, 9))
	if len(b.pending()) != 1 {
		t.Fatal("a change after the event starts the next debounce")
	}
}

// #3178: a small test run is listed as one, after the runs that hold a place, and takes none.
func TestTheSnapshotListsASmallRunForWhatItIs(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	b.view.Slots.InUse = 1
	b.view.Slots.Holders = []resources.HeavyRun{{Id: "s1", Kind: "moltenci", Ticket: 1, Dir: projC}}
	b.view.Slots.Small.Running = []resources.HeavyRun{{Id: "s2", Kind: "vitest", Ticket: 2, Dir: projA, Small: true}}
	snap := b.sched.Snapshot()
	if len(snap.Running) != 2 || snap.Running[0].Small || !snap.Running[1].Small || snap.Running[1].Id != "s2" || snap.Room.Slots.InUse != 1 {
		t.Fatalf("running = %+v, room = %+v", snap.Running, snap.Room)
	}
}

func TestTheSnapshotListsWhatWaitsInTheOrderItStartsWithItsClass(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	hold, _ := b.enter(b.holder(1, projC, 1))
	b.view.Slots.InUse = 1
	b.view.Slots.Holders = []resources.HeavyRun{{Id: hold, Kind: "moltenci", Ticket: 1, Dir: projC, Since: storeClock.UnixMilli()}}
	rest, _ := b.enter(b.holder(2, projC, 2))
	inA, _ := b.enter(b.holder(3, projA, 3, finishingRun()))
	own, _ := b.enter(b.holder(4, projB, 0, developerRun()))
	b.setPriorities(listOf(project(projA, 0)))

	snap := b.sched.Snapshot()
	if len(snap.Running) != 1 || snap.Running[0].Id != hold || snap.Running[0].Ticket != 1 {
		t.Fatalf("running = %+v", snap.Running)
	}
	var got []string
	for _, row := range snap.Waiting {
		got = append(got, row.Id)
	}
	equalIds(t, got, own, inA, rest)
	if snap.Waiting[0].Developer != true || snap.Waiting[0].Position != 1 || snap.Waiting[0].ResourcePosition != 1 {
		t.Errorf("the developer's run: %+v", snap.Waiting[0])
	}
	if snap.Waiting[1].By != KindProject || snap.Waiting[1].Class != 0 || !snap.Waiting[1].Finishing || snap.Waiting[1].ClassLabel != "project alpha" {
		t.Errorf("the finishing run of project alpha: %+v", snap.Waiting[1])
	}
	if snap.Waiting[2].By != ByRest || snap.Waiting[2].Class != 1 {
		t.Errorf("the rest: %+v", snap.Waiting[2])
	}
	if snap.Priorities.UpdatedAt == 0 || snap.Room.Slots.Max != 1 || snap.Room.Agents.Available != 1 {
		t.Errorf("room and priorities: %+v %+v", snap.Room, snap.Priorities)
	}
	if snap.Ask != AskProject+projB {
		t.Errorf("ask = %q: project bravo has work and no priority names it", snap.Ask)
	}
}

func TestAMilestoneIsReadOutsideTheBrokersLockAndTheOrderChangesWhenItArrives(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	release := make(chan struct{})
	asked := make(chan int, 8)
	b.milestone = func(ctx context.Context, dir string, ticket int) (string, error) {
		asked <- ticket
		if ticket != 7 {
			return "", nil
		}
		<-release
		return "1.2.0", nil
	}
	b.setPriorities(listOf(milestone(projA, "1.2.0", 0), project(projB, 0)))
	hold, _ := b.enter(b.holder(1, projC, 1))
	inMilestone, _ := b.enter(b.holder(2, projA, 7))
	inB, _ := b.enter(b.holder(3, projB, 8))

	for seen := false; !seen; {
		select {
		case ticket := <-asked:
			seen = ticket == 7
		case <-time.After(testDeadline):
			t.Fatal("the milestone of a waiting run was never asked for")
		}
	}
	if got := b.sched.Snapshot().Waiting[0].Id; got != inB {
		t.Fatalf("until the milestone is known the ticket is in the rest, and project bravo is first, not %s", got)
	}
	// The windows were told of everything so far, so the answer is the next change that sets a timer.
	b.fire()
	for drained := false; !drained; {
		select {
		case <-b.timerSet:
		default:
			drained = true
		}
	}
	close(release)
	select {
	case <-b.timerSet:
	case <-time.After(testDeadline):
		t.Fatal("the answer never told the windows")
	}
	if got := b.sched.Snapshot().Waiting[0]; got.Id != inMilestone || got.By != KindMilestone || got.Milestone != "1.2.0" {
		t.Fatalf("the ticket of the milestone goes first once it is known: %+v", got)
	}
	b.broker.Release(hold)
	if b.state(inMilestone) != resources.SlotGranted {
		t.Fatalf("the broker grants in the new order: %s %s", b.state(inMilestone), b.state(inB))
	}
}

func TestOrderOfTheAgentQueueIsItsOwnWithNoPriority(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	waiting := []agentqueue.Launch{
		launch("l1", projA, 1, 3), launch("l2", projB, 2, 1), launch("l3", projA, 3, 2, func(l *agentqueue.Launch) { l.Priority = agentqueue.PriorityHigh }),
	}
	lastStart := map[string]int64{projB: 5}
	got := launchIds(b.sched.Order(waiting, lastStart, nil))
	want := launchIds(agentqueue.Order(waiting, lastStart))
	equalIds(t, got, want...)
}

func TestOrderOfTheAgentQueueFollowsThePrioritiesAndKeepsAHeldLaunchInPlace(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	b.setPriorities(listOf(project(projB, 0), project(projA, 0)))
	waiting := []agentqueue.Launch{launch("a1", projA, 1, 1), launch("b1", projB, 2, 2), launch("b2", projB, 3, 3)}
	held := func(l agentqueue.Launch) bool { return l.Id == "b1" }
	equalIds(t, launchIds(b.sched.Order(waiting, nil, held)), "b1", "b2", "a1")
}

func TestAPlacedLaunchGoesFirstEvenWithNoPriority(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	waiting := []agentqueue.Launch{launch("l1", projA, 1, 1), launch("l2", projA, 2, 2, func(l *agentqueue.Launch) { l.Pin = 1 })}
	equalIds(t, launchIds(b.sched.Order(waiting, nil, nil)), "l2", "l1")
}

func TestTheGateHoldsALaunchWhileAFinishingRunWaitsForAPlace(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	b.setPriorities(listOf(project(projA, 0), project(projB, 0)))
	l := launch("l", projB, 5, 1)
	if b.sched.Waits(l) {
		t.Fatal("nothing waits for a place")
	}
	hold, _ := b.enter(b.holder(1, projC, 1))
	ci, _ := b.enter(b.holder(2, projA, 2, finishingRun()))
	if !b.sched.Waits(l) {
		t.Fatal("a finishing run of a better priority waits for a place: no agent of a lower priority starts")
	}
	if !b.sched.Waits(launch("other", projC, 6, 2)) {
		t.Fatal("the rest is behind every priority")
	}
	b.broker.Release(hold)
	if b.state(ci) != resources.SlotGranted || b.sched.Waits(l) {
		t.Fatalf("the run holds its place now, so the gate opens: %s", b.state(ci))
	}
}

func TestTheGateIsOffWithNoPriority(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	b.enter(b.holder(1, projC, 1))
	b.enter(b.holder(2, projA, 2, finishingRun()))
	if b.sched.Waits(launch("l", projA, 5, 1)) {
		t.Fatal("with no priority the order is the one before them: nothing keeps an agent back")
	}
}

func TestAStartedLaunchCountsForTheSharesOfTheAgentRoom(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	b.setPriorities(listOf(project(projA, 50), project(projB, 0)))
	waiting := []agentqueue.Launch{launch("a1", projA, 1, 1), launch("b1", projB, 2, 2)}
	equalIds(t, launchIds(b.sched.Order(waiting, nil, nil)), "b1", "a1")
	b.sched.Started(launch("done-b", projB, 8, 0))
	equalIds(t, launchIds(b.sched.Order(waiting, nil, nil)), "a1", "b1")
	b.sched.Started(launch("done-a", projA, 9, 0))
	b.sched.Started(launch("done-a2", projA, 10, 0))
	equalIds(t, launchIds(b.sched.Order(waiting, nil, nil)), "b1", "a1")
}

func TestObservedAgentRunsGiveTheMedianOfARoom(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	start := storeClock.Add(-2 * time.Hour)
	b.sched.observeAgents([]AgentRun{{BlockId: "x", Started: start.UnixMilli(), Running: true}, {BlockId: "y", Started: start.UnixMilli(), Running: true}}, storeClock.Add(-time.Hour))
	if b.sched.agentRunMs() != 0 {
		t.Fatal("agents that still run say nothing of how long they run")
	}
	b.sched.observeAgents([]AgentRun{{BlockId: "y", Started: start.UnixMilli(), Running: true}}, storeClock)
	if got := b.sched.agentRunMs(); got != 2*60*minute {
		t.Fatalf("the agent that ended ran %d ms, want two hours", got)
	}
	b.sched.observeAgents(nil, storeClock.Add(10*time.Second))
	if len(b.sched.ran) != 2 {
		t.Fatalf("ran = %v", b.sched.ran)
	}
	b.sched.observeAgents([]AgentRun{{BlockId: "z", Started: storeClock.UnixMilli(), Running: true}}, storeClock)
	b.sched.observeAgents(nil, storeClock.Add(10*time.Second))
	if len(b.sched.ran) != 2 {
		t.Fatalf("an agent that ran 10 seconds says nothing of how long agents run: %v", b.sched.ran)
	}
}
