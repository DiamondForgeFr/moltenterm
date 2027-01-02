// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentquestion"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// #3221: what the rules keep for the developer is answered from a window, an allow in two steps that wavesrv holds itself.

const alwaysAsked = "git push --force origin main"

func (g *gateService) stillAsked(name string, out <-chan PermissionAnswer) {
	g.t.Helper()
	select {
	case a := <-out:
		g.t.Fatalf("%s: the agent got %+v", name, a)
	default:
	}
	if shown := g.only(); shown.State != RequestHeld {
		g.t.Fatalf("%s: shown %+v", name, shown)
	}
}

func TestAnAllowWithoutItsSecondStepIsRefused(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	out, shown := g.heldUnseen(context.Background(), besideRequest(alwaysAsked))
	if !shown.Confirm || len(shown.Risks) != 1 || shown.Risks[0].Code != "keepawake.risk.forcepush" || shown.Risks[0].Vars["branch"] != "main" {
		t.Fatalf("shown %+v", shown)
	}
	for name, word := range map[string]string{"no word": "", "a word nobody gave": "0123456789abcdef", "the request's own id": shown.Id} {
		if got := g.say(shown.Id, word); got != GateInvalid {
			t.Errorf("%s: %s", name, got)
		}
		g.stillAsked(name, out)
	}
	opened := g.s.gate.Confirm(GateConfirmRequest{Id: shown.Id, BlockId: "block-1"})
	if !reflect.DeepEqual(opened.Risks, shown.Risks) {
		t.Errorf("the word is for %+v, the window shows %+v", opened.Risks, shown.Risks)
	}
	if got := g.say(shown.Id, opened.Word); got != GateInvalid {
		t.Errorf("a second click with the first: %s", got)
	}
	g.stillAsked("a second click with the first", out)
	g.advance(confirmSettle)
	if got := g.say(shown.Id, opened.Word); got != GateAnswered {
		t.Fatalf("the two steps: %s", got)
	}
	if a := recvAnswer(t, out); a.Decision != PermissionAllow {
		t.Fatalf("the agent got %+v", a)
	}
	if got := g.say(shown.Id, opened.Word); got != GateGone {
		t.Errorf("the word is used again: %s", got)
	}
}

// The word is that request's alone: the same command asked again, the one that took its place, and another terminal's have
// their own.
func TestAWordIsOfOneRequest(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	first, shown := g.heldUnseen(context.Background(), besideRequest(alwaysAsked))
	word := g.openStep(shown.Id)
	g.advance(time.Second)
	out, again := g.heldUnseen(context.Background(), besideRequest(alwaysAsked))
	if again.Id == shown.Id {
		t.Fatal("two requests have one id")
	}
	if got := g.say(again.Id, word); got != GateInvalid {
		t.Errorf("the word of the request before, same text: %s", got)
	}
	if got := g.say(shown.Id, word); got != GateGone {
		t.Errorf("the request that is no longer on screen: %s", got)
	}
	if got := g.s.gate.Confirm(GateConfirmRequest{Id: shown.Id, BlockId: "block-1"}); got.Status != GateGone || got.Word != "" {
		t.Errorf("a second step of the request that is no longer on screen: %+v", got)
	}
	if got := g.s.gate.Confirm(GateConfirmRequest{Id: again.Id, BlockId: "block-2"}); got.Status != GateGone || got.Word != "" {
		t.Errorf("a second step from another terminal: %+v", got)
	}
	g.stillAsked("the newer one", out)
	select {
	case a := <-first:
		t.Fatalf("the older one got %+v", a)
	default:
	}
}

