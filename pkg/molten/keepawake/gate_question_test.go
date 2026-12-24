// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentquestion"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
)

// FR-CONV-003 (#3070), AC-3 and AC-4: the agent's question (AskUserQuestion) is held for a conversation view, answered
// there with picks the gate checks against the questions it read itself, and handed back to the terminal in every other
// case. These tests run the whole path of the hook: the first call, the hold, the window's answer, the hook's second call.

// testView and otherView are two conversation views of one terminal, as two windows (or two views of one) tell them apart.
const (
	testView  = "view-11111111"
	otherView = "view-22222222"
)

func choice(label string) map[string]any {
	return map[string]any{"label": label, "description": "about " + label}
}

func questionInput() map[string]any {
	return map[string]any{"questions": []any{
		map[string]any{"question": "Which promo codes count?", "header": "Scope", "multiSelect": false, "options": []any{choice("All of them"), choice("Only the new ones")}},
		map[string]any{"question": "What else should change?", "header": "Extras", "multiSelect": true, "options": []any{choice("The invoice"), choice("The payment page"), choice("The emails")}},
	}}
}

func askRequest(input map[string]any) PermissionRequest {
	req := hookRequest("")
	req.ToolName, req.ToolInput = agentquestion.Tool, input
	return req
}

// heldQuestion asks the question with a conversation view in view and waits for it to be shown held.
func (g *gateService) heldQuestion(input map[string]any) (<-chan PermissionAnswer, GateRequest) {
	g.t.Helper()
	g.s.watchFor(context.Background(), "block-1", testView)
	out := g.permissionAsync(askRequest(input))
	var shown GateRequest
	g.until("the question to be held", func() bool {
		for _, r := range requestsOf(g.s.gate, "block-1") {
			if r.State == RequestHeld && r.Kind == RequestKindQuestion {
				shown = r
				return true
			}
		}
		return false
	})
	return out, shown
}

func answerPicks(id string, picks ...agentquestion.Pick) GateAnswer {
	return GateAnswer{Id: id, BlockId: "block-1", Decision: GateAnswerQuestions, Picks: picks}
}

func TestAQuestionIsHeldForAConversationView(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	if shown.Tool != agentquestion.Tool || shown.Kind != RequestKindQuestion || len(shown.Questions) != 2 || shown.Deadline == 0 {
		t.Fatalf("shown %+v", shown)
	}
	if shown.ToolInput != nil || shown.Clipped {
		t.Fatalf("a held question carries the agent's input: %+v", shown)
	}
	first := shown.Questions[0]
	if first.Question != "Which promo codes count?" || len(first.Options) != 2 || first.Options[1].Label != "Only the new ones" || first.Options[1].Description != "about Only the new ones" {
		t.Fatalf("first question %+v", first)
	}
	if !shown.Questions[1].MultiSelect {
		t.Fatalf("second question %+v", shown.Questions[1])
	}
	if d := g.timerAt(0).d; d != GateGrace {
		t.Fatalf("held for %v, the grace delay is %v", d, GateGrace)
	}
	if !g.inFlight() {
		t.Fatal("a held question is not in flight")
	}
	select {
	case a := <-out:
		t.Fatalf("the hook was answered before the developer: %+v", a)
	default:
	}
	data, err := json.Marshal(g.s.gate.State())
	if err != nil || strings.Contains(string(data), "toolinput") || !strings.Contains(string(data), `"kind":"question"`) {
		t.Fatalf("state %s %v", data, err)
	}
}

