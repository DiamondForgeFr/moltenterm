// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"context"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// BrokerLimits is how much heavy work the computer takes at this moment: the Slots of a View.
type BrokerLimits struct {
	// Max is how many heavy commands may run at once, Ceiling how many may run now (never below 1), Threads the width of one.
	Max     int
	Ceiling int
	Threads int
	// Open: more than one heavy command may run (HeavyOpen). False while the computer is loaded, its memory pressure is
	// critical, or it is under warning with no memory for one more run: a place already held is never taken back and no
	// second one is granted, but the first is, so that work never stops for good and a queue never stays stuck with nothing
	// in use.
	Open   bool
	Reason string
	// MemoryCritical: no small run starts beside the queue (#3178).
	MemoryCritical bool
}

// BrokerConfig is what a Broker looks at. Everything has a default that needs nothing, so a test gives only what it
// checks, and nothing here starts a goroutine or a ticker: a Broker works when it is called.
type BrokerConfig struct {
	// Limits says what the computer takes now, given the cores the held places use. It is called with no lock held and may
	// read the machine. Nil: one place, open.
	Limits func(cores float64) BrokerLimits
	// Liveness is one look at the process table, asked at each sweep. Nil: no process is known to run or to have ended, and
	// a place is released by its lease alone.
	Liveness func() Liveness
	// Measure reads what the process trees of the held places take (cores busy, memory resident), by place id. Nil: nothing
	// is measured, and the places use no cores.
	Measure func(refs []HolderRef) map[string]Usage
	// Done is told of each heavy command that gave its place back itself (a place freed by the sweep is not a run that
	// ended: it may have been killed), with no lock held. It feeds what is learned of the width that helps (#2773). Nil: nobody
	// is told.
	Done func(done HeavyDone)
	// Order puts the waiting requests in the order they are granted (#2986, FR-MC-055): it returns the indexes of queue, in
	// that order, each once. The queue is kept in that order, so the place a waiting wrapper reads is the place it will get.
	// It is called with the broker's lock held: it must be cheap, pure, and never call the broker nor read a file. Nil: first
	// come first served, the developer's own runs first.
	Order func(queue []QueuedView) []int
	// OnGrant is told of each request that was just given a place, with the lock held: it must only note it down. Nil: nobody
	// is told.
	OnGrant func(granted QueuedView)
	// OnChange is told when the places held or the queue changed, with the lock held: it must only wake something (it never
	// blocks nor calls the broker). Nil: nobody is told.
	OnChange func()
	// Cpu reads the processor time of the process tree of each held place, by place id (#3063): a place whose tree could not
	// be read has no entry, and is never idle. It is called with no lock held, by the idle look alone. Nil: no place is ever
	// idle.
	Cpu func(refs []HolderRef) map[string]CpuReading
	// FreeIdle says whether an idle place is freed by itself, as the developer's setting reads now. Nil: yes.
	FreeIdle func() bool
	// OnIdle is told what each idle look did (a place freed by itself, one that holds up a run, one that no longer does),
	// with no lock held. Nil: nobody is told.
	OnIdle func(IdleEvent)
	// OnHeld is told, with the lock held, whenever a request leaves a place held: it must only wake the idle clock. Nil:
	// nobody is told.
	OnHeld func()
	// SmallPlaces are the places of the small test runs (#3178). Nil: a small run takes its turn in the queue.
	SmallPlaces SmallPlaces
	Now         func() time.Time
	// LeaseTTL and SweepEvery default to SlotLeaseTTL and SlotSweepEvery.
	LeaseTTL   time.Duration
	SweepEvery time.Duration
}

// QueuedView is a waiting request as the order sees it.
type QueuedView struct {
	Id     string
	Holder Holder
	// Developer: the developer's own run (#2768).
	Developer bool
	// Asked is when the request began to wait.
	Asked time.Time
}

// Usage is what a held place's process tree takes.
type Usage struct {
	Cores float64
	Mem   int64
}

