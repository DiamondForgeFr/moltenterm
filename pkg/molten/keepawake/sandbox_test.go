// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3205: a command that asks to leave the agent's sandbox is the developer's to allow, in every mode, for the session and its
// sub-agents.

func outsideRequest(command string) PermissionRequest {
	req := besideRequest(command)
	req.ToolInput[testSandboxOption] = true
	return req
}

const testSandboxOption = "dangerouslyDisableSandbox"

func TestLeavesSandboxReadsTheOptionAsAnAgentCould(t *testing.T) {
	t.Parallel()
	cases := map[string]bool{
		`{"command":"ls"}`: false,
		`{"command":"ls","dangerouslyDisableSandbox":false}`:                                    false,
		`{"command":"ls","dangerouslyDisableSandbox":null}`:                                     false,
		`{"command":"ls","dangerously_disable_sandbox":false}`:                                  false,
		`{"command":"echo dangerouslyDisableSandbox"}`:                                          false,
		`{"command":"ls","description":"dangerouslyDisableSandbox"}`:                            false,
		`{"command":"ls","dangerouslyDisableSandbox":true}`:                                     true,
		`{"command":"ls","dangerouslyDisableSandbox":"true"}`:                                   true,
		`{"command":"ls","dangerouslyDisableSandbox":"false"}`:                                  true,
		`{"command":"ls","dangerouslyDisableSandbox":""}`:                                       true,
		`{"command":"ls","dangerouslyDisableSandbox":1}`:                                        true,
		`{"command":"ls","dangerouslyDisableSandbox":0}`:                                        true,
		`{"command":"ls","dangerouslyDisableSandbox":[]}`:                                       true,
		`{"command":"ls","dangerouslyDisableSandbox":{}}`:                                       true,
		`{"command":"ls","DangerouslyDisableSandbox":true}`:                                     true,
		`{"command":"ls","dangerously_disable_sandbox":true}`:                                   true,
		`{"command":"ls","dangerouslyDisable\u200bSandbox":true}`:                               true,
		`{"command":"ls","dangerouslyDisableSandbox ":true}`:                                    true,
		`{"command":"ls","dangerouslyDisableSandbox":false,"dangerously-disable-sandbox":true}`: true,
	}
	for raw, want := range cases {
		var input map[string]any
		if err := json.Unmarshal([]byte(raw), &input); err != nil {
			t.Fatal(err)
		}
		if got := LeavesSandbox(input); got != want {
			t.Errorf("%s: %v", raw, got)
		}
	}
	if LeavesSandbox(nil) {
		t.Error("no input leaves the sandbox")
	}
}

func TestDecidePermissionAsksForWhatLeavesTheSandbox(t *testing.T) {
	t.Parallel()
	for _, tool := range []string{"Bash", "PowerShell", "mcp__shop__run"} {
		check := PermissionCheck{Tool: tool, Input: map[string]any{"command": "go test ./...", testSandboxOption: true}}
		if answer, outcome, logged := DecidePermission(true, check); answer.Decision != "" || answer.Reason != reasonSandbox || outcome != ApprovalAsked || !logged {
			t.Errorf("%s: %+v %s %v", tool, answer, outcome, logged)
		}
	}
	// The deny list's own reason comes first: it keeps the request in the terminal.
	check := PermissionCheck{Tool: "Bash", Input: map[string]any{"command": "git push --force origin main", testSandboxOption: true}}
	if got := AskReason(check); got == reasonSandbox || got == "" {
		t.Errorf("reason %q", got)
	}
}

// askedOutside asks with the sandbox left behind and checks that it waits for the developer, who allows it.
func (g *gateService) askedOutside(name string, req PermissionRequest, automatic bool) {
	g.t.Helper()
	out, shown := g.heldUnseen(context.Background(), req)
	if shown.State != RequestHeld || shown.Automatic != automatic || shown.ToolInput[testSandboxOption] != true {
		g.t.Fatalf("%s: shown %+v", name, shown)
	}
	select {
	case a := <-out:
		g.t.Fatalf("%s: answered before the developer: %+v", name, a)
	default:
	}
	if got := g.click(shown.Id, GateAllow); got != GateAnswered {
		g.t.Fatalf("%s: the developer's click: %s", name, got)
	}
	if a := recvAnswer(g.t, out); a.Decision != PermissionAllow {
		g.t.Fatalf("%s: the hook got %+v", name, a)
	}
}

func TestACoffeeNeverApprovesWhatLeavesTheSandbox(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	g.env.work.Workspaces["ws-a"] = true
	if _, err := g.keeper.SetCoffee(context.Background(), "ws-a", true); err != nil {
		t.Fatal(err)
	}
	g.askedOutside("the session", outsideRequest("go test ./..."), true)
	sub := outsideRequest("go test ./...")
	sub.AgentId = "a1b2c3d4"
	g.askedOutside("a sub-agent", sub, true)
	approvals := g.keeper.State().Approvals
	if len(approvals) != 2 {
		t.Fatalf("approvals %+v", approvals)
	}
	for _, a := range approvals {
		if a.Outcome != ApprovalAsked || a.ReasonText == nil || a.ReasonText.Code != "keepawake.deny.sandbox" {
			t.Errorf("logged %+v", a)
		}
	}
	if a := g.answerNow(besideRequest("go test ./...")); a.Decision != PermissionAllow {
		t.Fatalf("the coffee no longer approves the rest: %+v", a)
	}

	// No hold is possible: the agent's own prompt asks.
	noHold := outsideRequest("go test ./...")
	noHold.HoldMs = 0
	if a := g.answerNow(noHold); a.Decision != "" || a.Wait != "" || a.Reason != reasonSandbox {
		t.Fatalf("with no time to hold it: %+v", a)
	}
	// The deny list still keeps its own in the terminal.
	if a := g.answerNow(outsideRequest("git push --force origin main")); a.Decision != "" || a.Wait != "" {
		t.Fatalf("the deny list's: %+v", a)
	}
}