func TestAQuestionIsAnsweredWithThePicksAndTheHookGetsTheAnswers(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	result := g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Choices: []int{1}}, agentquestion.Pick{Choices: []int{2, 0}, Text: "and the footer"}))
	if result.Status != GateAnswered {
		t.Fatalf("answer %+v", result)
	}
	a := recvAnswer(t, out)
	if a.Decision != PermissionAllow || a.Message != "" || a.Wait != "" {
		t.Fatalf("the hook got %+v", a)
	}
	answers, _ := a.Input["answers"].(map[string]any)
	if len(answers) != 2 || answers["Which promo codes count?"] != "Only the new ones" || answers["What else should change?"] != "The invoice, The emails, and the footer" {
		t.Fatalf("answers %+v", a.Input)
	}
	if _, ok := a.Input["questions"].([]any); !ok {
		t.Fatalf("the agent's own input is not given back: %+v", a.Input)
	}
	if len(requestsOf(g.s.gate, "block-1")) != 0 {
		t.Fatal("the answered question is still shown")
	}
	if g.inFlight() {
		t.Fatal("an answered question is still in flight")
	}
	if got := g.keeper.State().Approvals; len(got) != 0 {
		t.Fatalf("an answer was logged as an approval: %+v", got)
	}
	if got := g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0}}, agentquestion.Pick{Choices: []int{0}})); got.Status != GateGone {
		t.Fatalf("an answer was replayed: %+v", got)
	}
}

// The window sends places and words, never a label: what reaches the agent is a choice the agent offered or the
// developer's own words.
func TestAnAnswerIsBuiltFromTheQuestionsTheGateHolds(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	fine := agentquestion.Pick{Choices: []int{0}}
	for name, a := range map[string]GateAnswer{
		"an allow":                   {Id: shown.Id, BlockId: "block-1", Decision: GateAllow},
		"no picks":                   answerPicks(shown.Id),
		"one pick for two":           answerPicks(shown.Id, fine),
		"three picks for two":        answerPicks(shown.Id, fine, fine, fine),
		"a choice that is not":       answerPicks(shown.Id, agentquestion.Pick{Choices: []int{2}}, fine),
		"a negative choice":          answerPicks(shown.Id, agentquestion.Pick{Choices: []int{-1}}, fine),
		"two choices of a single":    answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0, 1}}, fine),
		"a choice and words, single": answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0}, Text: "x"}, fine),
		"the same choice twice":      answerPicks(shown.Id, fine, agentquestion.Pick{Choices: []int{1, 1}}),
		"nothing picked":             answerPicks(shown.Id, agentquestion.Pick{}, fine),
		"words past the limit":       answerPicks(shown.Id, agentquestion.Pick{Text: strings.Repeat("a", agentquestion.MaxAnswer+1)}, fine),
	} {
		if got := g.s.gate.Answer(a); got.Status != GateInvalid {
			t.Errorf("%s: %+v", name, got)
		}
	}
	if len(requestsOf(g.s.gate, "block-1")) != 1 {
		t.Fatal("a refused answer ended the question")
	}
	select {
	case a := <-out:
		t.Fatalf("a refused answer reached the hook: %+v", a)
	default:
	}
	g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Text: "Only above 50 euros\x1b[2J"}, agentquestion.Pick{Choices: []int{1}}))
	a := recvAnswer(t, out)
	answers, _ := a.Input["answers"].(map[string]any)
	if answers["Which promo codes count?"] != "Only above 50 euros [2J" || answers["What else should change?"] != "The payment page" {
		t.Fatalf("answers %+v", a.Input)
	}
}

// The tool finds the developer's answer under the question's text exactly as the agent sent it, and a choice taken is the label
// exactly as sent: the window shows both trimmed and never holds the exact text, so a text with white space at its ends is
// still answered under its own key.
func TestAnAnswerIsKeyedByTheQuestionsExactTextAndTakesTheExactLabel(t *testing.T) {
	g := makeGateService(t)
	input := map[string]any{"questions": []any{
		map[string]any{"question": "  Which promo codes count?\n", "header": "Scope", "options": []any{choice(" All of them "), choice("Only the new ones")}},
		map[string]any{"question": "What else should change? ", "options": []any{choice("The invoice\t"), choice("The emails")}, "multiSelect": true},
	}}
	out, shown := g.heldQuestion(input)
	data, _ := json.Marshal(shown)
	if strings.Contains(string(data), `Which promo codes count?\n`) || strings.Contains(string(data), `"  Which`) || strings.Contains(string(data), `\t`) {
		t.Fatalf("the window is sent the exact texts: %s", data)
	}
	if len(shown.Questions) != 2 || shown.Questions[0].Question != "Which promo codes count?" || shown.Questions[0].Options[0].Label != "All of them" {
		t.Fatalf("the window is shown %+v", shown.Questions)
	}
	if got := g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0}}, agentquestion.Pick{Choices: []int{0, 1}})); got.Status != GateAnswered {
		t.Fatalf("answer %+v", got)
	}
	a := recvAnswer(t, out)
	answers, _ := a.Input["answers"].(map[string]any)
	if len(answers) != 2 || answers["  Which promo codes count?\n"] != " All of them " || answers["What else should change? "] != "The invoice\t, The emails" {
		t.Fatalf("answers %q", a.Input["answers"])
	}
	asked, _ := a.Input["questions"].([]any)
	for _, raw := range asked {
		text := raw.(map[string]any)["question"].(string)
		if _, has := answers[text]; !has {
			t.Fatalf("the tool finds no answer under %q", text)
		}
	}
}

