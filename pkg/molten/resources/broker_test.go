// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"context"
	"os/exec"
	"sync"
	"testing"
	"time"
)

// #2767 (FR-SHELL-161): the broker is pure state. The clock, the process table, the machine and the measures are the
// test's own; nothing here starts a ticker or sleeps, and every wait ends on a channel, bounded by a deadline that only a
// failing run reaches.

const testDeadline = time.Minute

// The platform of tests that need none of the slots' methods.
func (p *fakePlatform) lowerPriority() error         { return ErrNoPriority }
func (p *fakePlatform) lowerPriorityOf(int32) error  { return ErrNoPriority }
func (p *fakePlatform) startPolitely(*exec.Cmd) bool { return false }
func (p *fakePlatform) liveness() Liveness {
	return func(int32, int64) string { return ProcessUnknown }
}
func (p *fakePlatform) stopWithHolder(cmd *exec.Cmd) bool { return false }

// lab is a broker with a clock, a ceiling, a process table and measures that the test moves.
type lab struct {
	t      *testing.T
	broker *Broker

	lock       sync.Mutex
	clock      time.Time
	limits     BrokerLimits
	states     map[int32]string
	hasLive    bool
	unreadable bool
	usage      map[string]Usage
	measured   [][]HolderRef
}

func makeLab(t *testing.T, ceiling int) *lab {
	return makeLabAt(t, ceiling, time.Unix(1_800_000_000, 0))
}

// makeLabAt starts the clock at start: the broker's token, which tells its ids from another broker's, comes from it.
func makeLabAt(t *testing.T, ceiling int, start time.Time) *lab {
	l := &lab{
		t: t, clock: start, hasLive: true, states: map[int32]string{}, usage: map[string]Usage{},
		limits: BrokerLimits{Max: ceiling, Ceiling: ceiling, Threads: 3, Open: true},
	}
	l.broker = MakeBroker(BrokerConfig{
		Now: l.now,
		Limits: func(float64) BrokerLimits {
			l.lock.Lock()
			defer l.lock.Unlock()
			return l.limits
		},
		Liveness: func() Liveness {
			l.lock.Lock()
			defer l.lock.Unlock()
			if !l.hasLive {
				return func(int32, int64) string { return ProcessUnknown }
			}
			if l.unreadable {
				return func(int32, int64) string { return ProcessUnreadable }
			}
			states := map[int32]string{}
			for pid, state := range l.states {
				states[pid] = state
			}
			return func(pid int32, _ int64) string {
				if state, ok := states[pid]; ok {
					return state
				}
				return ProcessRunning
			}
		},
		Measure: func(refs []HolderRef) map[string]Usage {
			l.lock.Lock()
			defer l.lock.Unlock()
			l.measured = append(l.measured, refs)
			rtn := map[string]Usage{}
			for _, ref := range refs {
				if u, ok := l.usage[ref.Id]; ok {
					rtn[ref.Id] = u
				}
			}
			return rtn
		},
	})
	return l
}

func (l *lab) now() time.Time {
	l.lock.Lock()
	defer l.lock.Unlock()
	return l.clock
}

func (l *lab) advance(d time.Duration) {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.clock = l.clock.Add(d)
}

func (l *lab) setLimits(limits BrokerLimits) {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.limits = limits
}

func (l *lab) setProcess(pid int32, state string) {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.states[pid] = state
}

// blind: the system cannot tell whether any process runs.
func (l *lab) blind() {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.hasLive = false
}

// tableUnreadable: the system can tell, but the process table could not be read this time.
func (l *lab) tableUnreadable(unreadable bool) {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.unreadable = unreadable
}

func request(agent string, pid int32, ticket int, kind string) SlotRequest {
	return SlotRequest{Holder: Holder{Pid: pid, PidStartMs: 1000 + int64(pid), Agent: agent, Ticket: ticket, Kind: kind}}
}

