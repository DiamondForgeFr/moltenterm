// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #3063 (FR-MC-058): a heavy-work slot held without activity is shown, and freed when another run waits. The clock, the
// processor time of the trees, the setting and the process table are the test's own: nothing here sleeps, and the beat of the
// idle look is the test calling LookIdle.

// idleLab is a lab whose broker reads the processor time of the trees the test gives, and says what its looks did.
type idleLab struct {
	*lab

	mu      sync.Mutex
	cpu     map[string]CpuReading
	freeOff bool
	events  []IdleEvent
	done    []HeavyDone
}

func makeIdleLab(t *testing.T, ceiling int) *idleLab {
	t.Helper()
	l := &idleLab{lab: makeLab(t, ceiling), cpu: map[string]CpuReading{}}
	l.broker.cfg.Cpu = func(refs []HolderRef) map[string]CpuReading {
		l.mu.Lock()
		defer l.mu.Unlock()
		rtn := map[string]CpuReading{}
		for _, ref := range refs {
			if reading, ok := l.cpu[ref.Id]; ok {
				rtn[ref.Id] = reading
			}
		}
		return rtn
	}
	l.broker.cfg.FreeIdle = func() bool {
		l.mu.Lock()
		defer l.mu.Unlock()
		return !l.freeOff
	}
	l.broker.cfg.OnIdle = func(ev IdleEvent) {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.events = append(l.events, ev)
	}
	l.broker.cfg.Done = func(done HeavyDone) {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.done = append(l.done, done)
	}
	return l
}

// procOf is the process a request made by request(…, pid, …) has: the one the readings name.
func procOf(pid int32) ProcCpu {
	return ProcCpu{Pid: pid, StartMs: 1000 + int64(pid)}
}

func (l *idleLab) setReading(id string, reading CpuReading) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if reading == nil {
		delete(l.cpu, id)
		return
	}
	l.cpu[id] = reading
}

// renewAll is every wrapper renewing its lease, as each does every SlotRenewEvery: a request that stopped asking leaves the
// queue, and a grant that nobody claims is freed, which the hours of looks of these tests must not do.
func (l *idleLab) renewAll() {
	b := l.broker
	b.lock.Lock()
	defer b.lock.Unlock()
	now := l.now()
	for _, e := range slices.Concat(b.held, b.queue) {
		b.renewLocked(e.id, now)
	}
}

// look moves the clock on by one beat, gives the tree of place id (one process) the processor time total, and takes the look.
func (l *idleLab) look(id string, pid int32, total time.Duration) {
	l.advance(IdleLookEvery)
	l.renewAll()
	l.setReading(id, CpuReading{procOf(pid): total})
	l.broker.LookIdle()
}

// quiet takes looks for d, the tree using nothing more than it had.
func (l *idleLab) quiet(id string, pid int32, total time.Duration, d time.Duration) {
	for elapsed := time.Duration(0); elapsed < d; elapsed += IdleLookEvery {
		l.look(id, pid, total)
	}
}

// blindLook is a look that reads nothing of the tree.
func (l *idleLab) blindLook(id string) {
	l.advance(IdleLookEvery)
	l.renewAll()
	l.setReading(id, nil)
	l.broker.LookIdle()
}

func (l *idleLab) idleSince(id string) int64 {
	for _, run := range l.broker.Heavy().Holders {
		if run.Id == id {
			return run.IdleSince
		}
	}
	l.t.Fatalf("place %s is not held", id)
	return 0
}

func (l *idleLab) told() []IdleEvent {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]IdleEvent(nil), l.events...)
}

func kindsOf(events []IdleEvent) []string {
	kinds := make([]string, 0, len(events))
	for _, ev := range events {
		kinds = append(kinds, ev.Kind)
	}
	return kinds
}

func sameKinds(got []IdleEvent, want ...string) bool {
	kinds := kindsOf(got)
	if len(kinds) != len(want) {
		return false
	}
	for i := range kinds {
		if kinds[i] != want[i] {
			return false
		}
	}
	return true
}

// AC-1: idle once held for 15 min with a tree that used almost no processor time over the last 10 min.
func TestAPlaceIsIdleOnceHeldLongEnoughAndQuietLongEnough(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	total := time.Duration(0)
	for elapsed := time.Duration(0); elapsed < 10*time.Minute; elapsed += IdleLookEvery {
		total += 10 * time.Second
		l.look(st.Id, 11, total)
	}
	workedUntil := l.now()
	l.quiet(st.Id, 11, total, IdleWindow-IdleLookEvery)
	if got := l.idleSince(st.Id); got != 0 {
		t.Errorf("quiet for just under 10 min is not idle: %d", got)
	}
	l.quiet(st.Id, 11, total, IdleLookEvery)
	if got := l.idleSince(st.Id); got != workedUntil.UnixMilli() {
		t.Errorf("idle since the last look that saw work: %d, want %d", got, workedUntil.UnixMilli())
	}
}