// Two windows show the request: each opens its own second step, and the first answer is the one.
func TestTheFirstOfTwoWindowsAnswers(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	out, shown := g.heldUnseen(context.Background(), besideRequest(alwaysAsked))
	one, two := g.openStep(shown.Id), g.openStep(shown.Id)
	if one == two {
		t.Fatal("two windows have one word")
	}
	if got := g.click(shown.Id, GateDeny); got != GateAnswered {
		t.Fatalf("one refuses: %s", got)
	}
	for _, word := range []string{one, two} {
		if got := g.say(shown.Id, word); got != GateGone {
			t.Errorf("the other confirms: %s", got)
		}
	}
	if a := recvAnswer(t, out); a.Decision != PermissionDeny {
		t.Fatalf("the agent got %+v", a)
	}
}

func TestWordsDoNotPileUp(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	_, shown := g.heldUnseen(context.Background(), besideRequest(alwaysAsked))
	first := g.openStep(shown.Id)
	for range maxConfirmWords {
		g.openStep(shown.Id)
	}
	if got := g.say(shown.Id, first); got != GateInvalid {
		t.Errorf("the oldest word still counts: %s", got)
	}
}

// What the developer says yes to is what the window shows: when the rules say something else of the request meanwhile, its
// second step starts again.
func TestAWordIsVoidWhenTheRiskChanges(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		req           PermissionRequest
		before, after string
	}{
		"a risk before the others": {outsideRequest("echo '{}' > notes/settings.json"), "sandbox", "protection sandbox"},
		"a risk after the first":   {besideRequest("rm -rf /srv/data; echo '{}' > notes/settings.json"), "remove", "remove protection"},
	} {
		work, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(work, ".claude"), 0o755); err != nil {
			t.Fatal(err)
		}
		g := makeBesideService(t)
		tc.req.Cwd = work
		out, shown := g.heldUnseen(context.Background(), tc.req)
		if got := codesOfRisks(shown.Risks); got != tc.before || !shown.Confirm {
			t.Fatalf("%s: shown %q, %+v", name, got, shown)
		}
		word := g.openStep(shown.Id)
		if err := os.Symlink(".claude", filepath.Join(work, "notes")); err != nil {
			t.Fatal(err)
		}
		g.autonomous(gateSession, ModeFor, PeriodHour)
		left := g.only()
		if got := codesOfRisks(left.Risks); got != tc.after || left.Id != shown.Id {
			t.Fatalf("%s: shown %q, %+v", name, got, left)
		}
		if got := g.say(shown.Id, word); got != GateInvalid {
			t.Errorf("%s: the yes to another risk: %s", name, got)
		}
		g.stillAsked(name, out)
		if got := g.say(shown.Id, g.openStep(shown.Id)); got != GateAnswered {
			t.Errorf("%s: the yes to this one: %s", name, got)
		}
		recvAnswer(t, out)
	}
}

// codesOfRisks lists what the risks say, by their codes.
func codesOfRisks(risks []*uimsg.Text) string {
	var codes []string
	for _, risk := range risks {
		codes = append(codes, strings.TrimPrefix(risk.Code, "keepawake.risk."))
	}
	return strings.Join(codes, " ")
}

