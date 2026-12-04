// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/secfix"
)

// A security fix whose run is dead, or that another pull request already fixes (#2819): no evidence of work is never "at
// work", the pull request that fixes the advisories goes first, and a closed ticket ends the fix. The clock is the test's.

// fixingPr is an open pull request of the repository that cites the advisories of securityBlock: the session's own fix.
const fixingPr = `[{"number":2815,"url":"https://github.com/acme/app/pull/2815","title":"Dependency advisories: GHSA-aaaa-bbbb-cccc","headRefName":"fix/2814-left-pad","isDraft":false}]`

// stall lets the follow read a fix whose agent never shows a sign of work until it takes it as stalled.
func (f *followed) stall() {
	f.t.Helper()
	f.step()
	f.advance(securityNoSign + time.Second)
	f.step()
	if fix := f.fix(f.block); fix.State != secfix.FixNeedsYou || fix.Reason != secfix.ReasonStalled {
		f.t.Fatalf("no sign of work for %v: the run has stalled: %+v", securityNoSign, fix)
	}
}

func TestSecurityFollowTakesAnAgentWithNoSignOfWorkAsStalled(t *testing.T) {
	t.Parallel()
	f := startFollowed(t)
	if !f.step() {
		t.Fatal("the follow goes on")
	}
	if fix := f.fix(f.block); fix.State != secfix.FixWorking {
		t.Fatalf("a run just started is given its time: %+v", fix)
	}
	f.stall()
	notes := f.noticesSnapshot()
	last := notes[len(notes)-1]
	if last.MessageText == nil || last.MessageText.Code != "notif.secfix.why.stalled" {
		t.Fatalf("the developer is told the run stalled: %+v", last)
	}
	if !f.fix(f.block).Stalled() {
		t.Fatalf("a stalled run holds nothing: %+v", f.fix(f.block))
	}
	f.agent(molten.AgentStateWorking, true)
	f.step()
	if fix := f.fix(f.block); fix.State != secfix.FixWorking || fix.Stalled() {
		t.Fatalf("a sign of work takes it back: %+v", fix)
	}
}

// An agent that stays idle, never seen at work, stalls the same way.
func TestSecurityFollowTakesAnIdleAgentAsStalled(t *testing.T) {
	t.Parallel()
	f := startFollowed(t)
	f.agent(molten.AgentStateIdle, true)
	f.stall()
}

func TestSecurityFollowFollowsTheFixingPrOfAStalledRun(t *testing.T) {
	t.Parallel()
	f := startFollowed(t)
	f.stall()
	f.set(func() {
		f.prFound = fixingPr
		f.prView = `{"state":"OPEN","isDraft":false,"mergedAt":null}`
	})
	f.advance(securityLookEvery + time.Second)
	if !f.step() {
		t.Fatal("the follow goes on, on the pull request")
	}
	fix := f.fix(f.block)
	if !fix.External || fix.Pr != 2815 || fix.State != secfix.FixWorking || fix.BlockId != "" || fix.Ticket != 0 {
		t.Fatalf("the stalled run is ended and the fixing pull request followed: %+v", fix)
	}
	f.lock.Lock()
	stopped := slices.Contains(f.stopped, "new-block")
	f.lock.Unlock()
	if !stopped {
		t.Fatal("the stalled agent's session ends")
	}
	f.advance(securityRecheck + time.Second)
	f.step()
	if fix := f.fix(f.block); fix.State != secfix.FixReady || f.readied != 0 {
		t.Fatalf("it is someone else's pull request: watched, never marked ready by MoltenTerm: %+v, readied %d", fix, f.readied)
	}
}

func TestSecurityFollowKeepsTheFixingPrBesideAWorkingRun(t *testing.T) {
	t.Parallel()
	f := startFollowed(t)
	f.agent(molten.AgentStateWorking, true)
	f.step()
	// A pull request the scan blocks is never the fix, whatever its text says.
	f.set(func() {
		f.prFound = `[{"number":12,"url":"https://github.com/acme/app/pull/12","headRefName":"feature/12-x"}]`
	})
	f.advance(securityLookEvery + time.Second)
	f.step()
	if fix := f.fix(f.block); fix.FixedBy != 0 {
		t.Fatalf("a blocked pull request is not the fix: %+v", fix)
	}
	f.set(func() { f.prFound = fixingPr })
	f.advance(securityLookEvery + time.Second)
	f.step()
	fix := f.fix(f.block)
	if fix.FixedBy != 2815 || fix.External || fix.State != secfix.FixWorking {
		t.Fatalf("the fixing pull request is kept beside the run that works: %+v", fix)
	}
	res, err := f.r.StopSecurityFix(context.Background(), SecurityFixStopRequest{Dir: f.dir, Fingerprint: f.block.Fingerprint})
	if err != nil || res.Status != SecurityFixStoppedStatus {
		t.Fatalf("stop: %+v %v", res, err)
	}
	fix = f.fix(f.block)
	if !fix.External || fix.Pr != 2815 || fix.FixedBy != 0 || !fix.Active() {
		t.Fatalf("Stop ends MoltenTerm's run and follows the fixing pull request: %+v", fix)
	}
}

func TestSecurityFollowEndsTheFixWhoseTicketClosed(t *testing.T) {
	t.Parallel()
	f := startFollowed(t)
	f.agent(molten.AgentStateWorking, true)
	f.step()
	f.set(func() { f.ticketState = "OPEN" })
	f.advance(securityLookEvery + time.Second)
	f.step()
	if fix := f.fix(f.block); !fix.Active() {
		t.Fatalf("an open ticket keeps the fix: %+v", fix)
	}
	f.set(func() { f.ticketState = "CLOSED" })
	f.advance(securityLookEvery + time.Second)
	if f.step() {
		t.Fatal("the follow ends with the fix")
	}
	if fix := f.fix(f.block); fix.State != secfix.FixStopped || fix.Reason != secfix.ReasonTicketClosed {
		t.Fatalf("a closed ticket ends the fix, which is not started again on its own: %+v", fix)
	}
	if plan, _ := secfix.PlanOf(f.store.List(f.dir), secfix.Ids(f.block.Advisories), f.now().UnixMilli()); plan != secfix.PlanHeld {
		t.Fatalf("plan: %s", plan)
	}
}

func TestSecurityRelaunchOfAStalledRunStartsAnotherOne(t *testing.T) {
	t.Parallel()
	f := startFollowed(t)
	f.stall()
	before := f.fix(f.block)
	res := f.ask(f.block)
	if res.Status != RestartStarted {
		t.Fatalf("the relaunch starts a new run: %+v", res)
	}
	fix := f.fix(f.block)
	if fix.State != secfix.FixWorking || fix.StartedAt == before.StartedAt || fix.Tree == before.Tree {
		t.Fatalf("a new run, in a new copy: before %+v, after %+v", before, fix)
	}
	f.lock.Lock()
	stopped := slices.Contains(f.stopped, "new-block")
	f.lock.Unlock()
	if !stopped || len(f.terminalLines()) != 2 {
		t.Fatalf("the stalled session ends before the new one starts: stopped %v, terminals %v", f.stopped, f.terminalLines())
	}
	// The follow that read the stalled run reads the new one afresh: it is given its time again.
	f.step()
	if fix := f.fix(f.block); fix.State != secfix.FixWorking {
		t.Fatalf("the new run is not stalled at once: %+v", fix)
	}
}