// Answers belong to a question, a permission takes none: a window cannot turn the one into the other.
func TestAnswersReachOnlyAQuestionAndAnAllowOnlyAPermission(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.held(hookRequest("go test ./..."))
	if got := g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0}})); got.Status != GateInvalid {
		t.Fatalf("answers to a permission: %+v", got)
	}
	if len(requestsOf(g.s.gate, "block-1")) != 1 {
		t.Fatal("the refused answer ended the permission")
	}
	g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateAllow})
	if a := recvAnswer(t, out); a.Decision != PermissionAllow || a.Input != nil {
		t.Fatalf("the hook got %+v", a)
	}
}

func TestDecliningAQuestionDeniesItWithTheWordsOfTheDecline(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	if got := g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateDeny}); got.Status != GateAnswered {
		t.Fatalf("answer %+v", got)
	}
	a := recvAnswer(t, out)
	if a.Decision != PermissionDeny || a.Message != gateDeclineMessage || a.Message == gateDenyMessage || a.Input != nil {
		t.Fatalf("the hook got %+v", a)
	}
	if !strings.Contains(a.Message, "declined to answer") {
		t.Fatalf("the agent is not told the developer declined: %q", a.Message)
	}
	if g.inFlight() {
		t.Fatal("a declined question is still in flight")
	}
}

// An answer is for the question on screen and no other.
func TestAnAnswerCountsOnlyForTheQuestionOnScreen(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	picks := []agentquestion.Pick{{Choices: []int{0}}, {Choices: []int{0}}}
	for name, a := range map[string]GateAnswer{
		"another terminal": {Id: shown.Id, BlockId: "block-2", Decision: GateAnswerQuestions, Picks: picks},
		"no terminal":      {Id: shown.Id, Decision: GateAnswerQuestions, Picks: picks},
		"another id":       {Id: "req-99", BlockId: "block-1", Decision: GateAnswerQuestions, Picks: picks},
		"no id":            {BlockId: "block-1", Decision: GateAnswerQuestions, Picks: picks},
	} {
		if got := g.s.gate.Answer(a); got.Status != GateGone {
			t.Errorf("%s: %+v", name, got)
		}
	}
	// A newer request of the terminal takes the question's place: the answer meant for the question is gone.
	g.s.gate.Open(HoldRequest{Req: hookRequest("go vet ./..."), Hold: GateGrace})
	if got := g.s.gate.Answer(answerPicks(shown.Id, picks...)); got.Status != GateGone {
		t.Fatalf("an answer to a question that a newer request replaced: %+v", got)
	}
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the replaced question was answered %+v", a)
	}
	if !g.inFlight() {
		t.Fatal("a replaced question is not in flight")
	}
}

func TestAnAnswerAfterTheDeadlineIsGone(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	g.fire(0)
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook answered %+v at the deadline", a)
	}
	picks := []agentquestion.Pick{{Choices: []int{0}}, {Choices: []int{0}}}
	if got := g.s.gate.Answer(answerPicks(shown.Id, picks...)); got.Status != GateGone {
		t.Fatalf("an answer after the deadline: %+v", got)
	}
	if !g.inFlight() {
		t.Fatal("a question whose hold passed is not in flight: the agent draws its own dialog")
	}
}

