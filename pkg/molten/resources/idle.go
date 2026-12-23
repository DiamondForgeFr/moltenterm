// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"slices"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// A heavy-work slot held without activity (#3063, FR-MC-058). A place is given back when its process ends, so a command that
// finished its work and never exits held the only place for about 5 h and every project waited. The broker now looks, on a
// beat of its own while a place is held (IdleClock), at the processor time the process tree of each place used, and:
//
//   - marks a place idle when its command held it for IdleMinHeld and its tree used almost no processor time over the last
//     IdleWindow, read at every look of that period. The first activity clears the mark.
//   - never marks a place whose processor use could not be read, nor over the whole period: a first look, a computer that
//     slept (two looks further apart than IdleMaxGap, on either clock) and a restart of wavesrv (the broker's table is new)
//     all start the period again.
//   - frees an idle place by itself once it was idle for IdleFreeAfter while another run waits, when the developer's setting
//     says so. Freeing gives the place back and never stops the command: it is remembered as freed for as long as its process
//     runs, so that its next renewal does not take the place back, listed beside the heavy commands that run outside the queue,
//     and left out of what is learned of the runs.
//
// The broker stays pure: the processor time, the clock and the setting are given (BrokerConfig), the look is a method a test
// calls, and the beat that calls it is a clock of its own that runs only while a place is held.

const (
	// IdleMinHeld is how long a command holds its place before it can be called idle.
	IdleMinHeld = 15 * time.Minute
	// IdleWindow is how long its process tree used almost no processor time, read without a hole, for the mark.
	IdleWindow = 10 * time.Minute
	// IdleFreeAfter is how long a place was idle before it is freed by itself (when another run waits).
	IdleFreeAfter = 30 * time.Minute
	// IdleLookEvery is the beat of the idle clock while a place is held.
	IdleLookEvery = 30 * time.Second
	// IdleMaxGap is the longest between two looks that still tell what happened between them: a longer one is a computer that
	// slept or a wavesrv that stalled, which tells nothing of the command.
	IdleMaxGap = 4 * IdleLookEvery
	// IdleQuietCores is "almost no processor time": the tree used at most this share of one core between two looks.
	IdleQuietCores = 0.02
	// idleVanishedFloor: a process that ended between two looks took its last time out of the tree, and nobody can say how much
	// it was. One that had used more than this is read as activity; the helpers that started and ended in a moment (a sleep in a
	// loop) used none.
	idleVanishedFloor = 100 * time.Millisecond
	// maxFreed bounds what is remembered of the places freed while their command runs: the oldest are forgotten first.
	maxFreed = 256

	// What an idle look tells (IdleEvent.Kind).
	// IdleFreed: a place was freed by itself. IdleHoldsUp: a place is idle for long and holds up a run, and the setting says it
	// is not freed by itself. IdleCleared: a place that held up a run no longer does (it ran again, ended or was freed).
	IdleFreed   = "freed"
	IdleHoldsUp = "holdsup"
	IdleCleared = "cleared"

	// Why a place was not freed (FreeResult.Reason).
	FreeGone   = "gone"
	FreeActive = "active"
)

// ProcCpu names a process of a place's tree: its pid and the time it started, so that a reused pid is another process.
type ProcCpu struct {
	Pid     int32
	StartMs int64
}

// CpuReading is the processor time each process of a place's tree has used since it started (the time of the children it
// waited for included), at one look. An empty reading says the tree could not be read.
type CpuReading map[ProcCpu]time.Duration

// idleState is what a held place's idle clock knows: the last reading, and since when the tree has been quiet.
type idleState struct {
	prev CpuReading
	// at is when prev was read, wall the same moment without its monotonic reading: the monotonic clock of a computer that
	// slept stands still, the wall clock does not, and a look after either kind of gap leaves a hole.
	at   time.Time
	wall time.Time
	// quiet is when the quiet stretch that runs now began, zero when there is none (the last look read nothing).
	quiet time.Time
}

// look takes a reading at now; a nil one is a tree that could not be read.
func (s *idleState) look(now time.Time, reading CpuReading) {
	prev, at, wall := s.prev, s.at, s.wall
	s.prev, s.at, s.wall = reading, now, now.Round(0)
	if len(reading) == 0 {
		s.prev, s.quiet = nil, time.Time{}
		return
	}
	if prev == nil {
		s.quiet = now
		return
	}
	elapsed := max(now.Sub(at), now.Round(0).Sub(wall))
	if elapsed < 0 || elapsed > IdleMaxGap {
		s.quiet = now
		return
	}
	if !quietBetween(prev, reading, elapsed) {
		s.quiet = now
	}
}