func TestAPlaceIsNotIdleBeforeItHeldFifteenMinutes(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	granted := l.now()
	l.quiet(st.Id, 11, time.Second, IdleMinHeld-IdleLookEvery)
	if got := l.idleSince(st.Id); got != 0 {
		t.Errorf("held for under 15 min is never idle, however quiet: %d", got)
	}
	l.quiet(st.Id, 11, time.Second, IdleLookEvery)
	if got, want := l.idleSince(st.Id), granted.Add(IdleLookEvery).UnixMilli(); got != want {
		t.Errorf("idle once 15 min are held, since the first look that read it: %d, want %d", got, want)
	}
}

func TestTheFirstActivityClearsTheMark(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.quiet(st.Id, 11, time.Second, IdleMinHeld)
	if l.idleSince(st.Id) == 0 {
		t.Fatal("idle")
	}
	l.look(st.Id, 11, 6*time.Second)
	if got := l.idleSince(st.Id); got != 0 {
		t.Errorf("5 s of processor time over a beat is work, and the mark goes at once: %d", got)
	}
	workedAt := l.now()
	l.quiet(st.Id, 11, 6*time.Second, IdleWindow-IdleLookEvery)
	if got := l.idleSince(st.Id); got != 0 {
		t.Errorf("the period starts again: %d", got)
	}
	l.quiet(st.Id, 11, 6*time.Second, IdleLookEvery)
	if got := l.idleSince(st.Id); got != workedAt.UnixMilli() {
		t.Errorf("idle again since that work: %d, want %d", got, workedAt.UnixMilli())
	}
}

// A few ticks of the counters (a shell at its prompt) are not work.
func TestAFewTicksOfProcessorTimeAreNotWork(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	total := time.Second
	for elapsed := time.Duration(0); elapsed < IdleMinHeld+IdleLookEvery; elapsed += IdleLookEvery {
		total += 10 * time.Millisecond
		l.look(st.Id, 11, total)
	}
	if l.idleSince(st.Id) == 0 {
		t.Errorf("10 ms a beat is 0.03 of a percent of a core: idle")
	}
}

// AC-1: a tree that could not be read is never idle, whatever it did, and a period with a hole in it starts again.
func TestAPlaceWhoseTreeCannotBeReadIsNeverIdleNorFreed(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	waiting := l.broker.Enter(request("Basile", 12, 421, "tests"))
	for elapsed := time.Duration(0); elapsed < 45*time.Minute; elapsed += IdleLookEvery {
		l.blindLook(st.Id)
	}
	if l.idleSince(st.Id) != 0 || l.broker.Status(st.Id).State != SlotGranted || len(l.told()) != 0 {
		t.Fatalf("nothing was read for 45 min: not idle, not freed, nobody told: %v", l.told())
	}
	l.quiet(st.Id, 11, time.Second, IdleWindow-IdleLookEvery)
	if l.idleSince(st.Id) != 0 {
		t.Errorf("held for long, but read for under 10 min only")
	}
	l.blindLook(st.Id)
	l.quiet(st.Id, 11, time.Second, IdleWindow-IdleLookEvery)
	if l.idleSince(st.Id) != 0 {
		t.Errorf("a look that read nothing cut the period in two")
	}
	// The stretch began with the first look that read the tree: 10 min of it are 21 looks.
	l.quiet(st.Id, 11, time.Second, 2*IdleLookEvery)
	if l.idleSince(st.Id) == 0 {
		t.Errorf("10 min read without a hole")
	}
	if st := l.broker.Status(waiting.Id); st.State != SlotWaiting {
		t.Errorf("the run that waits still waits: %+v", st)
	}
}

// AC-1: a look that read nothing is no proof the command did nothing: a place that was idle is neither marked nor freed at
// that look, and the period starts again at the next one.
func TestALookThatReadNothingNeitherMarksNorFreesAPlace(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	first := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.quiet(first.Id, 11, time.Second, IdleFreeAfter+IdleWindow)
	if l.idleSince(first.Id) == 0 {
		t.Fatal("idle for 40 min, nobody waits: marked")
	}
	second := l.broker.Enter(request("Basile", 12, 421, "tests"))

	l.blindLook(first.Id)
	if got := l.idleSince(first.Id); got != 0 {
		t.Errorf("a look that read nothing marks nothing: %d", got)
	}
	if len(l.told()) != 0 || l.broker.Status(second.Id).State != SlotWaiting || l.broker.Status(first.Id).State != SlotGranted {
		t.Errorf("and frees nothing: %v", kindsOf(l.told()))
	}
	l.look(first.Id, 11, time.Second)
	if got := l.idleSince(first.Id); got != 0 || len(l.told()) != 0 {
		t.Errorf("the period starts again at the next look: %d %v", got, kindsOf(l.told()))
	}
}

// Trap 3: a computer that slept shows wall time without processor time, which is not idleness.
func TestAComputerThatSleptLeavesAHoleInTheLooks(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.quiet(st.Id, 11, time.Second, 9*time.Minute)
	l.advance(40 * time.Minute)
	l.look(st.Id, 11, time.Second)
	if got := l.idleSince(st.Id); got != 0 {
		t.Fatalf("forty minutes of sleep are not forty minutes of doing nothing: %d", got)
	}
	l.quiet(st.Id, 11, time.Second, 9*time.Minute)
	if got := l.idleSince(st.Id); got != 0 {
		t.Errorf("9 min of looks since it woke: %d", got)
	}
	l.quiet(st.Id, 11, time.Second, IdleWindow-9*time.Minute)
	if l.idleSince(st.Id) == 0 {
		t.Errorf("10 min of looks since it woke")
	}
}