// HolderRef is a held place, as a measure sees it.
type HolderRef struct {
	Id         string
	Pid        int32
	PidStartMs int64
}

type slotEntry struct {
	id      string
	holder  Holder
	asked   time.Time
	granted time.Time
	// lease is when the entry is released if nobody renews it (see goneLocked for what it frees).
	lease time.Time
	// claimed: the holder's wrapper knows it holds the place (an answer said so, or it renewed). A grant that its wrapper
	// never claims is freed when its lease ends, whatever its process does: a wrapper that stopped asking is not running
	// the command.
	claimed  bool
	detached bool
	// developer: the developer's own run (#2768), queued ahead of the agents'. over: it holds its place over the ceiling,
	// because the developer chose to run anyway.
	developer bool
	over      bool
	// threads is the width the place gave its command when it was granted.
	threads int
	// idle is what the idle look knows of the place (#3063).
	idle idleState
	// A freed place (Broker.freed) keeps the entry it was held as: usage is what its command took at the last measure, and
	// ended says its owner gave it back (the command is over, or was told to).
	usage Usage
	ended bool
	// small: a small test run (#3178), in Broker.small or smallQueue. unlock gives back the place it shares with the other
	// MoltenTerms, nil when it holds none.
	small  bool
	unlock func()
}

// Broker holds the heavy-work places: first come, first served, up to the ceiling the computer allows now. It is pure
// state and a lock: the clock, the process table, the machine and the measures are given (BrokerConfig), and a waiting
// request blocks on a channel, never on a timer.
//
//   - A place is never taken back: when the ceiling drops, nothing new is granted until enough are given back. A closed
//     computer grants the first place and no more (BrokerLimits.Open).
//   - A place belongs to a process (the wrapper's, the script's shell for `molten slot acquire`). The process ending frees it
//     at the next sweep, which any request makes when the last one is older than SweepEvery, and Sweep makes at once. Where
//     the system cannot tell, the lease frees it: a wrapper renews its lease every SlotRenewEvery.
//   - A request that waits holds a lease too, renewed each time it asks again; one that stopped asking leaves the queue.
//   - A wavesrv restart loses the table: a wrapper that renews with Held set gets its place back, over the ceiling.
type Broker struct {
	cfg BrokerConfig

	lock  sync.Mutex
	token string
	seq   int
	held  []*slotEntry
	queue []*slotEntry
	// small are the small test runs that go beside the queue, smallQueue the ones that wait for a small place (#3178).
	small      []*slotEntry
	smallQueue []*slotEntry
	swept      time.Time
	cores      float64
	changed    chan struct{}
	dirty      bool
	// released remembers the ids given back for one lease: a renewal that was on its way when its place was given back
	// must not hold it again.
	released map[string]time.Time
	// freed are the places given back while their command still runs (#3063), oldest first and bounded by maxFreed. A command
	// whose place was freed never holds it again, whatever it renews: it is matched by its id and by its process.
	freed []*slotEntry
	// told are the idle places a notice says hold up a run (the setting is off), until they stop to.
	told map[string]bool
}

// MakeBroker is a Broker with no place held and nobody waiting.
func MakeBroker(cfg BrokerConfig) *Broker {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.LeaseTTL <= 0 {
		cfg.LeaseTTL = SlotLeaseTTL
	}
	if cfg.SweepEvery <= 0 {
		cfg.SweepEvery = SlotSweepEvery
	}
	if cfg.Limits == nil {
		cfg.Limits = func(float64) BrokerLimits {
			return BrokerLimits{Max: 1, Ceiling: 1, Threads: MinThreads, Open: true}
		}
	}
	// The token tells a place of this broker from one that a wavesrv of before knew: a MOLTEN_SLOT left in a terminal's
	// environment must not name another place after a restart.
	token := strconv.FormatInt(cfg.Now().UnixMilli()%46656, 36)
	return &Broker{cfg: cfg, token: token, changed: make(chan struct{}), released: map[string]time.Time{}}
}

