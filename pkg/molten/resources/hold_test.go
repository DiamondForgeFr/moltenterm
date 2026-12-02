// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"context"
	"errors"
	"testing"
	"time"
)

// #2768 (FR-SHELL-161): the places of wavesrv's own heavy work. The broker is the lab's, so every wait ends on a channel
// the test holds, bounded by a deadline that only a failing run reaches.

type tookResult struct {
	held *Held
	err  error
}

// taking starts a Take and returns where its answer arrives, and where each state of the queue it waited in is told.
func taking(ctx context.Context, places Places, req SlotRequest) (<-chan tookResult, <-chan SlotStatus) {
	out := make(chan tookResult, 1)
	waits := make(chan SlotStatus, 16)
	go func() {
		held, err := Take(ctx, places, req, func(st SlotStatus) {
			select {
			case waits <- st:
			default:
			}
		})
		out <- tookResult{held, err}
	}()
	return out, waits
}

func TestTakeWaitsForItsTurnAndReleaseGivesTheCeilingBack(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	holder := l.broker.Enter(request("Hilda", 101, 2758, "vitest"))
	out, waits := taking(context.Background(), l.broker, developerRequest("moltenci", 2768))

	told := settled(t, waits)
	if told.State != SlotWaiting || told.Position != 1 || len(told.Holders) != 1 || told.Holders[0].Agent != "Hilda" {
		t.Fatalf("the work is told where it waits and who holds the places: %+v", told)
	}
	l.broker.Release(holder.Id)
	got := settled(t, out)
	if got.err != nil || got.held == nil || got.held.Threads() != 3 || got.held.Over() {
		t.Fatalf("it holds the place when it comes back: %+v", got)
	}
	if work := l.broker.Heavy(); len(work.Holders) != 1 || work.Holders[0].Kind != "moltenci" {
		t.Errorf("the place is the work's: %+v", work)
	}
	got.held.Release()
	got.held.Release()
	if work := l.broker.Heavy(); len(work.Holders) != 0 {
		t.Errorf("released once is released: %+v", work)
	}
}

func TestTakeCancelledLeavesTheQueue(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	l.broker.Enter(request("Hilda", 101, 2758, "vitest"))
	ctx, cancel := context.WithCancel(context.Background())
	out, waits := taking(ctx, l.broker, developerRequest("moltenci", 2768))
	settled(t, waits)
	cancel()
	got := settled(t, out)
	if !errors.Is(got.err, context.Canceled) || got.held != nil {
		t.Fatalf("a work that stops waiting says so: %+v", got)
	}
	if work := l.broker.Heavy(); len(work.Queued) != 0 {
		t.Errorf("and leaves the queue: %+v", work)
	}
}

func TestTakeOverTheCeilingNeverWaits(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	l.broker.Enter(request("Hilda", 101, 2758, "vitest"))
	req := developerRequest("build", 0)
	req.Over = true
	held, err := Take(context.Background(), l.broker, req, nil)
	if err != nil || !held.Over() {
		t.Fatalf("the developer chose to run anyway: %+v %v", held, err)
	}
	defer held.Release()
	if work := l.broker.Heavy(); len(work.Holders) != 2 || !work.Holders[1].Over {
		t.Errorf("it is listed as over the ceiling: %+v", work.Holders)
	}
}

func TestTakeNestedInAHeldPlaceHoldsNothingOfItsOwn(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	outer := l.broker.Enter(request("Hilda", 101, 2758, "moltenci"))
	req := developerRequest("moltenci", 2768)
	req.Nested = outer.Id
	held, err := Take(context.Background(), l.broker, req, nil)
	if err != nil || !held.Joined() || held.Id() != outer.Id || held.Threads() != 3 {
		t.Fatalf("it runs inside the place it is nested in: %+v %v", held, err)
	}
	if work := l.broker.Heavy(); len(work.Holders) != 1 || len(work.Queued) != 0 {
		t.Fatalf("a nested run takes no second place, so it never waits behind its own: %+v", work)
	}
	held.Release()
	if work := l.broker.Heavy(); len(work.Holders) != 1 {
		t.Errorf("and releases nothing that is not its own: %+v", work)
	}
}

func TestTakeAsksAgainForAPlaceTheBrokerLost(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	l.broker.Enter(request("Hilda", 101, 2758, "vitest"))
	out, waits := taking(context.Background(), l.broker, developerRequest("moltenci", 2768))
	waiting := settled(t, waits)
	// The queue spot is lost (a restart, a lease that ran out): the request is made again, and still gets its turn.
	l.broker.Release(waiting.Id)
	l.broker.Release(waiting.Holders[0].Id)
	got := settled(t, out)
	if got.err != nil || got.held == nil {
		t.Fatalf("the work asked again and holds a place: %+v", got)
	}
	got.held.Release()
}

// recordingPlaces tells each renewal the keeper makes.
type recordingPlaces struct {
	Places
	renewed chan SlotRequest
}

func (r *recordingPlaces) Renew(req SlotRequest) SlotStatus {
	st := r.Places.Renew(req)
	select {
	case r.renewed <- req:
	default:
	}
	return st
}

func TestAHeldPlaceRenewsItselfAndIsHeldAgainWhenTheBrokerLostIt(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	places := &recordingPlaces{Places: l.broker, renewed: make(chan SlotRequest, 4)}
	ticks := make(chan time.Time)
	held, err := take(context.Background(), places, developerRequest("moltenci", 2768), nil, ticks)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Release()
	first := held.Id()

	ticks <- time.Time{}
	req := settled(t, places.renewed)
	if req.Id != first || !req.Held || req.Kind != "moltenci" {
		t.Fatalf("the keeper renews the place it holds, as a wrapper does: %+v", req)
	}

	// The broker loses the table: the work under the place runs, so the next renewal holds it again.
	l.broker.Release(first)
	if work := l.broker.Heavy(); len(work.Holders) != 0 {
		t.Fatalf("lost: %+v", work)
	}
	ticks <- time.Time{}
	settled(t, places.renewed)
	if work := l.broker.Heavy(); len(work.Holders) != 1 || work.Holders[0].Kind != "moltenci" {
		t.Errorf("held again: %+v", work)
	}
	held.Release()
	if work := l.broker.Heavy(); len(work.Holders) != 0 {
		t.Errorf("and given back once the work ends: %+v", work)
	}
}

func TestAnUnknownPlatformKeepsTheCommandsPriorityAndFailsNothing(t *testing.T) {
	t.Parallel()
	p := unknownPlatform{}
	if err := p.lowerPriorityOf(4242); !errors.Is(err, ErrNoPriority) {
		t.Errorf("a system with no way to lower a priority says so: %v", err)
	}
	if p.stopWithHolder(nil) {
		t.Error("and stops no command with its holder")
	}
}
