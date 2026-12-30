// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"time"
)

// Small test runs beside the queue (#3178, FR-SHELL-161). The heavy-work places keep a computer from crashing under full
// suites; a run on one or two test files (jobline.SmallTest says which) takes seconds and is not what they are for. It takes
// a small place instead: MaxSmallRuns of them on the whole computer, SmallThreads wide, at the same low priority. One more
// waits for a small place, first come first served, never behind the full suites.
//
// The small places are the broker's as the heavy ones are: they belong to a process, whose end frees them at the next sweep,
// and a lease. Two things differ. Each is also a lock on a file that every MoltenTerm of this user shares (SmallPlaces),
// since each version that runs has a broker of its own and the limit is the computer's: the system drops the lock of a
// wavesrv that dies. And while the memory is at a critical level (MemoryCritical) none starts beside the queue: a small run
// starts then only when nothing heavy runs or waits.

const (
	// MaxSmallRuns is how many small runs go at once on the whole computer, SmallThreads the widest one is.
	MaxSmallRuns = 2
	SmallThreads = 2
	// SmallPollWait is SlotPollWait for a request that waits for a small place: another MoltenTerm that gives one back wakes
	// nobody here.
	SmallPollWait = 2 * time.Second

	// The files of the small places, in the user's cache folder: every version must use the same ones.
	smallPlacesDir = "small-runs"
	smallProbeFile = "probe.lock"
)

// SmallPlaces are the small places as every MoltenTerm on this computer shares them.
type SmallPlaces interface {
	// Ready says whether the places can be shared here. A small run takes its turn in the queue otherwise.
	Ready() bool
	// TryLock takes a free place, and returns what gives it back. It never waits.
	TryLock() (unlock func(), ok bool)
}

// SmallPlacesIn are the places whose files are in dir; "" is a folder nobody can share.
func SmallPlacesIn(dir string) SmallPlaces {
	return smallFiles{dir: dir}
}

// SystemSmallPlaces are the ones of this user.
func SystemSmallPlaces() SmallPlaces {
	dir, err := os.UserCacheDir()
	if err != nil || dir == "" {
		return SmallPlacesIn("")
	}
	return SmallPlacesIn(filepath.Join(dir, "moltenterm", smallPlacesDir))
}

type smallFiles struct {
	dir string
}

func (f smallFiles) Ready() bool {
	if f.dir == "" || os.MkdirAll(f.dir, 0o700) != nil {
		return false
	}
	unlock, taken, err := lockFile(filepath.Join(f.dir, smallProbeFile))
	if unlock != nil {
		unlock()
	}
	return err == nil || taken
}

func (f smallFiles) TryLock() (func(), bool) {
	for i := 1; i <= MaxSmallRuns; i++ {
		if unlock, _, err := lockFile(filepath.Join(f.dir, "small-"+strconv.Itoa(i)+".lock")); err == nil {
			return unlock, true
		}
	}
	return nil, false
}

// MemoryCritical: the memory is at a critical level, by the system's word or because less than the floor is available.
func MemoryCritical(m Machine) bool {
	return m.Pressure == PressureCritical || MemoryShort(m)
}

func (b *Broker) smallReady(req SlotRequest) bool {
	return req.Small && b.cfg.SmallPlaces != nil && b.cfg.SmallPlaces.Ready()
}

func (b *Broker) enterSmallLocked(now time.Time, req SlotRequest, limits BrokerLimits) SlotStatus {
	e := &slotEntry{id: b.mintLocked(), holder: req.Holder, asked: now, lease: now.Add(b.cfg.LeaseTTL), small: true}
	b.smallQueue = append(b.smallQueue, e)
	b.grantSmallLocked(now, limits)
	if req.NoWait && !slices.Contains(b.small, e) {
		b.removeLocked(e.id)
		return b.smallStatusLocked("", SlotBusy, 0, limits)
	}
	b.dirty = true
	return b.entryStatusLocked(e, limits)
}

// maySmallLocked: one more small run may start. Limits that were not read (a zero ceiling) grant nothing.
func (b *Broker) maySmallLocked(limits BrokerLimits) bool {
	if limits.Ceiling < 1 || len(b.small) >= MaxSmallRuns {
		return false
	}
	return !limits.MemoryCritical || len(b.held)+len(b.queue)+len(b.small) == 0
}

func (b *Broker) grantSmallLocked(now time.Time, limits BrokerLimits) {
	for len(b.smallQueue) > 0 && b.maySmallLocked(limits) {
		unlock, ok := b.cfg.SmallPlaces.TryLock()
		if !ok {
			return
		}
		e := b.smallQueue[0]
		b.smallQueue = slices.Delete(b.smallQueue, 0, 1)
		e.granted, e.lease, e.claimed, e.unlock = now, now.Add(b.cfg.LeaseTTL), false, unlock
		b.small = append(b.small, e)
		b.dirty = true
	}
}

// claimSmallLocked holds again the place of a small run after the broker lost its table. The run goes on, so it is listed
// even when another MoltenTerm took its place meanwhile.
func (b *Broker) claimSmallLocked(e *slotEntry) {
	e.small = true
	if b.cfg.SmallPlaces != nil {
		if unlock, ok := b.cfg.SmallPlaces.TryLock(); ok {
			e.unlock = unlock
		}
	}
	b.small = append(b.small, e)
}

func (e *slotEntry) unlockSmall() {
	if e.unlock != nil {
		e.unlock()
		e.unlock = nil
	}
}

// smallStatusLocked is statusLocked for a small run: the places, the width and who holds them are the small ones'.
func (b *Broker) smallStatusLocked(id string, state string, position int, limits BrokerLimits) SlotStatus {
	st := SlotStatus{
		Id: id, State: state, Position: position, Stamp: slotStamp(state, position), Small: true,
		InUse: len(b.small), Ceiling: MaxSmallRuns, Max: MaxSmallRuns, Open: !limits.MemoryCritical,
		Holders: []HeavyRun{},
	}
	if limits.MemoryCritical {
		st.Reason = ReasonMachineBusy
		st.Stamp += ":" + CauseMemory
	}
	if state == SlotGranted || state == SlotJoined {
		st.Threads = SmallThreads
	}
	for _, e := range b.small {
		st.Holders = append(st.Holders, heavyRun(e))
	}
	return st
}

// smallRowsLocked lists the small runs and the ones that wait, with what the running ones take.
func (b *Broker) smallRowsLocked(usage map[string]Usage, work *HeavyWork) {
	for _, e := range b.small {
		run := heavyRun(e)
		run.Since = e.granted.UnixMilli()
		if u, ok := usage[e.id]; ok {
			run.Cores, run.Mem = u.Cores, u.Mem
			// A small run is MoltenTerm's own work: it lowers no ceiling of the heavy places.
			work.Cores += u.Cores
		}
		work.Small = append(work.Small, run)
	}
	for i, e := range b.smallQueue {
		run := heavyRun(e)
		run.Since, run.Position = e.asked.UnixMilli(), i+1
		work.SmallQueued = append(work.SmallQueued, run)
	}
}