// settled waits for a result on ch, bounded by a deadline that only a failing run reaches.
func settled[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(testDeadline):
		t.Fatal("nobody answered")
		var zero T
		return zero
	}
}

// watching starts a Watch for a request and returns where its answer arrives.
func (l *lab) watching(ctx context.Context, st SlotStatus) <-chan SlotStatus {
	out := make(chan SlotStatus, 1)
	go func() { out <- l.broker.Watch(ctx, st.Id, st.Stamp) }()
	return out
}

func TestFirstComeFirstServedUpToTheCeiling(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	a := l.broker.Enter(request("Hilda", 101, 2758, "vitest"))
	b := l.broker.Enter(request("Sven", 102, 2761, "gotest"))
	c := l.broker.Enter(request("Ingrid", 103, 2770, "buildfrontend"))
	d := l.broker.Enter(request("Olaf", 104, 2771, "tests"))
	if a.State != SlotGranted || b.State != SlotGranted || a.Id == b.Id {
		t.Fatalf("the first two hold a place each: %+v %+v", a, b)
	}
	if a.Threads != 3 || a.InUse != 1 || a.Ceiling != 2 {
		t.Errorf("a granted answer carries the width and the count: %+v", a)
	}
	if c.State != SlotWaiting || c.Position != 1 || d.State != SlotWaiting || d.Position != 2 {
		t.Fatalf("the others wait in the order they came: %+v %+v", c, d)
	}
	if len(d.Holders) != 2 || d.Holders[0].Agent != "Hilda" || d.Holders[1].Agent != "Sven" {
		t.Errorf("a waiting answer names who holds the places: %+v", d.Holders)
	}

	if !l.broker.Release(a.Id) {
		t.Fatal("a held place is released")
	}
	if st := l.broker.Watch(context.Background(), c.Id, c.Stamp); st.State != SlotGranted {
		t.Errorf("the next in line gets the place: %+v", st)
	}
	if st := l.broker.Watch(context.Background(), d.Id, d.Stamp); st.State != SlotWaiting || st.Position != 1 {
		t.Errorf("the one behind moves up: %+v", st)
	}
	if l.broker.Release(a.Id) {
		t.Error("a place is released once")
	}
}

func TestACeilingThatDropsNeverTakesAHeldPlaceBack(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 3)
	held := []SlotStatus{
		l.broker.Enter(request("Hilda", 101, 1, "vitest")),
		l.broker.Enter(request("Sven", 102, 2, "vitest")),
		l.broker.Enter(request("Ingrid", 103, 3, "vitest")),
	}
	l.setLimits(BrokerLimits{Max: 3, Ceiling: 1, Threads: 3, Open: true})
	l.broker.Sweep()
	for _, st := range held {
		if got := l.broker.Renew(SlotRequest{Id: st.Id}); got.State != SlotGranted {
			t.Fatalf("a held place stays held when the ceiling drops: %+v", got)
		}
	}
	waiting := l.broker.Enter(request("Olaf", 104, 4, "gotest"))
	if waiting.State != SlotWaiting || waiting.Position != 1 || waiting.InUse != 3 || waiting.Ceiling != 1 {
		t.Fatalf("nothing new starts while the places held are over the ceiling: %+v", waiting)
	}
	l.broker.Release(held[0].Id)
	l.broker.Release(held[1].Id)
	if st := l.broker.Status(waiting.Id); st.State != SlotWaiting {
		t.Errorf("one place held is still the ceiling: %+v", st)
	}
	l.broker.Release(held[2].Id)
	if st := l.broker.Status(waiting.Id); st.State != SlotGranted {
		t.Errorf("under the ceiling the next one starts: %+v", st)
	}
}

func TestACeilingBelowOneIsOne(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	l.setLimits(BrokerLimits{Max: 2, Ceiling: 0, Threads: 3, Open: true})
	if st := l.broker.Enter(request("Hilda", 101, 1, "vitest")); st.State != SlotGranted {
		t.Errorf("work never stops for good: %+v", st)
	}
}

