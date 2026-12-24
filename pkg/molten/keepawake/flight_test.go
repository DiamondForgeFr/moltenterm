// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// FR-CONV-003 (#3070), check 6 of the conversation's message: the conversation view presses Enter only while no permission
// request may be on the agent's screen. Each way a request leaves the gate without an answer is tested on its own: the
// agent draws its own dialog for it exactly then, so the request must stay in flight.

func (g *gateService) inFlight() bool {
	return g.s.gate.RequestInFlight("block-1")
}

// wentOn says the agent went on after the request: its state changed more than the slack after it came.
func (g *gateService) wentOn() {
	run := g.runs["block-1"]
	run.State = molten.AgentStateWorking
	run.StateSince = g.clock().UnixMilli() + gateMovedSlackMs + 5000
	g.runs["block-1"] = run
}

func (g *gateService) waiting() {
	run := g.runs["block-1"]
	run.State = molten.AgentStateWaiting
	run.StateSince = g.clock().UnixMilli() + 20
	g.runs["block-1"] = run
}

func TestNoRequestIsInFlightBeforeAnyIsAsked(t *testing.T) {
	g := makeGateService(t)
	if g.inFlight() {
		t.Fatal("a request is in flight with none asked")
	}
	if g.s.gate.RequestInFlight("") {
		t.Fatal("a request is in flight for no terminal")
	}
}

// The request is in flight from the hook's first call, held by the gate or not.
func TestRequestIsInFlightFromTheHooksFirstCall(t *testing.T) {
	g := makeGateService(t)
	g.s.watch(context.Background(), "block-1")
	answer := g.s.permission(context.Background(), hookRequest("go test ./..."))
	if answer.Wait == "" {
		t.Fatalf("the request was not held: %+v", answer)
	}
	if !g.inFlight() {
		t.Fatal("a held request is not in flight")
	}
}

// Way out 1: the deny list keeps the request for the developer, who answers it in the agent's own dialog.
func TestRequestInFlightAfterTheDenyListHandsItBack(t *testing.T) {
	g := makeGateService(t)
	g.s.watch(context.Background(), "block-1")
	if a := g.answerNow(hookRequest("git push --force origin main")); a.Decision != "" {
		t.Fatalf("the deny list's request got %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("the request the deny list handed back to the terminal is not in flight")
	}
	g.s.gate.Settle()
	if !g.inFlight() {
		t.Fatal("a state event that is not the agent going on ended it")
	}
}

// Way out 2: the hook has no budget to wait, so nothing is held and the agent's own prompt asks at once.
func TestRequestInFlightWhenTheHookHasNoBudget(t *testing.T) {
	g := makeGateService(t)
	g.s.watch(context.Background(), "block-1")
	req := hookRequest("go test ./...")
	req.HoldMs = 0
	if a := g.answerNow(req); a.Decision != "" || a.Wait != "" {
		t.Fatalf("got %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("a request with no budget to be held is not in flight")
	}
}

// Way out 3: no window shows the terminal's companion, so nothing is held either.
func TestRequestInFlightWhenNoWindowShowsTheCompanion(t *testing.T) {
	g := makeGateService(t)
	if a := g.answerNow(hookRequest("go test ./...")); a.Decision != "" || a.Wait != "" {
		t.Fatalf("got %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("a request nobody held is not in flight")
	}
}

// Way out 4: the deadline of the hold passed, and the request went back to the agent's prompt.
func TestRequestInFlightAfterTheHoldsDeadline(t *testing.T) {
	g := makeGateService(t)
	out, _ := g.held(hookRequest("go test ./..."))
	g.fire(0)
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook answered %+v after its budget", a)
	}
	if len(requestsOf(g.s.gate, "block-1")) != 0 {
		t.Fatalf("the request is still shown: %+v", requestsOf(g.s.gate, "block-1"))
	}
	if !g.inFlight() {
		t.Fatal("a request whose hold passed is not in flight: the agent draws its dialog now")
	}
}

// Way out 5: "Answer in the terminal" gives the request back to the agent's own dialog.
func TestRequestInFlightAfterAnswerInTheTerminal(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.held(hookRequest("go test ./..."))
	if got := g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateTerminal}); got.Status != GateAnswered {
		t.Fatalf("answer %+v", got)
	}
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook answered %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("a request answered in the terminal is not in flight")
	}
}