// Every rule that matches says its risk, each sentence once, and reading them all changes nothing of the judgement: the reason
// that comes first is the one the deny list gives alone.
func TestEveryRiskIsSaid(t *testing.T) {
	t.Parallel()
	patch := func(lines ...string) PermissionCheck {
		return denyCheck(codexPatchTool, map[string]any{"command": "*** Begin Patch\n" + strings.Join(lines, "\n") + "\n*** End Patch"})
	}
	outside := bash("rm -rf /srv/data; echo '{}' > .claude/settings.json")
	outside.Input[testSandboxOption] = true
	for name, tc := range map[string]struct {
		check PermissionCheck
		want  string
	}{
		"a credential file and a deletion":     {bash("cat ./.env; rm -rf /srv/data"), "credential remove"},
		"a credential file and a forced push":  {bash("cat ./.env; git push --force origin main"), "credential forcepush"},
		"a deletion and an agent's settings":   {bash("rm -rf /srv/data; echo '{}' > .claude/settings.json"), "remove protection"},
		"three rules":                          {bash("security list-keychains; rm -rf /srv/data; git push --force origin main"), "keychain remove forcepush"},
		"two deletions":                        {bash("rm -rf /srv/data /srv/more; rm -rf /srv/other"), "remove"},
		"two branches":                         {bash("git push --force origin main; git push --force origin master"), "forcepush forcepush"},
		"one in a shell, one after":            {bash("sh -c 'rm -rf /srv/data; cat ./.env'; security list-keychains"), "credential remove keychain"},
		"one in a substitution":                {bash("security list-keychains; echo \"$(rm -rf /srv/data)\""), "keychain remove"},
		"a program nobody can read, then more": {bash("eval \"$X\"; git push --force origin main"), "opaque forcepush"},
		"words read at run time, then more":    {bash("xargs rm; rm -rf /srv/data"), "opaque remove"},
		"out of the sandbox too":               {outside, "remove protection sandbox"},
		"PowerShell":                           {denyCheck("PowerShell", map[string]any{"command": "$x = 1; Remove-Item -Recurse /srv/data; Get-Content ./.env; git push --force origin main"}), "credential forcepush remove"},
		"a patch":                              {patch("*** Delete File: ../other/file.go", "*** Update File: .env", "*** Update File: .claude/settings.json"), "remove credential protection"},
		"a program in a tool's input":          {denyCheck("mcp__box__render", map[string]any{"path": ".env", "script": "security x; rm -rf /srv/data"}), "credential remove"},
	} {
		said := judge(tc.check)
		if got := codesOfRisks(risksOf(said.kept(), SandboxOf(tc.check.Provider, tc.check.Tool, tc.check.Input))); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
		if first := firstOf(said.kept()); first != DenyReason(tc.check) || first != said.reason() {
			t.Errorf("%s: judged %q, the deny list alone says %q", name, first, DenyReason(tc.check))
		}
	}
}

// Once the hold is over the request has another id, which the terminal's dialog alone answers.
func TestAWordEndsWithTheHold(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	out, shown := g.heldUnseen(context.Background(), besideRequest(alwaysAsked))
	word := g.openStep(shown.Id)
	g.fire(0)
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the agent got %+v", a)
	}
	left := g.only()
	if left.State != RequestTerminal || !left.Expired || left.Confirm {
		t.Fatalf("shown %+v", left)
	}
	for _, id := range []string{shown.Id, left.Id} {
		if got := g.say(id, word); got != GateGone {
			t.Errorf("after the hold: %s", got)
		}
		if got := g.s.gate.Confirm(GateConfirmRequest{Id: id, BlockId: "block-1"}); got.Status != GateGone {
			t.Errorf("a second step after the hold: %+v", got)
		}
	}
}

// The dialog was answered in the terminal, or another run of the agent is there now, between the two steps.
func TestTheSecondStepComesTooLate(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]func(g *gateService){
		"answered in the terminal": func(g *gateService) { g.typed() },
		"another run": func(g *gateService) {
			run := g.runs["block-1"]
			run.Pid, run.PidStartMs = gateOtherAgent, gateAgentStart+9100
			g.runs["block-1"] = run
		},
		"the agent ended": func(g *gateService) {
			run := g.runs["block-1"]
			run.Running = false
			g.runs["block-1"] = run
		},
	} {
		g := makeBesideService(t)
		_, shown := g.heldUnseen(context.Background(), besideRequest(alwaysAsked))
		word := g.openStep(shown.Id)
		g.advance(time.Second)
		change(g)
		if got := g.s.gate.Confirm(GateConfirmRequest{Id: shown.Id, BlockId: "block-1"}); got.Status != GateGone {
			t.Errorf("%s: the step: %+v", name, got)
		}
		if got := g.say(shown.Id, word); got != GateGone {
			t.Errorf("%s: the yes: %s", name, got)
		}
	}
}

