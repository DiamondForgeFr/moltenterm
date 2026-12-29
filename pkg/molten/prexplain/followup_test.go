// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

// A window shows "being written" from the click on: it must hear of the end of the run, even when the run found the text
// there already and had nothing to change.
func TestEveryRunAskedByAClickEndsWithASignal(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.getSettled(explain)
	before := f.signalCount()
	// A window on a head that GitHub does not have (yet): its click reads the pull request, finds the text of the head
	// there is, and has nothing to change.
	ahead := onHead(fmt.Sprintf("%040x", 0xbeef))
	if got := f.get(explain, ahead); got.State != StateWriting || !got.Stale {
		t.Fatalf("the click is told at once that it is being written: %+v", got)
	}
	f.svc.waitIdle()
	if f.signalCount() == before {
		t.Errorf("a run asked by a click ended without a signal: the window stays on \"being written\"")
	}
	if got := f.get(explain, ahead, func(r *GetRequest) { r.Explain = false }); got.State == StateWriting {
		t.Errorf("the run is over and the window is still told that it writes: %+v", got)
	}
	if f.agent.count() != 1 {
		t.Errorf("the text of the head GitHub has was written again: %d runs", f.agent.count())
	}
}

// The text says which head it was written for, so a window can tell it is not the one it shows; and the fresh head wins
// over the hint of a window that shows a head GitHub has left.
func TestTheTextSaysWhichHeadItWasWrittenForAndTheFreshHeadWins(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	first := f.getSettled(explain)
	if first.Head != headOf(7) {
		t.Fatalf("the head of the first text: %q, want %q", first.Head, headOf(7))
	}
	newHead := fmt.Sprintf("%040x", 0xfeed)
	f.gh.update(func(g *fakeGh) { g.prLocked(7).head = newHead })

	// A window that knows the new head before any read of it is newer than what was read: it gets the former text, told
	// as such, for the head it was written for.
	former := f.get(onHead(newHead))
	if former.State != StateReady || !former.Stale || former.Head != headOf(7) {
		t.Fatalf("the former text: %+v", former)
	}
	if got := f.getSettled(explain, onHead(newHead)); got.State != StateReady || got.Stale || got.Head != newHead {
		t.Fatalf("the text of the new head: %+v", got)
	}

	// A window that still shows the first head is on an older head than GitHub's: it gets the text of the head GitHub has,
	// for that head, with no new read and no new run while the read is fresh.
	reads, runs := f.gh.count("pr view"), f.agent.count()
	old := f.get(auto)
	f.svc.waitIdle()
	if old.State != StateReady || old.Stale || old.Head != newHead || old.Title == "" {
		t.Errorf("a window on the older head: %+v", old)
	}
	if f.gh.count("pr view") != reads || f.agent.count() != runs {
		t.Errorf("a window on an older head made a read or a run: %d reads, %d runs", f.gh.count("pr view")-reads, f.agent.count()-runs)
	}

	// Its click reads GitHub again (the head it shows is not the one that was read), finds the text there and still ends
	// with a signal.
	signals := f.signalCount()
	f.getSettled(explain)
	if f.agent.count() != runs {
		t.Errorf("the click wrote a text that was written already: %d runs", f.agent.count()-runs)
	}
	if f.signalCount() == signals {
		t.Errorf("the click of a window on an older head ended without a signal")
	}
}

// Reading is allowed with the explanations turned off for a pull request that has a text: an edited ticket or a moved head
// tells the text as former, with no agent run; with no text, nothing is read.
func TestAnEditedTicketIsSeenWithTheExplanationsOffAsWell(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.turnOff()
	f.getSettled(explain)
	if f.agent.count() != 1 {
		t.Fatalf("the click wrote %d texts", f.agent.count())
	}
	f.gh.update(func(g *fakeGh) {
		g.issues[41] = &ghIssue{Number: 41, Title: "The checkout total is wrong", Body: "Customers see a total twice as large.\n\n- A cart of two items costs its price once.", State: "OPEN"}
	})
	if got := f.get(auto); got.State != StateReady || got.Stale {
		t.Fatalf("the window opens within the minute, with nothing read yet: %+v", got)
	}
	f.svc.waitIdle()
	f.clock.Add(2 * time.Minute)
	signals := f.signalCount()
	f.get(auto)
	f.svc.waitIdle()
	got := f.get(auto)
	if got.State != StateReady || !got.Stale || got.Title == "" || got.Head != headOf(7) {
		t.Fatalf("the edited ticket is not seen: %+v", got)
	}
	if f.agent.count() != 1 {
		t.Errorf("an agent ran with the explanations off: %d runs", f.agent.count())
	}
	if f.signalCount() == signals {
		t.Errorf("the windows were not told that the text no longer fits")
	}
	reads := f.gh.count("pr view")
	f.get(auto)
	f.svc.waitIdle()
	if f.gh.count("pr view") != reads {
		t.Errorf("a fresh read was read again")
	}
	// What it sends is the click's: the former text comes with the way to write it again, and the click writes it.
	if again := f.getSettled(explain); again.State != StateReady || again.Stale || f.agent.count() != 2 {
		t.Errorf("explain again: %+v, %d runs", again, f.agent.count())
	}
}

