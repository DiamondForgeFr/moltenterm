// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"slices"
	"sync"
	"time"
)

// SlotLimitsAge is how long a look at the computer serves the slots: the requests that wait ask again whenever the queue
// moves, and the machine is not read for each.
const SlotLimitsAge = time.Second

// DefaultBroker holds wavesrv's heavy-work places. It reads what the computer takes through Default, and Default lists its
// holders and its queue (`molten resources`, the companion's block).
var DefaultBroker = MakeBroker(BrokerConfig{
	Limits:      Default.limitsOf(SlotLimitsAge),
	Liveness:    func() Liveness { return Default.src.platform.liveness() },
	Measure:     defaultMeasurer.Measure,
	Cpu:         defaultMeasurer.Readings,
	FreeIdle:    func() bool { return !Default.SettingsNow().FreeIdleOff },
	SmallPlaces: SystemSmallPlaces(),
	Done: func(done HeavyDone) {
		if learner := Default.Learner(); learner != nil && Default.src.platform.supported() {
			learner.NoteRun(done)
		}
	},
})

var defaultMeasurer = SystemMeasurer()

func init() {
	Default.UseHeavy(DefaultBroker.Heavy)
	Default.UseFreed(DefaultBroker.FreedRuns)
}

// limitsOf is what the slots read: the budget's places, their width and whether the computer is open, from one look at the
// machine at most every age, and with the developer's settings of that moment (#2773). The heavy commands outside the queue
// (#2771) are counted in the ceiling from the last look at them, which a request makes again when it is older than
// OutsideSweepAge.
func (r *Reader) limitsOf(age time.Duration) func(cores float64) BrokerLimits {
	var lock sync.Mutex
	var at time.Time
	var last BrokerLimits
	var has bool
	return func(cores float64) BrokerLimits {
		lock.Lock()
		defer lock.Unlock()
		now := r.src.now()
		if has && now.Sub(at) >= 0 && now.Sub(at) < age {
			return last
		}
		outside := append(slices.Clone(r.outsideRecent()), r.freedNow()...)
		view := Budget(Inputs{At: now.UnixMilli(), Machine: r.Machine(), Heavy: HeavyWork{Cores: cores, Outside: outside}, Settings: r.SettingsNow()})
		last = BrokerLimits{Max: view.Slots.Max, Ceiling: view.Slots.Ceiling, Threads: view.Slots.Threads, Open: view.Slots.Open, Reason: view.Slots.Reason,
			MemoryCritical: MemoryCritical(view.Machine)}
		at, has = now, true
		return last
	}
}