// look is what a request reads before it takes the lock: the machine and the process table are read with no lock held.
type look struct {
	limits BrokerLimits
	// alive is set when the request sweeps.
	alive Liveness
	sweep bool
}

func (b *Broker) look(limits bool, forceSweep bool) look {
	var l look
	if limits {
		l.limits = b.cfg.Limits(b.measuredCores())
		l.limits.Ceiling = max(l.limits.Ceiling, 1)
		l.limits.Max = max(l.limits.Max, l.limits.Ceiling)
	}
	if forceSweep || b.sweepDue() {
		l.sweep = true
		if b.cfg.Liveness != nil {
			l.alive = b.cfg.Liveness()
		}
	}
	return l
}

func (b *Broker) measuredCores() float64 {
	b.lock.Lock()
	defer b.lock.Unlock()
	return b.cores
}

func (b *Broker) sweepDue() bool {
	b.lock.Lock()
	defer b.lock.Unlock()
	if len(b.held)+len(b.queue)+len(b.freed)+len(b.small)+len(b.smallQueue) == 0 {
		return false
	}
	age := b.cfg.Now().Sub(b.swept)
	return age < 0 || age >= b.cfg.SweepEvery
}

// Enter asks for a place. It never blocks: the answer is SlotGranted (the place is held), SlotWaiting (it is queued, at
// Position), SlotJoined (the request runs inside the place its Nested names), SlotBusy (NoWait, and none is free) or
// SlotRefused (Detached, on a system that cannot tell when the process ends).
func (b *Broker) Enter(req SlotRequest) SlotStatus {
	l := b.look(true, req.Detached || (req.Nested != "" && req.NestedPid > 0))
	small := b.smallReady(req)
	b.lock.Lock()
	defer b.lock.Unlock()
	now := b.cfg.Now()
	b.sweepLocked(now, l)
	defer b.settleLocked(now, l.limits)
	// A run under a command whose place was freed has no place to join: it asks for its own.
	if req.Nested != "" && !b.freedMatchLocked(req.Nested, req.NestedPid, req.NestedStartMs) {
		if e := b.heldLocked(req.Nested); e != nil {
			return b.statusLocked(e.id, SlotJoined, 0, l.limits)
		}
		// wavesrv started again and lost the place, which its owner claims again within a lease: a run under that owner
		// that queued would wait behind its own parent, which waits for it.
		if req.NestedPid > 0 && l.alive != nil && l.alive(req.NestedPid, req.NestedStartMs) == ProcessRunning {
			return b.statusLocked(req.Nested, SlotJoined, 0, l.limits)
		}
	}
	if req.Detached && (l.alive == nil || l.alive(req.Pid, req.PidStartMs) == ProcessUnknown) {
		return b.statusLocked("", SlotRefused, 0, l.limits)
	}
	if req.Held {
		return b.claimLocked(now, req, l.limits)
	}
	if req.Over {
		return b.overLocked(now, req, l.limits)
	}
	if small && !req.Detached {
		return b.enterSmallLocked(now, req, l.limits)
	}
	if req.NoWait && !(len(b.queue) == 0 && b.mayGrantLocked(l.limits)) {
		return b.statusLocked("", SlotBusy, 0, l.limits)
	}
	e := &slotEntry{id: b.mintLocked(), holder: req.Holder, asked: now, lease: now.Add(b.cfg.LeaseTTL), detached: req.Detached, developer: req.Developer}
	b.enqueueLocked(e)
	b.dirty = true
	b.grantLocked(now, l.limits)
	return b.entryStatusLocked(e, l.limits)
}

// Watch answers for a request already made once it has changed: it returns when the request's state or place differs from
// seen (the stamp of the last answer), when it holds its place, or when ctx ends. A request that waits is renewed by every
// call. An id the broker does not know is SlotGone.
func (b *Broker) Watch(ctx context.Context, id string, seen string) SlotStatus {
	for {
		st, wake := b.watchOnce(id, b.look(true, false))
		if st.State != SlotWaiting || st.Stamp != seen {
			return st
		}
		select {
		case <-wake:
		case <-ctx.Done():
			return st
		}
	}
}