// Of the hint "no text, explanations off" nothing is read at all: the forge is not asked for what nothing would use.
func TestNothingIsReadWithNoTextAndTheExplanationsOff(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.turnOff()
	f.getSettled(auto)
	other := f.getSettled(auto, inFrench)
	if other.State != StateNone || len(f.gh.calls()) != 0 || f.agent.count() != 0 {
		t.Errorf("%+v, %v", other, f.gh.calls())
	}
}

// A click tries again whatever the failure was: a gh that was missing, a sign-in, a diff that was too large.
func TestAClickTriesAgainWhateverTheFormerFailure(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		key   string
		err   error
		retry bool
	}{
		"gh missing": {"pr", errors.New("gh is not installed"), true},
		"signed out": {"pr", errors.New("gh pr: To get started with GitHub CLI, please run:  gh auth login"), true},
		"too large":  {"files", errors.New("gh answer too large"), false},
		"no network": {"pr", errors.New("gh pr: error connecting to api.github.com"), true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeFixture(t)
			f.gh.fail[c.key] = c.err
			got := f.getSettled(explain)
			if got.State != StateFailed || got.Retry != c.retry {
				t.Fatalf("%s: %+v", name, got)
			}
			f.gh.update(func(g *fakeGh) { delete(g.fail, c.key) })
			if got := f.getSettled(explain); got.State != StateReady {
				t.Errorf("%s: the click after the failure: %+v", name, got)
			}
		})
	}
}

// A failure that is final (a diff too large) is not tried again by itself, however long after: the click is the only way.
func TestAFinalFailureIsNeverTriedAgainByItself(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.fail["files"] = errors.New("gh answer too large")
	if got := f.getSettled(auto); got.State != StateFailed || got.Reason != ReasonTooLarge || got.Retry {
		t.Fatalf("the first try: %+v", got)
	}
	reads := f.gh.count("api repos/")
	for i := 0; i < 3; i++ {
		f.clock.Add(retryFailed + time.Hour)
		if got := f.getSettled(auto); got.State != StateFailed || got.Reason != ReasonTooLarge {
			t.Fatalf("ask %d: %+v", i, got)
		}
	}
	if n := f.gh.count("api repos/") - reads; n != 0 || f.agent.count() != 0 {
		t.Errorf("a final failure was tried again by itself: %d reads of the files, %d runs", n, f.agent.count())
	}

	// A failure that is not final is, after the wait: the contrast the rule rests on.
	other := makeFixture(t)
	other.agent.setAnswer(func(string) ([]byte, error) { return nil, errors.New("exit status 1") })
	other.getSettled(auto)
	other.agent.setAnswer(nil)
	other.clock.Add(retryFailed + time.Minute)
	if got := other.getSettled(auto); got.State != StateReady {
		t.Errorf("a failure that can be mended: %+v", got)
	}
}

// The cap is checked twice: when the window asks, and when the run starts to write, so automatic runs that were all asked
// within the cap's room cannot all go past it.
func TestTheCapIsCheckedAgainWhenTheRunsStart(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	for n := 1; n < maxRunsPerHour; n++ {
		if got := f.getSettled(auto, onPr(n)); got.State != StateReady {
			t.Fatalf("pull request %d: %+v", n, got)
		}
	}
	hold := make(chan struct{})
	f.gh.update(func(g *fakeGh) { g.hold = hold })
	a, b := onPr(maxRunsPerHour+1), onPr(maxRunsPerHour+2)
	if got := f.get(auto, a); got.State != StateNone {
		t.Fatalf("the first ask of the last room: %+v", got)
	}
	if got := f.get(auto, b); got.State != StateNone {
		t.Fatalf("the second ask of the last room: %+v", got)
	}
	close(hold)
	f.svc.waitIdle()
	if f.agent.count() != maxRunsPerHour {
		t.Errorf("%d runs, the cap is %d", f.agent.count(), maxRunsPerHour)
	}
	ready := 0
	for _, over := range []func(*GetRequest){a, b} {
		got := f.get(over)
		switch got.State {
		case StateReady:
			ready++
		case StateNone:
			if got.Reason != "" {
				t.Errorf("a pull request that was not written says %q without asking again", got.Reason)
			}
		default:
			t.Errorf("%+v", got)
		}
	}
	if ready != 1 {
		t.Errorf("%d of the two parallel runs wrote a text, want one", ready)
	}
	for _, over := range []func(*GetRequest){a, b} {
		if got := f.get(over, auto); got.Reason != ReasonCap && got.State != StateReady {
			t.Errorf("the one that was left is told the cap: %+v", got)
		}
	}
}