func TestAnOrdinaryRequestHasNoSecondStep(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	out, shown := g.heldUnseen(context.Background(), besideRequest("go test ./..."))
	if shown.Confirm || shown.Risks != nil {
		t.Fatalf("shown %+v", shown)
	}
	if got := g.s.gate.Confirm(GateConfirmRequest{Id: shown.Id, BlockId: "block-1"}); got.Status != GateInvalid || got.Word != "" {
		t.Errorf("the step: %+v", got)
	}
	g.stillAsked("the step", out)
}

// The table of the ticket: each kind of request, a window seen or not, each answer, and what the agent receives.
func TestWhatTheAgentReceives(t *testing.T) {
	t.Parallel()
	settings := besideRequest("")
	settings.ToolName, settings.ToolInput = "Edit", map[string]any{"file_path": ".claude/settings.json", "old_string": "a", "new_string": "b"}
	long := besideRequest("echo " + strings.Repeat("a", maxShownText+1))
	tooLong := besideRequest("echo " + strings.Repeat("a", maxWholeText))
	plan := besideRequest("")
	plan.ToolName, plan.ToolInput = "ExitPlanMode", map[string]any{"plan": "1. go"}
	unread := askRequest(map[string]any{"questions": []any{}})
	nobodyAsked := besideRequest(alwaysAsked)
	nobodyAsked.PermissionMode = claudeModeDontAsk
	nobodyReads := tooLong
	nobodyReads.PermissionMode = claudeModeDontAsk

	const held, dialog = true, false
	kinds := []struct {
		name string
		req  PermissionRequest
		// seen, unseen: held for a window's answer, or left to the agent's own dialog.
		seen, unseen bool
		twice        bool
	}{
		{"an ordinary command", besideRequest("go test ./..."), held, held, false},
		{"a long command", long, held, held, false},
		{"a command past the bound", tooLong, dialog, dialog, false},
		{"the deny list's", besideRequest(alwaysAsked), held, held, true},
		{"a deletion out of the folder", besideRequest("rm -rf /srv/data"), held, held, true},
		{"a command nobody can read", besideRequest("eval \"$X\""), held, held, true},
		{"a text the rules do not read whole", besideRequest(tooMuchToRead()), held, held, true},
		{"out of the sandbox", outsideRequest("go test ./..."), held, held, true},
		{"an agent's settings", settings, held, held, true},
		{"an agent's settings, by one program of two", twoPrograms("mcp__box__render"), held, held, true},
		{"an agent's settings, by a command", besideRequest("echo '{}' > .claude/settings.json"), held, held, true},
		{"a tool nobody here knows", keptRequests()["an unknown tool"], held, held, false},
		{"a question", askRequest(questionInput()), held, dialog, false},
		{"a question the gate cannot read", unread, dialog, dialog, false},
		{"a plan", plan, dialog, dialog, false},
		{"the deny list's in a session that asks nobody", nobodyAsked, dialog, dialog, false},
		{"a command past the bound in a session that asks nobody", nobodyReads, dialog, dialog, false},
	}
	for _, kind := range kinds {
		for _, seen := range []bool{true, false} {
			name := kind.name + map[bool]string{true: ", seen", false: ", not seen"}[seen]
			wantHeld := map[bool]bool{true: kind.seen, false: kind.unseen}[seen]
			for _, decision := range []string{GateAllow, GateDeny} {
				g := makeBesideService(t)
				if seen {
					g.s.watchFor(context.Background(), "block-1", testView)
				}
				req := kind.req
				first := g.answerNow(req)
				if first.Decision != "" || (first.Wait != "") != wantHeld {
					t.Errorf("%s: %+v, held %v wanted", name, first, wantHeld)
					continue
				}
				if !wantHeld {
					for _, r := range requestsOf(g.s.gate, "block-1") {
						if asksNobody(req) {
							t.Errorf("%s: it is shown as waiting: %s", name, r.Reason)
						}
						if r.State == RequestHeld || g.click(r.Id, decision) != GateGone {
							t.Errorf("%s: a window may answer it", name)
						}
					}
					continue
				}
				shown := g.only()
				out := make(chan PermissionAnswer, 1)
				go func() { out <- g.s.gate.Wait(context.Background(), first.Wait, "block-1") }()
				if shown.Confirm != kind.twice || shown.Clipped {
					t.Errorf("%s: two steps %v, cut %v", name, shown.Confirm, shown.Clipped)
				}
				question := req.ToolName == agentquestion.Tool
				answer := GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: decision}
				if question && decision == GateAllow {
					if got := g.s.gate.Answer(answer); got.Status != GateInvalid {
						t.Errorf("%s: a bare allow: %+v", name, got)
					}
					answer.Decision, answer.Picks = GateAnswerQuestions, firstChoices(shown.Questions)
				}
				status := ""
				if kind.twice && decision == GateAllow {
					status = g.allow(shown)
				} else {
					status = g.s.gate.Answer(answer).Status
				}
				if status != GateAnswered {
					t.Errorf("%s, %s: %s", name, decision, status)
					continue
				}
				a := recvAnswer(t, out)
				want := map[string]string{GateAllow: PermissionAllow, GateDeny: PermissionDeny}[decision]
				if a.Decision != want || (a.Input != nil) != (question && decision == GateAllow) {
					t.Errorf("%s, %s: the agent got %+v", name, decision, a)
				}
			}
		}
	}
}