// Another run of the agent in the terminal (the process is not the one that asked) has no answer to give.
func TestAnAnswerWhileAnotherRunIsInTheTerminalIsGone(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	run := g.runs["block-1"]
	run.Pid, run.PidStartMs = gateOtherAgent, gateAgentStart+9100
	g.runs["block-1"] = run
	picks := []agentquestion.Pick{{Choices: []int{0}}, {Choices: []int{0}}}
	if got := g.s.gate.Answer(answerPicks(shown.Id, picks...)); got.Status != GateGone {
		t.Fatalf("an answer for another run: %+v", got)
	}
	select {
	case a := <-out:
		t.Fatalf("the hook was answered: %+v", a)
	default:
	}
	g.runs["block-1"] = gateRun(gateSession)
	if got := g.s.gate.Answer(answerPicks(shown.Id, picks...)); got.Status != GateAnswered {
		t.Fatalf("the run that asked answers: %+v", got)
	}
	recvAnswer(t, out)
}

// Two windows on one terminal: the first answer wins, the second says it came too late.
func TestTwoWindowsAnswerOneQuestionOnce(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	first := answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0}}, agentquestion.Pick{Choices: []int{1}})
	second := answerPicks(shown.Id, agentquestion.Pick{Choices: []int{1}}, agentquestion.Pick{Choices: []int{0}})
	if got := g.s.gate.Answer(first); got.Status != GateAnswered {
		t.Fatalf("first %+v", got)
	}
	if got := g.s.gate.Answer(second); got.Status != GateGone {
		t.Fatalf("second %+v", got)
	}
	a := recvAnswer(t, out)
	answers, _ := a.Input["answers"].(map[string]any)
	if answers["Which promo codes count?"] != "All of them" || answers["What else should change?"] != "The payment page" {
		t.Fatalf("the first window's answer did not win: %+v", a.Input)
	}
}

// The agent going on, or another run in the terminal, ends the question: no answer may reach what is gone.
func TestAnAnswerAfterTheAgentWentOnIsGone(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	g.stateChanged(molten.AgentStateWorking)
	g.s.gate.Settle()
	if got := g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0}}, agentquestion.Pick{Choices: []int{0}})); got.Status != GateGone {
		t.Fatalf("an answer after the agent went on: %+v", got)
	}
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook answered %+v", a)
	}

	out, shown = g.heldQuestion(questionInput())
	run := g.runs["block-1"]
	run.Running = false
	g.runs["block-1"] = run
	g.s.gate.Settle()
	if got := g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0}}, agentquestion.Pick{Choices: []int{0}})); got.Status != GateGone {
		t.Fatalf("an answer after the agent ended: %+v", got)
	}
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook answered %+v", a)
	}
}

func TestAQuestionIsNotHeldWithoutAConversationView(t *testing.T) {
	g := makeGateService(t)
	g.s.watch(context.Background(), "block-1")
	a := recvAnswer(t, g.permissionAsync(askRequest(questionInput())))
	if a.Decision != "" || a.Wait != "" {
		t.Fatalf("the question was answered or held for the companion: %+v", a)
	}
	shown := requestsOf(g.s.gate, "block-1")
	if len(shown) != 1 || shown[0].State != RequestTerminal || shown[0].Kind != "" || shown[0].ReasonText == nil || shown[0].ReasonText.Code != "keepawake.deny.question" {
		t.Fatalf("shown %+v", shown)
	}
	if len(g.timers) != 0 {
		t.Fatal("a question was held for the companion")
	}
	if !g.inFlight() {
		t.Fatal("a question handed to the terminal is not in flight")
	}
}

// The lease is the conversation view's own, and it lapses: a window that stopped saying it looks holds nothing.
func TestAQuestionNeedsTheConversationViewsOwnLiveLease(t *testing.T) {
	g := makeGateService(t)
	g.s.watchFor(context.Background(), "block-1", testView)
	g.advance(WatchLease + time.Second)
	g.s.watch(context.Background(), "block-1")
	if g.s.gate.WatchingQuestions("block-1") {
		t.Fatal("the companion's word renewed the conversation view's lease")
	}
	if a := recvAnswer(t, g.permissionAsync(askRequest(questionInput()))); a.Decision != "" || a.Wait != "" || len(g.timers) != 0 {
		t.Fatalf("a question was held for a window that stopped looking: %+v", a)
	}
	g.s.watchFor(context.Background(), "block-1", testView)
	if !g.s.gate.WatchingQuestions("block-1") || !g.s.gate.Watching("block-1") {
		t.Fatal("a conversation view's word is not both leases")
	}
}