func TestAGapOfTheLongestLookIsNotAHoleAndALongerOneIs(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		gap  time.Duration
		idle bool
	}{
		{"the longest gap", IdleMaxGap, true},
		{"a second more", IdleMaxGap + time.Second, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			l := makeIdleLab(t, 1)
			st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
			l.quiet(st.Id, 11, time.Second, 13*time.Minute)
			l.advance(tc.gap - IdleLookEvery)
			// Held for over 15 min by the end; a gap that is not a hole leaves 16 min of quiet, one that is leaves 1 min.
			l.quiet(st.Id, 11, time.Second, 3*IdleLookEvery)
			if got := l.idleSince(st.Id) != 0; got != tc.idle {
				t.Errorf("idle after a gap of %v: %v, want %v", tc.gap, got, tc.idle)
			}
		})
	}
}

// What is told is what the last look saw: a mark that no look renewed for longer than a gap is not told.
func TestAMarkThatNoLookRenewedIsNotTold(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.quiet(st.Id, 11, time.Second, IdleMinHeld)
	if l.idleSince(st.Id) == 0 {
		t.Fatal("idle")
	}
	l.advance(5 * time.Minute)
	if got := l.idleSince(st.Id); got != 0 {
		t.Errorf("nobody looked for 5 min, which may be a sleep: %d", got)
	}
}

// A wavesrv that started again claims the places of the commands that run: they are held again from that moment, and the
// time they were held before is not counted.
func TestAPlaceClaimedAfterARestartStartsItsPeriodsAgain(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	st := l.broker.Renew(SlotRequest{Id: "s1-before", Held: true, Holder: Holder{Pid: 11, PidStartMs: 1011, Agent: "Clara", Kind: "e2e"}})
	if st.State != SlotGranted {
		t.Fatalf("claimed: %+v", st)
	}
	l.quiet(st.Id, 11, time.Second, IdleMinHeld-IdleLookEvery)
	if l.idleSince(st.Id) != 0 {
		t.Errorf("held for under 15 min as far as this wavesrv knows")
	}
	l.quiet(st.Id, 11, time.Second, IdleLookEvery)
	if l.idleSince(st.Id) == 0 {
		t.Errorf("15 min held, read without a hole")
	}
}

func TestTheTimeOfAProcessThatEndedIsNotTakenForQuiet(t *testing.T) {
	t.Parallel()
	root, child, fresh := procOf(11), procOf(12), procOf(13)
	beat := IdleLookEvery
	for _, tc := range []struct {
		name  string
		prev  CpuReading
		cur   CpuReading
		quiet bool
	}{
		{"nothing moved", CpuReading{root: 10 * time.Second}, CpuReading{root: 10 * time.Second}, true},
		{"a child that used time ended and its time went up to its parent",
			CpuReading{root: 10 * time.Second, child: 5 * time.Second}, CpuReading{root: 15 * time.Second}, false},
		{"a helper that lasted a moment ended",
			CpuReading{root: 10 * time.Second, child: 20 * time.Millisecond}, CpuReading{root: 10*time.Second + 20*time.Millisecond}, true},
		{"a process that ended with a little time of its own is no more than a tick",
			CpuReading{root: 10 * time.Second, child: 90 * time.Millisecond}, CpuReading{root: 10*time.Second + 90*time.Millisecond}, true},
		{"a process that started and worked", CpuReading{root: 10 * time.Second}, CpuReading{root: 10 * time.Second, fresh: 3 * time.Second}, false},
		{"a process that started and did nothing", CpuReading{root: 10 * time.Second}, CpuReading{root: 10 * time.Second, fresh: 5 * time.Millisecond}, true},
		{"a counter that went down is no work", CpuReading{root: 10 * time.Second}, CpuReading{root: 9 * time.Second}, true},
		{"a reused pid is another process", CpuReading{root: 10 * time.Second}, CpuReading{{Pid: 11, StartMs: 5}: 4 * time.Second}, false},
	} {
		if got := quietBetween(tc.prev, tc.cur, beat); got != tc.quiet {
			t.Errorf("%s: quiet %v, want %v", tc.name, got, tc.quiet)
		}
	}
}

// AC-6: a place idle for 30 min is freed by itself, when another run waits.
func TestAnIdlePlaceIsFreedByItselfOnceARunWaits(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	first := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.quiet(first.Id, 11, time.Second, IdleFreeAfter+IdleWindow)
	if l.idleSince(first.Id) == 0 || len(l.told()) != 0 {
		t.Fatalf("idle for long, nobody waits: marked, never freed (%v)", l.told())
	}
	second := l.broker.Enter(request("Basile", 12, 421, "tests"))
	if second.State != SlotWaiting {
		t.Fatalf("the place is held: %+v", second)
	}
	l.look(first.Id, 11, time.Second)

	events := l.told()
	if !sameKinds(events, IdleFreed) {
		t.Fatalf("one place freed, once: %v", kindsOf(events))
	}
	ev := events[0]
	if ev.Run.Id != first.Id || ev.Run.Agent != "Clara" || ev.Next == nil || ev.Next.Agent != "Basile" || ev.Next.Ticket != 421 || ev.Waiting != 0 {
		t.Errorf("the notice names the command and the run that got the place: %+v", ev)
	}
	if minutes := (ev.At - ev.Run.IdleSince) / 60000; minutes < int64(IdleFreeAfter/time.Minute) {
		t.Errorf("idle for %d min when it was freed", minutes)
	}
	if got := l.broker.Status(second.Id).State; got != SlotGranted {
		t.Errorf("the run that waited starts: %s", got)
	}
	if got := l.broker.Status(first.Id).State; got != SlotGone {
		t.Errorf("the command no longer holds it: %s", got)
	}
	l.look(second.Id, 12, time.Second)
	if len(l.told()) != 1 {
		t.Errorf("one notice for one place, not one a look: %v", kindsOf(l.told()))
	}
}