// quietBetween: the tree used almost no processor time over elapsed. A process that started since the last look counts for
// all it used; one that ended counts when it had used something worth counting, since what it did last cannot be read; the
// time of a process that ended never takes away from the others', which a sum of the whole tree would let it.
func quietBetween(prev CpuReading, cur CpuReading, elapsed time.Duration) bool {
	var used time.Duration
	for proc, total := range cur {
		before, seen := prev[proc]
		switch {
		case !seen:
			used += total
		case total > before:
			used += total - before
		}
	}
	for proc, total := range prev {
		if _, there := cur[proc]; !there && total >= idleVanishedFloor {
			return false
		}
	}
	return used <= time.Duration(IdleQuietCores*float64(elapsed))
}

// since says whether the place is idle at now, and since when its command did nothing. granted is when it got the place.
func (s *idleState) since(now time.Time, granted time.Time) (time.Time, bool) {
	if s.quiet.IsZero() || s.at.IsZero() {
		return time.Time{}, false
	}
	// The mark is the last look's: one that no look renewed lately is not told.
	if age := now.Sub(s.at); age < 0 || age > IdleMaxGap {
		return time.Time{}, false
	}
	if now.Sub(s.quiet) < IdleWindow || now.Sub(granted) < IdleMinHeld {
		return time.Time{}, false
	}
	return s.quiet, true
}

// IdleEvent is what an idle look tells wavesrv, which raises Brokk's notice.
type IdleEvent struct {
	Kind string
	// At is the moment of the look, in unix milliseconds.
	At int64
	// BlockId is the terminal of the idle command: the notice takes the developer to its agent.
	BlockId string
	// Run is the idle command (with the processor and the memory left empty: the look measures neither), Next the run that got
	// its place (IdleFreed) or the one that waits for it (IdleHoldsUp), nil when none, Waiting how many runs wait.
	Run     HeavyRun
	Next    *HeavyRun
	Waiting int
}

// FreeResult says what freeing a place did.
type FreeResult struct {
	Freed bool `json:"freed"`
	// Reason is why not: FreeGone (no such place: it ended or was freed) or FreeActive (its command works again).
	Reason string `json:"reason,omitempty"`
	// Run is the command whose place was given back, Next the run that got it when one did.
	Run  HeavyRun  `json:"run"`
	Next *HeavyRun `json:"next,omitempty"`
}

// LookIdle takes one look at what the held places do: it reads the processor time of their trees, marks and clears the idle
// ones, frees by itself the ones idle for IdleFreeAfter while a run waits (setting FreeIdle) and tells what it did to OnIdle,
// with no lock held. The idle clock calls it on its beat; nothing else does.
func (b *Broker) LookIdle() {
	l := b.look(true, true)
	refs := b.heldRefs(l)
	var readings map[string]CpuReading
	if b.cfg.Cpu != nil && len(refs) > 0 {
		readings = b.cfg.Cpu(refs)
	}
	freeIdle := b.cfg.FreeIdle == nil || b.cfg.FreeIdle()
	for _, ev := range b.idleLook(readings, freeIdle, l.limits) {
		if b.cfg.OnIdle != nil {
			b.cfg.OnIdle(ev)
		}
	}
}

func (b *Broker) idleLook(readings map[string]CpuReading, freeIdle bool, limits BrokerLimits) []IdleEvent {
	b.lock.Lock()
	defer b.lock.Unlock()
	now := b.cfg.Now()
	for _, e := range b.held {
		e.idle.look(now, readings[e.id])
	}
	var events []IdleEvent
	for freeIdle {
		holding := b.holdingUpLocked(now, limits)
		if len(holding) == 0 {
			break
		}
		block := holding[0].holder.BlockId
		res := b.freeLocked(holding[0], now, limits)
		events = append(events, IdleEvent{Kind: IdleFreed, At: now.UnixMilli(), BlockId: block, Run: res.Run, Next: res.Next, Waiting: len(b.queue)})
	}
	b.settleLocked(now, limits)
	return append(events, b.toldLocked(now, limits, freeIdle)...)
}

// holdingUpLocked lists the held places that were idle for IdleFreeAfter while a run waits that their end would let in:
// the places that hold a run up. A place whose end would leave the ceiling full all the same (the computer is busy, or
// other places fill it) holds nobody up.
func (b *Broker) holdingUpLocked(now time.Time, limits BrokerLimits) []*slotEntry {
	rest := len(b.held) - 1
	if len(b.queue) == 0 || rest >= limits.Ceiling || (!limits.Open && rest > 0) {
		return nil
	}
	var holding []*slotEntry
	for _, e := range b.held {
		if since, idle := e.idle.since(now, e.granted); idle && now.Sub(since) >= IdleFreeAfter {
			holding = append(holding, e)
		}
	}
	return holding
}