func TestAQuestionIsNotHeldWithoutTheBudgetTheTerminalOrTheAgent(t *testing.T) {
	g := makeGateService(t)
	g.s.watchFor(context.Background(), "block-1", testView)
	answered := func(name string, req PermissionRequest) {
		t.Helper()
		if a := recvAnswer(t, g.permissionAsync(req)); a.Decision != "" || a.Wait != "" {
			t.Errorf("%s: answered %+v", name, a)
		}
		for _, shown := range requestsOf(g.s.gate, "block-1") {
			if shown.State == RequestHeld {
				t.Errorf("%s: held %+v", name, shown)
			}
		}
	}
	noHold := askRequest(questionInput())
	noHold.HoldMs = 0
	answered("the hook asked for no hold", noHold)
	notFromBlock := askRequest(questionInput())
	notFromBlock.FromBlock = false
	answered("the caller is not the terminal", notFromBlock)
	codex := askRequest(questionInput())
	codex.Agent = molten.AgentIdCodex
	answered("an agent without the question tool", codex)
	g.reports["block-1"] = molten.AgentIntegrationReport{BlockId: "block-1", Agent: molten.AgentIdClaude, Added: claudeReport("block-1").Added}
	answered("a run started before the hook had the budget", askRequest(questionInput()))
	g.reports["block-1"] = claudeReport("block-1")
	g.setBlock("block-1", BlockInfo{WorkspaceId: "ws-a", Remote: true})
	answered("a remote terminal", askRequest(questionInput()))
	g.setBlock("block-1", BlockInfo{WorkspaceId: "ws-a", Review: true})
	answered("a review session", askRequest(questionInput()))
	if len(g.timers) != 0 {
		t.Fatalf("%d timers were started", len(g.timers))
	}
	if !g.inFlight() {
		t.Fatal("a question handed to the terminal is not in flight")
	}
}

// AC-14: a question that is cut on screen cannot be answered there. It goes to the terminal, with its reason.
func TestAQuestionTheViewCannotShowInFullGoesToTheTerminalWithItsReason(t *testing.T) {
	long := questionInput()
	long["questions"].([]any)[0].(map[string]any)["question"] = strings.Repeat("é", agentquestion.MaxQuestionText+1)
	oneChoice := questionInput()
	oneChoice["questions"].([]any)[0].(map[string]any)["options"] = []any{choice("Only one")}
	repeated := map[string]any{"questions": append(questionInput()["questions"].([]any), questionInput()["questions"].([]any)...)}
	for name, input := range map[string]map[string]any{
		"a long question":     long,
		"one choice":          oneChoice,
		"a repeated question": repeated,
		"no questions":        {"questions": []any{}},
		"not questions":       {"questions": "Where?"},
		"no input":            nil,
	} {
		g := makeGateService(t)
		g.s.watchFor(context.Background(), "block-1", testView)
		a := recvAnswer(t, g.permissionAsync(askRequest(input)))
		if a.Decision != "" || a.Wait != "" {
			t.Errorf("%s: answered or held %+v", name, a)
		}
		shown := requestsOf(g.s.gate, "block-1")
		if len(shown) != 1 || shown[0].State != RequestTerminal || shown[0].Kind != "" || shown[0].Reason != reasonQuestionUnread ||
			shown[0].ReasonText == nil || shown[0].ReasonText.Code != "keepawake.deny.questionunread" {
			t.Errorf("%s: shown %+v", name, shown)
		}
		if len(g.timers) != 0 {
			t.Errorf("%s: it was held", name)
		}
		if !g.inFlight() {
			t.Errorf("%s: it is not in flight", name)
		}
	}
}