func TestAnIdlePlaceIsNotFreedWhileNobodyWaits(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.quiet(st.Id, 11, time.Second, 3*time.Hour)
	if l.broker.Status(st.Id).State != SlotGranted || l.idleSince(st.Id) == 0 || len(l.told()) != 0 {
		t.Errorf("three hours idle with nobody waiting: held, marked, quiet: %v", l.told())
	}
}

// Less than 30 min idle is only a mark.
func TestAPlaceIdleForLessThanThirtyMinutesIsNotFreed(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	first := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.broker.Enter(request("Basile", 12, 421, "tests"))
	l.quiet(first.Id, 11, time.Second, IdleFreeAfter-IdleLookEvery)
	if l.broker.Status(first.Id).State != SlotGranted || len(l.told()) != 0 {
		t.Errorf("held for 29 min 30 s: %v", l.told())
	}
}

// AC-6: with the setting off the mark and the button stay, nothing is freed by itself, and one notice says a run is held up.
func TestWithTheSettingOffAnIdlePlaceIsMarkedButNeverFreedByItself(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	l.freeOff = true
	first := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	second := l.broker.Enter(request("Basile", 12, 421, "tests"))
	l.quiet(first.Id, 11, time.Second, 2*time.Hour)
	if l.broker.Status(first.Id).State != SlotGranted || l.idleSince(first.Id) == 0 {
		t.Fatalf("the place is held and marked")
	}
	if events := l.told(); !sameKinds(events, IdleHoldsUp) || events[0].Next == nil || events[0].Next.Agent != "Basile" || events[0].Run.Id != first.Id {
		t.Fatalf("one notice for two hours of looks: %v", kindsOf(events))
	}

	l.broker.Release(second.Id)
	l.look(first.Id, 11, time.Second)
	if events := l.told(); !sameKinds(events, IdleHoldsUp, IdleCleared) {
		t.Errorf("nobody waits any more: the notice closes: %v", kindsOf(events))
	}
	l.broker.Enter(request("Sven", 13, 430, "tests"))
	l.look(first.Id, 11, time.Second)
	if events := l.told(); !sameKinds(events, IdleHoldsUp, IdleCleared, IdleHoldsUp) {
		t.Errorf("a run waits again: it is told again: %v", kindsOf(events))
	}

	l.mu.Lock()
	l.freeOff = false
	l.mu.Unlock()
	l.look(first.Id, 11, time.Second)
	if events := l.told(); !sameKinds(events, IdleHoldsUp, IdleCleared, IdleHoldsUp, IdleFreed, IdleCleared) {
		t.Errorf("the setting is on again: the place is freed and the notice of the held-up run closes: %v", kindsOf(events))
	}
}

// A busy computer starts no second run: freeing a place would not let the run that waits start, so nobody is held up.
func TestAPlaceIsNotFreedWhenTheRunThatWaitsCouldNotStartAnyway(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 2)
	first := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	second := l.broker.Enter(request("Hilda", 12, 419, "e2e"))
	third := l.broker.Enter(request("Basile", 13, 421, "tests"))
	if second.State != SlotGranted || third.State != SlotWaiting {
		t.Fatalf("two places, three runs: %s %s", second.State, third.State)
	}
	l.setLimits(BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: false, Reason: ReasonMachineBusy})
	for elapsed := time.Duration(0); elapsed < 2*time.Hour; elapsed += IdleLookEvery {
		l.advance(IdleLookEvery)
		l.renewAll()
		l.setReading(first.Id, CpuReading{procOf(11): time.Second})
		l.setReading(second.Id, CpuReading{procOf(12): time.Second})
		l.broker.LookIdle()
	}
	if len(l.told()) != 0 || l.broker.Status(first.Id).State != SlotGranted {
		t.Errorf("a busy computer starts nothing beside the other place: %v", l.told())
	}

	l.setLimits(BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: true})
	l.advance(IdleLookEvery)
	l.renewAll()
	l.setReading(first.Id, CpuReading{procOf(11): time.Second})
	l.setReading(second.Id, CpuReading{procOf(12): time.Second})
	l.broker.LookIdle()
	if !sameKinds(l.told(), IdleFreed) || l.broker.Status(third.Id).State != SlotGranted || l.broker.Status(second.Id).State != SlotGranted {
		t.Errorf("one place freed, for the one run that waits, the other still held: %v", kindsOf(l.told()))
	}
}

