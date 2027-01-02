// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/baseds"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
)

// #3203: a permission request of a Claude Code that draws its dialog while its hook waits is held with no window showing the
// terminal, for as long as the run's hook may wait, and goes as soon as the terminal answered it.

const besideBudget = molten.ClaudeHeldPermissionHookTimeout * time.Second

func makeBesideService(t *testing.T) *gateService {
	g := makeGateService(t)
	report := claudeReport("block-1")
	report.ApprovalBudget = molten.ClaudeHeldPermissionHookTimeout
	g.reports["block-1"] = report
	g.s.gate.env.Resumed = func(blockId string) { g.resumed = append(g.resumed, blockId) }
	g.waiting()
	return g
}

func besideRequest(command string) PermissionRequest {
	req := hookRequest(command)
	req.HoldMs = (besideBudget - molten.PermissionHookMargin).Milliseconds()
	return req
}

// heldUnseen asks with no window showing the terminal, and returns once the hook awaits the answer.
func (g *gateService) heldUnseen(ctx context.Context, req PermissionRequest) (<-chan PermissionAnswer, GateRequest) {
	g.t.Helper()
	first := g.answerNow(req)
	if first.Wait == "" || !first.Waiting {
		g.t.Fatalf("a request with no window was answered %+v", first)
	}
	shown := g.only()
	if shown.Id != first.Wait || shown.State != RequestHeld {
		g.t.Fatalf("shown %+v", shown)
	}
	out := make(chan PermissionAnswer, 1)
	go func() { out <- g.s.gate.Wait(ctx, first.Wait, req.BlockId) }()
	return out, shown
}

func (g *gateService) only() GateRequest {
	g.t.Helper()
	shown := requestsOf(g.s.gate, "block-1")
	if len(shown) != 1 {
		g.t.Fatalf("%d requests are shown: %+v", len(shown), shown)
	}
	return shown[0]
}

func (g *gateService) click(id string, decision string) string {
	return g.s.gate.Answer(GateAnswer{Id: id, BlockId: "block-1", Decision: decision}).Status
}

// openStep is the window's first click on a request that takes two: the word of its second step.
func (g *gateService) openStep(id string) string {
	g.t.Helper()
	got := g.s.gate.Confirm(GateConfirmRequest{Id: id, BlockId: "block-1"})
	if got.Status != GateOpened || got.Word == "" {
		g.t.Fatalf("the second step: %+v", got)
	}
	g.advance(confirmSettle)
	return got.Word
}

func (g *gateService) say(id string, word string) string {
	return g.s.gate.Answer(GateAnswer{Id: id, BlockId: "block-1", Decision: GateAllow, Confirm: word}).Status
}

// allow is the developer's allow from a window, in the steps the request takes.
func (g *gateService) allow(shown GateRequest) string {
	g.t.Helper()
	if !shown.Confirm {
		return g.click(shown.Id, GateAllow)
	}
	if got := g.click(shown.Id, GateAllow); got != GateInvalid {
		g.t.Fatalf("an allow in one step: %s", got)
	}
	return g.say(shown.Id, g.openStep(shown.Id))
}

// typed says a key that may answer a dialog was typed in the terminal now.
func (g *gateService) typed() {
	run := g.runs["block-1"]
	run.AnswerKeyAt = g.clock().UnixMilli()
	g.runs["block-1"] = run
}

func (g *gateService) mustBeOver(out <-chan PermissionAnswer, id string) {
	g.t.Helper()
	if a := recvAnswer(g.t, out); a.Decision != "" {
		g.t.Fatalf("the hook got %+v", a)
	}
	if shown := requestsOf(g.s.gate, "block-1"); len(shown) != 0 {
		g.t.Fatalf("the card is still there: %+v", shown)
	}
	if got := g.click(id, GateAllow); got != GateGone {
		g.t.Fatalf("a late click: %s", got)
	}
}

