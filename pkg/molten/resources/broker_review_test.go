// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"testing"
	"time"
)

// #2767, after the independent review of the pull request: what the broker did wrong in the cases it found.

// A wavesrv that started again does not know the place a running wrapper holds, and the commands under that wrapper still
// have its MOLTEN_SLOT. With one place, a nested run that queues waits behind its own parent, which waits for it.
func TestANestedRunNeverWaitsBehindItsOwnParentAfterARestart(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	other := l.broker.Enter(request("Sven", 102, 2, "gotest"))
	if other.State != SlotGranted {
		t.Fatalf("the restarted broker's own holder takes the one place: %+v", other)
	}
	inner := request("Hilda", 150, 1, "vitest")
	inner.Nested, inner.NestedPid, inner.NestedStartMs = "s1-lost", 101, 1101
	st := l.broker.Enter(inner)
	if st.State != SlotJoined || st.Id != "s1-lost" || st.Threads != 3 || st.InUse != 1 {
		t.Errorf("the place is lost but its owner runs: the inner run joins it, it holds nothing and waits for nothing: %+v", st)
	}
	if work := l.broker.Heavy(); len(work.Queued) != 0 || len(work.Holders) != 1 {
		t.Errorf("nothing was queued or held for it: %+v", work)
	}
}

func TestAPlaceNamedByAStaleEnvironmentIsNoPlaceToJoin(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	l.broker.Enter(request("Sven", 102, 2, "gotest"))
	l.setProcess(101, ProcessEnded)

	dead := request("Hilda", 150, 1, "vitest")
	dead.Nested, dead.NestedPid, dead.NestedStartMs = "s1-old", 101, 1101
	if st := l.broker.Enter(dead); st.State != SlotWaiting {
		t.Errorf("the owner ended: the environment is a leftover, and the run waits its turn: %+v", st)
	}
	anonymous := request("Ingrid", 151, 3, "tests")
	anonymous.Nested = "s2-old"
	if st := l.broker.Enter(anonymous); st.State != SlotWaiting {
		t.Errorf("a place nobody holds and nobody owns is no place to join: %+v", st)
	}
	l.blind()
	blind := request("Olaf", 152, 4, "tests")
	blind.Nested, blind.NestedPid, blind.NestedStartMs = "s3-old", 103, 1103
	if st := l.broker.Enter(blind); st.State != SlotWaiting {
		t.Errorf("a system that cannot see the owner takes nobody's word: %+v", st)
	}
}

// The process table can fail to read (an allocation, a busy kernel). That is no news of any process: the sweep frees
// nobody by their lease, the holders of `molten slot acquire` included, which never renew it.
func TestAnUnreadableProcessTableFreesNobodyByTheirLease(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 3)
	wrapper := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	script := request("Sven", 102, 2, "tests")
	script.Detached = true
	detached := l.broker.Enter(script)
	if wrapper.State != SlotGranted || detached.State != SlotGranted {
		t.Fatalf("two places: %+v %+v", wrapper, detached)
	}
	l.tableUnreadable(true)
	l.advance(10 * SlotLeaseTTL)
	l.broker.Sweep()
	if work := l.broker.Heavy(); len(work.Holders) != 2 {
		t.Fatalf("a table that could not be read frees nobody: %+v", work)
	}
	l.tableUnreadable(false)
	l.setProcess(102, ProcessEnded)
	l.broker.Sweep()
	if work := l.broker.Heavy(); len(work.Holders) != 1 || work.Holders[0].Agent != "Hilda" {
		t.Errorf("read again, the script that ended is freed and the wrapper that runs is not: %+v", work)
	}
}

// Where no process can be seen at all, the lease alone frees a wrapper's place, and never a script's: nobody renews it.
func TestAScriptsPlaceIsNeverFreedByALease(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	script := request("Sven", 102, 2, "tests")
	script.Detached = true
	st := l.broker.Enter(script)
	if st.State != SlotGranted {
		t.Fatalf("held for the script: %+v", st)
	}
	l.blind()
	l.advance(10 * SlotLeaseTTL)
	l.broker.Sweep()
	if got := l.broker.Status(st.Id); got.State != SlotGranted {
		t.Errorf("a system that stopped telling does not take a script's place away: %+v", got)
	}
}

// A renewal that was on its way when the place was given back must not hold it again over the ceiling.
func TestARenewalInFlightDoesNotHoldAGivenBackPlaceAgain(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	st := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	if !l.broker.Release(st.Id) {
		t.Fatal("the place is given back")
	}
	late := request("Hilda", 101, 1, "vitest")
	late.Id, late.Held = st.Id, true
	if got := l.broker.Renew(late); got.State != SlotGone {
		t.Errorf("the renewal came after the release: it recreates nothing: %+v", got)
	}
	if work := l.broker.Heavy(); len(work.Holders) != 0 {
		t.Errorf("nothing is held: %+v", work)
	}

	l.advance(SlotLeaseTTL + time.Second)
	again := request("Hilda", 101, 1, "vitest")
	again.Id, again.Held = st.Id, true
	if got := l.broker.Renew(again); got.State != SlotGranted {
		t.Errorf("the id is remembered for one lease, no longer: a claim after a restart still works: %+v", got)
	}
}

func TestAReleaseOfAnUnknownIdIsRememberedToo(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	if l.broker.Release("s5-restarted") {
		t.Fatal("the restarted broker held nothing under that id")
	}
	late := request("Hilda", 101, 1, "vitest")
	late.Id, late.Held = "s5-restarted", true
	if got := l.broker.Renew(late); got.State != SlotGone {
		t.Errorf("the wrapper gave it back (its first renewal after the restart was slower): %+v", got)
	}
}

func TestTheWorkspaceOfARunIsInItsRow(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	held := request("Hilda", 101, 1, "vitest")
	held.WorkspaceId = "ws-1"
	queued := request("Sven", 102, 2, "gotest")
	queued.WorkspaceId = "ws-2"
	l.broker.Enter(held)
	l.broker.Enter(queued)
	work := l.broker.Heavy()
	if len(work.Holders) != 1 || work.Holders[0].WorkspaceId != "ws-1" || len(work.Queued) != 1 || work.Queued[0].WorkspaceId != "ws-2" {
		t.Errorf("a window names the holders of its workspace exactly: %+v", work)
	}
	if st := l.broker.Enter(request("Ingrid", 103, 3, "tests")); len(st.Holders) != 1 || st.Holders[0].WorkspaceId != "ws-1" {
		t.Errorf("and so does an answer: %+v", st.Holders)
	}
}