func firstChoices(questions []agentquestion.Question) []agentquestion.Pick {
	picks := make([]agentquestion.Pick, len(questions))
	for i := range picks {
		picks[i] = agentquestion.Pick{Choices: []int{0}}
	}
	return picks
}

// No mode takes a request the rules keep, set before or after it came, in the session or a sub-agent.
func TestNoModeConfirms(t *testing.T) {
	t.Parallel()
	for _, command := range []string{alwaysAsked, "rm -rf /srv/data", "cat ~/.ssh/id_ed25519", tooMuchToRead()} {
		g := makeBesideService(t)
		out, shown := g.heldUnseen(context.Background(), besideRequest(command))
		g.autonomous(gateSession, ModeAlways, "")
		if left := g.only(); left.Id != shown.Id || !left.Automatic || !left.Confirm {
			t.Fatalf("%s: shown %+v", command, left)
		}
		g.stillAsked(command, out)
		g.click(shown.Id, GateDeny)
		recvAnswer(t, out)
		sub := besideRequest(command)
		sub.AgentId = "a1b2c3d4"
		g.advance(time.Second)
		out, _ = g.heldUnseen(context.Background(), sub)
		g.stillAsked(command+", a sub-agent", out)
		if got := g.s.gate.State().Autonomy[0].Approved; got != 0 || len(g.keeper.State().Approvals) != 0 {
			t.Errorf("%s: %d approvals counted", command, got)
		}
	}
}

// With a short hold, a request kept by the deny list goes back to the agent's own dialog when the last window leaves, like
// any other.
func TestTheDenyListWithAShortHoldNeedsAWindow(t *testing.T) {
	t.Parallel()
	g := makeGateService(t)
	if a := g.answerNow(hookRequest(alwaysAsked)); a.Wait != "" || g.only().State != RequestTerminal {
		t.Fatalf("with no window: %+v", a)
	}
	g.s.watchFor(context.Background(), "block-1", testView)
	a := g.answerNow(hookRequest(alwaysAsked))
	if a.Wait == "" || a.Waiting || !g.only().Confirm {
		t.Fatalf("with a window: %+v", a)
	}
	word := g.openStep(a.Wait)
	g.s.gate.Leave("block-1", testView)
	if got := g.say(a.Wait, word); got != GateGone {
		t.Errorf("after the window left: %s", got)
	}
}