// editTheTicket makes the written text a former one: the ticket it was written from has changed.
func editTheTicket(f *fixture) {
	f.gh.update(func(g *fakeGh) {
		g.issues[41] = &ghIssue{Number: 41, Title: "The checkout total is wrong", Body: "Customers see a total twice as large.\n\n- A cart of two items costs its price once.", State: "OPEN"}
	})
}

// With the explanations off the window only reads, to tell a former text as such. The click of "Explain again" that comes
// while that read waits for GitHub joins it and makes it the run that writes: the read would otherwise end without
// writing, and the click would be lost.
func TestAClickWhileTheReadOnlyCheckRunsMakesItWrite(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.turnOff()
	f.getSettled(explain)
	editTheTicket(f)
	f.clock.Add(2 * time.Minute)
	release := f.holdGh(t)
	if got := f.get(auto); got.State != StateReady || got.Stale {
		t.Fatalf("the window opens on its text, and its check waits at GitHub: %+v", got)
	}
	f.get(explain)
	signals := f.signalCount()
	release()
	f.svc.waitIdle()
	got := f.get()
	if f.agent.count() != 2 || got.State != StateReady || got.Stale {
		t.Errorf("the click was lost: %d runs, %+v", f.agent.count(), got)
	}
	if f.signalCount() == signals {
		t.Errorf("the window that clicked was not told that the text was written")
	}
}

// Whenever the click comes, before the check, during it or after it, the text of the edited ticket is written: the check
// ends in the hold of the lock in which it finds that no click joined it.
func TestAClickAtAnyMomentOfTheReadOnlyCheckIsNotLost(t *testing.T) {
	t.Parallel()
	for i := 0; i < 25; i++ {
		f := makeFixture(t)
		f.turnOff()
		f.getSettled(explain)
		editTheTicket(f)
		f.clock.Add(2 * time.Minute)
		var window sync.WaitGroup
		window.Add(1)
		go func() {
			defer window.Done()
			f.get(auto)
		}()
		f.get(explain)
		window.Wait()
		f.svc.waitIdle()
		if got := f.get(); f.agent.count() != 2 || got.State != StateReady || got.Stale {
			t.Fatalf("round %d: the click was lost: %d runs, %+v", i, f.agent.count(), got)
		}
	}
}

// A click with no agent that can write it is told so, and joins nothing: the check ends as a check.
func TestAClickWithNoAgentLeavesTheReadOnlyCheckAlone(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.turnOff()
	f.getSettled(explain)
	editTheTicket(f)
	f.clock.Add(2 * time.Minute)
	release := f.holdGh(t)
	f.setAgent("")
	f.get(auto)
	if got := f.get(explain); got.State == StateWriting {
		t.Fatalf("with no agent the click shows a text being written: %+v", got)
	}
	release()
	f.svc.waitIdle()
	if f.agent.count() != 1 {
		t.Errorf("an agent ran with none to run: %d runs", f.agent.count())
	}
	if got := f.get(); got.State != StateReady || !got.Stale {
		t.Errorf("the check still tells the former text as such: %+v", got)
	}
}

// A pull request from a fork never takes its ticket from its branch name: the name is a stranger's.
func TestAPullRequestFromAForkNeverTakesItsTicketFromItsBranch(t *testing.T) {
	t.Parallel()
	for _, fork := range []bool{false, true} {
		f := makeFixture(t)
		f.gh.update(func(g *fakeGh) {
			p := g.prLocked(7)
			p.closing = nil
			p.body = "A change."
			p.headRef = "feature/41-cart-total"
			p.fork = fork
		})
		if got := f.getSettled(explain, noTickets); got.State != StateReady {
			t.Fatalf("fork %v: %+v", fork, got)
		}
		reads := f.gh.count("issue view 41 ")
		prompt := f.agent.last()
		switch {
		case fork && (reads != 0 || !strings.Contains(prompt, "- No ticket could be read for this pull request.")):
			t.Errorf("a pull request from a fork read the ticket of its branch: %d reads", reads)
		case !fork && reads != 1:
			t.Errorf("a pull request of the repository did not read the ticket of its branch: %d reads", reads)
		}
	}
}