// AC-4: the developer frees an idle place; a place whose command works again is not freed.
func TestTheDeveloperFreesAnIdlePlace(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	first := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	second := l.broker.Enter(request("Basile", 12, 421, "tests"))
	l.quiet(first.Id, 11, time.Second, IdleMinHeld)

	res := l.broker.Free(first.Id)
	if !res.Freed || res.Run.Id != first.Id || res.Run.IdleSince == 0 || res.Next == nil || res.Next.Id != second.Id {
		t.Fatalf("freed, for the run that waited: %+v", res)
	}
	if l.broker.Status(second.Id).State != SlotGranted || l.broker.Status(first.Id).State != SlotGone {
		t.Errorf("the next run starts")
	}
	if again := l.broker.Free(first.Id); again.Freed || again.Reason != FreeGone {
		t.Errorf("a place cannot be freed twice: %+v", again)
	}
	if unknown := l.broker.Free("s99-nobody"); unknown.Freed || unknown.Reason != FreeGone {
		t.Errorf("no such place: %+v", unknown)
	}
	if len(l.told()) != 0 {
		t.Errorf("the developer who clicked needs no notice: %v", kindsOf(l.told()))
	}
}

func TestAPlaceWhoseCommandWorksAgainIsNotFreed(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	first := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.broker.Enter(request("Basile", 12, 421, "tests"))
	l.quiet(first.Id, 11, time.Second, IdleMinHeld)
	l.look(first.Id, 11, 20*time.Second)

	res := l.broker.Free(first.Id)
	if res.Freed || res.Reason != FreeActive {
		t.Errorf("it is working: %+v", res)
	}
	if l.broker.Status(first.Id).State != SlotGranted {
		t.Errorf("still held")
	}
}

func TestThePlaceOfAnIdleCommandIsFreedEvenWhenNobodyWaits(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.quiet(st.Id, 11, time.Second, IdleMinHeld)
	res := l.broker.Free(st.Id)
	if !res.Freed || res.Next != nil {
		t.Errorf("the developer's word frees it, and nobody starts: %+v", res)
	}
	if work := l.broker.Heavy(); len(work.Holders) != 0 || len(work.Freed) != 1 || !work.Freed[0].Freed {
		t.Errorf("it is listed as freed: %+v", work)
	}
}

// Trap 1: the wrapper of a freed command renews its place on every beat with Held set, and that must never claim it again.
func TestAFreedCommandCannotTakeItsPlaceBackByRenewing(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	holder := request("Clara", 11, 418, "e2e")
	first := l.broker.Enter(holder)
	l.broker.Enter(request("Basile", 12, 421, "tests"))
	l.quiet(first.Id, 11, time.Second, IdleMinHeld)
	if res := l.broker.Free(first.Id); !res.Freed {
		t.Fatalf("%+v", res)
	}

	renew := SlotRequest{Id: first.Id, Held: true, Holder: holder.Holder}
	for i := 0; i < 5; i++ {
		l.advance(SlotRenewEvery)
		l.renewAll()
		if st := l.broker.Renew(renew); st.State != SlotGone {
			t.Fatalf("renewal %d: %s (%+v)", i, st.State, st)
		}
	}
	if inUse := l.broker.Status(first.Id).InUse; inUse != 1 {
		t.Errorf("only the run that started holds a place: %d", inUse)
	}
	renewedAsOther := SlotRequest{Id: "s77-other", Held: true, Holder: holder.Holder}
	if st := l.broker.Renew(renewedAsOther); st.State != SlotGone {
		t.Errorf("the process is the one that was freed, whatever id it asks with: %+v", st)
	}
	if st := l.broker.Renew(SlotRequest{Id: "s78-else", Held: true, Holder: Holder{Pid: 99, PidStartMs: 1099, Kind: "tests"}}); st.State != SlotGranted {
		t.Errorf("another process still claims the place of a wavesrv that started again: %+v", st)
	}
	if st := l.broker.Renew(SlotRequest{Id: first.Id, Held: true, Holder: Holder{Pid: 11, PidStartMs: 5000}}); st.State != SlotGone {
		t.Errorf("the id stays freed, whoever asks with it: %+v", st)
	}
	l.setProcess(11, ProcessRunning)
	if st := l.broker.Renew(SlotRequest{Id: "s79-new", Held: true, Holder: Holder{Pid: 11, PidStartMs: 5000}}); st.State != SlotGranted {
		t.Errorf("a pid reused by another process (another start time) is not the command that was freed: %+v", st)
	}
}

// The freed command that gives its place back (it ended, or somebody typed `molten slot release`) does not make its next
// renewal a claim.
func TestAFreedPlaceStaysFreedWhileItsProcessRuns(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	holder := request("Clara", 11, 418, "e2e")
	first := l.broker.Enter(holder)
	l.quiet(first.Id, 11, time.Second, IdleMinHeld)
	l.broker.Free(first.Id)

	if l.broker.Release(first.Id) {
		t.Errorf("it holds no place to give back")
	}
	l.advance(2 * SlotLeaseTTL)
	l.broker.Sweep()
	if st := l.broker.Renew(SlotRequest{Id: first.Id, Held: true, Holder: holder.Holder}); st.State != SlotGone {
		t.Errorf("a place given back by hand and renewed after its lease: %+v", st)
	}
	if len(l.broker.FreedRuns()) != 1 {
		t.Errorf("its process still runs: still listed")
	}

	l.setProcess(11, ProcessEnded)
	l.broker.Sweep()
	if len(l.broker.FreedRuns()) != 0 {
		t.Errorf("its process ended: forgotten")
	}
}