// watchOnce renews the request, settles the queue and says where the request stands, with the channel that closes when
// anything changes next.
func (b *Broker) watchOnce(id string, l look) (SlotStatus, <-chan struct{}) {
	b.lock.Lock()
	defer b.lock.Unlock()
	now := b.cfg.Now()
	b.sweepLocked(now, l)
	b.renewLocked(id, now)
	b.settleLocked(now, l.limits)
	return b.idStatusLocked(id, l.limits), b.changed
}

// Acquire is Enter then Watch until the place is held: onWait is called with each state of the queue (not for the same
// place twice). A cancelled ctx leaves the queue and returns its error.
func (b *Broker) Acquire(ctx context.Context, req SlotRequest, onWait func(SlotStatus)) (SlotStatus, error) {
	st := b.Enter(req)
	for st.State == SlotWaiting {
		if onWait != nil {
			onWait(st)
		}
		next := b.Watch(ctx, st.Id, st.Stamp)
		if err := ctx.Err(); err != nil {
			b.Release(st.Id)
			return next, err
		}
		st = next
	}
	return st, nil
}

// Renew keeps the place of a holder: its lease starts again. With Held set, a place the broker lost (it started again) is
// held again under its id, over the ceiling: the command runs. Otherwise an unknown id is SlotGone.
func (b *Broker) Renew(req SlotRequest) SlotStatus {
	l := b.look(true, false)
	b.lock.Lock()
	defer b.lock.Unlock()
	now := b.cfg.Now()
	b.sweepLocked(now, l)
	defer b.settleLocked(now, l.limits)
	// The id names the place only for the process that holds it: after a restart another holder may have the same id.
	if e := b.heldLocked(req.Id); e != nil && (req.Pid == 0 || e.holder.Pid == req.Pid) {
		e.lease = now.Add(b.cfg.LeaseTTL)
		e.claimed = true
		return b.statusLocked(e.id, SlotGranted, 0, l.limits)
	}
	if req.Held {
		return b.claimLocked(now, req, l.limits)
	}
	return b.statusLocked(req.Id, SlotGone, 0, l.limits)
}

// Release gives a place back, or leaves the queue. It says whether there was one.
func (b *Broker) Release(id string) bool {
	if !b.knows(id) {
		b.forget(id)
		return false
	}
	l := b.look(true, false)
	released, done := b.release(id, l)
	if done != nil && b.cfg.Done != nil {
		b.cfg.Done(*done)
	}
	return released
}

// release gives the place back, and says which run it was when it was a run that held a place for long enough to count.
func (b *Broker) release(id string, l look) (bool, *HeavyDone) {
	b.lock.Lock()
	defer b.lock.Unlock()
	now := b.cfg.Now()
	done := b.doneLocked(id, now)
	released := b.removeLocked(id)
	b.rememberReleasedLocked(id, now)
	b.settleLocked(now, l.limits)
	return released, done
}

// doneLocked is the run of a held place: its kind, the width it ran at and how long it held the place. A command that kept
// its own width has none to tell of.
func (b *Broker) doneLocked(id string, now time.Time) *HeavyDone {
	e := b.heldLocked(id)
	if e == nil || e.small || e.holder.Wide || e.threads <= 0 || e.granted.IsZero() {
		return nil
	}
	return &HeavyDone{Kind: e.holder.Kind, Threads: e.threads, Ms: now.Sub(e.granted).Milliseconds()}
}

// forget remembers the id of a release that found nothing: a wavesrv that started again does not know the place its
// wrapper gives back, and a renewal of that wrapper may follow.
func (b *Broker) forget(id string) {
	b.lock.Lock()
	defer b.lock.Unlock()
	b.endFreedLocked(id)
	b.rememberReleasedLocked(id, b.cfg.Now())
}