// Nothing answers a question but the developer: no mode, no coffee.
func TestNoModeAndNoCoffeeAnswersAQuestion(t *testing.T) {
	g := makeGateService(t)
	out, shown := g.heldQuestion(questionInput())
	if result := g.autonomous(gateSession, ModeAlways, ""); result.Status != ModeSet {
		t.Fatalf("mode %+v", result)
	}
	select {
	case a := <-out:
		t.Fatalf("setting a mode answered the held question: %+v", a)
	default:
	}
	if len(requestsOf(g.s.gate, "block-1")) != 1 {
		t.Fatal("setting a mode took the question")
	}
	if state := g.s.gate.State(); state.Autonomy[0].Approved != 0 {
		t.Fatalf("the mode counted %d approvals", state.Autonomy[0].Approved)
	}
	g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateTerminal})
	recvAnswer(t, out)

	// With the mode on, the next question is held, not approved.
	out, shown = g.heldQuestion(questionInput())
	if shown.Kind != RequestKindQuestion {
		t.Fatalf("shown %+v", shown)
	}
	g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateDeny})
	if a := recvAnswer(t, out); a.Decision != PermissionDeny {
		t.Fatalf("got %+v", a)
	}

	coffee := makeGateService(t)
	coffee.env.work.Workspaces["ws-a"] = true
	if _, err := coffee.keeper.SetCoffee(context.Background(), "ws-a", true); err != nil {
		t.Fatal(err)
	}
	a := coffee.answerNow(askRequest(questionInput()))
	if a.Decision != "" || a.Wait != "" {
		t.Fatalf("a coffee answered a question: %+v", a)
	}
	approvals := coffee.keeper.State().Approvals
	if len(approvals) != 1 || approvals[0].Outcome != ApprovalAsked || approvals[0].Detail != "" {
		t.Fatalf("the coffee's record of the question: %+v", approvals)
	}
	// A coffee does not stop the conversation view from answering for itself.
	coffee.s.watchFor(context.Background(), "block-1", testView)
	out = coffee.permissionAsync(askRequest(questionInput()))
	var held GateRequest
	coffee.until("the question to be held", func() bool {
		for _, r := range requestsOf(coffee.s.gate, "block-1") {
			if r.State == RequestHeld {
				held = r
				return true
			}
		}
		return false
	})
	if held.Kind != RequestKindQuestion {
		t.Fatalf("held %+v", held)
	}
	coffee.s.gate.Answer(GateAnswer{Id: held.Id, BlockId: "block-1", Decision: GateTerminal})
	recvAnswer(t, out)
}

// Every way a question leaves the gate without an answer keeps it in flight: the agent draws its own dialog exactly then.
func TestAQuestionInFlightFollowsEveryWayOut(t *testing.T) {
	t.Run("handed to the terminal by the developer", func(t *testing.T) {
		g := makeGateService(t)
		out, shown := g.heldQuestion(questionInput())
		g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateTerminal})
		if a := recvAnswer(t, out); a.Decision != "" {
			t.Fatalf("the hook answered %+v", a)
		}
		if !g.inFlight() {
			t.Fatal("a question the developer handed to the terminal is not in flight")
		}
	})
	t.Run("the hook gives up", func(t *testing.T) {
		g := makeGateService(t)
		g.s.watchFor(context.Background(), "block-1", testView)
		answer := g.s.permission(context.Background(), askRequest(questionInput()))
		if answer.Wait == "" {
			t.Fatalf("the question was not held: %+v", answer)
		}
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		if a := g.s.gate.Wait(ctx, answer.Wait, "block-1"); a.Decision != "" {
			t.Fatalf("the hook that gave up got %+v", a)
		}
		if !g.inFlight() {
			t.Fatal("a question whose hook gave up is not in flight")
		}
	})
	t.Run("answered and declined leave it", func(t *testing.T) {
		for _, decline := range []bool{false, true} {
			g := makeGateService(t)
			out, shown := g.heldQuestion(questionInput())
			if !g.inFlight() {
				t.Fatal("a held question is not in flight")
			}
			if decline {
				g.s.gate.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateDeny})
			} else {
				g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Choices: []int{0}}, agentquestion.Pick{Choices: []int{0}}))
			}
			if a := recvAnswer(t, out); a.Decision == "" {
				t.Fatalf("decline %v: the hook got no decision", decline)
			}
			if g.inFlight() {
				t.Fatalf("decline %v: the question is still in flight", decline)
			}
		}
	})
	t.Run("a refused answer leaves it", func(t *testing.T) {
		g := makeGateService(t)
		_, shown := g.heldQuestion(questionInput())
		g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Choices: []int{9}}, agentquestion.Pick{Choices: []int{0}}))
		if !g.inFlight() {
			t.Fatal("a refused answer ended the flight")
		}
	})
}