func TestAFreedPlaceOfACommandThatEndedIsForgottenOnceItsOwnerGavePlaceBackOnASystemThatCannotTell(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	l.blind()
	st := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.broker.Renew(SlotRequest{Id: st.Id, Holder: Holder{Pid: 11}})
	l.quiet(st.Id, 11, time.Second, IdleMinHeld)
	l.broker.Free(st.Id)
	if len(l.broker.FreedRuns()) != 1 {
		t.Fatalf("freed")
	}
	l.broker.Sweep()
	if len(l.broker.FreedRuns()) != 1 {
		t.Errorf("nothing says the command ended")
	}
	l.broker.Release(st.Id)
	l.broker.Sweep()
	if len(l.broker.FreedRuns()) != 0 {
		t.Errorf("its wrapper gave the place back: the command is over")
	}
}

func TestWhatIsRememberedOfFreedPlacesIsBounded(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	b := l.broker
	for i := 0; i < 3*maxFreed; i++ {
		b.lock.Lock()
		e := &slotEntry{id: "s" + time.Duration(i).String(), holder: Holder{Pid: int32(1000 + i)}, granted: l.now()}
		b.held = append(b.held, e)
		b.freeLocked(e, l.now(), BrokerLimits{Ceiling: 1})
		b.lock.Unlock()
	}
	if got := len(b.FreedRuns()); got != maxFreed {
		t.Errorf("%d places remembered, at most %d", got, maxFreed)
	}
}

// A command started under a freed command has no place to join: it asks for its own.
func TestARunNestedInAFreedCommandAsksForItsOwnPlace(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	owner := request("Clara", 11, 418, "e2e")
	first := l.broker.Enter(owner)
	l.quiet(first.Id, 11, time.Second, IdleMinHeld)
	if st := l.broker.Enter(SlotRequest{Holder: Holder{Pid: 50}, Nested: first.Id, NestedPid: 11, NestedStartMs: 1011}); st.State != SlotJoined {
		t.Fatalf("while the command holds its place a run under it joins it: %+v", st)
	}
	l.broker.Free(first.Id)
	nested := l.broker.Enter(SlotRequest{Holder: Holder{Pid: 51, PidStartMs: 1051, Kind: "tests"}, Nested: first.Id, NestedPid: 11, NestedStartMs: 1011})
	if nested.State != SlotGranted || nested.Id == first.Id {
		t.Errorf("a place of its own, not the one that was freed: %+v", nested)
	}
}

// Trap 4: a place freed is not a run that ended: what is learned of the runs does not hear of it.
func TestAFreedRunIsNotLearnedFrom(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	ended := l.broker.Enter(request("Hilda", 10, 400, "vitest"))
	l.advance(2 * time.Minute)
	l.broker.Release(ended.Id)
	if len(l.done) != 1 {
		t.Fatalf("a run that gave its place back is learned from: %+v", l.done)
	}

	first := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.quiet(first.Id, 11, time.Second, IdleMinHeld)
	l.broker.Free(first.Id)
	l.advance(3 * time.Hour)
	l.broker.Release(first.Id)
	if len(l.done) != 1 {
		t.Errorf("a freed command that ends three hours later is no run of the width it had: %+v", l.done)
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.done[0].Kind != "vitest" {
		t.Errorf("the one run learned of: %+v", l.done[0])
	}
}

// Trap 5: the freed command runs outside the queue, and is listed once, as freed: the look for heavy commands finds it
// under the process of its place and leaves it out.
func TestAFreedCommandIsListedOnceAndOnlyAsFreed(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(
		tproc(140, 110, "molten", 2000),
		tproc(141, 140, "go", 2001),
	))
	f.start(141, "go", "test", "./...")
	now := f.c.sources().now
	b := MakeBroker(BrokerConfig{
		Now:      now,
		Liveness: func() Liveness { return func(int32, int64) string { return ProcessRunning } },
		Cpu: func(refs []HolderRef) map[string]CpuReading {
			rtn := map[string]CpuReading{}
			for _, ref := range refs {
				rtn[ref.Id] = CpuReading{{Pid: 140, StartMs: 2000}: time.Second}
			}
			return rtn
		},
	})
	st := b.Enter(SlotRequest{Holder: Holder{Pid: 140, PidStartMs: 2000, Agent: "Hilda", Kind: "gotest"}})
	for elapsed := time.Duration(0); elapsed <= IdleMinHeld+IdleLookEvery; elapsed += IdleLookEvery {
		f.c.advance(IdleLookEvery)
		b.LookIdle()
	}
	if res := b.Free(st.Id); !res.Freed {
		t.Fatalf("%+v", res)
	}
	f.reader.UseHeavy(b.Heavy)

	f.reader.UseHolders(b.HeldPlaces)
	if rows := f.reader.View([]AgentRun{hilda}, Settings{}).Slots.Outside; len(rows) != 2 {
		t.Fatalf("with the held places only, the command is found under no place and listed beside the freed place: %+v", rows)
	}

	f.reader.UseHolders(b.AccountedPlaces)
	view := f.reader.View([]AgentRun{hilda}, Settings{})
	if len(view.Slots.Outside) != 1 || !view.Slots.Outside[0].Freed || view.Slots.Outside[0].Agent != "Hilda" || view.Slots.Outside[0].Id != st.Id {
		t.Errorf("one row for the command, as freed: %+v", view.Slots.Outside)
	}
	if len(view.Slots.Holders) != 0 || view.Slots.InUse != 0 {
		t.Errorf("it holds no place: %+v", view.Slots)
	}
}