// maxReleased bounds what is remembered: a lease is long, and ids are cheap.
const maxReleased = 1024

func (b *Broker) rememberReleasedLocked(id string, now time.Time) {
	if id == "" {
		return
	}
	for old, at := range b.released {
		if now.Sub(at) >= b.cfg.LeaseTTL || now.Sub(at) < 0 {
			delete(b.released, old)
		}
	}
	if len(b.released) >= maxReleased {
		clear(b.released)
	}
	b.released[id] = now
}

func (b *Broker) wasReleasedLocked(id string, now time.Time) bool {
	at, ok := b.released[id]
	return ok && now.Sub(at) >= 0 && now.Sub(at) < b.cfg.LeaseTTL
}

// Sweep frees the places and the queue spots whose process ended, and those whose lease ran out, now. Requests do it when
// the last sweep is older than SweepEvery; a test calls it after it changed what its fake liveness says.
func (b *Broker) Sweep() {
	l := b.look(true, true)
	b.lock.Lock()
	defer b.lock.Unlock()
	now := b.cfg.Now()
	b.sweepLocked(now, l)
	b.settleLocked(now, l.limits)
}

// Heavy is what the places hold and the queue waits for, with what the held ones take: the rows of `molten resources`
// and the cores the ceiling leaves out of the outside work.
func (b *Broker) Heavy() HeavyWork {
	// The limits are read only when somebody waits: a place freed by the sweep is then granted. With none waiting the
	// machine is not read at all, and Heavy stays cheap.
	refs := b.heldRefs(b.look(b.hasQueue(), false))
	refs = append(refs, b.freedRefs()...)
	var usage map[string]Usage
	if b.cfg.Measure != nil && len(refs) > 0 {
		usage = b.cfg.Measure(refs)
	}
	return b.heavyRows(usage)
}

// heldRefs sweeps, settles the queue and says which places are held, for the measure.
func (b *Broker) heldRefs(l look) []HolderRef {
	b.lock.Lock()
	defer b.lock.Unlock()
	now := b.cfg.Now()
	b.sweepLocked(now, l)
	b.settleLocked(now, l.limits)
	return b.refsLocked()
}

// refsLocked are the processes of the places held now, the small ones included.
func (b *Broker) refsLocked() []HolderRef {
	refs := make([]HolderRef, 0, len(b.held)+len(b.small))
	for _, list := range [][]*slotEntry{b.held, b.small} {
		for _, e := range list {
			refs = append(refs, HolderRef{Id: e.id, Pid: e.holder.Pid, PidStartMs: e.holder.PidStartMs})
		}
	}
	return refs
}

// heavyRows lists the held places with what they take, and the queue, and keeps the cores of the places for the ceiling.
func (b *Broker) heavyRows(usage map[string]Usage) HeavyWork {
	b.lock.Lock()
	defer b.lock.Unlock()
	work := HeavyWork{}
	now := b.cfg.Now()
	for _, e := range b.held {
		run := b.runNowLocked(e, now)
		if u, ok := usage[e.id]; ok {
			run.Cores, run.Mem = u.Cores, u.Mem
			work.Cores += u.Cores
		}
		work.Holders = append(work.Holders, run)
	}
	b.smallRowsLocked(usage, &work)
	b.cores = work.Cores
	for i, e := range b.queue {
		run := heavyRun(e)
		run.Since = e.asked.UnixMilli()
		run.Position = i + 1
		work.Queued = append(work.Queued, run)
	}
	for _, e := range b.freed {
		if u, ok := usage[e.id]; ok {
			e.usage = u
		}
	}
	work.Freed = b.freedRowsLocked()
	return work
}

// knows tells whether a place is held or a request queued under id: a release of an unknown one reads nothing.
func (b *Broker) knows(id string) bool {
	b.lock.Lock()
	defer b.lock.Unlock()
	if b.heldLocked(id) != nil {
		return true
	}
	e, _ := b.queuedLocked(id)
	return e != nil
}

