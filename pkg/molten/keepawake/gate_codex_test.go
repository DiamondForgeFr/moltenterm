// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// FR-CONV-004 (#3071), AC-1 and AC-2: what a Codex session asks the developer reaches the conversation view only through the
// gate of #2474 and #3091, with the same rules as for Claude Code, and what Codex asks in any other way (its own questions,
// a request of a hook the developer has not trusted) stays in the terminal, said as such. The requests below have the shapes
// of Codex's PermissionRequest hook (a shell command in tool_input.command, a patch in tool_input.command of apply_patch, an
// MCP tool by its mcp__server__tool name), invented for these tests.

// codexHoldMs is the hook's budget the launcher gives Codex (agentlaunch/codexpermission.go): the short one its trust fixes.
const codexHoldMs = 12_000

func makeCodexGateService(t *testing.T) *gateService {
	g := makeGateService(t)
	g.reports["block-1"] = molten.AgentIntegrationReport{
		BlockId: "block-1", Agent: molten.AgentIdCodex, HoldsApprovals: true,
		Added: []molten.IntegrationItem{{Kind: molten.IntegrationCoffeeApproval}},
	}
	run := g.runs["block-1"]
	run.Agent = molten.AgentIdCodex
	g.runs["block-1"] = run
	return g
}

func codexRequest(tool string, input map[string]any) PermissionRequest {
	req := hookRequest("")
	req.Agent, req.HoldMs = molten.AgentIdCodex, codexHoldMs
	req.ToolName, req.ToolInput = tool, input
	return req
}

// hookRanInTheRun is what the first request of a trusted hook leaves: the run now in the terminal is known to run it.
func (g *gateService) hookRanInTheRun(blockId string) {
	g.t.Helper()
	run, ok := g.runs[blockId]
	ref, tracked := runRefOf(run, ok)
	if !tracked {
		g.t.Fatalf("%s has no run to know a hook of", blockId)
	}
	g.s.hooks.mark(blockId, ref)
}

func codexPatch(lines ...string) map[string]any {
	body := append([]string{"*** Begin Patch"}, lines...)
	return map[string]any{"command": strings.Join(append(body, "*** End Patch"), "\n")}
}

// heldForTheView asks with a conversation view in view and waits for the request to be shown held.
func (g *gateService) heldForTheView(req PermissionRequest) (<-chan PermissionAnswer, GateRequest) {
	g.t.Helper()
	g.s.watchFor(context.Background(), req.BlockId, testView)
	out := g.permissionAsync(req)
	var shown GateRequest
	g.until("the request to be held", func() bool {
		for _, r := range requestsOf(g.s.gate, req.BlockId) {
			if r.State == RequestHeld {
				shown = r
				return true
			}
		}
		return false
	})
	return out, shown
}