// Way out 6: a newer request of the terminal replaces the held one, which goes back to the agent's prompt.
func TestRequestInFlightAfterANewerRequestReplacedIt(t *testing.T) {
	g := makeGateService(t)
	first, _ := g.held(hookRequest("go test ./..."))
	second := g.permissionAsync(hookRequest("go vet ./..."))
	if a := recvAnswer(t, first); a.Decision != "" {
		t.Fatalf("the replaced request was answered %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("a replaced request is not in flight")
	}
	g.s.gate.ForgetBlock("block-1")
	if a := recvAnswer(t, second); a.Decision != "" {
		t.Fatalf("the closed terminal's request was answered %+v", a)
	}
}

// Way out 7: the hook gives up waiting.
func TestRequestInFlightWhenTheHookGivesUp(t *testing.T) {
	g := makeGateService(t)
	g.s.watch(context.Background(), "block-1")
	answer := g.s.permission(context.Background(), hookRequest("go test ./..."))
	if answer.Wait == "" {
		t.Fatalf("the request was not held: %+v", answer)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if a := g.s.gate.Wait(ctx, answer.Wait, "block-1"); a.Decision != "" {
		t.Fatalf("the hook that gave up got %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("a request whose hook gave up is not in flight")
	}
}

// An allow or a deny that goes back to the hook leaves the agent nothing to draw.
func TestRequestIsNotInFlightOnceTheDeveloperDecided(t *testing.T) {
	for _, decision := range []string{GateAllow, GateDeny} {
		g := makeGateService(t)
		out, shown := g.held(hookRequest("go test ./..."))
		if !g.inFlight() {
			t.Fatalf("%s: a held request is not in flight", decision)
		}
		g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: decision})
		if a := recvAnswer(t, out); a.Decision == "" {
			t.Fatalf("%s: the hook got no decision", decision)
		}
		if g.inFlight() {
			t.Fatalf("%s: a decided request is still in flight", decision)
		}
	}
}

func TestRequestIsNotInFlightOnceAnAutonomousModeApproved(t *testing.T) {
	g := makeGateService(t)
	if result := g.autonomous(gateSession, ModeFor, PeriodHour); result.Status != ModeSet {
		t.Fatalf("mode %+v", result)
	}
	if a := g.answerNow(hookRequest("go test ./...")); a.Decision != PermissionAllow {
		t.Fatalf("got %+v", a)
	}
	if g.inFlight() {
		t.Fatal("a request approved at once is in flight")
	}
}

func TestRequestIsNotInFlightOnceACoffeeApproved(t *testing.T) {
	g := makeGateService(t)
	g.env.work.Workspaces["ws-a"] = true
	if _, err := g.keeper.SetCoffee(context.Background(), "ws-a", true); err != nil {
		t.Fatal(err)
	}
	if a := g.answerNow(hookRequest("go test ./...")); a.Decision != PermissionAllow {
		t.Fatalf("the coffee did not approve: %+v", a)
	}
	if g.inFlight() {
		t.Fatal("a request a coffee approved is in flight")
	}
	if a := g.answerNow(hookRequest("git push --force origin main")); a.Decision != "" {
		t.Fatalf("the coffee approved the deny list's request: %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("the request the coffee kept for the terminal is not in flight")
	}
}

// A request that is handed back stays in flight until the agent's state shows it went on.
func TestRequestInFlightEndsWhenTheAgentGoesOn(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	g.waiting()
	if !g.inFlight() {
		t.Fatal("the agent waits for the developer and the request is not in flight")
	}
	g.s.gate.Settle()
	if !g.inFlight() {
		t.Fatal("a state event that left the agent waiting ended the request")
	}
	g.wentOn()
	if g.inFlight() {
		t.Fatal("the agent went on and the request is still in flight")
	}
}

// A state that changed within the request's own moment is the request's, not the agent going on.
func TestRequestInFlightKeepsTheStateOfItsOwnMoment(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	run := g.runs["block-1"]
	run.State = molten.AgentStateWorking
	run.StateSince = g.clock().UnixMilli() + gateMovedSlackMs/2
	g.runs["block-1"] = run
	if !g.inFlight() {
		t.Fatal("a state change a moment after the request ended it")
	}
}

func TestRequestInFlightEndsWhenTheAgentEnds(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	run := g.runs["block-1"]
	run.Running = false
	g.runs["block-1"] = run
	if g.inFlight() {
		t.Fatal("the agent ended and the request is still in flight")
	}
}

// A state event ends the requests of the agents that went on, with nobody asking.
func TestSettleEndsTheRequestsTheAgentWentOnAfter(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	g.wentOn()
	g.s.gate.Settle()
	g.s.gate.lock.Lock()
	left := len(g.s.gate.flights)
	g.s.gate.lock.Unlock()
	if left != 0 {
		t.Fatalf("%d terminals still hold requests after the agent went on", left)
	}
}

func TestRequestInFlightEndsWhenAnotherRunTookTheTerminal(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	run := g.runs["block-1"]
	run.Pid, run.PidStartMs = gateOtherAgent, gateAgentStart+9100
	g.runs["block-1"] = run
	if g.inFlight() {
		t.Fatal("another run is in the terminal and the request of the first is still in flight")
	}
}

func TestRequestInFlightEndsWithTheTerminal(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	g.s.gate.ForgetBlock("block-1")
	if g.inFlight() {
		t.Fatal("the terminal closed and its request is still in flight")
	}
}

// Two requests are two dialogs: deciding one leaves the other.
func TestOneDecidedRequestLeavesTheOtherInFlight(t *testing.T) {
	g := makeGateService(t)
	if result := g.autonomous(gateSession, ModeFor, PeriodHour); result.Status != ModeSet {
		t.Fatalf("mode %+v", result)
	}
	g.s.gate.BeginRequest("block-1")
	if a := g.answerNow(hookRequest("go test ./...")); a.Decision != PermissionAllow {
		t.Fatalf("got %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("deciding one request ended the other")
	}
	g.s.gate.DecideRequest("block-1")
	if g.inFlight() {
		t.Fatal("both are decided and a request is in flight")
	}
	g.s.gate.DecideRequest("block-1")
	if g.inFlight() {
		t.Fatal("a decision that matches no request brought one back")
	}
}

func TestRequestInFlightCountsOnlyItsOwnTerminal(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	if g.s.gate.RequestInFlight("block-2") {
		t.Fatal("another terminal's request is in flight")
	}
}

// The package's answer reads the gate wavesrv started, and a gate that does not run follows nothing.
func TestRequestInFlightOfThePackageReadsTheStartedGate(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	activeGate.Store(nil)
	if RequestInFlight("block-1") {
		t.Fatal("a request is in flight with no gate running")
	}
	activeGate.Store(g.s.gate)
	t.Cleanup(func() { activeGate.Store(nil) })
	if !RequestInFlight("block-1") {
		t.Fatal("the started gate's request is not in flight")
	}
}

// A program that asks over and over costs no memory and cannot overflow the count.
func TestRequestsInFlightAreBounded(t *testing.T) {
	g := makeGateService(t)
	for i := 0; i < flightMax+10; i++ {
		g.s.gate.BeginRequest("block-1")
	}
	g.s.gate.lock.Lock()
	open := g.s.gate.flights["block-1"].open
	g.s.gate.lock.Unlock()
	if open != flightMax {
		t.Fatalf("%d requests counted", open)
	}
}
