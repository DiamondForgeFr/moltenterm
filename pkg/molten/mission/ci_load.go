// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/tune"
)

// What a run reads of this computer while it ran (#2983, FR-MC-052): the tune of the budget proposes a number of slots or of
// kept cores from the load the last runs went through, and the system's settings from the scanners that were among the
// heaviest processes. The run takes its looks at the moments it already has (its start, the end of each of its local jobs,
// its end), never on a timer, and keeps them in its own record: the tune reads the runs, there is no second store.

// CiRunLoad is what a run read of this computer. Looks counts the looks that were taken.
type CiRunLoad struct {
	Looks int `json:"looks"`
	// Pressure is the worst memory pressure of the looks (resources.Pressure*), "unknown" when none could be read.
	Pressure string `json:"pressure,omitempty"`
	// Loaded: the computer was judged loaded at one of the looks; PerCore is the highest load per core seen.
	Loaded  bool    `json:"loaded,omitempty"`
	PerCore float64 `json:"percore,omitempty"`
	// Held is the most heavy-work places held at one look (the runs of others included).
	Held int `json:"held,omitempty"`
	// Scanned: the process table was read at the start and at the end, and Slowed are the classes of system scanner (tune.Scan*)
	// that were among the ten heaviest processes between the two.
	Scanned bool     `json:"scanned,omitempty"`
	Slowed  []string `json:"slowed,omitempty"`
}

// CiLook is one look at this computer.
type CiLook struct {
	Pressure string
	Loaded   bool
	PerCore  float64
	Held     int
}

// CiLoader looks at this computer for a run. Scan reads the process table (false: it could not be read here).
type CiLoader struct {
	Look func() CiLook
	Scan func() (tune.Look, bool)
}

// UseLoad makes each run record what it read of this computer. Without it a run records none.
func (c *Ci) UseLoad(loader CiLoader) {
	c.loader = &loader
}

// SystemLoader reads the machine through the Reader and the heavy-work broker of wavesrv, and the process table on the system
// whose scanners the tune knows.
func SystemLoader() CiLoader {
	reader := resources.Default
	return CiLoader{
		Look: func() CiLook {
			m := reader.Machine()
			look := CiLook{Pressure: m.Pressure, Loaded: m.Loaded, Held: len(resources.DefaultBroker.Heavy().Holders)}
			if m.PerCore != nil {
				look.PerCore = *m.PerCore
			}
			return look
		},
		Scan: func() (tune.Look, bool) { return tune.ReadPs(reader.Machine().System) },
	}
}

type ciLoadWatch struct {
	loader *CiLoader
	lock   sync.Mutex
	load   CiRunLoad
	before tune.Look
	has    bool
}

// watchLoad takes the first look of a run. nil when no loader is set: the methods of a nil watch do nothing.
func (c *Ci) watchLoad() *ciLoadWatch {
	if c.loader == nil || c.loader.Look == nil {
		return nil
	}
	w := &ciLoadWatch{loader: c.loader}
	w.look()
	if c.loader.Scan != nil {
		w.before, w.has = c.loader.Scan()
	}
	return w
}

func pressureRank(pressure string) int {
	switch pressure {
	case resources.PressureCritical:
		return 3
	case resources.PressureWarn:
		return 2
	case resources.PressureNormal:
		return 1
	case resources.PressureUnknown:
		return 0
	}
	return -1
}

func (w *ciLoadWatch) look() {
	if w == nil {
		return
	}
	look := w.loader.Look()
	w.lock.Lock()
	defer w.lock.Unlock()
	w.load.Looks++
	if pressureRank(look.Pressure) > pressureRank(w.load.Pressure) {
		w.load.Pressure = look.Pressure
	}
	w.load.Loaded = w.load.Loaded || look.Loaded
	w.load.PerCore = max(w.load.PerCore, look.PerCore)
	w.load.Held = max(w.load.Held, look.Held)
}

// finish takes the last looks and keeps what the run read in its record.
func (w *ciLoadWatch) finish(progress *ciRunProgress) {
	if w == nil {
		return
	}
	w.look()
	var after tune.Look
	scanned := false
	if w.has && w.loader.Scan != nil {
		after, scanned = w.loader.Scan()
	}
	load := w.finished(after, scanned)
	progress.update(func(r *CiRunRecord) { r.Load = load })
}

func (w *ciLoadWatch) finished(after tune.Look, scanned bool) *CiRunLoad {
	w.lock.Lock()
	defer w.lock.Unlock()
	if scanned {
		w.load.Scanned = true
		w.load.Slowed = tune.ClassesOf(tune.Heaviest(w.before, after, tune.HeaviestCount))
	}
	load := w.load
	return &load
}