func TestGateHoldsACodexPermissionForTheViewAndAnswersItsHook(t *testing.T) {
	g := makeCodexGateService(t)

	// Codex runs MoltenTerm's hook only once the developer trusted it: until it ran, the view is told nothing is held for it.
	before := g.s.watchFor(context.Background(), "block-1", testView)
	if before.Holds || before.Available || before.ReasonText == nil || before.ReasonText.Code != "keepawake.session.codexuntrusted" {
		t.Fatalf("a Codex hook that never ran is shown as trusted: %+v", before)
	}

	shapes := []struct {
		name  string
		tool  string
		input map[string]any
	}{
		{"a shell command", "Bash", map[string]any{"command": "go test ./cart/..."}},
		{"a patch", codexPatchTool, codexPatch("*** Update File: cart/total.go", "@@", "-a", "+b")},
		{"an MCP tool", "mcp__shop__list_orders", map[string]any{"status": "open"}},
	}
	for _, shape := range shapes {
		timersBefore := len(g.timers)
		out, shown := g.heldForTheView(codexRequest(shape.tool, shape.input))
		if shown.Agent != molten.AgentIdCodex || shown.Tool != shape.tool || shown.Kind != "" || shown.Clipped || shown.Deadline == 0 {
			t.Fatalf("%s: shown %+v", shape.name, shown)
		}
		if shown.SessionId != gateSession || shown.State != RequestHeld {
			t.Fatalf("%s: shown %+v", shape.name, shown)
		}
		if d := g.timerAt(timersBefore).d; d != codexHoldMs*time.Millisecond {
			t.Fatalf("%s: held for %v, the hook's budget is %v", shape.name, d, codexHoldMs*time.Millisecond)
		}
		// The countdown on the card is read from this field: it is the hook's own limit, never the 127 s of Claude Code's.
		if want := g.gateFixture.env().Now().Add(codexHoldMs * time.Millisecond).UnixMilli(); shown.Deadline != want {
			t.Fatalf("%s: the request goes back to the terminal at %d, the hook's budget ends at %d", shape.name, shown.Deadline, want)
		}
		if !g.inFlight() {
			t.Fatalf("%s: a held request is not in flight", shape.name)
		}
		select {
		case a := <-out:
			t.Fatalf("%s: the hook was answered before the developer: %+v", shape.name, a)
		default:
		}
		if result := g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateAllow}); result.Status != GateAnswered {
			t.Fatalf("%s: answer %+v", shape.name, result)
		}
		a := recvAnswer(t, out)
		if a.Decision != PermissionAllow || a.Message != "" || a.Wait != "" || a.Input != nil {
			t.Fatalf("%s: the hook got %+v, an allow carries no updated input and no words", shape.name, a)
		}
		if got := g.keeper.State().Approvals; len(got) != 0 {
			t.Fatalf("%s: the developer's own click was logged as an automatic approval: %+v", shape.name, got)
		}
	}

	out, shown := g.heldForTheView(codexRequest("Bash", map[string]any{"command": "go test ./cart/..."}))
	g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateDeny})
	if a := recvAnswer(t, out); a.Decision != PermissionDeny || a.Message != gateDenyMessage || a.Input != nil {
		t.Fatalf("the hook got %+v", a)
	}

	// The first request is the sign the hook runs: from then on the view is told the gate holds Codex's requests.
	after := g.s.watchFor(context.Background(), "block-1", testView)
	if !after.Holds || !after.Available {
		t.Fatalf("a Codex hook that ran is not shown as trusted: %+v", after)
	}
}

// A request is held under the id the window answers, for the terminal and the run it came from, and no click counts once the
// request is gone or the run is not the one the developer saw.
func TestGateAnswersACodexPermissionOnlyForItsRunAndItsTerminal(t *testing.T) {
	g := makeCodexGateService(t)
	out, shown := g.heldForTheView(codexRequest("Bash", map[string]any{"command": "go test ./..."}))
	if got := g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-2", Decision: GateAllow}); got.Status != GateGone {
		t.Fatalf("an answer for another terminal: %+v", got)
	}
	if got := g.s.gate.Answer(GateAnswer{Id: shown.Id + "x", BlockId: "block-1", Decision: GateAllow}); got.Status != GateGone {
		t.Fatalf("an answer for another request: %+v", got)
	}
	if got := g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateAnswerQuestions}); got.Status != GateInvalid {
		t.Fatalf("picks answering a permission: %+v", got)
	}
	run := g.runs["block-1"]
	run.Pid, run.PidStartMs = gateOtherAgent, gateAgentStart+9100
	g.runs["block-1"] = run
	if got := g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateAllow}); got.Status != GateGone {
		t.Fatalf("an answer for another run of Codex in the terminal: %+v", got)
	}
	run.Running = false
	g.runs["block-1"] = run
	g.s.gate.Settle()
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook of a run that is gone was answered %+v", a)
	}
}