func TestAnAutonomousSessionNeverApprovesWhatLeavesTheSandbox(t *testing.T) {
	t.Parallel()
	for mode, period := range map[string]string{ModeFor: PeriodHour, ModeAlways: ""} {
		g := makeBesideService(t)
		if got := g.autonomous(gateSession, mode, period); got.Status != ModeSet {
			t.Fatalf("mode %+v", got)
		}
		g.askedOutside(mode, outsideRequest("go test ./..."), true)
		sub := outsideRequest("go test ./...")
		sub.AgentId = "a1b2c3d4"
		g.askedOutside(mode+", a sub-agent", sub, true)
		strange := besideRequest("go test ./...")
		strange.ToolInput[testSandboxOption] = "no"
		if a := g.answerNow(strange); a.Decision != "" || a.Wait == "" {
			t.Errorf("%s: a strange value: %+v", mode, a)
		}
		g.click(g.only().Id, GateDeny)
		if got := g.keeper.State().Approvals; len(got) != 0 {
			t.Errorf("%s: logged as approved: %+v", mode, got)
		}
		if state := g.s.gate.State(); state.Autonomy[0].Approved != 0 {
			t.Errorf("%s: counted %d approvals", mode, state.Autonomy[0].Approved)
		}
		if a := g.answerNow(besideRequest("go test ./...")); a.Decision != PermissionAllow {
			t.Errorf("%s: the mode no longer approves the rest: %+v", mode, a)
		}
	}
}

// A mode turned on while the request is held answers the others, not this one; the card says a mode is on for as long as it is.
func TestAModeTurnedOnLeavesWhatLeavesTheSandboxHeld(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	plainOut, _ := g.heldUnseen(context.Background(), besideRequest("go test ./a"))
	g.advance(time.Second)
	out, shown := g.heldUnseen(context.Background(), outsideRequest("go test ./b"))
	if shown.Automatic {
		t.Fatalf("no mode is on: %+v", shown)
	}
	g.autonomous(gateSession, ModeFor, PeriodHour)
	if a := recvAnswer(t, plainOut); a.Decision != PermissionAllow {
		t.Fatalf("the ordinary request got %+v", a)
	}
	if left := g.only(); left.Id != shown.Id || left.State != RequestHeld || !left.Automatic {
		t.Fatalf("shown %+v", left)
	}
	select {
	case a := <-out:
		t.Fatalf("the mode answered it: %+v", a)
	default:
	}
	g.autonomous(gateSession, ModeAsk, "")
	if left := g.only(); left.Automatic {
		t.Fatalf("the mode is over: %+v", left)
	}
	g.autonomous(gateSession, ModeFor, PeriodQuarter)
	g.advance(16 * time.Minute)
	if left := g.only(); left.Automatic {
		t.Fatalf("the period is over: %+v", left)
	}
	if got := g.click(shown.Id, GateDeny); got != GateAnswered {
		t.Fatalf("click %s", got)
	}
	if a := recvAnswer(t, out); a.Decision != PermissionDeny {
		t.Fatalf("the hook got %+v", a)
	}
}

// Only what leaves the sandbox says a mode is on: an ordinary request that waits is not one a mode left.
func TestAnOrdinaryRequestIsNeverMarkedAutomatic(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	g.autonomous(gateSession, ModeAlways, "")
	other := besideRequest("go test ./...")
	other.Pid = gateOtherHook
	_, shown := g.heldUnseen(context.Background(), other)
	if shown.Automatic {
		t.Fatalf("shown %+v", shown)
	}
}

// Codex's hook has no option that says a command leaves its sandbox. Should a request of Codex carry Claude Code's, it asks too.
func TestTheSandboxOptionAsksWhateverTheAgent(t *testing.T) {
	t.Parallel()
	g := makeCodexGateService(t)
	g.hookRanInTheRun("block-1")
	g.autonomous(gateSession, ModeAlways, "")
	req := codexRequest("Bash", map[string]any{"command": "go test ./...", testSandboxOption: true})
	if a := g.answerNow(req); a.Decision != "" {
		t.Fatalf("answered %+v", a)
	}
	if req.Agent != molten.AgentIdCodex {
		t.Fatal("not a request of Codex")
	}
	if a := g.answerNow(codexRequest("Bash", map[string]any{"command": "go test ./..."})); a.Decision != PermissionAllow {
		t.Fatalf("the mode no longer approves Codex: %+v", a)
	}
}
