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

// stateChanged says the agent's state changed long after the request came: what Moved reads as the agent going on.
func (g *gateService) stateChanged(state string) {
	run := g.runs["block-1"]
	run.State = state
	run.StateSince = g.clock().UnixMilli() + gateMovedSlackMs + 5000
	g.runs["block-1"] = run
}

func (g *gateService) waiting() {
	run := g.runs["block-1"]
	run.State = molten.AgentStateWaiting
	run.StateSince = g.clock().UnixMilli() + 20
	g.runs["block-1"] = run
}

// answered says a person answered a dialog in the terminal and the agent's own hook reported afterwards.
func (g *gateService) answered() {
	run := g.runs["block-1"]
	run.Answered++
	g.runs["block-1"] = run
}

// turnEnded says the main session's hook reported done, a moment after the clock's now.
func (g *gateService) turnEnded() {
	run := g.runs["block-1"]
	run.State, run.StateByHook = molten.AgentStateDone, true
	run.EndedAt = g.clock().UnixMilli() + 3000
	g.runs["block-1"] = run
}

func (g *gateService) flightCount() int {
	g.s.gate.settleFlight("block-1")
	g.s.gate.lock.Lock()
	defer g.s.gate.lock.Unlock()
	if f := g.s.gate.flights["block-1"]; f != nil {
		return len(f.entries)
	}
	return 0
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

// A request that is handed back stays in flight until a person's answer, confirmed by the agent's own hook, ends it.
func TestRequestInFlightEndsWhenTheAnswerIsConfirmed(t *testing.T) {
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
	g.answered()
	if g.inFlight() {
		t.Fatal("the answer was confirmed and the request is still in flight")
	}
}

// M1 of the review of #3088: the state of the agent changing is not the dialog being answered. An Enter that made the agent
// idle, and a hook that reports working while a tool of the same turn ended, both leave the dialog on the screen.
func TestRequestInFlightKeepsItWhenOnlyTheStateChanged(t *testing.T) {
	for _, state := range []string{molten.AgentStateIdle, molten.AgentStateWorking} {
		g := makeGateService(t)
		g.answerNow(hookRequest("git push --force origin main"))
		g.waiting()
		g.stateChanged(state)
		g.s.gate.Settle()
		if !g.inFlight() {
			t.Fatalf("a state that became %s with no confirmed answer ended the request", state)
		}
	}
}

// M1: two requests are two dialogs. One confirmed answer ends the oldest only: the second dialog is still on the screen.
func TestOverlappingRequestsEndOneAnswerAtATime(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	g.answerNow(hookRequest("git push --force origin develop"))
	g.waiting()
	if got := g.flightCount(); got != 2 {
		t.Fatalf("%d requests followed, want 2", got)
	}
	g.stateChanged(molten.AgentStateIdle)
	if got := g.flightCount(); got != 2 {
		t.Fatalf("an idle state ended a request: %d left", got)
	}
	g.answered()
	if got := g.flightCount(); got != 1 || !g.inFlight() {
		t.Fatalf("one confirmed answer left %d requests, want the second one still in flight", got)
	}
	g.answered()
	if g.inFlight() {
		t.Fatal("both answers were confirmed and a request is still in flight")
	}
}

// An answer confirmed before the second request began is the first request's: it must not end the second.
func TestAnAnswerOfAnEarlierRequestDoesNotEndALaterOne(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	g.answered()
	g.answerNow(hookRequest("git push --force origin develop"))
	if got := g.flightCount(); got != 1 {
		t.Fatalf("%d requests followed after the first was answered and a second came, want 1", got)
	}
	g.s.gate.Settle()
	if !g.inFlight() {
		t.Fatal("the first request's confirmed answer ended the second request")
	}
}

// A count that went back to zero (another record of the agent) is not read as answers.
func TestAnAnswerCountThatFellEndsNothing(t *testing.T) {
	g := makeGateService(t)
	g.answered()
	g.answered()
	g.answerNow(hookRequest("git push --force origin main"))
	run := g.runs["block-1"]
	run.Answered = 0
	g.runs["block-1"] = run
	if !g.inFlight() {
		t.Fatal("a fallen count ended the request")
	}
	g.answered()
	if g.inFlight() {
		t.Fatal("an answer counted again from zero ended nothing")
	}
}

// A turn that ended has no dialog on its screen: the main session's done after the requests ends them all.
func TestRequestsEndWhenTheTurnEnds(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	g.answerNow(hookRequest("git push --force origin develop"))
	g.turnEnded()
	if g.inFlight() {
		t.Fatal("the turn ended and a request is still in flight")
	}
}

// A done that came before the request is the turn before's.
func TestATurnEndBeforeTheRequestEndsNothing(t *testing.T) {
	g := makeGateService(t)
	run := g.runs["block-1"]
	run.EndedAt = g.clock().UnixMilli() - 5000
	g.runs["block-1"] = run
	g.answerNow(hookRequest("git push --force origin main"))
	if !g.inFlight() {
		t.Fatal("a done reported before the request ended it")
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

// A state event ends the requests the agents' answers were confirmed for, with nobody asking.
func TestSettleEndsTheRequestsOfAConfirmedAnswer(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	g.answered()
	g.s.gate.Settle()
	g.s.gate.lock.Lock()
	left := len(g.s.gate.flights)
	g.s.gate.lock.Unlock()
	if left != 0 {
		t.Fatalf("%d terminals still hold requests after the answer was confirmed", left)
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

// Two requests are two dialogs: deciding one, by its number, leaves the other, whichever came first.
func TestOneDecidedRequestLeavesTheOtherInFlight(t *testing.T) {
	g := makeGateService(t)
	first := g.s.gate.BeginRequest("block-1")
	second := g.s.gate.BeginRequest("block-1")
	if first == 0 || second == 0 || first == second {
		t.Fatalf("requests numbered %d and %d", first, second)
	}
	g.s.gate.DecideRequest("block-1", second)
	if !g.inFlight() {
		t.Fatal("deciding the second request ended the first")
	}
	g.s.gate.DecideRequest("block-1", second)
	if !g.inFlight() {
		t.Fatal("a decision repeated for the same request ended the other")
	}
	g.s.gate.DecideRequest("block-1", 0)
	if !g.inFlight() {
		t.Fatal("a decision with no number ended a request")
	}
	g.s.gate.DecideRequest("block-1", first)
	if g.inFlight() {
		t.Fatal("both are decided and a request is in flight")
	}
}

// The latest request an allow or a deny went back for (#3097, the conversation view's footer): only a decision by its number
// tells it, and it ends with the run and with the terminal.
func TestRequestDecidedTellsTheDecidedRequestOnly(t *testing.T) {
	g := makeGateService(t)
	if began, decided := g.s.gate.RequestDecided("block-1"); began != 0 || decided != 0 {
		t.Fatalf("nothing decided yet: %d %d", began, decided)
	}
	seq := g.s.gate.BeginRequest("block-1")
	g.s.gate.DecideRequest("block-1", seq+1)
	if began, _ := g.s.gate.RequestDecided("block-1"); began != 0 {
		t.Fatal("a decision for another number told a decided request")
	}
	g.s.gate.DecideRequest("block-1", seq)
	began, decided := g.s.gate.RequestDecided("block-1")
	if began == 0 || decided < began {
		t.Fatalf("the decided request: began %d, decided %d", began, decided)
	}
	if b, _ := g.s.gate.RequestDecided("block-2"); b != 0 {
		t.Fatal("another terminal's decision")
	}
	run := g.runs["block-1"]
	run.Pid, run.PidStartMs = gateOtherAgent, gateAgentStart+9100
	g.runs["block-1"] = run
	if b, _ := g.s.gate.RequestDecided("block-1"); b != 0 {
		t.Fatal("another run is in the terminal and the first run's decision still counts")
	}
	g.s.gate.ForgetBlock("block-1")
	if b, _ := g.s.gate.RequestDecided("block-1"); b != 0 {
		t.Fatal("the terminal closed and its decision still counts")
	}
}

func TestRequestInFlightCountsOnlyItsOwnTerminal(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	if g.s.gate.RequestInFlight("block-2") {
		t.Fatal("another terminal's request is in flight")
	}
}

// The package's answer reads the gate wavesrv started, and a gate that does not run follows nothing: RequestsFollowed says
// so, for the caller that must be sure before it presses a key while the agent works.
func TestRequestInFlightOfThePackageReadsTheStartedGate(t *testing.T) {
	g := makeGateService(t)
	g.answerNow(hookRequest("git push --force origin main"))
	activeGate.Store(nil)
	if RequestInFlight("block-1") {
		t.Fatal("a request is in flight with no gate running")
	}
	if RequestsFollowed() {
		t.Fatal("requests are followed with no gate running")
	}
	activeGate.Store(g.s.gate)
	t.Cleanup(func() { activeGate.Store(nil) })
	if !RequestInFlight("block-1") {
		t.Fatal("the started gate's request is not in flight")
	}
	if !RequestsFollowed() {
		t.Fatal("requests are not followed with a gate running")
	}
}

// A program that asks over and over costs no memory: the requests past the bound are followed as one that ends with the
// turn, never dropped.
func TestRequestsInFlightAreBounded(t *testing.T) {
	g := makeGateService(t)
	for i := 0; i < flightMax+10; i++ {
		g.s.gate.BeginRequest("block-1")
	}
	g.s.gate.lock.Lock()
	open, saturated := len(g.s.gate.flights["block-1"].entries), g.s.gate.flights["block-1"].saturated
	g.s.gate.lock.Unlock()
	if open != flightMax || !saturated {
		t.Fatalf("%d requests followed, saturated %v", open, saturated)
	}
	for i := 0; i < flightMax+10; i++ {
		g.answered()
	}
	if !g.inFlight() {
		t.Fatal("answers ended the requests that were not told apart")
	}
	g.turnEnded()
	if g.inFlight() {
		t.Fatal("the turn ended and the requests that were not told apart are still in flight")
	}
}
