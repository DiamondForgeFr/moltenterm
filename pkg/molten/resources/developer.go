// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"slices"
	"time"
)

// The developer's own heavy runs (#2768, FR-SHELL-161). A run the developer starts from a window (the local CI, a build)
// never queues silently behind the agents': it goes ahead of them in the queue, and when every place is taken the window
// asks once, then either waits at the head of the queue or runs anyway, one place over the ceiling. Nothing here refuses
// and nothing takes a place back.

// enqueueLocked puts a request in line. The developer's own go ahead of the agents', in the order they asked; the agents'
// keep the order they asked in.
func (b *Broker) enqueueLocked(e *slotEntry) {
	if !e.developer {
		b.queue = append(b.queue, e)
		return
	}
	at := len(b.queue)
	for i, other := range b.queue {
		if !other.developer {
			at = i
			break
		}
	}
	b.queue = slices.Insert(b.queue, at, e)
}

// overLocked holds a place for a run the developer chose to run anyway: now, over the ceiling and while the computer is
// busy. It is queued behind nobody. A place that is over the ceiling counts as held, so the places the ceiling allows are
// granted again only once enough are given back.
func (b *Broker) overLocked(now time.Time, req SlotRequest, limits BrokerLimits) SlotStatus {
	e := &slotEntry{
		id: b.mintLocked(), holder: req.Holder, asked: now, granted: now, lease: now.Add(b.cfg.LeaseTTL),
		claimed: true, detached: req.Detached, developer: true, over: true, threads: limits.Threads,
	}
	b.held = append(b.held, e)
	b.dirty = true
	return b.statusLocked(e.id, SlotGranted, 0, limits)
}

// Probe says whether a run of the developer's would get a place at once, and where the places are: nothing is queued or
// held by asking. A window asks it before it starts a run, to ask the developer instead of letting the run wait.
func (b *Broker) Probe() (SlotStatus, bool) {
	l := b.look(true, false)
	b.lock.Lock()
	defer b.lock.Unlock()
	now := b.cfg.Now()
	b.sweepLocked(now, l)
	defer b.settleLocked(now, l.limits)
	b.grantLocked(now, l.limits)
	free := b.mayGrantLocked(l.limits) && len(b.queue) == 0
	state := SlotBusy
	if free {
		state = SlotGranted
	}
	return b.statusLocked("", state, 0, l.limits), free
}

// Attach names the process that runs under a place held for wavesrv's own work (the local CI's jobs, a build): the places
// of a command that wavesrv starts itself have no wrapper to say it. The process ending then frees the place at the next
// sweep, and its tree is what the place is measured by. It says whether the place was held.
func (b *Broker) Attach(id string, pid int32, startMs int64) bool {
	b.lock.Lock()
	defer b.lock.Unlock()
	e := b.heldLocked(id)
	if e == nil {
		return false
	}
	e.holder.Pid, e.holder.PidStartMs = pid, startMs
	return true
}
