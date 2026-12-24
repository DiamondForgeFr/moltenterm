// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentquestion"
)

// FR-CONV-003 (#3070): a request is held for a developer who can see it. A conversation view says when it leaves, and a
// window that died without a word is forgotten by its lease; a request nobody sees goes back to the agent's own prompt,
// where the agent's dialog is, and stays in flight.

// waitTimers waits for the gate to make n timers; it only bounds a failing run.
func (f *gateFixture) waitTimers(n int) {
	f.t.Helper()
	deadline := time.Now().Add(gateDeadline)
	for f.timerCount() < n {
		if time.Now().After(deadline) {
			f.t.Fatalf("waited for %d timers, %d were made", n, f.timerCount())
		}
		runtime.Gosched()
	}
}

func noAnswerYet(t *testing.T, out <-chan PermissionAnswer) {
	t.Helper()
	select {
	case a := <-out:
		t.Fatalf("the hook was answered: %+v", a)
	default:
	}
}

func TestALeavingViewGivesTheHeldQuestionBackToTheTerminal(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	if got := g.s.gate.Leave("block-1", testView); got.Status != GateLeft {
		t.Fatalf("leave %+v", got)
	}
	if a := recvAnswer(t, out); a.Decision != "" || a.Message != "" || a.Input != nil {
		t.Fatalf("the hook was given an answer: %+v", a)
	}
	if len(requestsOf(g.s.gate, "block-1")) != 0 {
		t.Fatal("the question is still shown")
	}
	if g.s.gate.WatchingQuestions("block-1") || g.s.gate.Watching("block-1") {
		t.Fatal("the view's claim was kept")
	}
	if !g.inFlight() {
		t.Fatal("a question given back to the terminal is not in flight: the agent's dialog is on its screen")
	}
	if got := g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0}}, agentquestion.Pick{Choices: []int{0}})); got.Status != GateGone {
		t.Fatalf("an answer after the view left: %+v", got)
	}
	// The view that left holds nothing: the next question goes to the terminal at once.
	if a := recvAnswer(t, g.permissionAsync(askRequest(questionInput()))); a.Decision != "" || a.Wait != "" {
		t.Fatalf("a question was held for a view that left: %+v", a)
	}
}

// Two views of one terminal (two windows, or two views of one) are told apart: one leaving keeps the other's claim, and
// with it the question, which the other still answers.
func TestOneViewLeavingNeverDropsTheOtherViewsClaim(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	g.s.watchFor(context.Background(), "block-1", otherView)
	g.s.gate.Leave("block-1", testView)
	noAnswerYet(t, out)
	if held := requestsOf(g.s.gate, "block-1"); len(held) != 1 || held[0].State != RequestHeld {
		t.Fatalf("the question is not held for the view that stays: %+v", held)
	}
	if !g.s.gate.WatchingQuestions("block-1") {
		t.Fatal("the other view's claim was dropped")
	}
	if got := g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0}}, agentquestion.Pick{Choices: []int{0}})); got.Status != GateAnswered {
		t.Fatalf("the view that stayed could not answer: %+v", got)
	}
	if a := recvAnswer(t, out); a.Decision != PermissionAllow {
		t.Fatalf("the hook got %+v", a)
	}

	// The last view to leave gives the next question back.
	out, _ = g.heldQuestion(questionInput())
	g.s.gate.Leave("block-1", testView)
	g.s.gate.Leave("block-1", otherView)
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook was answered: %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("the question given back is not in flight")
	}
}

func TestALeaveOfAViewThatNeverWatchedChangesNothing(t *testing.T) {
	g := makeGateService(t)
	out, _ := g.heldQuestion(questionInput())
	for _, view := range []string{otherView, "view-99999999", "", "not a view id"} {
		g.s.gate.Leave("block-1", view)
	}
	g.s.gate.Leave("block-2", testView)
	noAnswerYet(t, out)
	if !g.s.gate.WatchingQuestions("block-1") {
		t.Fatal("a view that never watched dropped the claim of one that did")
	}
	if got := g.s.gate.Leave("", testView); got.Status != GateInvalid {
		t.Fatalf("a leave with no terminal: %+v", got)
	}
}

// A window that died says nothing: what remains of its claim is the view lease, and the question goes back when it lapses.
func TestAQuestionGoesBackWhenItsViewStopsRenewing(t *testing.T) {
	g := makeGateService(t)
	out, _ := g.heldQuestion(questionInput())
	g.waitTimers(2)
	if d := g.timerAt(1).d; d != ViewLease {
		t.Fatalf("the lapse is watched at %v, the view lease is %v", d, ViewLease)
	}

	// A renewal in time keeps it: the lapse is checked again at the new end.
	g.advance(ViewLease - time.Second)
	g.s.watchFor(context.Background(), "block-1", testView)
	g.advance(2 * time.Second)
	g.fire(1)
	g.waitTimers(3)
	noAnswerYet(t, out)
	if held := requestsOf(g.s.gate, "block-1"); len(held) != 1 || held[0].State != RequestHeld {
		t.Fatalf("a renewed claim lost its question: %+v", held)
	}

	// Without one the claim lapses, and so does what it held.
	g.advance(ViewLease)
	g.fire(2)
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook was answered: %+v", a)
	}
	if len(requestsOf(g.s.gate, "block-1")) != 0 {
		t.Fatal("the question is still shown")
	}
	if !g.inFlight() {
		t.Fatal("a question given back when its view died is not in flight")
	}
}