// The first step is the windows' alone, like the answer: no terminal, agent, page nor Electron main opens it.
func TestTheSecondStepIsTheWindowsAlone(t *testing.T) {
	e := routetest.Make(t)
	g := makeBesideService(t)
	link, err := localroute.MakeLink(e.Router, (&gateLink{s: g.s}).route())
	if err != nil {
		t.Fatal(err)
	}
	_, shown := g.heldUnseen(context.Background(), besideRequest(alwaysAsked))
	step := map[string]any{"id": shown.Id, "blockid": "block-1"}
	routetest.MustRefuse(t, link, append([]routetest.From{e.Terminal(), e.Electron()}, e.Forged()...), GateConfirmCommand, step)
	out, errStr := routetest.Ask(t, link, e.Window(), GateConfirmCommand, step)
	if errStr != "" || out.(map[string]any)["status"] != GateOpened {
		t.Fatalf("the window: %v %q", out, errStr)
	}
	g.advance(confirmSettle)
	answer := map[string]any{"id": shown.Id, "blockid": "block-1", "decision": GateAllow, "confirm": out.(map[string]any)["word"]}
	out, errStr = routetest.Ask(t, link, e.Window(), GateAnswerCommand, answer)
	if errStr != "" || out.(map[string]any)["status"] != GateAnswered {
		t.Fatalf("the window's yes: %v %q", out, errStr)
	}
}

// Every rule that keeps a request for the developer says what an allow risks, in a sentence of its own. The codes are read from
// the rules' own list (DenyReasonText), so a rule added there without a risk fails here.
func TestEveryRuleSaysItsRisk(t *testing.T) {
	t.Parallel()
	const harmless = "nothing important, this is safe"
	reasons := map[string]string{
		"keepawake.deny.keychain":     reasonKeychain,
		"keepawake.deny.sandbox":      reasonSandbox,
		"keepawake.deny.sandboxmaybe": reasonSandboxMaybe,
		"keepawake.deny.protection":   reasonProtection + harmless,
		"keepawake.deny.remove":       reasonRemove + harmless,
		"keepawake.deny.forcepush":    reasonForcePush + harmless,
		"keepawake.deny.credential":   reasonCredential + harmless,
		"keepawake.deny.toodeep":      reasonOpaque + reasonTooDeep,
		"keepawake.deny.toomuch":      reasonOpaque + reasonTooMuch,
		"keepawake.deny.stdin":        reasonOpaque + harmless + reasonStdinDetail,
		"keepawake.deny.opaque":       reasonOpaque + harmless,
	}
	oneStep := map[string]string{
		// Never held for an allow.
		"keepawake.deny.question": reasonQuestion, "keepawake.deny.questionunread": reasonQuestionUnread,
		// An ordinary request that no mode takes.
		"keepawake.deny.unknowntool": reasonUnknownTool + harmless,
	}
	for _, code := range codesOf(t, "denylist.go", "DenyReasonText", "keepawake.deny.") {
		reason, known := reasons[code]
		if !known {
			if oneStep[code] == "" {
				t.Errorf("%s has no risk: give it one in riskText, with its sentence in each language", code)
			}
			continue
		}
		if text := DenyReasonText(reason); text == nil || text.Code != code {
			t.Errorf("%s is not the code of %q", code, reason)
		}
		risk := riskText(reason)
		if risk.Code == "keepawake.risk.other" {
			t.Errorf("%s has no risk of its own", code)
		}
		for name, value := range risk.Vars {
			if !mainBranches[value] {
				t.Errorf("%s shows the agent's words: %s %q", code, name, value)
			}
		}
		if !asksTwice([]string{reason}, "") {
			t.Errorf("%s is allowed in one step", code)
		}
	}
	if !asksTwice([]string{"a rule nobody told apart here"}, "") {
		t.Error("a new rule is allowed in one step")
	}
	for branch := range mainBranches {
		if risk := riskText(reasonForcePush + branch); risk.Vars["branch"] != branch {
			t.Errorf("%s is not named: %+v", branch, risk)
		}
	}
}