// toldLocked keeps the notice of the idle places that hold up a run and that the setting does not free: one event when a
// place starts to, one when it stops (it works again, it ended, it was freed, a run no longer waits).
func (b *Broker) toldLocked(now time.Time, limits BrokerLimits, freeIdle bool) []IdleEvent {
	holding := map[string]bool{}
	var entries []*slotEntry
	if !freeIdle {
		entries = b.holdingUpLocked(now, limits)
	}
	var events []IdleEvent
	for _, e := range entries {
		holding[e.id] = true
		if b.told[e.id] {
			continue
		}
		if b.told == nil {
			b.told = map[string]bool{}
		}
		b.told[e.id] = true
		next := heavyRun(b.queue[0])
		next.Since = b.queue[0].asked.UnixMilli()
		events = append(events, IdleEvent{Kind: IdleHoldsUp, At: now.UnixMilli(), BlockId: e.holder.BlockId, Run: b.runNowLocked(e, now), Next: &next, Waiting: len(b.queue)})
	}
	for id := range b.told {
		if !holding[id] {
			delete(b.told, id)
			events = append(events, IdleEvent{Kind: IdleCleared, At: now.UnixMilli(), Run: HeavyRun{Id: id}})
		}
	}
	return events
}

// runNowLocked is a held place as a row says it, with its idle mark.
func (b *Broker) runNowLocked(e *slotEntry, now time.Time) HeavyRun {
	run := heavyRun(e)
	run.Since = e.granted.UnixMilli()
	if since, idle := e.idle.since(now, e.granted); idle {
		run.IdleSince = since.UnixMilli()
	}
	return run
}

// Free gives the place of an idle command back, on the developer's word: the next run starts, and the command goes on
// without a place. It never stops the command. A place whose command works again is not freed.
func (b *Broker) Free(id string) FreeResult {
	l := b.look(true, false)
	res, cleared := b.free(id, l)
	if cleared && b.cfg.OnIdle != nil {
		b.cfg.OnIdle(IdleEvent{Kind: IdleCleared, At: b.cfg.Now().UnixMilli(), Run: HeavyRun{Id: id}})
	}
	return res
}

func (b *Broker) free(id string, l look) (FreeResult, bool) {
	b.lock.Lock()
	defer b.lock.Unlock()
	now := b.cfg.Now()
	b.sweepLocked(now, l)
	defer b.settleLocked(now, l.limits)
	e := b.heldLocked(id)
	if e == nil {
		return FreeResult{Reason: FreeGone, Run: HeavyRun{Id: id}}, false
	}
	if _, idle := e.idle.since(now, e.granted); !idle {
		return FreeResult{Reason: FreeActive, Run: b.runNowLocked(e, now)}, false
	}
	res := b.freeLocked(e, now, l.limits)
	cleared := b.told[id]
	delete(b.told, id)
	return res, cleared
}

// freeLocked takes the place out of the held ones and remembers it as freed, then grants what the queue can now have. The
// command is not told and not stopped; it is not a run that ended, so what is learned of the runs does not hear of it.
func (b *Broker) freeLocked(e *slotEntry, now time.Time, limits BrokerLimits) FreeResult {
	run := b.runNowLocked(e, now)
	held := map[string]bool{}
	for _, h := range b.held {
		held[h.id] = true
	}
	b.held = slices.DeleteFunc(b.held, func(h *slotEntry) bool { return h == e })
	b.freed = append(b.freed, e)
	if len(b.freed) > maxFreed {
		b.freed = slices.Delete(b.freed, 0, len(b.freed)-maxFreed)
	}
	b.dirty = true
	b.grantLocked(now, limits)
	res := FreeResult{Freed: true, Run: run}
	for _, h := range b.held {
		if !held[h.id] {
			next := heavyRun(h)
			next.Since = h.asked.UnixMilli()
			res.Next = &next
			break
		}
	}
	return res
}

// freedMatchLocked says whether the place that id names, or the process that holds it, was freed while its command runs.
func (b *Broker) freedMatchLocked(id string, pid int32, startMs int64) bool {
	for _, e := range b.freed {
		if id != "" && e.id == id {
			return true
		}
		if pid > 0 && e.holder.Pid == pid && sameStart(e.holder.PidStartMs, startMs) {
			return true
		}
	}
	return false
}

// sameStart compares two start times as the process table does: within a second, and a start that is not known matches.
func sameStart(a int64, b int64) bool {
	if a <= 0 || b <= 0 {
		return true
	}
	diff := a - b
	return diff > -1000 && diff < 1000
}