func TestBesideRequestWaitsForTheDeveloperToComeBack(t *testing.T) {
	t.Parallel()
	for decision, want := range map[string]string{GateAllow: PermissionAllow, GateDeny: PermissionDeny} {
		g := makeBesideService(t)
		out, shown := g.heldUnseen(context.Background(), besideRequest("go test ./..."))
		if d := g.timerAt(0).d; d != besideBudget-molten.PermissionHookMargin {
			t.Fatalf("held for %v", d)
		}
		g.advance(8 * time.Hour)
		g.s.gate.Settle()
		if got := g.click(shown.Id, decision); got != GateAnswered {
			t.Fatalf("%s eight hours later: %s", decision, got)
		}
		if a := recvAnswer(t, out); a.Decision != want {
			t.Fatalf("the hook got %+v, want %s", a, want)
		}
		if len(g.resumed) != 1 || g.resumed[0] != "block-1" {
			t.Fatalf("the agent goes on: %v", g.resumed)
		}
		if got := g.click(shown.Id, GateAllow); got != GateGone {
			t.Fatalf("an answer is replayed: %s", got)
		}
	}
}

// Leaving the view, switching tab or minimising: the view says it leaves, or its lease and the companion's lapse.
func TestBesideRequestSurvivesTheViewsLeaving(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	g.s.watch(context.Background(), "block-1")
	g.s.watchFor(context.Background(), "block-1", testView)
	out, shown := g.heldUnseen(context.Background(), besideRequest("go test ./..."))
	if got := g.s.gate.Leave("block-1", testView); got.Status != GateLeft {
		t.Fatalf("leave %+v", got)
	}
	g.advance(2 * WatchLease)
	g.s.gate.releaseUnclaimed("block-1")
	g.s.gate.Settle()
	if left := g.only(); left.Id != shown.Id || left.State != RequestHeld {
		t.Fatalf("shown %+v", left)
	}
	if got := g.click(shown.Id, GateAllow); got != GateAnswered {
		t.Fatalf("answer %s", got)
	}
	if a := recvAnswer(t, out); a.Decision != PermissionAllow {
		t.Fatalf("the hook got %+v", a)
	}
}

// At the bound's end the hook goes with nothing, and the card says why only the terminal can answer, until the agent goes on.
func TestBesideRequestSaysWhyOnlyTheTerminalAnswersOnceItsTimeIsOver(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	out, shown := g.heldUnseen(context.Background(), besideRequest("go test ./..."))
	g.advance(besideBudget - molten.PermissionHookMargin)
	g.fire(0)
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook got %+v", a)
	}
	g.advance(2 * terminalKeep)
	g.s.gate.Settle()
	left := g.only()
	if left.State != RequestTerminal || !left.Expired || left.Reason == "" || left.ReasonText == nil ||
		left.ReasonText.Code != "keepawake.gate.holdover" || left.ToolInput["command"] != "go test ./..." || left.Deadline != 0 {
		t.Fatalf("shown %+v", left)
	}
	for _, id := range []string{shown.Id, left.Id} {
		if got := g.click(id, GateAllow); got != GateGone {
			t.Fatalf("a click after the bound: %s", got)
		}
	}
	if !g.inFlight() {
		t.Fatal("the dialog is still on the screen")
	}
	g.typed()
	g.s.gate.Settle()
	if shown := requestsOf(g.s.gate, "block-1"); len(shown) != 0 {
		t.Fatalf("still shown after the terminal answered: %+v", shown)
	}
}

// A computer that slept: the agent's clock ends the hook at its budget before this one's timer goes off.
func TestBesideHookEndedAtItsBudgetIsTheBoundsEnd(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	out, _ := g.heldUnseen(ctx, besideRequest("ls"))
	g.advance(besideBudget)
	cancel()
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook got %+v", a)
	}
	if left := g.only(); left.State != RequestTerminal || !left.Expired {
		t.Fatalf("shown %+v", left)
	}
}