// What one run's hook did says nothing of another's: Codex runs MoltenTerm's hook only once the developer trusted it, so the
// sign that it runs is the first request of the run's own hook, and a Codex in another terminal, the same terminal after Codex
// restarted, and a hook that is not the run's own are none. The view is told its requests are held only for a run seen to
// run the hook. Claude Code never needs the sign, so its run is as available as it was.
func TestACodexHookSeenInOneRunSaysNothingOfAnotherRun(t *testing.T) {
	g := makeCodexGateService(t)
	ctx := context.Background()
	g.reports["block-2"] = molten.AgentIntegrationReport{
		BlockId: "block-2", Agent: molten.AgentIdCodex, HoldsApprovals: true,
		Added: []molten.IntegrationItem{{Kind: molten.IntegrationCoffeeApproval}},
	}
	g.runs["block-2"] = molten.AgentRunInfo{
		BlockId: "block-2", Agent: molten.AgentIdCodex, Running: true, Pid: 5252, PidStartMs: gateAgentStart, SessionId: gateSession,
	}
	g.setBlock("block-2", BlockInfo{WorkspaceId: "ws-a"})
	g.reports["block-3"] = claudeReport("block-3")
	g.runs["block-3"] = molten.AgentRunInfo{
		BlockId: "block-3", Agent: molten.AgentIdClaude, Running: true, Pid: 5353, PidStartMs: gateAgentStart, SessionId: gateSession,
	}
	g.setBlock("block-3", BlockInfo{WorkspaceId: "ws-a"})

	untrusted := func(name string, block string) {
		t.Helper()
		got := g.s.watchFor(ctx, block, testView)
		if got.Holds || got.Available || got.ReasonText == nil || got.ReasonText.Code != "keepawake.session.codexuntrusted" {
			t.Fatalf("%s: %s is shown as trusted: %+v", name, block, got)
		}
	}
	trusted := func(name string, block string) {
		t.Helper()
		if got := g.s.watchFor(ctx, block, testView); !got.Holds || !got.Available {
			t.Fatalf("%s: %s is not shown as trusted: %+v", name, block, got)
		}
	}
	shell := func() PermissionRequest { return codexRequest("Bash", map[string]any{"command": "ls"}) }

	untrusted("no request yet", "block-1")
	untrusted("no request yet", "block-2")
	trusted("a Claude Code run never needs the sign", "block-3")

	nested := shell()
	nested.Pid = gateOtherHook
	g.answerNow(nested)
	untrusted("the hook of a run that the terminal's run started", "block-1")
	elsewhere := shell()
	elsewhere.FromBlock = false
	g.answerNow(elsewhere)
	untrusted("a request that is not from the terminal", "block-1")
	anotherAgent := shell()
	anotherAgent.Agent = molten.AgentIdClaude
	g.answerNow(anotherAgent)
	untrusted("a request of another agent than the run's", "block-1")

	g.answerNow(shell())
	trusted("the run's own hook", "block-1")
	untrusted("a Codex in another terminal", "block-2")
	trusted("a Claude Code run never needs the sign", "block-3")

	run := g.runs["block-1"]
	run.Pid, run.PidStartMs = gateOtherAgent, gateAgentStart+9100
	g.runs["block-1"] = run
	untrusted("the same terminal after Codex restarted", "block-1")
	old := shell()
	g.answerNow(old)
	untrusted("the hook of the run that ended", "block-1")
	restarted := shell()
	restarted.Pid = gateOtherHook
	g.answerNow(restarted)
	trusted("the new run's own hook", "block-1")
	untrusted("a Codex in another terminal", "block-2")
}

func (g *Gate) cutForTest(id string) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.pending[id].view.Clipped = true
}