// codesOf lists the codes a function makes.
func codesOf(t *testing.T, file string, name string, prefix string) []string {
	t.Helper()
	parsed, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	var codes []string
	for _, decl := range parsed.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Name.Name != name {
			continue
		}
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			if lit, ok := n.(*ast.BasicLit); ok && lit.Kind == token.STRING {
				if code, _ := strconv.Unquote(lit.Value); strings.HasPrefix(code, prefix) {
					codes = append(codes, code)
				}
			}
			return true
		})
	}
	if len(codes) == 0 {
		t.Fatalf("%s makes no code", name)
	}
	return codes
}

// gateNames: what answers the gate, opens a second step or carries either, and every function that names it. A new place,
// whatever it calls its variables, fails TestOnlyTheWindowsRouteAnswersAndConfirms until it is written here.
var gateNames = map[string][]string{
	// The two methods, called or handed on, and the fields of the same name. Brokk's own session has an Answer and a channel of
	// its own (brokksession), which are not the gate's.
	"Answer": {"brokksession/live.go: handle", "keepawake/gateroute.go: handle"},
	"Confirm": {"keepawake/gate.go: Open", "keepawake/gate.go: answer", "keepawake/gate.go: replaceExpired", "keepawake/gateconfirm.go: Confirm",
		"keepawake/gateconfirm.go: confirmed", "keepawake/gateconfirm.go: judgeEntry", "keepawake/gateroute.go: handle"},
	"GateAnswer":         {"keepawake/gate.go: Answer", "keepawake/gate.go: answer", "keepawake/gateroute.go: handle"},
	"GateConfirmRequest": {"keepawake/gateconfirm.go: Confirm", "keepawake/gateroute.go: handle"},
	"confirmWord":        {"keepawake/gateconfirm.go: Confirm"},
	"gateDecision":       {"keepawake/gate.go: Open", "keepawake/gate.go: answer", "keepawake/gate.go: answerOfDecision", "keepawake/gate.go: setMode"},
	// What a function gives a value to: the words themselves, and the answer a hook awaits.
	"words =":   {"keepawake/gateconfirm.go: Confirm", "keepawake/gateconfirm.go: judgeEntry"},
	"answer <-": {"brokksession/permit.go: answer", "keepawake/gate.go: answer", "keepawake/gate.go: setMode"},
}

// placesOfNames reads a file for the names above, by the function that holds them.
func placesOfNames(file string, parsed *ast.File, found map[string]map[string]bool) {
	note := func(name string, fn string) {
		if _, watched := gateNames[name]; watched {
			if found[name] == nil {
				found[name] = map[string]bool{}
			}
			found[name][file+": "+fn] = true
		}
	}
	for _, decl := range parsed.Decls {
		fn, isFunc := decl.(*ast.FuncDecl)
		if !isFunc {
			// A variable made outside any function; the types themselves only say what they hold.
			if gen, ok := decl.(*ast.GenDecl); !ok || gen.Tok != token.VAR {
				continue
			}
		}
		name := "a variable"
		if isFunc {
			name = fn.Name.Name
		}
		ast.Inspect(decl, func(n ast.Node) bool {
			switch v := n.(type) {
			case *ast.SelectorExpr:
				note(v.Sel.Name, name)
			case *ast.Ident:
				if strings.HasPrefix(v.Name, "Gate") || v.Name == "confirmWord" || v.Name == "gateDecision" {
					note(v.Name, name)
				}
			case *ast.AssignStmt:
				for _, left := range v.Lhs {
					if field, ok := left.(*ast.SelectorExpr); ok {
						note(field.Sel.Name+" =", name)
					}
				}
			case *ast.SendStmt:
				if field, ok := v.Chan.(*ast.SelectorExpr); ok {
					note(field.Sel.Name+" <-", name)
				}
			}
			return true
		})
	}
}

