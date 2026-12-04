// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"context"
	"errors"
	"os/exec"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// Heavy work wavesrv starts itself (#2768, FR-SHELL-161): the local CI's lanes and the builds ask the broker for a place
// as `molten slot run` does, but from inside the process. There is no wrapper to renew the lease or to tell when the
// command ends, so a Held does both: it renews its own place while it is held, and gives it back when the work ends.

// ErrNoPlace: the broker did not grant a place (a request that did not wait found none free, or the system refused it).
var ErrNoPlace = errors.New("no heavy-work place was granted")

// Places is what wavesrv's own heavy work asks of a broker. *Broker is it; a test may give another.
type Places interface {
	Enter(req SlotRequest) SlotStatus
	Watch(ctx context.Context, id string, seen string) SlotStatus
	Renew(req SlotRequest) SlotStatus
	Release(id string) bool
	Attach(id string, pid int32, startMs int64) bool
	Probe() (SlotStatus, bool)
}

// Held is a place held for work of wavesrv's own. Release gives it back, once; the work that runs under it never outlives
// that call without the place being given back by the process sweep (Attach) or the lease.
type Held struct {
	places Places
	// joined: the work runs inside a place that somebody else holds (a request nested in MOLTEN_SLOT): nothing is
	// renewed and nothing is released.
	joined  bool
	threads int
	over    bool

	lock   sync.Mutex
	id     string
	holder Holder

	stop    chan struct{}
	stopped chan struct{}
	ticker  *time.Ticker
	once    sync.Once
}

// Id is the place's name: the value of MOLTEN_SLOT for the work that runs under it.
func (h *Held) Id() string {
	h.lock.Lock()
	defer h.lock.Unlock()
	return h.id
}

// Threads is the width of the work that runs under the place (GOMAXPROCS, VITEST_MAX_WORKERS).
func (h *Held) Threads() int {
	return h.threads
}

// Over says the place was granted over the ceiling, because the developer chose to run anyway.
func (h *Held) Over() bool {
	return h.over
}

// Joined says the work runs inside a place held by somebody else.
func (h *Held) Joined() bool {
	return h.joined
}

// AttachProcess names the process that runs under the place: it ending frees the place, and its tree is what the place is
// measured by (`molten resources`, the companion's block). A joined place is its holder's, not this work's.
func (h *Held) AttachProcess(pid int32) {
	if h.joined || pid <= 0 {
		return
	}
	var start int64
	if table, err := proctree.Read(); err == nil && table != nil {
		if p := table.Get(pid); p != nil {
			start = p.StartMs
		}
	}
	h.lock.Lock()
	h.holder.Pid, h.holder.PidStartMs = pid, start
	id := h.id
	h.lock.Unlock()
	h.places.Attach(id, pid, start)
}

// Release gives the place back and stops renewing it. It is safe to call twice and from a defer.
func (h *Held) Release() {
	h.once.Do(func() {
		if h.stop != nil {
			close(h.stop)
			<-h.stopped
		}
		if h.ticker != nil {
			h.ticker.Stop()
		}
		if !h.joined {
			h.places.Release(h.Id())
		}
	})
}

// keep renews the place until Release: the lease that frees a place whose process nobody can see is renewed as a wrapper
// would. A place the broker lost is held again over the ceiling, since the work under it runs.
func (h *Held) keep(ticks <-chan time.Time) {
	defer close(h.stopped)
	defer func() {
		panichandler.PanicHandler("molten:resources:keep", recover())
	}()
	for {
		select {
		case <-h.stop:
			return
		case <-ticks:
			h.lock.Lock()
			req := SlotRequest{Holder: h.holder, Id: h.id, Held: true}
			h.lock.Unlock()
			st := h.places.Renew(req)
			if st.Id != "" {
				h.lock.Lock()
				h.id = st.Id
				h.lock.Unlock()
			}
		}
	}
}

// Take asks for a place and waits for it: onWait is told each state of the queue while the request waits. Cancelling ctx
// leaves the queue and returns its error. A request nested in a place that is held (req.Nested) runs inside that place and
// waits for nothing. Where the request is the developer's own (req.Developer), it is queued ahead of the agents'; with req.Over
// it is granted at once, over the ceiling.
func Take(ctx context.Context, places Places, req SlotRequest, onWait func(SlotStatus)) (*Held, error) {
	ticker := time.NewTicker(SlotRenewEvery)
	held, err := take(ctx, places, req, onWait, ticker.C)
	if err != nil || held.joined {
		ticker.Stop()
		return held, err
	}
	held.ticker = ticker
	return held, nil
}

func take(ctx context.Context, places Places, req SlotRequest, onWait func(SlotStatus), ticks <-chan time.Time) (*Held, error) {
	for {
		st := places.Enter(req)
		for st.State == SlotWaiting {
			if onWait != nil {
				onWait(st)
			}
			// A request that waits is renewed by each ask: the longest wait of one ask is SlotPollWait, so a queue spot never
			// runs out its lease while the work waits.
			waitCtx, cancel := context.WithTimeout(ctx, SlotPollWait)
			next := places.Watch(waitCtx, st.Id, st.Stamp)
			cancel()
			if err := ctx.Err(); err != nil {
				places.Release(st.Id)
				return nil, err
			}
			st = next
		}
		switch st.State {
		case SlotGranted:
			held := &Held{
				places: places, threads: st.Threads, over: req.Over, id: st.Id, holder: req.Holder,
				stop: make(chan struct{}), stopped: make(chan struct{}),
			}
			go held.keep(ticks)
			return held, nil
		case SlotJoined:
			return &Held{places: places, joined: true, threads: st.Threads, id: st.Id, holder: req.Holder}, nil
		case SlotGone:
			// The broker lost the request (a restart, a lease that ran out while the work was cut off): ask again.
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			continue
		}
		return nil, ErrNoPlace
	}
}

// LowerPriorityOf lowers the priority of the process group pgid, a command wavesrv started in a session of its own, so that
// what it runs is politer than the developer's own apps. Where the system cannot, it says ErrNoPriority and the command
// runs as it is: nothing fails because of it.
func LowerPriorityOf(pgid int32) error {
	return systemPlatform().lowerPriorityOf(pgid)
}

// StartPolitely arranges, before cmd starts, that it runs politer than the developer's own apps from its first instruction,
// and says whether it did. LowerPriorityOf, once the command runs, stays the backstop for a system where this cannot.
func StartPolitely(cmd *exec.Cmd) bool {
	return systemPlatform().startPolitely(cmd)
}

// StopWithHolder arranges, before cmd starts, that it stops when this process dies, where the system can (Linux), and says
// whether it did. A command left running where the system cannot (macOS) is listed outside the queue, never stopped.
func StopWithHolder(cmd *exec.Cmd) bool {
	return systemPlatform().stopWithHolder(cmd)
}