// The ceiling counts a freed command by what it takes now, not by the width of a place it no longer holds.
func TestAFreedCommandCountsInTheCeilingByTheCoresItTakes(t *testing.T) {
	t.Parallel()
	counted, measured := outsideCores([]HeavyRun{{Kind: "gotest", Cores: 0.1}}, 3)
	if counted != 3 || measured != 0.1 {
		t.Errorf("a command outside the queue counts as wide as a place: %v %v", counted, measured)
	}
	counted, measured = outsideCores([]HeavyRun{{Kind: "gotest", Cores: 0.1, Freed: true}}, 3)
	if counted != 0.1 || measured != 0.1 {
		t.Errorf("a freed one counts for what it takes: %v %v", counted, measured)
	}
	counted, _ = outsideCores([]HeavyRun{{Kind: "gotest", Cores: 5, Freed: true}}, 3)
	if counted != 5 {
		t.Errorf("and for all of it when it works again: %v", counted)
	}
}

// AC-2: nothing ticks while no place is held.
func TestTheIdleClockRunsOnlyWhileAPlaceIsHeld(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	var pending []func()
	scheduled := 0
	after := func(d time.Duration, fn func()) func() {
		if d != IdleLookEvery {
			t.Errorf("the beat: %v", d)
		}
		scheduled++
		pending = append(pending, fn)
		return func() {}
	}
	clock := MakeIdleClock(l.broker, IdleLookEvery, after)
	l.broker.cfg.OnHeld = clock.Wake
	fire := func() {
		fn := pending[0]
		pending = pending[1:]
		fn()
	}

	l.broker.Sweep()
	l.broker.Heavy()
	if clock.Armed() || scheduled != 0 {
		t.Fatalf("no place is held: no timer")
	}
	first := l.broker.Enter(request("Clara", 11, 418, "e2e"))
	l.broker.Enter(request("Basile", 12, 421, "tests"))
	l.broker.Renew(SlotRequest{Id: first.Id, Holder: Holder{Pid: 11}})
	if !clock.Armed() || scheduled != 1 {
		t.Fatalf("a place is held: one timer, however many requests: %d", scheduled)
	}
	l.advance(IdleLookEvery)
	l.setReading(first.Id, CpuReading{procOf(11): time.Second})
	fire()
	if !clock.Armed() || scheduled != 2 {
		t.Errorf("the place is still held: the next look is set: %d", scheduled)
	}
	l.broker.Release(first.Id)
	fire()
	if l.broker.NeedsIdleLook() {
		l.broker.Release("s-the-granted-one")
	}
	for _, st := range l.broker.Heavy().Holders {
		l.broker.Release(st.Id)
	}
	for clock.Armed() && len(pending) > 0 {
		fire()
	}
	if clock.Armed() {
		t.Errorf("nothing is held any more: no timer left")
	}
	clock.Stop()
}

func TestStoppingTheIdleClockCancelsTheLook(t *testing.T) {
	t.Parallel()
	l := makeIdleLab(t, 1)
	stopped := 0
	clock := MakeIdleClock(l.broker, IdleLookEvery, func(time.Duration, func()) func() { return func() { stopped++ } })
	clock.Wake()
	clock.Wake()
	clock.Stop()
	if stopped != 1 || clock.Armed() {
		t.Errorf("one timer, stopped once: %d", stopped)
	}
}

// What a Measurer reads for the idle look: the tree whole, or not at all, and nothing of what Measure keeps.
func TestTheMeasurerReadsTheProcessorTimeOfAWholeTree(t *testing.T) {
	t.Parallel()
	table := proctree.MakeTable([]proctree.Proc{
		tproc(1, 0, "launchd", 1),
		tproc(400, 1, "molten", 5000),
		tproc(500, 400, "go", 5100),
		tproc(600, 500, "compile", 5200),
		tproc(700, 1, "other", 6000),
	})
	var mu sync.Mutex
	cpus := map[int32]time.Duration{400: 3 * time.Second, 500: 2 * time.Second, 600: time.Second, 700: 9 * time.Second}
	now := time.Unix(1_800_000_000, 0)
	m := MakeMeasurer(MeasureSources{
		Table: func() (*proctree.Table, error) { return table, nil },
		Cpu: func(pid int32) (time.Duration, bool) {
			mu.Lock()
			defer mu.Unlock()
			cpu, ok := cpus[pid]
			return cpu, ok
		},
		Now: func() time.Time { mu.Lock(); defer mu.Unlock(); return now },
	})
	refs := []HolderRef{{Id: "s1", Pid: 400, PidStartMs: 5000}, {Id: "s2", Pid: 777, PidStartMs: 1}}

	readings := m.Readings(refs)
	want := CpuReading{{Pid: 400, StartMs: 5000}: 3 * time.Second, {Pid: 500, StartMs: 5100}: 2 * time.Second, {Pid: 600, StartMs: 5200}: time.Second}
	if len(readings) != 1 || len(readings["s1"]) != 3 {
		t.Fatalf("the tree of the place that is in the table, and nothing for the one that is not: %v", readings)
	}
	for proc, cpu := range want {
		if readings["s1"][proc] != cpu {
			t.Errorf("%v: %v, want %v", proc, readings["s1"][proc], cpu)
		}
	}

	mu.Lock()
	delete(cpus, 600)
	mu.Unlock()
	if got := m.Readings(refs); len(got) != 0 {
		t.Errorf("a process of the tree that cannot be read leaves the whole tree unread: %v", got)
	}
}