// The gate is answered from one place, the windows' route, and a second step is opened from one place: anything else that
// reached for either would be a way round the developer's click. Every file that can name the gate is read, whatever its
// variables are called.
func TestOnlyTheWindowsRouteAnswersAndConfirms(t *testing.T) {
	t.Parallel()
	root := filepath.Join("..", "..", "..")
	found := map[string]map[string]bool{}
	commands := map[string][]string{}
	const gatePackage = "github.com/wavetermdev/waveterm/pkg/molten/keepawake"
	for _, dir := range []string{"pkg", "cmd"} {
		err := filepath.WalkDir(filepath.Join(root, dir), func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			rel, err := filepath.Rel(root, path)
			if err != nil {
				return err
			}
			rel = filepath.ToSlash(rel)
			for _, command := range []string{GateAnswerCommand, GateConfirmCommand} {
				if strings.Contains(string(data), `"`+command+`"`) {
					commands[command] = append(commands[command], rel)
				}
			}
			if filepath.ToSlash(filepath.Dir(rel)) != "pkg/molten/keepawake" && !strings.Contains(string(data), `"`+gatePackage+`"`) {
				return nil
			}
			parsed, err := parser.ParseFile(token.NewFileSet(), path, data, 0)
			if err != nil {
				return err
			}
			placesOfNames(strings.TrimPrefix(rel, "pkg/molten/"), parsed, found)
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	for name, want := range gateNames {
		if got := slices.Sorted(maps.Keys(found[name])); !slices.Equal(got, want) {
			t.Errorf("%s is in %q, known in %q", name, got, want)
		}
	}
	for command, want := range map[string]string{GateAnswerCommand: "pkg/molten/keepawake/gate.go", GateConfirmCommand: "pkg/molten/keepawake/gateconfirm.go"} {
		if got := strings.Join(commands[command], " "); got != want {
			t.Errorf("%s is in %q, known in %q", command, got, want)
		}
	}
}

// The scan sees a call for what it is, whatever the gate and the word are called there, and one that is only handed on.
func TestTheScanOfTheGateSeesAnyName(t *testing.T) {
	t.Parallel()
	const source = `package x
import "github.com/wavetermdev/waveterm/pkg/molten/keepawake"
func one(box *keepawake.Gate) { box.Answer(keepawake.GateAnswer{}) }
func two(box *keepawake.Gate) { open := box.Confirm; open(keepawake.GateConfirmRequest{}) }
func three(held *gateEntry) { held.words = nil; held.answer <- gateDecision{} }
var four = (*keepawake.Gate).Answer
`
	parsed, err := parser.ParseFile(token.NewFileSet(), "x.go", source, 0)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]map[string]bool{}
	placesOfNames("x.go", parsed, found)
	for name, want := range map[string][]string{
		"Answer": {"x.go: a variable", "x.go: one"}, "GateAnswer": {"x.go: one"}, "Confirm": {"x.go: two"}, "GateConfirmRequest": {"x.go: two"},
		"words =": {"x.go: three"}, "answer <-": {"x.go: three"}, "gateDecision": {"x.go: three"},
	} {
		if got := slices.Sorted(maps.Keys(found[name])); !slices.Equal(got, want) {
			t.Errorf("%s is seen in %q, not %q", name, got, want)
		}
	}
}
func TestCodexKeepsItsSandboxCardInTwoSteps(t *testing.T) {
	t.Parallel()
	g := makeCodexGateService(t)
	out, shown := g.heldForTheView(codexRequest("Bash", map[string]any{"command": "ls", "sandbox_permissions": codexEscalated}))
	if shown.Agent != molten.AgentIdCodex || !shown.Confirm || len(shown.Risks) != 1 || shown.Risks[0].Code != "keepawake.risk.sandbox" {
		t.Fatalf("shown %+v", shown)
	}
	if got := g.allow(shown); got != GateAnswered {
		t.Fatalf("the two steps: %s", got)
	}
	if a := recvAnswer(t, out); a.Decision != PermissionAllow {
		t.Fatalf("the agent got %+v", a)
	}
}
