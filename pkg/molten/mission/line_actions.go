// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"io"
	"path/filepath"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/release"
)

// Freezing a milestone and abandoning its release line from the Project panel (FR-REL-010 AC-3): the commands `molten
// release freeze` and `unfreeze` run by the same engine, with the refusals of FR-REL-006 (an open issue in the milestone, a
// line that is open already, a fix of the line the trunk lacks) said as the engine says them. Nothing is created before
// the developer's click on the confirmation, which reads FreezePreviewRequest first.

// lineActionTimeout bounds a freeze or an unfreeze: they fetch, push, and move the release ticket.
const lineActionTimeout = 5 * time.Minute

// FreezePreviewRequest asks what freezing the next milestone would hold. Choice asks for the commit a freeze takes by
// default (FR-REL-006) with the trunk's head beside it, At for the tickets of one commit of the trunk; neither asks for the
// trunk's head, which a gold built for a release freezes (FR-REL-009).
type FreezePreviewRequest struct {
	Dir    string `json:"dir"`
	Choice bool   `json:"choice,omitempty"`
	At     string `json:"at,omitempty"`
}

// LineFreezeRequest freezes the milestone of a version at a commit of the trunk ("" for the default one).
type LineFreezeRequest struct {
	Dir     string `json:"dir"`
	Version string `json:"version"`
	At      string `json:"at,omitempty"`
}

// LineUnfreezeRequest abandons the release line of a version.
type LineUnfreezeRequest struct {
	Dir     string `json:"dir"`
	Version string `json:"version"`
}

// FreezeResult is the line a freeze created.
type FreezeResult struct {
	Line    string `json:"line"`
	Version string `json:"version"`
	Commit  string `json:"commit"`
}

// FreezePreviewOf is the confirmation's answer: the default commit of a freeze with the trunk's head and the tickets of the
// chosen commit, or, for a gold built for a release, the trunk's head.
func (r *Runs) FreezePreviewOf(req FreezePreviewRequest) (*release.FreezePreview, error) {
	if err := checkDir(req.Dir); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), ciCommandTimeout)
	defer cancel()
	env := r.releaseEnv(filepath.Clean(req.Dir), nil)
	if req.Choice || req.At != "" {
		return env.FreezeChoice(ctx, true, req.At)
	}
	return env.FreezePreview(ctx, true)
}

// LineShipsOf is what the open release line ships (FR-REL-011): the list of its tickets, the open ones that keep the public
// release from leaving, and what to look at. It is read when the developer opens the list or the Release menu, never on a
// timer; nil when no line is open.
func (r *Runs) LineShipsOf(dir string) (*release.ShipsReport, error) {
	if err := checkDir(dir); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), ciCommandTimeout)
	defer cancel()
	return r.releaseEnv(filepath.Clean(dir), nil).LineShips(ctx)
}

// FreezeLine freezes a milestone: the line is cut and pushed, the checkout untouched.
func (r *Runs) FreezeLine(req LineFreezeRequest) (*FreezeResult, error) {
	if err := checkDir(req.Dir); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), lineActionTimeout)
	defer cancel()
	dir := filepath.Clean(req.Dir)
	line, err := r.releaseEnv(dir, io.Discard).FreezeLine(ctx, req.Version, release.FreezeOptions{At: req.At})
	r.forgetLine(dir)
	if err != nil {
		return nil, err
	}
	return &FreezeResult{Line: line.Name, Version: line.Version, Commit: line.Commit}, nil
}

// UnfreezeLine abandons a release line, refused while it holds a fix the trunk lacks.
func (r *Runs) UnfreezeLine(req LineUnfreezeRequest) error {
	if err := checkDir(req.Dir); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), lineActionTimeout)
	defer cancel()
	dir := filepath.Clean(req.Dir)
	err := r.releaseEnv(dir, nil).Unfreeze(ctx, req.Version)
	r.forgetLine(dir)
	return err
}

// LineCarryRequest carries a ticket of the frozen milestone that was merged on the trunk after the freeze to the release
// line (the offer "Carry to the RC"): `molten release carry --ticket N --to line`.
type LineCarryRequest struct {
	Dir    string `json:"dir"`
	Ticket int    `json:"ticket"`
}

// CarryToLine opens the cherry-pick pull request of a ticket into the release line, or updates the open one.
func (r *Runs) CarryToLine(req LineCarryRequest) (*release.CarryResult, error) {
	if err := checkDir(req.Dir); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), lineActionTimeout)
	defer cancel()
	env := r.releaseEnv(filepath.Clean(req.Dir), io.Discard)
	env.Ticket = req.Ticket
	return env.Carry(ctx, "", release.CarryOptions{To: release.CarryToLine})
}

// TicketsMoveRequest moves the open tickets of the milestone a freeze would set aside to another open milestone: one
// ticket, or all of them for ticket 0, to the milestone titled To, the next one without it.
type TicketsMoveRequest struct {
	Dir    string `json:"dir"`
	Ticket int    `json:"ticket,omitempty"`
	To     string `json:"to,omitempty"`
	// The version of an open release line whose milestone holds the tickets (FR-REL-011); without it, the next milestone.
	Version string `json:"version,omitempty"`
}

// TicketCancelRequest closes an open ticket of that milestone as not planned.
type TicketCancelRequest struct {
	Dir     string `json:"dir"`
	Ticket  int    `json:"ticket"`
	Version string `json:"version,omitempty"`
}

// MoveOpenTickets moves the open tickets that keep a milestone from being frozen (FR-REL-006) to another milestone.
func (r *Runs) MoveOpenTickets(req TicketsMoveRequest) (*release.TicketsMoved, error) {
	if err := checkDir(req.Dir); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), lineActionTimeout)
	defer cancel()
	return r.releaseEnv(filepath.Clean(req.Dir), io.Discard).MoveOpenTicketsOf(ctx, req.Version, req.Ticket, req.To)
}

// CancelOpenTicket closes an open ticket of the milestone to freeze as not planned.
func (r *Runs) CancelOpenTicket(req TicketCancelRequest) error {
	if err := checkDir(req.Dir); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), lineActionTimeout)
	defer cancel()
	return r.releaseEnv(filepath.Clean(req.Dir), io.Discard).CancelOpenTicketOf(ctx, req.Version, req.Ticket)
}

// forgetLine drops the sources of the builds read for the project, so that the Build menu and the marker read the line again.
func (r *Runs) forgetLine(dir string) {
	r.lock.Lock()
	defer r.lock.Unlock()
	delete(r.linesSeen, dir)
}