func (b *Broker) hasQueue() bool {
	b.lock.Lock()
	defer b.lock.Unlock()
	return len(b.queue)+len(b.smallQueue) > 0
}

func heavyRun(e *slotEntry) HeavyRun {
	return HeavyRun{Id: e.id, Small: e.small, Agent: e.holder.Agent, Subagent: e.holder.Subagent, Ticket: e.holder.Ticket, Kind: e.holder.Kind, Branch: e.holder.Branch,
		WorkspaceId: e.holder.WorkspaceId, Over: e.over, Dir: e.holder.Dir, Finishing: e.holder.Finishing, Developer: e.developer}
}

func (b *Broker) mintLocked() string {
	b.seq++
	return "s" + strconv.Itoa(b.seq) + "-" + b.token
}

func (b *Broker) heldLocked(id string) *slotEntry {
	if id == "" {
		return nil
	}
	for _, list := range [][]*slotEntry{b.held, b.small} {
		for _, e := range list {
			if e.id == id {
				return e
			}
		}
	}
	return nil
}

func (b *Broker) queuedLocked(id string) (*slotEntry, int) {
	for _, list := range [][]*slotEntry{b.queue, b.smallQueue} {
		for i, e := range list {
			if e.id == id {
				return e, i + 1
			}
		}
	}
	return nil, 0
}

// claimLocked holds again the place of a holder that renews after the broker lost its table. The place is granted over
// the ceiling: the command runs, and a place that runs is never taken back.
func (b *Broker) claimLocked(now time.Time, req SlotRequest, limits BrokerLimits) SlotStatus {
	id := req.Id
	if b.wasReleasedLocked(id, now) || b.freedMatchLocked(id, req.Holder.Pid, req.Holder.PidStartMs) {
		return b.statusLocked(id, SlotGone, 0, limits)
	}
	if !validSlotId(id) || b.heldLocked(id) != nil {
		id = b.mintLocked()
	} else if e, _ := b.queuedLocked(id); e != nil {
		id = b.mintLocked()
	}
	e := &slotEntry{id: id, holder: req.Holder, asked: now, granted: now, lease: now.Add(b.cfg.LeaseTTL), claimed: true, detached: req.Detached, threads: limits.Threads}
	if req.Small {
		b.claimSmallLocked(e)
	} else {
		b.held = append(b.held, e)
	}
	b.dirty = true
	return b.statusLocked(e.id, SlotGranted, 0, limits)
}

func validSlotId(id string) bool {
	return len(id) > 1 && len(id) <= 32 && strings.HasPrefix(id, "s") && !strings.ContainsAny(id, " \t\r\n")
}

// renewLocked starts the lease of a request again, and marks a held place as claimed: the wrapper knows it has it.
func (b *Broker) renewLocked(id string, now time.Time) {
	if e := b.heldLocked(id); e != nil {
		e.lease = now.Add(b.cfg.LeaseTTL)
		e.claimed = true
		return
	}
	if e, _ := b.queuedLocked(id); e != nil {
		e.lease = now.Add(b.cfg.LeaseTTL)
	}
}

func (b *Broker) removeLocked(id string) bool {
	for _, list := range []*[]*slotEntry{&b.held, &b.queue, &b.small, &b.smallQueue} {
		if i := slices.IndexFunc(*list, func(e *slotEntry) bool { return e.id == id }); i >= 0 {
			(*list)[i].unlockSmall()
			*list = slices.Delete(*list, i, i+1)
			b.dirty = true
			return true
		}
	}
	return false
}

// mayGrantLocked: another place may be held. The ceiling allows it, and the computer is open, except for the first place:
// a closed computer (loaded, critical memory, a warning with no room for one more run) holds back what comes beyond one
// heavy run, never the one, so that work never stops for good and a queue never stays stuck with no place in use.
func (b *Broker) mayGrantLocked(limits BrokerLimits) bool {
	return len(b.held) < limits.Ceiling && (limits.Open || len(b.held) == 0)
}