func TestAViewLeaseIsShorterThanTheCompanionsAndKeepsOneMissedRenewal(t *testing.T) {
	// The view renews every PermitViewWatchEveryMs (4 s, in companion-permit-model.ts): the lease lets one renewal be missed.
	const renewEvery = 4 * time.Second
	if ViewLease >= WatchLease || ViewLease < 2*renewEvery+renewEvery/2 {
		t.Fatalf("the view lease %v, the companion's %v, a renewal every %v", ViewLease, WatchLease, renewEvery)
	}
}

// A permission is held for any claim, the companion's included: a view leaving gives it back only when none is left.
func TestAViewLeavingKeepsAHeldPermissionTheCompanionStillWatches(t *testing.T) {
	g := makeGateService(t)
	g.s.watchFor(context.Background(), "block-1", testView)
	out, shown := g.held(hookRequest("go test ./..."))
	g.s.gate.Leave("block-1", testView)
	noAnswerYet(t, out)
	if held := requestsOf(g.s.gate, "block-1"); len(held) != 1 || held[0].State != RequestHeld {
		t.Fatalf("the companion's request was given back: %+v", held)
	}
	if got := g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateAllow}); got.Status != GateAnswered {
		t.Fatalf("answer %+v", got)
	}
	if a := recvAnswer(t, out); a.Decision != PermissionAllow {
		t.Fatalf("the hook got %+v", a)
	}
}

func TestAViewLeavingGivesBackAHeldPermissionNoOneElseWatches(t *testing.T) {
	g := makeGateService(t)
	g.s.watchFor(context.Background(), "block-1", testView)
	out := g.permissionAsync(hookRequest("go test ./..."))
	g.until("the request to be held", func() bool {
		held := requestsOf(g.s.gate, "block-1")
		return len(held) == 1 && held[0].State == RequestHeld
	})
	g.s.gate.Leave("block-1", testView)
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook was answered: %+v", a)
	}
	if len(requestsOf(g.s.gate, "block-1")) != 0 {
		t.Fatal("the permission is still held for nobody")
	}
	if !g.inFlight() {
		t.Fatal("a permission given back is not in flight")
	}
}

// What is left of a companion that died without a word is its lease, too: nobody sees the request it held.
func TestAHeldPermissionGoesBackWhenNoWindowSaysItLooksAnyMore(t *testing.T) {
	g := makeGateService(t)
	out, _ := g.held(hookRequest("go test ./..."))
	g.waitTimers(2)
	if d := g.timerAt(1).d; d != WatchLease {
		t.Fatalf("the lapse is watched at %v, the companion's lease is %v", d, WatchLease)
	}
	g.advance(WatchLease + time.Second)
	g.fire(1)
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook was answered: %+v", a)
	}
	if len(requestsOf(g.s.gate, "block-1")) != 0 || !g.inFlight() {
		t.Fatalf("the request is still shown, or no longer in flight: %+v", requestsOf(g.s.gate, "block-1"))
	}
}

// A question needs a conversation view's claim, not the companion's, even when the companion's outlives the view's.
func TestACompanionClaimNeverHoldsAQuestion(t *testing.T) {
	g := makeGateService(t)
	out, _ := g.heldQuestion(questionInput())
	g.s.watch(context.Background(), "block-1")
	g.s.gate.Leave("block-1", testView)
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook was answered: %+v", a)
	}
	if g.s.gate.WatchingQuestions("block-1") || !g.s.gate.Watching("block-1") {
		t.Fatal("the companion's claim became a question claim, or was lost")
	}
}