// What the developer cannot read in full is never held for a window, and the deny list's requests go to Codex's own prompt at
// once, with their reason: it draws no dialog while its hook waits, which is a few seconds.
func TestGateNeverHoldsWhatCodexsOwnPromptMustAsk(t *testing.T) {
	long := makeCodexGateService(t)
	long.s.watchFor(context.Background(), "block-1", testView)
	if a := long.answerNow(codexRequest("Bash", map[string]any{"command": "echo " + strings.Repeat("a", maxWholeText)})); a.Decision != "" || a.Wait != "" {
		t.Fatalf("a text past the bound: %+v", a)
	}
	if shown := requestsOf(long.s.gate, "block-1"); len(shown) != 1 || shown[0].State != RequestTerminal || !shown[0].Clipped {
		t.Fatalf("a text past the bound: %d shown", len(shown))
	}

	// One that were held cut all the same is never allowed, and goes back to Codex's own prompt with no answer.
	cut := makeCodexGateService(t)
	out, held := cut.heldForTheView(codexRequest("Bash", map[string]any{"command": "ls"}))
	cut.s.gate.cutForTest(held.Id)
	if got := cut.click(held.Id, GateAllow); got != GateInvalid {
		t.Fatalf("a cut command was allowed from the view: %s", got)
	}
	if got := cut.click(held.Id, GateTerminal); got != GateAnswered {
		t.Fatalf("a cut command cannot be given back to the terminal: %s", got)
	}
	if a := recvAnswer(t, out); a.Decision != "" || a.Message != "" {
		t.Fatalf("giving the request back to the terminal answered the hook: %+v", a)
	}

	cases := []struct {
		name   string
		tool   string
		input  map[string]any
		reason string
	}{
		{"a patch of a credential file", codexPatchTool, codexPatch("*** Update File: .env", "+SECRET=1"), "keepawake.deny.credential"},
		{"a patch that moves a file onto one", codexPatchTool, codexPatch("*** Update File: a.go", "*** Move to: .ssh/id_ed25519"), "keepawake.deny.credential"},
		{"a patch that deletes a file out of the folder", codexPatchTool, codexPatch("*** Delete File: ../other/file.go"), "keepawake.deny.remove"},
		{"an MCP tool that reads a credential file", "mcp__files__read_file", map[string]any{"path": ".env"}, "keepawake.deny.credential"},
		{"a command that deletes out of the folder", "Bash", map[string]any{"command": "rm -rf ~/projects"}, "keepawake.deny.remove"},
		{"a command that forces a push", "Bash", map[string]any{"command": "git push --force origin main"}, "keepawake.deny.forcepush"},
	}
	for _, tc := range cases {
		g := makeCodexGateService(t)
		g.s.watchFor(context.Background(), "block-1", testView)
		a := g.answerNow(codexRequest(tc.tool, tc.input))
		if a.Decision != "" || a.Wait != "" {
			t.Errorf("%s: answered or held %+v", tc.name, a)
		}
		shown := requestsOf(g.s.gate, "block-1")
		if len(shown) != 1 || shown[0].State != RequestTerminal || shown[0].ReasonText == nil || shown[0].ReasonText.Code != tc.reason {
			t.Errorf("%s: shown %+v", tc.name, shown)
		}
		if len(g.timers) != 0 {
			t.Errorf("%s: it was held", tc.name)
		}
		if !g.inFlight() {
			t.Errorf("%s: it is not in flight", tc.name)
		}
	}
}

// Nothing is held for Codex under a condition that does not hold for Claude Code either: the same gate, the same refusals.
func TestGateDoesNotHoldACodexPermissionWithoutTheSameConditions(t *testing.T) {
	g := makeCodexGateService(t)
	g.s.watchFor(context.Background(), "block-1", testView)
	answered := func(name string, req PermissionRequest) {
		t.Helper()
		if a := g.answerNow(req); a.Decision != "" || a.Wait != "" {
			t.Errorf("%s: answered or held %+v", name, a)
		}
		for _, shown := range requestsOf(g.s.gate, "block-1") {
			if shown.State == RequestHeld {
				t.Errorf("%s: held %+v", name, shown)
			}
		}
	}
	shell := func() PermissionRequest { return codexRequest("Bash", map[string]any{"command": "ls"}) }
	noHold := shell()
	noHold.HoldMs = 0
	answered("the hook asked for no hold", noHold)
	notFromBlock := shell()
	notFromBlock.FromBlock = false
	answered("the caller is not the terminal", notFromBlock)
	g.reports["block-1"] = molten.AgentIntegrationReport{BlockId: "block-1", Agent: molten.AgentIdCodex, Added: claudeReport("block-1").Added}
	answered("a run started before the hook had the budget", shell())
	g.reports["block-1"] = claudeReport("block-1")
	answered("the report is Claude Code's", shell())
	delete(g.reports, "block-1")
	answered("no report", shell())
	g.reports["block-1"] = makeCodexGateService(t).reports["block-1"]
	g.setBlock("block-1", BlockInfo{WorkspaceId: "ws-a", Remote: true})
	answered("a remote terminal", shell())
	g.setBlock("block-1", BlockInfo{WorkspaceId: "ws-a", Review: true})
	answered("a review session", shell())
	if len(g.timers) != 0 {
		t.Fatalf("%d timers were started", len(g.timers))
	}
}