// A closed computer (loaded, short of memory) lets nothing start beyond the first heavy run: work never stops for good.
func TestAClosedComputerQueuesEverythingButTheFirstRun(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	l.setLimits(BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: false, Reason: ReasonMachineBusy})
	first := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	if first.State != SlotGranted {
		t.Fatalf("nothing is held: the first run goes, whatever the computer says: %+v", first)
	}
	waiting := l.broker.Enter(request("Sven", 102, 2, "gotest"))
	if waiting.State != SlotWaiting || waiting.Open || waiting.Reason != ReasonMachineBusy {
		t.Fatalf("a closed computer queues the next request and says why: %+v", waiting)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	out := l.watching(ctx, waiting)
	l.setLimits(BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: true})
	// The queue is settled by whatever asks next: a sweep, here.
	l.broker.Sweep()
	if st := settled(t, out); st.State != SlotGranted {
		t.Errorf("the computer is open again: the waiter goes first: %+v", st)
	}
}

// A queue behind a closed computer never stays stuck with no place in use: the head goes each time the places are all free.
func TestTheQueueNeverStaysStuckWithNothingHeld(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	l.setLimits(BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: false, Reason: ReasonMachineBusy})
	a := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	b := l.broker.Enter(request("Sven", 102, 2, "gotest"))
	c := l.broker.Enter(request("Ingrid", 103, 3, "tests"))
	if a.State != SlotGranted || b.State != SlotWaiting || c.State != SlotWaiting || c.Position != 2 {
		t.Fatalf("one runs, two wait: %+v %+v %+v", a, b, c)
	}
	l.broker.Release(a.Id)
	if st := l.broker.Status(b.Id); st.State != SlotGranted {
		t.Errorf("the run ended and nothing is held: the next goes though the computer is still closed: %+v", st)
	}
	if st := l.broker.Status(c.Id); st.State != SlotWaiting || st.Position != 1 {
		t.Errorf("and the last one waits for it: %+v", st)
	}
	l.broker.Release(b.Id)
	if st := l.broker.Status(c.Id); st.State != SlotGranted {
		t.Errorf("then it goes: %+v", st)
	}
}