func TestAViewNeedsAnIdAndATerminalHasFewViews(t *testing.T) {
	g := makeGateService(t)
	gate := g.s.gate
	for _, id := range []string{"", "short", strings.Repeat("a", 65), "has a space", "bad/slash-12", "caf\u00e9-view-1", companionHolder} {
		if gate.WatchView("block-1", id) {
			t.Errorf("%q was taken as a view", id)
		}
		if got := gate.Leave("block-1", id); got.Status != GateInvalid {
			t.Errorf("%q left: %+v", id, got)
		}
	}
	if gate.WatchView("", testView) || gate.Watching("") {
		t.Fatal("a view claimed no terminal")
	}
	if got := g.s.watchFor(context.Background(), "block-1", "short"); gate.Watching("block-1") || got.BlockId != "block-1" {
		t.Fatalf("a bad view id gave a claim: %+v", got)
	}
	for i := 0; i < maxViewClaims; i++ {
		if !gate.WatchView("block-1", fmt.Sprintf("view-%08d", i)) {
			t.Fatalf("view %d was refused", i)
		}
	}
	if gate.WatchView("block-1", "view-one-more") {
		t.Fatal("a terminal takes more views than the limit")
	}
	if !gate.WatchView("block-1", "view-00000003") {
		t.Fatal("a view that is there could not renew")
	}
	if !gate.WatchView("block-2", "view-one-more") {
		t.Fatal("the limit is one terminal's")
	}
	g.advance(ViewLease + time.Second)
	if !gate.WatchView("block-1", "view-one-more") {
		t.Fatal("lapsed claims left no room")
	}
}

func TestAClosedTerminalForgetsItsClaims(t *testing.T) {
	g := makeGateService(t)
	out, _ := g.heldQuestion(questionInput())
	g.s.gate.ForgetBlock("block-1")
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook was answered: %+v", a)
	}
	if g.s.gate.Watching("block-1") || g.s.gate.WatchingQuestions("block-1") {
		t.Fatal("a closed terminal kept its claims")
	}
}

// A view may leave between the look of the service at the claims (WatchingQuestions, Watching) and the gate's own, made in the
// lock that keeps the request. Run in that order, the request is not held: nobody is left to give it back before its two
// minutes. The hook is answered at once, so that the agent's own prompt asks it (#3070).
func TestARequestOpenedAfterItsViewLeftIsNotHeld(t *testing.T) {
	g := makeGateService(t)
	gate := g.s.gate
	g.s.watchFor(context.Background(), "block-1", testView)
	if !gate.WatchingQuestions("block-1") || !gate.Watching("block-1") {
		t.Fatal("the service's own look does not see the view")
	}
	gate.Leave("block-1", testView)
	questions, ok := agentquestion.Read(questionInput())
	if !ok {
		t.Fatal("the question was not read")
	}
	if id := gate.Open(HoldRequest{Req: askRequest(questionInput()), Hold: GateGrace, Questions: questions}); id != "" {
		t.Fatalf("a question was held for a view that left: %q", id)
	}
	if id := gate.Open(HoldRequest{Req: hookRequest("go test ./..."), Hold: GateGrace}); id != "" {
		t.Fatalf("a permission was held for a view that left: %q", id)
	}
	if len(requestsOf(gate, "block-1")) != 0 {
		t.Fatalf("a request is shown with nobody to give it back: %+v", requestsOf(gate, "block-1"))
	}
	for i := 0; i < g.timerCount(); i++ {
		if !g.timerAt(i).stopped {
			t.Errorf("timer %d of a request that was not kept is still running", i)
		}
	}
}

// What is held for each claim stays as it was: the companion's claim holds a permission, and never a question.
func TestARequestOpenedAfterItsViewLeftIsHeldForTheCompanionOnlyWhenItIsAPermission(t *testing.T) {
	g := makeGateService(t)
	gate := g.s.gate
	g.s.watchFor(context.Background(), "block-1", testView)
	gate.Leave("block-1", testView)
	gate.Watch("block-1")
	questions, _ := agentquestion.Read(questionInput())
	if id := gate.Open(HoldRequest{Req: askRequest(questionInput()), Hold: GateGrace, Questions: questions}); id != "" {
		t.Fatalf("a question was held for the companion: %q", id)
	}
	id := gate.Open(HoldRequest{Req: hookRequest("go test ./..."), Hold: GateGrace})
	if id == "" {
		t.Fatal("a permission was not held for the companion")
	}
	if held := requestsOf(gate, "block-1"); len(held) != 1 || held[0].Id != id || held[0].State != RequestHeld {
		t.Fatalf("shown %+v", held)
	}
}

// A request that is refused for want of a claim takes nothing from the terminal: the one held before it stays, and goes back
// when its own claim's lapse says so, as it always did.
func TestARequestRefusedForWantOfAClaimLeavesTheHeldOneAlone(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	g.waitTimers(2)
	g.advance(ViewLease + time.Second)
	if id := g.s.gate.Open(HoldRequest{Req: hookRequest("go vet ./..."), Hold: GateGrace}); id != "" {
		t.Fatalf("a request was held with no claim left: %q", id)
	}
	noAnswerYet(t, out)
	if held := requestsOf(g.s.gate, "block-1"); len(held) != 1 || held[0].Id != shown.Id || held[0].State != RequestHeld {
		t.Fatalf("the question held before was taken away: %+v", held)
	}
	g.fire(1)
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook was answered: %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("a question given back at the lapse is not in flight")
	}
}