// grantLocked hands the places to the queue, in the order Order gives (first come first served without one), while
// mayGrantLocked says so.
func (b *Broker) grantLocked(now time.Time, limits BrokerLimits) {
	b.orderLocked()
	for len(b.queue) > 0 && b.mayGrantLocked(limits) {
		e := b.queue[0]
		b.queue = slices.Delete(b.queue, 0, 1)
		e.granted = now
		e.threads = limits.Threads
		e.lease = now.Add(b.cfg.LeaseTTL)
		e.claimed = false
		b.held = append(b.held, e)
		b.dirty = true
		if b.cfg.OnGrant != nil {
			b.cfg.OnGrant(queuedView(e))
		}
		b.orderLocked()
	}
}

func queuedView(e *slotEntry) QueuedView {
	return QueuedView{Id: e.id, Holder: e.holder, Developer: e.developer, Asked: e.asked}
}

// orderLocked puts the queue in the order Order gives. An order that is not a permutation of the queue is ignored, and a
// panic in it leaves the queue as it was: the broker never stops granting because of the order.
func (b *Broker) orderLocked() {
	if b.cfg.Order == nil || len(b.queue) < 2 {
		return
	}
	views := make([]QueuedView, len(b.queue))
	for i, e := range b.queue {
		views[i] = queuedView(e)
	}
	order := b.callOrder(views)
	if len(order) != len(b.queue) {
		return
	}
	seen := make([]bool, len(b.queue))
	for _, at := range order {
		if at < 0 || at >= len(b.queue) || seen[at] {
			return
		}
		seen[at] = true
	}
	sorted := make([]*slotEntry, len(b.queue))
	changed := false
	for i, at := range order {
		sorted[i] = b.queue[at]
		changed = changed || at != i
	}
	if changed {
		b.queue = sorted
		b.dirty = true
	}
}

func (b *Broker) callOrder(views []QueuedView) (order []int) {
	defer func() {
		if recover() != nil {
			order = nil
		}
	}()
	return b.cfg.Order(views)
}

// Use installs the order, the grant note and the change note of a broker made before they existed (the default one).
func (b *Broker) Use(order func(queue []QueuedView) []int, onGrant func(granted QueuedView), onChange func()) {
	b.lock.Lock()
	defer b.lock.Unlock()
	b.cfg.Order, b.cfg.OnGrant, b.cfg.OnChange = order, onGrant, onChange
}

// UseIdle installs the note of what an idle look did and the wake of the idle clock in a broker made before they existed
// (the default one).
func (b *Broker) UseIdle(onIdle func(IdleEvent), onHeld func()) {
	b.lock.Lock()
	defer b.lock.Unlock()
	b.cfg.OnIdle, b.cfg.OnHeld = onIdle, onHeld
}

// Waiting is the requests that wait, in the order they will be granted, read without sweeping or granting anything.
func (b *Broker) Waiting() []QueuedView {
	b.lock.Lock()
	defer b.lock.Unlock()
	rtn := make([]QueuedView, len(b.queue))
	for i, e := range b.queue {
		rtn[i] = queuedView(e)
	}
	return rtn
}

// settleLocked grants what can be granted and wakes the requests that wait if anything changed.
func (b *Broker) settleLocked(now time.Time, limits BrokerLimits) {
	b.grantLocked(now, limits)
	b.grantSmallLocked(now, limits)
	if len(b.held) > 0 && b.cfg.OnHeld != nil {
		b.cfg.OnHeld()
	}
	if !b.dirty {
		return
	}
	b.dirty = false
	close(b.changed)
	b.changed = make(chan struct{})
	if b.cfg.OnChange != nil {
		b.cfg.OnChange()
	}
}