// endFreedLocked notes that the owner of a freed place gave it back (its wrapper's command is over). The place is forgotten
// at the next sweep, once its process is known not to run: a command that is told to give back a place it no longer has
// (`molten slot release` typed by hand) does not make its next renewal a claim.
func (b *Broker) endFreedLocked(id string) {
	for _, e := range b.freed {
		if e.id == id {
			e.ended = true
		}
	}
}

// sweepFreedLocked forgets the freed places whose process ended, and those their owner gave back when the system cannot say
// that the process still runs. It says whether it forgot any.
func (b *Broker) sweepFreedLocked(alive Liveness) bool {
	before := len(b.freed)
	b.freed = slices.DeleteFunc(b.freed, func(e *slotEntry) bool {
		state := ProcessUnknown
		if alive != nil && e.holder.Pid > 0 {
			state = alive(e.holder.Pid, e.holder.PidStartMs)
		}
		return state == ProcessEnded || (e.ended && state != ProcessRunning)
	})
	return len(b.freed) != before
}

// freedRefs are the freed places' processes, for the measure: their command still runs, and the cores and the memory it takes
// are listed beside the heavy commands that run outside the queue.
func (b *Broker) freedRefs() []HolderRef {
	b.lock.Lock()
	defer b.lock.Unlock()
	refs := make([]HolderRef, 0, len(b.freed))
	for _, e := range b.freed {
		refs = append(refs, HolderRef{Id: e.id, Pid: e.holder.Pid, PidStartMs: e.holder.PidStartMs})
	}
	return refs
}

// FreedRuns lists the commands whose place was freed and that still run, with what they took at the last measure: they run
// outside the queue, and count in the ceiling like the others (#2771).
func (b *Broker) FreedRuns() []HeavyRun {
	b.lock.Lock()
	defer b.lock.Unlock()
	return b.freedRowsLocked()
}

func (b *Broker) freedRowsLocked() []HeavyRun {
	rows := make([]HeavyRun, 0, len(b.freed))
	for _, e := range b.freed {
		run := heavyRun(e)
		run.Since, run.Freed = e.granted.UnixMilli(), true
		run.Cores, run.Mem = e.usage.Cores, e.usage.Mem
		rows = append(rows, run)
	}
	return rows
}

// AccountedPlaces lists the processes the look for heavy commands outside the queue must not list again: the held places'
// and the freed ones', each of which is listed already (a freed command is listed once, as freed).
func (b *Broker) AccountedPlaces() []HolderRef {
	refs := b.HeldPlaces()
	return append(refs, b.freedRefs()...)
}

// NeedsIdleLook says whether the idle clock must look again: a place is held, or an idle notice is still open.
func (b *Broker) NeedsIdleLook() bool {
	b.lock.Lock()
	defer b.lock.Unlock()
	return len(b.held) > 0 || len(b.told) > 0
}

// IdleClock is the beat of the idle look. It runs only while a place is held (or an idle notice is open): the broker wakes it
// when a place is granted, and it looks, then asks the broker whether to go on. Nothing ticks when nothing is held.
type IdleClock struct {
	broker *Broker
	every  time.Duration
	after  func(d time.Duration, fn func()) (stop func())

	lock  sync.Mutex
	armed bool
	stop  func()
}

// MakeIdleClock is a clock for broker that looks every `every`. after schedules one call: time.AfterFunc in the app, the
// test's own in tests.
func MakeIdleClock(broker *Broker, every time.Duration, after func(d time.Duration, fn func()) (stop func())) *IdleClock {
	return &IdleClock{broker: broker, every: every, after: after}
}

// SystemAfter is time.AfterFunc as an IdleClock wants it.
func SystemAfter(d time.Duration, fn func()) (stop func()) {
	timer := time.AfterFunc(d, fn)
	return func() { timer.Stop() }
}

// Wake arms the next look, once: it is safe to call as often as a place is granted, and under the broker's lock.
func (c *IdleClock) Wake() {
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.armed {
		return
	}
	c.armed = true
	c.stop = c.after(c.every, c.tick)
}

// Stop disarms the clock.
func (c *IdleClock) Stop() {
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.stop != nil {
		c.stop()
	}
	c.armed, c.stop = false, nil
}

func (c *IdleClock) tick() {
	defer func() {
		panichandler.PanicHandler("molten:resources:idle", recover())
	}()
	c.lock.Lock()
	c.armed, c.stop = false, nil
	c.lock.Unlock()
	c.broker.LookIdle()
	if c.broker.NeedsIdleLook() {
		c.Wake()
	}
}

// Armed says whether a look is scheduled: a test reads it.
func (c *IdleClock) Armed() bool {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.armed
}