func TestADeadHolderFreesItsPlaceAtTheNextSweep(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	holder := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	waiting := l.broker.Enter(request("Sven", 102, 2, "gotest"))
	if holder.State != SlotGranted || waiting.State != SlotWaiting {
		t.Fatalf("one place: %+v %+v", holder, waiting)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	out := l.watching(ctx, waiting)

	l.broker.Sweep()
	if work := l.broker.Heavy(); len(work.Holders) != 1 || work.Holders[0].Agent != "Hilda" {
		t.Fatalf("a holder that runs keeps its place through a sweep: %+v", work)
	}
	l.setProcess(101, ProcessEnded)
	l.broker.Sweep()
	if st := settled(t, out); st.State != SlotGranted {
		t.Fatalf("the waiter gets the place of the dead holder: %+v", st)
	}
	if got := l.broker.Renew(SlotRequest{Id: holder.Id}); got.State != SlotGone {
		t.Errorf("the dead holder lost its place: %+v", got)
	}
}

func TestAHolderThatRunsKeepsItsPlaceWhateverItsLease(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	holder := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	l.advance(10 * SlotLeaseTTL)
	l.broker.Sweep()
	if got := l.broker.Renew(SlotRequest{Id: holder.Id}); got.State != SlotGranted {
		t.Errorf("a computer that slept renews late; the process is the proof: %+v", got)
	}
}

func TestALeaseThatIsNotRenewedExpiresWhereNoProcessCanBeSeen(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	l.blind()
	holder := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	l.broker.Renew(SlotRequest{Id: holder.Id})
	waiting := l.broker.Enter(request("Sven", 102, 2, "gotest"))

	l.advance(SlotLeaseTTL - time.Second)
	l.broker.Sweep()
	if got := l.broker.Renew(SlotRequest{Id: holder.Id}); got.State != SlotGranted {
		t.Fatalf("a lease renewed in time lives on: %+v", got)
	}
	l.advance(SlotLeaseTTL - time.Second)
	l.broker.Sweep()
	if got := l.broker.Renew(SlotRequest{Id: holder.Id}); got.State != SlotGranted {
		t.Fatalf("renewed again before it ran out: %+v", got)
	}
	l.advance(SlotLeaseTTL + time.Second)
	l.broker.Sweep()
	if got := l.broker.Renew(SlotRequest{Id: holder.Id}); got.State != SlotGone {
		t.Errorf("a lease nobody renewed ran out on the test's clock: %+v", got)
	}
	if st := l.broker.Status(waiting.Id); st.State != SlotGone {
		t.Errorf("the waiter never asked again, so it left the queue first: %+v", st)
	}
}

func TestAGrantThatItsWrapperNeverClaimedIsFreedWhateverItsProcess(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	holder := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	waiting := l.broker.Enter(request("Sven", 102, 2, "gotest"))
	l.broker.Release(holder.Id)
	// Sven's wrapper is stopped (Ctrl-Z): its process runs, and it never asks again.
	l.advance(SlotLeaseTTL + time.Second)
	l.broker.Sweep()
	third := l.broker.Enter(request("Ingrid", 103, 3, "tests"))
	if third.State != SlotGranted {
		t.Errorf("a place that nobody claimed does not stay with a stopped wrapper: %+v", third)
	}
	if got := l.broker.Status(waiting.Id); got.State != SlotGone {
		t.Errorf("the stopped wrapper lost it: %+v", got)
	}
}

func TestAWaiterThatStoppedAskingLeavesTheQueue(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	gone := l.broker.Enter(request("Sven", 102, 2, "gotest"))
	kept := l.broker.Enter(request("Ingrid", 103, 3, "tests"))
	if gone.Position != 1 || kept.Position != 2 {
		t.Fatalf("two wait: %+v %+v", gone, kept)
	}
	l.advance(SlotLeaseTTL - time.Second)
	if st := l.broker.Watch(context.Background(), kept.Id, "stale"); st.Position != 2 {
		t.Fatalf("Ingrid keeps asking: %+v", st)
	}
	l.advance(2 * time.Second)
	l.broker.Sweep()
	st := l.broker.Watch(context.Background(), kept.Id, "stale")
	if st.State != SlotWaiting || st.Position != 1 {
		t.Errorf("the one that stopped asking is gone and Ingrid moved up: %+v", st)
	}
	if got := l.broker.Watch(context.Background(), gone.Id, gone.Stamp); got.State != SlotGone {
		t.Errorf("it is unknown now: %+v", got)
	}
}

func TestACommandInsideAPlaceJoinsIt(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	holder := l.broker.Enter(request("Hilda", 101, 1, "tests"))
	nested := request("Hilda", 150, 1, "vitest")
	nested.Nested = holder.Id
	joined := l.broker.Enter(nested)
	if joined.State != SlotJoined || joined.Id != holder.Id || joined.Threads != 3 || joined.InUse != 1 {
		t.Fatalf("a nested run runs in the same place and waits for nothing: %+v", joined)
	}
	if work := l.broker.Heavy(); len(work.Holders) != 1 || len(work.Queued) != 0 {
		t.Errorf("it holds nothing of its own: %+v", work)
	}
	stale := nested
	stale.Nested = "s99-stale"
	if st := l.broker.Enter(stale); st.State != SlotWaiting {
		t.Errorf("a place nobody holds is no place to join: %+v", st)
	}
}

func TestACancelledWaitLeavesTheQueue(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	ctx, cancel := context.WithCancel(context.Background())
	type outcome struct {
		st  SlotStatus
		err error
	}
	out := make(chan outcome, 1)
	waits := make(chan SlotStatus, 8)
	go func() {
		st, err := l.broker.Acquire(ctx, request("Sven", 102, 2, "gotest"), func(st SlotStatus) { waits <- st })
		out <- outcome{st, err}
	}()
	if first := settled(t, waits); first.State != SlotWaiting || first.Position != 1 {
		t.Fatalf("it waits first in line: %+v", first)
	}
	behind := l.broker.Enter(request("Ingrid", 103, 3, "tests"))
	if behind.Position != 2 {
		t.Fatalf("Ingrid is second: %+v", behind)
	}
	cancel()
	res := settled(t, out)
	if res.err == nil {
		t.Fatal("a cancelled wait is an error")
	}
	st := l.broker.Watch(context.Background(), behind.Id, behind.Stamp)
	if st.State != SlotWaiting || st.Position != 1 {
		t.Errorf("the queue closed up behind the one that left: %+v", st)
	}
	if work := l.broker.Heavy(); len(work.Queued) != 1 || work.Queued[0].Agent != "Ingrid" {
		t.Errorf("only Ingrid waits: %+v", work.Queued)
	}
}

func TestAcquireReportsEachPlaceInTheQueueOnce(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	first := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	l.broker.Enter(request("Sven", 102, 2, "gotest"))
	waits := make(chan SlotStatus, 8)
	done := make(chan SlotStatus, 1)
	go func() {
		st, _ := l.broker.Acquire(context.Background(), request("Ingrid", 103, 3, "tests"), func(st SlotStatus) { waits <- st })
		done <- st
	}()
	if st := settled(t, waits); st.Position != 2 {
		t.Fatalf("second in line: %+v", st)
	}
	l.broker.Release(first.Id)
	if st := settled(t, waits); st.Position != 1 {
		t.Fatalf("then next: %+v", st)
	}
	l.broker.Release(l.broker.Heavy().Holders[0].Id)
	if st := settled(t, done); st.State != SlotGranted {
		t.Fatalf("then it holds the place: %+v", st)
	}
	if len(waits) != 0 {
		t.Errorf("a place that did not change is not reported again: %d more", len(waits))
	}
}

func TestNoWaitSaysBusyAtOnce(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	free := request("Hilda", 101, 1, "vitest")
	free.NoWait = true
	if st := l.broker.Enter(free); st.State != SlotGranted {
		t.Fatalf("a free place is granted: %+v", st)
	}
	again := request("Sven", 102, 2, "gotest")
	again.NoWait = true
	st := l.broker.Enter(again)
	if st.State != SlotBusy || st.Id != "" || st.InUse != 1 || len(st.Holders) != 1 {
		t.Errorf("busy, with who holds the place, and nothing queued: %+v", st)
	}
	if work := l.broker.Heavy(); len(work.Queued) != 0 {
		t.Errorf("a request that does not wait never queues: %+v", work.Queued)
	}
}

func TestNoWaitDoesNotJumpTheQueue(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	l.setLimits(BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: false, Reason: ReasonMachineBusy})
	holder := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	first := l.broker.Enter(request("Sven", 102, 2, "gotest"))
	if holder.State != SlotGranted || first.State != SlotWaiting {
		t.Fatalf("the computer is closed: one runs, one waits: %+v %+v", holder, first)
	}
	l.setLimits(BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: true})
	again := request("Ingrid", 103, 3, "tests")
	again.NoWait = true
	if st := l.broker.Enter(again); st.State != SlotBusy {
		t.Errorf("a place is free, and it is Sven's: %+v", st)
	}
	if st := l.broker.Status(first.Id); st.State != SlotGranted {
		t.Errorf("the one that was first holds it: %+v", st)
	}
}