// Answers and questions are the developer's: nothing of them reaches the log.
func TestQuestionsAndAnswersAreNeverLogged(t *testing.T) {
	var logged bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(previous) })
	input := questionInput()
	input["questions"].([]any)[0].(map[string]any)["question"] = "Secret question zebra?"
	g := makeGateService(t)
	out, shown := g.heldQuestion(input)
	g.s.gate.Answer(answerPicks(shown.Id, agentquestion.Pick{Text: "my secret answer giraffe"}, agentquestion.Pick{Choices: []int{0}}))
	recvAnswer(t, out)
	g.s.gate.Settle()
	for _, a := range g.keeper.State().Approvals {
		if strings.Contains(a.Detail, "zebra") || strings.Contains(a.Detail, "giraffe") {
			t.Fatalf("an approval holds the question or its answer: %+v", a)
		}
	}
	if strings.Contains(logged.String(), "zebra") || strings.Contains(logged.String(), "giraffe") {
		t.Fatalf("the log holds the question or its answer: %s", logged.String())
	}
}

// Only a window answers, watches or leaves (FR-CONV-003, #3070): not Electron main, not a terminal, not a forged caller.
func TestTheAnswerTheWatchAndTheLeaveAreTheWindowsAlone(t *testing.T) {
	e := routetest.Make(t)
	g := makeGateService(t)
	link, err := localroute.MakeLink(e.Router, (&gateLink{s: g.s}).route())
	if err != nil {
		t.Fatal(err)
	}
	_, shown := g.heldQuestion(questionInput())
	answer := map[string]any{
		"id": shown.Id, "blockid": "block-1", "decision": GateAnswerQuestions,
		"picks": []any{map[string]any{"choices": []any{1}}, map[string]any{"choices": []any{0, 2}}},
	}
	watch := map[string]any{"blockid": "block-1", "viewid": testView}
	leave := map[string]any{"blockid": "block-1", "viewid": testView}
	refused := append([]routetest.From{e.Terminal(), e.Electron()}, e.Forged()...)
	for command, data := range map[string]any{GateAnswerCommand: answer, GateWatchCommand: watch, GateLeaveCommand: leave} {
		routetest.MustRefuse(t, link, refused, command, data)
	}
	if len(requestsOf(g.s.gate, "block-1")) != 1 || !g.s.gate.WatchingQuestions("block-1") {
		t.Fatal("a refused caller answered a question, or dropped the view's claim")
	}
	g.advance(WatchLease + time.Second)
	if g.s.gate.WatchingQuestions("block-1") {
		t.Fatal("the lease did not lapse")
	}
	if _, errStr := routetest.Ask(t, link, e.Window(), GateWatchCommand, watch); errStr != "" || !g.s.gate.WatchingQuestions("block-1") {
		t.Fatalf("the window's watch: %q", errStr)
	}
	out, errStr := routetest.Ask(t, link, e.Window(), GateAnswerCommand, answer)
	if errStr != "" || out.(map[string]any)["status"] != GateAnswered {
		t.Fatalf("the window's answer: %v %q", out, errStr)
	}
	if out, errStr := routetest.Ask(t, link, e.Window(), GateLeaveCommand, leave); errStr != "" || out.(map[string]any)["status"] != GateLeft || g.s.gate.WatchingQuestions("block-1") {
		t.Fatalf("the window's leave: %v %q", out, errStr)
	}
	// What the window may still read, Electron main may too.
	if _, errStr := routetest.Ask(t, link, e.Electron(), GateStateCommand, nil); errStr != "" {
		t.Fatalf("state from Electron main: %s", errStr)
	}
}
