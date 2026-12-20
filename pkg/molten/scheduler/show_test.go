// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
)

// A proposal an agent shows is before the developer and changes nothing: the window's Confirm is what writes the list.
func TestAProposalAnAgentShowsStaysBeforeTheDeveloperUntilTheListChanges(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	b.enter(b.holder(1, projC, 1))
	b.enter(b.holder(2, projA, 2))
	b.enter(b.holder(3, projB, 3))
	if b.sched.Snapshot().Proposed != nil {
		t.Fatal("a proposal that nobody made is before the developer")
	}
	before := b.store.Get()
	if _, errStr := routetest.Ask(t, link, e.Terminal(), ProposeCommand, ProposeRequest{Priorities: listOf(project(projB, 0)), Show: true}); errStr != "" {
		t.Fatal(errStr)
	}
	shown := b.sched.Snapshot().Proposed
	if shown == nil || len(shown.Moves) == 0 || len(shown.Priorities.Entries) != 1 {
		t.Fatalf("the proposal is not before the developer: %+v", shown)
	}
	if shown.Base != before.UpdatedAt {
		t.Errorf("the proposal belongs to the list of %d, not of %d", shown.Base, before.UpdatedAt)
	}
	if after := b.store.Get(); after.UpdatedAt != before.UpdatedAt || len(after.Entries) != 0 {
		t.Fatalf("a proposal changed the priorities: %+v", after)
	}
	b.setPriorities(listOf(project(projA, 0)))
	if got := b.sched.Snapshot().Proposed; got != nil {
		t.Fatalf("a proposal outlived the list it was worked out against: %+v", got)
	}
}

func TestAQuietProposalIsBeforeNoOne(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	b.enter(b.holder(1, projC, 1))
	b.enter(b.holder(2, projB, 2))
	if _, errStr := routetest.Ask(t, link, e.Terminal(), ProposeCommand, ProposeRequest{Priorities: listOf(project(projB, 0))}); errStr != "" {
		t.Fatal(errStr)
	}
	if got := b.sched.Snapshot().Proposed; got != nil {
		t.Fatalf("a proposal nobody asked to show is before the developer: %+v", got)
	}
}

func TestOnlyTheWindowCancelsAProposal(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	b.enter(b.holder(1, projC, 1))
	b.enter(b.holder(2, projB, 2))
	b.sched.Show(Proposal{})
	outside := append([]routetest.From{e.Terminal()}, e.Forged()...)
	routetest.MustRefuseWith(t, link, outside, DismissCommand, nil, DismissRefusal)
	if b.sched.Snapshot().Proposed == nil {
		t.Fatal("a terminal cancelled the proposal that is before the developer")
	}
	if _, refusal := routetest.Ask(t, link, e.Window(), DismissCommand, nil); refusal != "" {
		t.Fatalf("a window was refused: %q", refusal)
	}
	if got := b.sched.Snapshot().Proposed; got != nil {
		t.Fatalf("the window's cancel left the proposal there: %+v", got)
	}
}

func TestShowingAndCancellingAProposalAreToldToTheWindows(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	last := func() Snapshot {
		b.lock.Lock()
		defer b.lock.Unlock()
		return b.published[len(b.published)-1]
	}
	b.sched.Show(Proposal{})
	if b.fire() == 0 {
		t.Fatal("showing a proposal was not told")
	}
	if last().Proposed == nil {
		t.Fatal("the event of a shown proposal carries none")
	}
	b.sched.Dismiss()
	if b.fire() == 0 {
		t.Fatal("cancelling a proposal was not told")
	}
	if last().Proposed != nil {
		t.Fatal("the event of a cancelled proposal still carries it")
	}
	b.sched.Dismiss()
	if n := len(b.pending()); n != 0 {
		t.Fatalf("cancelling what is not there was told (%d timers)", n)
	}
}

func TestAProposalLeavesWhenItsTimeRunsOut(t *testing.T) {
	t.Parallel()
	var now atomic.Int64
	now.Store(time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC).UnixMilli())
	s := MakeScheduler(Env{Now: func() time.Time { return time.UnixMilli(now.Load()) }})
	s.Show(Proposal{})
	if s.shownNow() == nil {
		t.Fatal("a proposal that was just shown is not there")
	}
	now.Add(int64(shownKeep/time.Millisecond) - 1)
	if s.shownNow() == nil {
		t.Fatal("a proposal left before its time ran out")
	}
	now.Add(2)
	if s.shownNow() != nil {
		t.Fatal("a proposal stayed past its time")
	}
}
