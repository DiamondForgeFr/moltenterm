// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"slices"
	"sync"
	"testing"
)

// #2986 (FR-MC-055): the order the waiting requests are granted in comes from the scheduler, and the broker only follows
// it. Without one it is what it was: first come first served, the developer's own runs first.

func inProject(dir string, req SlotRequest) SlotRequest {
	req.Holder.Dir = dir
	return req
}

func waitingIds(l *lab) []string {
	var rtn []string
	for _, v := range l.broker.Waiting() {
		rtn = append(rtn, v.Id)
	}
	return rtn
}

func sameOrder(t *testing.T, got []string, want ...string) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Fatalf("order = %v, want %v", got, want)
	}
}

func TestWithoutAnOrderTheQueueIsFirstComeFirstServedAndTheDeveloperFirst(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	hold := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	first := l.broker.Enter(request("Sven", 102, 2, "vitest"))
	second := l.broker.Enter(request("Ingrid", 103, 3, "vitest"))
	own := request("Anthony", 104, 0, "gotest")
	own.Developer = true
	dev := l.broker.Enter(own)
	sameOrder(t, waitingIds(l), dev.Id, first.Id, second.Id)

	l.broker.Release(hold.Id)
	if st := l.broker.Status(dev.Id); st.State != SlotGranted {
		t.Fatalf("the developer's run goes first: %+v", st)
	}
	l.broker.Release(dev.Id)
	if st := l.broker.Status(first.Id); st.State != SlotGranted {
		t.Fatalf("then the first to ask: %+v", st)
	}
}

func TestAnOrderPutsTheQueueInItsOrderAndTheBrokerGrantsInIt(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	// A rule gives the same order however many times it is asked: the last to ask goes first.
	l.broker.Use(func(queue []QueuedView) []int {
		order := make([]int, len(queue))
		for i := range queue {
			order[i] = i
		}
		slices.SortStableFunc(order, func(a int, b int) int { return int(queue[b].Holder.Pid - queue[a].Holder.Pid) })
		return order
	}, nil, nil)
	hold := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	first := l.broker.Enter(request("Sven", 102, 2, "vitest"))
	second := l.broker.Enter(request("Ingrid", 103, 3, "vitest"))
	third := l.broker.Enter(request("Astrid", 104, 4, "vitest"))
	sameOrder(t, waitingIds(l), third.Id, second.Id, first.Id)
	if st := l.broker.Status(third.Id); st.Position != 1 {
		t.Fatalf("the place a wrapper reads is the place it will get: %+v", st)
	}

	l.broker.Release(hold.Id)
	if st := l.broker.Status(third.Id); st.State != SlotGranted {
		t.Fatalf("the order is what is granted: %+v", st)
	}
	sameOrder(t, waitingIds(l), second.Id, first.Id)
}

func TestAnOrderThatIsNotAPermutationOfTheQueueIsIgnored(t *testing.T) {
	t.Parallel()
	cases := map[string]func(queue []QueuedView) []int{
		"too short":    func(q []QueuedView) []int { return []int{0} },
		"too long":     func(q []QueuedView) []int { return []int{0, 1, 2, 3} },
		"twice":        func(q []QueuedView) []int { return []int{1, 1} },
		"out of range": func(q []QueuedView) []int { return []int{0, 2} },
		"negative":     func(q []QueuedView) []int { return []int{-1, 0} },
		"nothing":      func(q []QueuedView) []int { return nil },
		"panics":       func(q []QueuedView) []int { panic("the order broke") },
	}
	for name, order := range cases {
		l := makeLab(t, 1)
		l.broker.Use(order, nil, nil)
		hold := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
		first := l.broker.Enter(request("Sven", 102, 2, "vitest"))
		second := l.broker.Enter(request("Ingrid", 103, 3, "vitest"))
		sameOrder(t, waitingIds(l), first.Id, second.Id)
		l.broker.Release(hold.Id)
		if st := l.broker.Status(first.Id); st.State != SlotGranted {
			t.Errorf("%s: a broken order stopped the grants: %+v", name, st)
		}
	}
}