func TestAHolderAsksAgainForItsPlaceAfterTheBrokerStartedAgain(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	before := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	claim := request("Hilda", 101, 1, "vitest")
	claim.Id, claim.Held = before.Id, true

	// Another broker's ids carry another token: they never name the place of the one before.
	restarted := makeLabAt(t, 1, time.Unix(1_800_100_000, 0))
	other := restarted.broker.Enter(request("Sven", 102, 2, "gotest"))
	if other.State != SlotGranted {
		t.Fatalf("the restarted broker's own holder: %+v", other)
	}
	st := restarted.broker.Renew(claim)
	if st.State != SlotGranted || st.Id != before.Id || st.InUse != 2 || st.Ceiling != 1 {
		t.Fatalf("a place that runs is held again under its own id, over the ceiling: %+v", st)
	}
	if again := restarted.broker.Renew(SlotRequest{Id: st.Id}); again.State != SlotGranted {
		t.Errorf("then it renews as any holder: %+v", again)
	}
	if lost := restarted.broker.Renew(SlotRequest{Id: "s77-none"}); lost.State != SlotGone {
		t.Errorf("without the claim an unknown place is gone: %+v", lost)
	}
}

func TestAClaimNeverTakesAnotherHoldersId(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	mine := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	theirs := request("Sven", 102, 2, "gotest")
	theirs.Id, theirs.Held = mine.Id, true
	st := l.broker.Renew(theirs)
	if st.State != SlotGranted || st.Id == mine.Id || st.InUse != 2 {
		t.Errorf("a claim for an id another process holds gets a place of its own: %+v", st)
	}
	if got := l.broker.Renew(SlotRequest{Id: mine.Id, Holder: Holder{Pid: 101}}); got.State != SlotGranted || got.Id != mine.Id {
		t.Errorf("and the other holder keeps its place: %+v", got)
	}
}

