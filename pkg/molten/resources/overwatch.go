// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import "sync"

const (
	// CrossNone: the agents are on the same side of the budget as at the last look.
	CrossNone = ""
	// CrossUp: more agents work than this computer takes, and at the last look they did not.
	CrossUp = "up"
	// CrossDown: the agents are back within what this computer takes, and at the last look they were not.
	CrossDown = "down"
)

// OverWatch turns the agents' count into one event per crossing of the budget, so that a developer is told once when the
// agents go over it and not again until they have come back under (#2770). It reads neither the clock nor the machine:
// the caller gives it the counts, which makes its sequence testable by explicit numbers.
type OverWatch struct {
	lock sync.Mutex
	over bool
}

// Observe takes one look: working agents against the most the computer takes. A look on the side the last one was on is
// CrossNone, however far past the budget the agents go.
func (w *OverWatch) Observe(working int, most int) string {
	w.lock.Lock()
	defer w.lock.Unlock()
	over := working > most
	if over == w.over {
		return CrossNone
	}
	w.over = over
	if over {
		return CrossUp
	}
	return CrossDown
}

// Look is Observe of a budget's own counts.
func (w *OverWatch) Look(v View) string {
	return w.Observe(v.Agents.Working, v.Agents.Max)
}
