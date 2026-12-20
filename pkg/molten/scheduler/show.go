// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import "time"

// shownKeep is how long a proposal stays before the developer when he does not answer it.
const shownKeep = 30 * time.Minute

// Shown is a proposal Brokk's agent put before the developer (`molten queue propose`, FR-MC-055 AC4): the window shows what
// would move beside the talk and asks him to confirm. The agent only proposes: the list is written by the window's own set,
// after his Confirm, so a proposal changes nothing by itself. It belongs to the list it was worked out against (Base): once
// the priorities change, it is gone.
type Shown struct {
	Proposal
	// At is when it was put before the developer, in unix milliseconds.
	At int64 `json:"at"`
	// Base is the UpdatedAt of the priorities it was worked out against; the window sends it back with its Confirm.
	Base int64 `json:"base"`
}

// Show puts a proposal before the developer, in place of the one that was there.
func (s *Scheduler) Show(p Proposal) {
	s.lock.Lock()
	s.shown = &Shown{Proposal: p, At: s.env.Now().UnixMilli(), Base: s.Priorities().UpdatedAt}
	s.lock.Unlock()
	s.Changed()
}

// Dismiss takes the proposal away: the developer cancelled it.
func (s *Scheduler) Dismiss() {
	s.lock.Lock()
	had := s.shown != nil
	s.shown = nil
	s.lock.Unlock()
	if had {
		s.Changed()
	}
}

// shownNow is the proposal still before the developer: none once the priorities changed or its time ran out.
func (s *Scheduler) shownNow() *Shown {
	s.lock.Lock()
	defer s.lock.Unlock()
	if s.shown == nil {
		return nil
	}
	if s.shown.Base != s.Priorities().UpdatedAt || s.env.Now().Sub(time.UnixMilli(s.shown.At)) > shownKeep {
		s.shown = nil
		return nil
	}
	kept := *s.shown
	return &kept
}
