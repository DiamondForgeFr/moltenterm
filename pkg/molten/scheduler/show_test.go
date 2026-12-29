// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"errors"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
)

func mustShow(t *testing.T, s *Scheduler, p Proposal, by string) {
	t.Helper()
	if err := s.Show(p, by); err != nil {
		t.Fatalf("the proposal was refused: %v", err)
	}
}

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
	mustShow(t, b.sched, Proposal{}, "")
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
	mustShow(t, b.sched, Proposal{}, "")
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
	s := MakeScheduler(Env{
		Now:   func() time.Time { return time.UnixMilli(now.Load()) },
		After: func(time.Duration, func()) func() bool { return func() bool { return true } },
	})
	mustShow(t, s, Proposal{}, "")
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
	mustShow(t, s, Proposal{}, "")
}

// What the developer reads is what he confirms: a second agent cannot swap the proposal on his screen between his reading and
// his Confirm.
func TestASecondProposalIsRefusedWhileTheFirstWaitsAndConfirmAppliesTheListHeSaw(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	b.enter(b.holder(1, projC, 1))
	b.enter(b.holder(2, projA, 2))
	b.enter(b.holder(3, projB, 3))
	first := listOf(project(projB, 0))
	if _, errStr := routetest.Ask(t, link, e.Terminal(), ProposeCommand, ProposeRequest{Priorities: first, Show: true}); errStr != "" {
		t.Fatal(errStr)
	}
	seen := b.sched.Snapshot().Proposed
	if seen == nil {
		t.Fatal("the first proposal is not before the developer")
	}

	swap := listOf(project(projA, 0), project(projB, 0))
	_, errStr := routetest.Ask(t, link, e.Terminal(), ProposeCommand, ProposeRequest{Priorities: swap, Show: true})
	if errStr == "" || !strings.Contains(errStr, "before the developer already") {
		t.Fatalf("a second proposal was not refused with a clear reason: %q", errStr)
	}
	if got := b.sched.Snapshot().Proposed; got == nil || !reflect.DeepEqual(got.Priorities.Entries, seen.Priorities.Entries) || got.At != seen.At {
		t.Fatalf("the proposal on screen changed under the developer's hand: %+v", got)
	}
	if err := b.sched.Show(Proposal{Priorities: swap}, ""); !errors.Is(err, ErrProposalPending) {
		t.Fatalf("Show = %v, want the pending refusal", err)
	}

	answer := b.sched.SetPriorities(SetRequest{Priorities: seen.Priorities, Base: seen.Base})
	if answer.Status != StatusSaved {
		t.Fatalf("the confirmation was not saved: %+v", answer)
	}
	if got := b.store.Get().Entries; !reflect.DeepEqual(got, first.Entries) {
		t.Fatalf("Confirm applied %+v, not the list he saw %+v", got, first.Entries)
	}
	if got := b.sched.Snapshot().Proposed; got != nil {
		t.Fatalf("a confirmed proposal is still before the developer: %+v", got)
	}
	if _, errStr := routetest.Ask(t, link, e.Terminal(), ProposeCommand, ProposeRequest{Priorities: swap, Show: true}); errStr != "" {
		t.Fatalf("a proposal was refused once the developer had answered: %s", errStr)
	}
}

func TestACancelledOrExpiredOrOutdatedProposalMakesRoomForTheNext(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	mustShow(t, b.sched, Proposal{}, "")
	b.sched.Dismiss()
	mustShow(t, b.sched, Proposal{}, "")
	if b.expire() == 0 {
		t.Fatal("a shown proposal set no timer to drop it")
	}
	if b.sched.Snapshot().Proposed != nil {
		t.Fatal("a proposal that nobody answered is still before the developer")
	}
	mustShow(t, b.sched, Proposal{}, "")
	b.setPriorities(listOf(project(projA, 0)))
	mustShow(t, b.sched, Proposal{}, "")
}

func TestAnExpiryTimerNeverDropsALaterProposal(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	mustShow(t, b.sched, Proposal{}, "")
	b.sched.Dismiss()
	b.lock.Lock()
	timers := append([]fakeTimer{}, b.timers...)
	b.lock.Unlock()
	mustShow(t, b.sched, Proposal{}, "")
	for _, timer := range timers {
		if timer.d >= shownKeep {
			timer.f()
		}
	}
	if b.sched.Snapshot().Proposed == nil {
		t.Fatal("the timer of a cancelled proposal dropped the one that came after it")
	}
}

func TestTheProposalNamesTheAgentThatMadeIt(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	b.enter(b.holder(1, projC, 1))
	b.enter(b.holder(2, projB, 2))
	b.lock.Lock()
	b.proposers = map[string]string{routetest.TerminalBlock: "Inès"}
	b.lock.Unlock()
	if _, errStr := routetest.Ask(t, link, e.Terminal(), ProposeCommand, ProposeRequest{Priorities: listOf(project(projB, 0)), Show: true}); errStr != "" {
		t.Fatal(errStr)
	}
	if got := b.sched.Snapshot().Proposed; got == nil || got.By != "Inès" {
		t.Fatalf("the card must credit the agent whose terminal proposed it: %+v", got)
	}
	b.sched.Dismiss()
	b.lock.Lock()
	b.proposers = nil
	b.lock.Unlock()
	if _, errStr := routetest.Ask(t, link, e.Terminal(), ProposeCommand, ProposeRequest{Priorities: listOf(project(projB, 0)), Show: true}); errStr != "" {
		t.Fatal(errStr)
	}
	if got := b.sched.Snapshot().Proposed; got == nil || got.By != "" {
		t.Fatalf("an agent nobody can name is credited to no one, never to Brokk: %+v", got)
	}
}

func TestTheNotificationCenterIsToldWhenAProposalComesAndWhenItGoes(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	mustShow(t, b.sched, Proposal{}, "Inès")
	b.sched.Dismiss()
	mustShow(t, b.sched, Proposal{}, "Inès")
	b.expire()
	mustShow(t, b.sched, Proposal{}, "Inès")
	b.setPriorities(listOf(project(projA, 0)))
	want := []string{ProposalShown, ProposalGone, ProposalShown, ProposalExpired, ProposalShown, ProposalGone}
	if got := b.noticeKinds(); !reflect.DeepEqual(got, want) {
		t.Fatalf("notices = %v, want %v", got, want)
	}
	b.lock.Lock()
	defer b.lock.Unlock()
	for _, n := range b.notices {
		if n.By != "Inès" {
			t.Fatalf("a notice does not say who proposed: %+v", n)
		}
	}
}
