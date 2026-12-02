// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"sync"
	"testing"
	"time"
)

// #2773: a heavy command that gives its place back is told to the learner of the width that helps: its kind, the width the
// place gave it and how long it held it. A place freed by the sweep is not a run that ended.

type doneRecorder struct {
	lock sync.Mutex
	runs []HeavyDone
}

func (r *doneRecorder) record(done HeavyDone) {
	r.lock.Lock()
	defer r.lock.Unlock()
	r.runs = append(r.runs, done)
}

func (r *doneRecorder) all() []HeavyDone {
	r.lock.Lock()
	defer r.lock.Unlock()
	return append([]HeavyDone(nil), r.runs...)
}

func labWithDone(t *testing.T, ceiling int) (*lab, *doneRecorder) {
	t.Helper()
	l := makeLab(t, ceiling)
	rec := &doneRecorder{}
	l.broker.cfg.Done = rec.record
	return l, rec
}

func TestAPlaceGivenBackTellsWhatRanAndHowLong(t *testing.T) {
	t.Parallel()
	l, rec := labWithDone(t, 2)
	st := l.broker.Enter(request("Hilda", 10, 2758, "gotest"))
	if st.State != SlotGranted {
		t.Fatalf("granted: %+v", st)
	}
	l.advance(95 * time.Second)
	if !l.broker.Release(st.Id) {
		t.Fatal("the place was held")
	}
	runs := rec.all()
	if len(runs) != 1 || runs[0] != (HeavyDone{Kind: "gotest", Threads: 3, Ms: 95_000}) {
		t.Errorf("the run that ended: %+v", runs)
	}
}

func TestTheWidthIsTheOneTheReadingGaveWhenThePlaceWasGranted(t *testing.T) {
	t.Parallel()
	l, rec := labWithDone(t, 1)
	first := l.broker.Enter(request("Hilda", 10, 1, "vitest"))
	second := l.broker.Enter(request("Sven", 11, 2, "vitest"))
	if second.State != SlotWaiting {
		t.Fatalf("the second waits: %+v", second)
	}
	// The width changes while the second waits: it runs at the width of its own grant.
	l.setLimits(BrokerLimits{Max: 1, Ceiling: 1, Threads: 5, Open: true})
	l.advance(10 * time.Second)
	l.broker.Release(first.Id)
	l.advance(40 * time.Second)
	l.broker.Release(second.Id)
	runs := rec.all()
	if len(runs) != 2 || runs[0].Threads != 3 || runs[0].Ms != 10_000 || runs[1].Threads != 5 || runs[1].Ms != 40_000 {
		t.Errorf("each run at the width it was given: %+v", runs)
	}
}

func TestACommandThatKeptItsOwnWidthSaysNothingOfTheWidth(t *testing.T) {
	t.Parallel()
	l, rec := labWithDone(t, 2)
	req := request("Hilda", 10, 2758, "gotest")
	req.Wide = true
	st := l.broker.Enter(req)
	l.advance(time.Minute)
	l.broker.Release(st.Id)
	if runs := rec.all(); len(runs) != 0 {
		t.Errorf("a wide run is no run at the place's width: %+v", runs)
	}
}

func TestOnlyAPlaceThatWasHeldIsARun(t *testing.T) {
	t.Parallel()
	l, rec := labWithDone(t, 1)
	held := l.broker.Enter(request("Hilda", 10, 1, "gotest"))
	queued := l.broker.Enter(request("Sven", 11, 2, "gotest"))
	// Leaving the queue, giving back what was never held and giving back twice are no run.
	l.broker.Release(queued.Id)
	l.broker.Release("s99-unknown")
	l.advance(30 * time.Second)
	l.broker.Release(held.Id)
	l.broker.Release(held.Id)
	if runs := rec.all(); len(runs) != 1 || runs[0].Ms != 30_000 {
		t.Errorf("one run, told once: %+v", runs)
	}
}

// A holder whose process ended may have been killed: the sweep frees its place, and no run time is told.
func TestAPlaceTheSweepFreedIsNotARunThatEnded(t *testing.T) {
	t.Parallel()
	l, rec := labWithDone(t, 2)
	l.broker.Enter(request("Hilda", 10, 2758, "gotest"))
	l.advance(time.Minute)
	l.setProcess(10, ProcessEnded)
	l.broker.Sweep()
	if holders := l.broker.Heavy().Holders; len(holders) != 0 {
		t.Fatalf("the place was freed: %+v", holders)
	}
	if runs := rec.all(); len(runs) != 0 {
		t.Errorf("a place freed by the sweep is no run: %+v", runs)
	}
}

func TestABrokerWithNobodyToTellReleasesAsBefore(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	st := l.broker.Enter(request("Hilda", 10, 2758, "gotest"))
	if !l.broker.Release(st.Id) {
		t.Error("the place is given back, with nobody to tell")
	}
}