func TestTheOrderSeesWhoAskedForWhichProjectAndWhetherItIsTheDevelopers(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	var seen [][]QueuedView
	var lock sync.Mutex
	l.broker.Use(func(queue []QueuedView) []int {
		lock.Lock()
		defer lock.Unlock()
		seen = append(seen, slices.Clone(queue))
		return nil
	}, nil, nil)
	l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	l.broker.Enter(inProject("/work/alpha", request("Sven", 102, 2, "moltenci")))
	own := inProject("/work/bravo", request("Anthony", 103, 0, "gotest"))
	own.Developer = true
	l.broker.Enter(own)

	lock.Lock()
	defer lock.Unlock()
	last := seen[len(seen)-1]
	if len(last) != 2 || !last[0].Developer || last[0].Holder.Dir != "/work/bravo" || last[1].Holder.Dir != "/work/alpha" || last[1].Holder.Kind != "moltenci" {
		t.Fatalf("the order saw %+v", last)
	}
	if last[1].Asked.IsZero() {
		t.Error("the order cannot tell who came first")
	}
}

func TestEachGrantIsToldOnceWithTheRequestThatWasGranted(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	var granted []QueuedView
	var lock sync.Mutex
	l.broker.Use(nil, func(v QueuedView) {
		lock.Lock()
		defer lock.Unlock()
		granted = append(granted, v)
	}, nil)
	hold := l.broker.Enter(inProject("/work/alpha", request("Hilda", 101, 1, "vitest")))
	next := l.broker.Enter(inProject("/work/bravo", request("Sven", 102, 2, "vitest")))
	l.broker.Release(hold.Id)
	l.broker.Heavy()
	l.broker.Status(next.Id)

	lock.Lock()
	defer lock.Unlock()
	if len(granted) != 2 || granted[0].Id != hold.Id || granted[0].Holder.Dir != "/work/alpha" || granted[1].Id != next.Id || granted[1].Holder.Ticket != 2 {
		t.Fatalf("grants told: %+v", granted)
	}
}

func TestAChangeOfThePlacesOrTheQueueIsToldAndReadingIsNot(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	var changes int
	var lock sync.Mutex
	count := func() int {
		lock.Lock()
		defer lock.Unlock()
		return changes
	}
	l.broker.Use(nil, nil, func() {
		lock.Lock()
		defer lock.Unlock()
		changes++
	})
	hold := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	if count() == 0 {
		t.Fatal("a place was granted and nobody was told")
	}
	before := count()
	l.broker.Waiting()
	l.broker.Heavy()
	l.broker.Status(hold.Id)
	if count() != before {
		t.Fatalf("reading the queue is a change: %d then %d", before, count())
	}
	waiting := l.broker.Enter(request("Sven", 102, 2, "vitest"))
	afterWait := count()
	if afterWait == before {
		t.Fatal("a request began to wait and nobody was told")
	}
	l.broker.Release(hold.Id)
	if count() == afterWait {
		t.Fatal("a place was freed and nobody was told")
	}
	l.broker.Release(waiting.Id)
}

func TestAnOrderThatChangesNeverTakesAPlaceBack(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	first := true
	var lock sync.Mutex
	l.broker.Use(func(queue []QueuedView) []int {
		lock.Lock()
		defer lock.Unlock()
		order := make([]int, len(queue))
		for i := range queue {
			order[i] = i
		}
		if !first {
			slices.SortStableFunc(order, func(a int, b int) int { return int(queue[b].Holder.Pid - queue[a].Holder.Pid) })
		}
		return order
	}, nil, nil)
	hold := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	waiting := l.broker.Enter(request("Sven", 102, 2, "vitest"))
	lock.Lock()
	first = false
	lock.Unlock()
	l.broker.Enter(request("Ingrid", 103, 3, "vitest"))
	work := l.broker.Heavy()
	if len(work.Holders) != 1 || work.Holders[0].Id != hold.Id {
		t.Fatalf("a new order moved a place that was held: %+v", work.Holders)
	}
	if st := l.broker.Status(waiting.Id); st.State != SlotWaiting {
		t.Fatalf("%+v", st)
	}
}

func TestHeavyRunsCarryTheirProjectWhetherTheyFinishWorkAndWhoseTheyAre(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	held := inProject("/work/alpha", request("Hilda", 101, 1, "moltenci"))
	held.Holder.Finishing = true
	l.broker.Enter(held)
	own := inProject("/work/bravo", request("Anthony", 102, 0, "gotest"))
	own.Developer = true
	l.broker.Enter(own)

	work := l.broker.Heavy()
	if len(work.Holders) != 1 || work.Holders[0].Dir != "/work/alpha" || !work.Holders[0].Finishing || work.Holders[0].Developer {
		t.Fatalf("holder = %+v", work.Holders)
	}
	if len(work.Queued) != 1 || work.Queued[0].Dir != "/work/bravo" || work.Queued[0].Finishing || !work.Queued[0].Developer {
		t.Fatalf("queued = %+v", work.Queued)
	}
}