func TestBesideRequestGoesWhenTheTerminalAnswers(t *testing.T) {
	t.Parallel()
	cases := map[string]func(g *gateService){
		"a key typed":            func(g *gateService) { g.typed() },
		"a hook confirms":        func(g *gateService) { g.answered() },
		"the turn ended":         func(g *gateService) { g.turnEnded() },
		"the agent is at rest":   func(g *gateService) { g.stateChanged(molten.AgentStateIdle) },
		"the agent ended":        func(g *gateService) { delete(g.runs, "block-1") },
		"another run took place": func(g *gateService) { g.runs["block-1"] = otherGateRun() },
	}
	for name, happens := range cases {
		t.Run(name, func(t *testing.T) {
			g := makeBesideService(t)
			out, shown := g.heldUnseen(context.Background(), besideRequest("rm build.log"))
			g.advance(10 * time.Second)
			happens(g)
			g.s.gate.Settle()
			g.mustBeOver(out, shown.Id)
			if len(g.resumed) != 0 {
				t.Fatalf("no window answered: %v", g.resumed)
			}
		})
	}
}

func otherGateRun() molten.AgentRunInfo {
	run := gateRun(gateSession)
	run.Pid, run.PidStartMs, run.State = gateOtherAgent, gateAgentStart+9100, molten.AgentStateWaiting
	return run
}

// The click that comes before the settle: the terminal's answer already ended the request.
func TestBesideClickJustAfterTheTerminalsAnswerApprovesNothing(t *testing.T) {
	t.Parallel()
	cases := map[string]func(g *gateService){
		"a key typed": func(g *gateService) { g.typed() },
		"another run": func(g *gateService) { g.runs["block-1"] = otherGateRun() },
	}
	for name, happens := range cases {
		g := makeBesideService(t)
		out, shown := g.heldUnseen(context.Background(), besideRequest("rm build.log"))
		g.advance(10 * time.Second)
		happens(g)
		if got := g.click(shown.Id, GateAllow); got != GateGone {
			t.Fatalf("%s: a late click: %s", name, got)
		}
		g.mustBeOver(out, shown.Id)
	}
}

// A tool of the same turn that ends says working while the dialog is still open: the request stays.
func TestBesideRequestSurvivesAParallelToolsReport(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	_, shown := g.heldUnseen(context.Background(), besideRequest("go test ./..."))
	g.stateChanged(molten.AgentStateWorking)
	g.advance(time.Hour)
	g.s.gate.Settle()
	if left := g.only(); left.Id != shown.Id || left.State != RequestHeld {
		t.Fatalf("shown %+v", left)
	}
}

// One request shown at a time: a second one takes the first's place, and a click on the first reaches neither while it is
// behind. The agent still waits on the first's dialog once the second is answered from a window: its card is back.
func TestBesideSecondRequestTakesTheFirstsPlace(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	firstOut, first := g.heldUnseen(context.Background(), besideRequest("go test ./a"))
	g.advance(time.Second)
	secondOut, second := g.heldUnseen(context.Background(), besideRequest("go test ./b"))
	if got := g.click(first.Id, GateAllow); got != GateGone {
		t.Fatalf("a click on the first: %s", got)
	}
	if got := g.click(second.Id, GateAllow); got != GateAnswered {
		t.Fatalf("a click on the second: %s", got)
	}
	if a := recvAnswer(t, secondOut); a.Decision != PermissionAllow {
		t.Fatalf("the second got %+v", a)
	}
	if left := g.only(); left.Id != first.Id || len(g.resumed) != 0 || !g.inFlight() {
		t.Fatalf("shown %+v, resumed %v, in flight %v", left, g.resumed, g.inFlight())
	}
	if got := g.click(first.Id, GateDeny); got != GateAnswered {
		t.Fatalf("a click on the first, back: %s", got)
	}
	if a := recvAnswer(t, firstOut); a.Decision != PermissionDeny {
		t.Fatalf("the first got %+v", a)
	}
	if len(g.resumed) != 1 {
		t.Fatalf("resumed %v", g.resumed)
	}
}