func TestReadingTheTreeDoesNotDisturbTheCoresOfMeasure(t *testing.T) {
	t.Parallel()
	table := proctree.MakeTable([]proctree.Proc{tproc(1, 0, "launchd", 1), tproc(400, 1, "molten", 5000)})
	var mu sync.Mutex
	cpu := time.Second
	now := time.Unix(1_800_000_000, 0)
	m := MakeMeasurer(MeasureSources{
		Table: func() (*proctree.Table, error) { return table, nil },
		Cpu:   func(int32) (time.Duration, bool) { mu.Lock(); defer mu.Unlock(); return cpu, true },
		Now:   func() time.Time { mu.Lock(); defer mu.Unlock(); return now },
	})
	refs := []HolderRef{{Id: "s1", Pid: 400, PidStartMs: 5000}}
	m.Measure(refs)
	mu.Lock()
	now, cpu = now.Add(10*time.Second), 6*time.Second
	mu.Unlock()
	m.Readings(refs)
	mu.Lock()
	now, cpu = now.Add(10*time.Second), 11*time.Second
	mu.Unlock()
	if got := m.Measure(refs)["s1"].Cores; got != 0.5 {
		t.Errorf("10 s of processor time over 20 s since the last Measure: %v cores", got)
	}
}

func TestTheDevelopersSettingFreesIdlePlacesUnlessTurnedOff(t *testing.T) {
	t.Parallel()
	off, on := false, true
	for _, tc := range []struct {
		raw RawSettings
		off bool
	}{
		{RawSettings{}, false},
		{RawSettings{FreeIdle: &on}, false},
		{RawSettings{FreeIdle: &off}, true},
	} {
		s := SettingsOf(tc.raw)
		if s.FreeIdleOff != tc.off {
			t.Errorf("%+v: off %v, want %v", tc.raw, s.FreeIdleOff, tc.off)
		}
		view := Budget(Inputs{Machine: machineOf(10, 64), Settings: s})
		if got := view.Settings.FreeIdle; got != (Switch{Set: tc.off, Value: !tc.off, Auto: true}) {
			t.Errorf("the view says: %+v", got)
		}
	}
}

// AC-8: `molten resources --json` and `molten slot status` say which slots are idle and since when.
func TestTheViewAndTheWordsSayWhichSlotsAreIdleAndSinceWhen(t *testing.T) {
	t.Parallel()
	since := time.Date(2026, 12, 23, 9, 30, 0, 0, time.UTC)
	view := Budget(Inputs{
		Machine: machineOf(10, 64),
		Heavy: HeavyWork{
			Holders: []HeavyRun{{Id: "s7-ab", Agent: "Clara", Ticket: 418, Kind: "e2e", Since: since.Add(-time.Hour).UnixMilli(), IdleSince: since.UnixMilli()}},
			Outside: []HeavyRun{{Id: "s6-ab", Agent: "Basile", Ticket: 421, Kind: "gotest", Freed: true}},
		},
	})
	raw, err := json.Marshal(view.Slots)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"idlesince":` + strconv.FormatInt(since.UnixMilli(), 10), `"freed":true`} {
		if !strings.Contains(string(raw), want) {
			t.Errorf("%s is missing from %s", want, raw)
		}
	}
	lines := strings.Join(Lines(view), "\n")
	for _, want := range []string{"holds: Clara #418 browser tests [s7-ab], idle since 2026-12-23T09:30:00Z", "outside the queue: Basile #421 go test, its slot was freed while it runs"} {
		if !strings.Contains(lines, want) {
			t.Errorf("%q is missing from:\n%s", want, lines)
		}
	}
	if !strings.Contains(strings.Join(SlotLines(view.Slots), "\n"), "idle since 2026-12-23T09:30:00Z") {
		t.Errorf("`molten slot status` says it too")
	}
	if strings.Contains(lines, "not freed by themselves") {
		t.Errorf("the setting is on: nothing to say:\n%s", lines)
	}
	off := Budget(Inputs{Machine: machineOf(10, 64), Settings: Settings{FreeIdleOff: true}})
	if !strings.Contains(strings.Join(Lines(off), "\n"), "idle slots: not freed by themselves") {
		t.Errorf("the setting is off and the words say so")
	}
}