// Codex's own question (request_user_input, which no hook of Codex carries) has no path MoltenTerm can answer: if a request of
// one ever came, nothing holds it, no mode and no coffee answers it, and the view says it is answered in the terminal.
func TestACodexQuestionIsNeverHeldAndIsAnsweredInTheTerminal(t *testing.T) {
	asks := []struct {
		name  string
		tool  string
		input map[string]any
	}{
		{"Claude Code's question tool", "AskUserQuestion", questionInput()},
		{"Codex's question tool", "request_user_input", map[string]any{"questions": []any{
			map[string]any{"id": "scope", "header": "Scope", "question": "Which promo codes count?", "options": []any{
				map[string]any{"label": "All of them", "description": "every code"},
				map[string]any{"label": "Only the new ones", "description": "codes of this year"},
			}},
		}}},
		{"a question without a shape", "request_user_input", nil},
		{"a plan to confirm", "ExitPlanMode", map[string]any{}},
	}
	for _, ask := range asks {
		g := makeCodexGateService(t)
		g.hookRanInTheRun("block-1")
		g.s.watchFor(context.Background(), "block-1", testView)
		req := codexRequest(ask.tool, ask.input)
		if held, unread, handled := g.s.questionOf(req); held.Wait != "" || unread || handled {
			t.Errorf("%s: questionOf held %+v, unread %v, handled %v", ask.name, held, unread, handled)
		}
		a := g.answerNow(req)
		if a.Decision != "" || a.Wait != "" || a.Input != nil {
			t.Errorf("%s: answered or held %+v", ask.name, a)
		}
		shown := requestsOf(g.s.gate, "block-1")
		if len(shown) != 1 || shown[0].State != RequestTerminal || shown[0].Kind != "" || shown[0].Questions != nil ||
			shown[0].ReasonText == nil || shown[0].ReasonText.Code != "keepawake.deny.question" {
			t.Errorf("%s: shown %+v", ask.name, shown)
		}
		if len(g.timers) != 0 {
			t.Errorf("%s: it was held", ask.name)
		}
		if !g.inFlight() {
			t.Errorf("%s: it is not in flight", ask.name)
		}
	}
}

// No mode and no coffee answers a question of Codex either: an allow never reaches one.
func TestNoModeAndNoCoffeeAnswersACodexQuestion(t *testing.T) {
	g := makeCodexGateService(t)
	g.hookRanInTheRun("block-1")
	if result := g.autonomous(gateSession, ModeAlways, ""); result.Status != ModeSet {
		t.Fatalf("mode %+v", result)
	}
	for _, tool := range []string{"request_user_input", "AskUserQuestion"} {
		a := g.answerNow(codexRequest(tool, map[string]any{"questions": []any{}}))
		if a.Decision != "" || a.Wait != "" {
			t.Fatalf("%s: a mode answered a question: %+v", tool, a)
		}
	}
	if state := g.s.gate.State(); state.Autonomy[0].Approved != 0 {
		t.Fatalf("the mode counted %d approvals", state.Autonomy[0].Approved)
	}

	coffee := makeCodexGateService(t)
	coffee.env.work.Workspaces["ws-a"] = true
	if _, err := coffee.keeper.SetCoffee(context.Background(), "ws-a", true); err != nil {
		t.Fatal(err)
	}
	for _, tool := range []string{"request_user_input", "AskUserQuestion"} {
		a := coffee.answerNow(codexRequest(tool, map[string]any{"questions": []any{}}))
		if a.Decision != "" || a.Wait != "" {
			t.Fatalf("%s: a coffee answered a question: %+v", tool, a)
		}
	}
}