func TestADetachedPlaceNeedsAProcessTheSystemCanSee(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	script := request("Hilda", 101, 1, "tests")
	script.Detached = true
	if st := l.broker.Enter(script); st.State != SlotGranted {
		t.Fatalf("held for the script's shell: %+v", st)
	}
	l.advance(10 * SlotLeaseTTL)
	l.broker.Sweep()
	if work := l.broker.Heavy(); len(work.Holders) != 1 {
		t.Fatalf("it lasts as long as the script runs, with no renewal: %+v", work)
	}
	l.setProcess(101, ProcessEnded)
	l.broker.Sweep()
	if work := l.broker.Heavy(); len(work.Holders) != 0 {
		t.Errorf("and ends with it: %+v", work)
	}

	l.blind()
	if st := l.broker.Enter(script); st.State != SlotRefused || st.Id != "" {
		t.Errorf("a system that cannot see the script's end cannot hold a place for it: %+v", st)
	}
	if work := l.broker.Heavy(); len(work.Holders) != 0 {
		t.Errorf("nothing was held: %+v", work)
	}
}

func TestHeavyListsTheHoldersTheQueueAndWhatTheyTake(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	a := l.broker.Enter(request("Hilda", 101, 2758, "vitest"))
	l.advance(2 * time.Second)
	b := l.broker.Enter(request("Sven", 102, 2761, "gotest"))
	l.advance(2 * time.Second)
	l.broker.Enter(request("Ingrid", 103, 2770, "tests"))
	l.usage[a.Id] = Usage{Cores: 2.5, Mem: 3 * GiB}
	l.usage[b.Id] = Usage{Cores: 1.25, Mem: GiB}

	work := l.broker.Heavy()
	if len(work.Holders) != 2 || work.Holders[0].Agent != "Hilda" || work.Holders[0].Ticket != 2758 || work.Holders[0].Kind != "vitest" || work.Holders[0].Id != a.Id {
		t.Fatalf("the holders, oldest first: %+v", work.Holders)
	}
	if work.Holders[0].Cores != 2.5 || work.Holders[0].Mem != 3*GiB || work.Holders[1].Cores != 1.25 {
		t.Errorf("with what their trees take: %+v", work.Holders)
	}
	if work.Cores != 3.75 {
		t.Errorf("the cores they use add up, which the ceiling leaves out of the outside work: %v", work.Cores)
	}
	if len(work.Queued) != 1 || work.Queued[0].Agent != "Ingrid" || work.Queued[0].Position != 1 || work.Queued[0].Since != l.now().Add(0).UnixMilli() {
		t.Errorf("who waits, and since when: %+v", work.Queued)
	}
	if work.Holders[0].Since != l.now().Add(-4*time.Second).UnixMilli() {
		t.Errorf("a place is held since it was granted: %+v", work.Holders[0])
	}
	if len(l.measured) == 0 || len(l.measured[len(l.measured)-1]) != 2 {
		t.Errorf("the measure is asked for the held places: %+v", l.measured)
	}
}