// The conversation presses Enter only while no dialog may be on the screen: not while the hook waits, and not until the
// agent had the time to close the dialog of a request a window answered.
func TestBesideRequestIsInFlightUntilItsDialogCloses(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	out, shown := g.heldUnseen(context.Background(), besideRequest("go test ./..."))
	g.advance(time.Hour)
	if !g.inFlight() {
		t.Fatal("a request held beside its dialog is not in flight")
	}
	g.click(shown.Id, GateDeny)
	recvAnswer(t, out)
	if !g.inFlight() {
		t.Fatal("the dialog is taken for closed before the agent read the answer")
	}
	g.advance(dialogCloses)
	if g.inFlight() {
		t.Fatal("still in flight once the dialog closed")
	}
}

// An answer whose hook is gone reached no agent: the dialog is still there.
func TestBesideAnswerToAGoneHookKeepsTheRequestInFlight(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	first := g.answerNow(besideRequest("ls"))
	g.click(first.Wait, GateAllow)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	g.s.gate.Wait(ctx, first.Wait, "block-1")
	g.advance(time.Minute)
	if !g.inFlight() || len(g.resumed) != 0 {
		t.Fatalf("in flight %v, resumed %v", g.inFlight(), g.resumed)
	}
}

// A hook killed between its two calls awaits nothing: its request goes.
func TestBesideRequestNobodyAwaitsGoes(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	first := g.answerNow(besideRequest("ls"))
	g.waitTimers(2)
	if d := g.timerAt(1).d; d != awaitWithin {
		t.Fatalf("the hook is given %v", d)
	}
	g.fire(1)
	g.until("the request to go", func() bool { return len(requestsOf(g.s.gate, "block-1")) == 0 })
	if got := g.click(first.Wait, GateAllow); got != GateGone {
		t.Fatalf("a click: %s", got)
	}
}

func TestBesideRequestAwaitedIsNotDroppedByTheFirstDelay(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	_, shown := g.heldUnseen(context.Background(), besideRequest("ls"))
	e := g.s.gate.besideOf(shown.Id)
	select {
	case <-e.awaited:
	case <-time.After(gateDeadline):
		t.Fatal("the hook never came")
	}
	if g.s.gate.dropUnawaited(e) {
		t.Fatal("a request its hook awaits was dropped")
	}
}

// The connection of the hook closes: through the route, the card goes at once and a late click approves nothing.
func TestBesideRequestGoesWithItsHooksConnection(t *testing.T) {
	t.Parallel()
	e := routetest.Make(t)
	g := makeBesideService(t)
	report := g.reports["block-1"]
	report.BlockId = routetest.TerminalBlock
	g.reports[routetest.TerminalBlock] = report
	g.runs[routetest.TerminalBlock] = g.runs["block-1"]
	g.setBlock(routetest.TerminalBlock, BlockInfo{WorkspaceId: "ws-a"})
	route := (&routeLink{s: g.s}).route()
	handle, awaited, ended := route.Handler, make(chan struct{}), make(chan struct{})
	route.Handler = func(ctx context.Context, command string, caller localroute.Caller, data any) (any, error) {
		if command != PermissionWaitCommand {
			return handle(ctx, command, caller, data)
		}
		close(awaited)
		defer close(ended)
		return handle(ctx, command, caller, data)
	}
	link, err := localroute.MakeLink(e.Router, route)
	if err != nil {
		t.Fatal(err)
	}
	req := besideRequest("go test ./...")
	req.BlockId = routetest.TerminalBlock
	out, errStr := routetest.Ask(t, link, e.Terminal(), PermissionCommand, req)
	id, _ := out.(map[string]any)["wait"].(string)
	if errStr != "" || id == "" {
		t.Fatalf("first call %v %q", out, errStr)
	}
	routetest.Start(t, link, e.Terminal(), PermissionWaitCommand, PermissionWait{BlockId: routetest.TerminalBlock, Id: id})
	mustClose(t, awaited, "the hook to await its request")
	e.Router.UnregisterLink(baseds.LinkId(e.Terminal().Link))
	mustClose(t, ended, "the wait to end with its caller")
	if shown := requestsOf(g.s.gate, routetest.TerminalBlock); len(shown) != 0 {
		t.Fatalf("the card is still there: %+v", shown)
	}
	if got := g.s.gate.Answer(GateAnswer{Id: id, BlockId: routetest.TerminalBlock, Decision: GateAllow}); got.Status != GateGone {
		t.Fatalf("a late click: %+v", got)
	}
}

