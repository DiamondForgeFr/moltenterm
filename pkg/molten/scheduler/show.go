// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"context"
	"errors"
	"time"

	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// shownKeep is how long a proposal stays before the developer when he does not answer it.
const shownKeep = 30 * time.Minute

// What happens to the proposal before the developer, told to the notification center (Env.NoteProposal).
const (
	// ProposalShown: an agent put a proposal before him; he may not have Brokk's window open.
	ProposalShown = "shown"
	// ProposalGone: he answered it, the priorities changed, or it was cancelled: the notice of its arrival goes.
	ProposalGone = "gone"
	// ProposalExpired: nobody answered it in shownKeep, and it was dropped.
	ProposalExpired = "expired"
)

// ErrProposalPending is what `molten queue propose --show` answers while another proposal waits for the developer: the one
// on his screen is never replaced under his hand, so what he confirms is what he read.
var ErrProposalPending = errors.New("a proposal is before the developer already and he has not answered it: it is never replaced " +
	"under his hand, so propose again once he has confirmed or cancelled it (`molten queue list` shows it as proposed)")

// ProposalNotice is what Env.NoteProposal is told.
type ProposalNotice struct {
	// Kind is ProposalShown, ProposalGone or ProposalExpired.
	Kind string
	// By is the first name of the agent that proposed it, "" when none can be told.
	By string
}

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
	// By is the first name of the agent whose terminal proposed it, "" when none can be told: the card then says "an agent",
	// never Brokk, who only relays it.
	By string `json:"by,omitempty"`
}

// Show puts a proposal before the developer, and refuses while another one waits for his answer.
func (s *Scheduler) Show(p Proposal, by string) error {
	id, err := s.place(p, by)
	if err != nil {
		return err
	}
	s.watchProposal(id)
	s.Changed()
	s.noteProposal(ProposalNotice{Kind: ProposalShown, By: by})
	return nil
}

// place keeps the proposal as the one before the developer and numbers it; the check and the write are one step, so two agents
// cannot both find the place free.
func (s *Scheduler) place(p Proposal, by string) (int64, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	if s.currentLocked() != nil {
		return 0, ErrProposalPending
	}
	s.shownId++
	s.shown = &Shown{Proposal: p, At: s.env.Now().UnixMilli(), Base: s.Priorities().UpdatedAt, By: by}
	return s.shownId, nil
}

// watchProposal drops proposal id once shownKeep has passed, and says so: a proposal that nobody opened would otherwise
// vanish unseen. The timer is the scheduler's, so a test's clock drives it.
func (s *Scheduler) watchProposal(id int64) {
	s.env.After(shownKeep, func() { s.expire(id) })
}

func (s *Scheduler) expire(id int64) {
	defer func() { panichandler.PanicHandler("molten:scheduler:expire", recover()) }()
	by, ok := s.takeShown(id)
	if !ok {
		return
	}
	s.Changed()
	s.noteProposal(ProposalNotice{Kind: ProposalExpired, By: by})
}

// takeShown takes away proposal id, when it is still the one before the developer.
func (s *Scheduler) takeShown(id int64) (string, bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	if s.shown == nil || s.shownId != id {
		return "", false
	}
	by := s.shown.By
	s.shown = nil
	return by, true
}

// Dismiss takes the proposal away: the developer cancelled it.
func (s *Scheduler) Dismiss() {
	by, had := s.clearShown()
	if !had {
		return
	}
	s.Changed()
	s.noteProposal(ProposalNotice{Kind: ProposalGone, By: by})
}

func (s *Scheduler) clearShown() (string, bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	if s.shown == nil {
		return "", false
	}
	by := s.shown.By
	s.shown = nil
	return by, true
}

// settleProposal drops the proposal once the priorities it was worked out against changed (the developer confirmed it, or
// wrote another list), and takes its notice away.
func (s *Scheduler) settleProposal() {
	by, gone := s.dropStale()
	if !gone {
		return
	}
	s.noteProposal(ProposalNotice{Kind: ProposalGone, By: by})
}

func (s *Scheduler) dropStale() (string, bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	if s.shown == nil || s.shown.Base == s.Priorities().UpdatedAt {
		return "", false
	}
	by := s.shown.By
	s.shown = nil
	return by, true
}

func (s *Scheduler) noteProposal(n ProposalNotice) {
	if s.env.NoteProposal == nil {
		return
	}
	s.env.NoteProposal(context.Background(), n)
}

// shownNow is the proposal still before the developer: none once the priorities changed or its time ran out.
func (s *Scheduler) shownNow() *Shown {
	s.lock.Lock()
	defer s.lock.Unlock()
	current := s.currentLocked()
	if current == nil {
		return nil
	}
	kept := *current
	return &kept
}

// currentLocked is the proposal still before the developer, with the lock held: none when it is stale or expired. It never
// forgets one itself: settleProposal and expire do, and each tells the notification center that the proposal went.
func (s *Scheduler) currentLocked() *Shown {
	if s.shown == nil {
		return nil
	}
	if s.shown.Base != s.Priorities().UpdatedAt || s.env.Now().Sub(time.UnixMilli(s.shown.At)) > shownKeep {
		return nil
	}
	return s.shown
}