func TestTheCoresOfThePlacesReachTheLimits(t *testing.T) {
	t.Parallel()
	var seen []float64
	var lock sync.Mutex
	b := MakeBroker(BrokerConfig{
		Now: func() time.Time { return time.Unix(1_800_000_000, 0) },
		Limits: func(cores float64) BrokerLimits {
			lock.Lock()
			defer lock.Unlock()
			seen = append(seen, cores)
			return BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: true}
		},
		Measure: func(refs []HolderRef) map[string]Usage {
			rtn := map[string]Usage{}
			for _, ref := range refs {
				rtn[ref.Id] = Usage{Cores: 2}
			}
			return rtn
		},
	})
	b.Enter(request("Hilda", 101, 1, "vitest"))
	b.Heavy()
	b.Enter(request("Sven", 102, 2, "gotest"))
	lock.Lock()
	defer lock.Unlock()
	if len(seen) != 2 || seen[0] != 0 || seen[1] != 2 {
		t.Errorf("the budget works the outside work out from what the places use: %v", seen)
	}
}

func TestAWatchAnswersWhenItsPlaceChangedAndNotBefore(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	holder := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	second := l.broker.Enter(request("Sven", 102, 2, "gotest"))
	third := l.broker.Enter(request("Ingrid", 103, 3, "tests"))
	ctx, cancel := context.WithCancel(context.Background())
	out := l.watching(ctx, third)

	l.broker.Release(holder.Id)
	st := settled(t, out)
	if st.State != SlotWaiting || st.Position != 1 || st.Stamp == third.Stamp {
		t.Fatalf("the place moved up: %+v", st)
	}
	again := l.watching(ctx, st)
	l.broker.Release(second.Id)
	if got := settled(t, again); got.State != SlotGranted {
		t.Errorf("then it holds the place: %+v", got)
	}
	cancel()

	idle := makeLab(t, 1)
	idle.broker.Enter(request("Hilda", 101, 1, "vitest"))
	waiting := idle.broker.Enter(request("Sven", 102, 2, "gotest"))
	cctx, ccancel := context.WithCancel(context.Background())
	quiet := idle.watching(cctx, waiting)
	idle.broker.Enter(request("Ingrid", 103, 3, "tests"))
	ccancel()
	if got := settled(t, quiet); got.State != SlotWaiting || got.Position != 1 || got.Stamp != waiting.Stamp {
		t.Errorf("somebody queued behind changes nothing for the first in line; only the end of the wait answers it: %+v", got)
	}
}

func TestEveryAnswerListsItsHoldersAsAList(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	st := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	l.broker.Release(st.Id)
	if gone := l.broker.Renew(SlotRequest{Id: st.Id}); gone.Holders == nil {
		t.Error("an answer's list is never null")
	}
	work := l.broker.Heavy()
	if len(work.Holders) != 0 || len(work.Queued) != 0 {
		t.Errorf("nothing is held: %+v", work)
	}
}