func mustClose(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(gateDeadline):
		t.Fatalf("waited for %s", what)
	}
}

// What keeps the rule of before: a run with no long budget, an agent's question, Codex, a coffee.
func TestOnlyATriedClaudeCodesPermissionIsHeldUnseen(t *testing.T) {
	t.Parallel()
	nothing := func(name string, g *gateService, req PermissionRequest) {
		t.Helper()
		if a := g.answerNow(req); a.Wait != "" || a.Decision != "" || a.Waiting {
			t.Errorf("%s: %+v", name, a)
		}
		for _, r := range requestsOf(g.s.gate, "block-1") {
			if r.State == RequestHeld {
				t.Errorf("%s is held: %+v", name, r)
			}
		}
	}
	older := makeBesideService(t)
	older.reports["block-1"] = claudeReport("block-1")
	nothing("a run started with the short budget", older, besideRequest("ls"))
	older.s.watch(context.Background(), "block-1")
	if a := older.answerNow(besideRequest("ls")); a.Wait == "" || a.Waiting || a.WaitMs != GateGrace.Milliseconds() {
		t.Errorf("a run with the short budget and a window: %+v", a)
	}

	nothing("a question", makeBesideService(t), func() PermissionRequest {
		req := askRequest(questionInput())
		req.HoldMs = besideRequest("").HoldMs
		return req
	}())

	codex := makeBesideService(t)
	report := codex.reports["block-1"]
	report.Agent = molten.AgentIdCodex
	codex.reports["block-1"] = report
	req := besideRequest("ls")
	req.Agent = molten.AgentIdCodex
	nothing("Codex", codex, req)

	other := besideRequest("ls")
	other.FromBlock = false
	nothing("another terminal's", makeBesideService(t), other)

	coffee := makeBesideService(t)
	coffee.env.work.Workspaces["ws-a"] = true
	if _, err := coffee.keeper.SetCoffee(context.Background(), "ws-a", true); err != nil {
		t.Fatal(err)
	}
	if a := coffee.answerNow(besideRequest("go test ./...")); a.Decision != PermissionAllow || a.Wait != "" {
		t.Errorf("with a coffee: %+v", a)
	}
}

// A hook asked for a shorter wait than the run's budget, or the run's budget is shorter than what the hook offers: the
// shorter one bounds the hold.
func TestBesideHoldIsTheShorterOfTheTwoBudgets(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	if a := g.answerNow(hookRequest("ls")); a.WaitMs != 127_000 {
		t.Fatalf("an older hook is held for %d ms", a.WaitMs)
	}
	report := g.reports["block-1"]
	report.ApprovalBudget = 600
	g.reports["block-1"] = report
	if a := g.answerNow(besideRequest("ls")); a.WaitMs != 597_000 {
		t.Fatalf("a run with 10 minutes is held for %d ms", a.WaitMs)
	}
}

// A text longer than a window shows is never held: the agent's own dialog asks it, and the windows are told why.
func TestBesideRequestPastTheBoundIsLeftToTheDialog(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	if first := g.answerNow(besideRequest("echo " + strings.Repeat("a", maxWholeText))); first.Wait != "" || first.Decision != "" {
		t.Fatalf("answer %+v", first)
	}
	shown := g.only()
	if shown.State != RequestTerminal || !shown.Clipped || shown.ReasonText == nil || shown.ReasonText.Code != "keepawake.gate.toolong" {
		t.Fatalf("shown %s %v %+v", shown.State, shown.Clipped, shown.ReasonText)
	}
	if got := g.click(shown.Id, GateAllow); got != GateGone {
		t.Fatalf("a request that is not held was allowed: %s", got)
	}
}