// sweepLocked frees what ended, when the request asked for a sweep.
func (b *Broker) sweepLocked(now time.Time, l look) {
	if !l.sweep {
		return
	}
	b.swept = now
	sweep := func(list []*slotEntry, held bool) []*slotEntry {
		return slices.DeleteFunc(list, func(e *slotEntry) bool {
			if !b.goneLocked(e, now, l.alive, held) {
				return false
			}
			e.unlockSmall()
			b.dirty = true
			return true
		})
	}
	b.held, b.queue = sweep(b.held, true), sweep(b.queue, false)
	b.small, b.smallQueue = sweep(b.small, true), sweep(b.smallQueue, false)
	if b.sweepFreedLocked(l.alive) {
		b.dirty = true
	}
}

// goneLocked: an entry whose process ended is gone. Otherwise its lease decides, for what the process cannot say:
//   - a request in the queue that stopped asking is gone, its process running or not;
//   - a grant its wrapper never claimed is gone for the same reason;
//   - a place that runs is kept while its process runs, however late its renewals are (a computer that slept renews late);
//   - a place whose process the system cannot see at all is released by its lease alone, but a script's place, which
//     nobody renews, never is (a system that cannot see its process does not hold a place for it);
//   - a process table that could not be read this time says nothing of anybody: the places stay.
func (b *Broker) goneLocked(e *slotEntry, now time.Time, alive Liveness, held bool) bool {
	state := ProcessUnknown
	if alive != nil && e.holder.Pid > 0 {
		state = alive(e.holder.Pid, e.holder.PidStartMs)
	}
	if state == ProcessEnded {
		return true
	}
	if now.Before(e.lease) {
		return false
	}
	if !held || !e.claimed {
		return true
	}
	return state == ProcessUnknown && !e.detached
}

// entryStatusLocked is where an entry stands now, and marks a held place as claimed: the answer tells its wrapper.
func (b *Broker) entryStatusLocked(e *slotEntry, limits BrokerLimits) SlotStatus {
	if b.heldLocked(e.id) != nil {
		e.claimed = true
		return b.statusLocked(e.id, SlotGranted, 0, limits)
	}
	_, position := b.queuedLocked(e.id)
	return b.statusLocked(e.id, SlotWaiting, position, limits)
}

func (b *Broker) idStatusLocked(id string, limits BrokerLimits) SlotStatus {
	if b.heldLocked(id) != nil {
		return b.entryStatusLocked(b.heldLocked(id), limits)
	}
	if e, _ := b.queuedLocked(id); e != nil {
		return b.entryStatusLocked(e, limits)
	}
	return b.statusLocked(id, SlotGone, 0, limits)
}

// Status is where a request stands now, read without waiting and without renewing it: a wrapper that only looks does not
// keep a place alive, and does not claim one.
func (b *Broker) Status(id string) SlotStatus {
	l := b.look(true, false)
	b.lock.Lock()
	defer b.lock.Unlock()
	now := b.cfg.Now()
	b.sweepLocked(now, l)
	defer b.settleLocked(now, l.limits)
	b.grantLocked(now, l.limits)
	if e := b.heldLocked(id); e != nil {
		return b.statusLocked(id, SlotGranted, 0, l.limits)
	}
	if _, position := b.queuedLocked(id); position > 0 {
		return b.statusLocked(id, SlotWaiting, position, l.limits)
	}
	return b.statusLocked(id, SlotGone, 0, l.limits)
}

func (b *Broker) statusLocked(id string, state string, position int, limits BrokerLimits) SlotStatus {
	e := b.heldLocked(id)
	if e == nil {
		e, _ = b.queuedLocked(id)
	}
	if e != nil && e.small {
		return b.smallStatusLocked(id, state, position, limits)
	}
	st := SlotStatus{
		Id: id, State: state, Position: position, Stamp: slotStamp(state, position),
		InUse: len(b.held), Ceiling: limits.Ceiling, Max: limits.Max, Open: limits.Open, Reason: limits.Reason,
		Holders: []HeavyRun{},
	}
	if state == SlotGranted || state == SlotJoined {
		st.Threads = limits.Threads
	}
	for _, e := range b.held {
		st.Holders = append(st.Holders, heavyRun(e))
	}
	return st
}
