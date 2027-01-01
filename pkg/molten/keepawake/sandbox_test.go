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
		for _, provider := range []string{molten.AgentIdClaude, molten.AgentIdCodex} {
			if provider == molten.AgentIdCodex && input["description"] != nil {
				continue
			}
			if got := LeavesSandbox(provider, "Bash", input); got != want {
				t.Errorf("%s: %s: %v", provider, raw, got)
			}
		}
	}
	if LeavesSandbox(molten.AgentIdClaude, "Bash", nil) {
		t.Error("no input leaves the sandbox")
	}
}

// What Codex sends (codex-rs/core/src/tools/approvals.rs, 0.151.0 to 0.180.0), and what it could send.
func TestSandboxOfReadsCodexsOwnWords(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ tool, raw, want string }{
		{"Bash", `{"command":"go test ./..."}`, ""},
		{"Bash", `{"command":"ls","description":null,"sandbox_permissions":null}`, ""},
		{"Bash", `{"command":"ls","description":" "}`, ""},
		{"Bash", `{"command":"ls","sandbox_permissions":"use_default"}`, ""},
		{"Bash", `{"command":"ls","sandbox_permissions":"require_escalated"}`, SandboxOutside},
		{"Bash", `{"command":"ls","description":"May I?","sandbox_permissions":"require_escalated"}`, SandboxOutside},
		{"Bash", `{"command":"ls","sandboxPermissions":"require_escalated"}`, SandboxOutside},
		{"Bash", `{"command":"ls","sandbox_permissions":"use_default","sandbox-permissions":"require_escalated"}`, SandboxOutside},
		{"Bash", `{"command":"ls","sandbox_permissions":"with_additional_permissions"}`, SandboxMaybe},
		{"Bash", `{"command":"ls","sandbox_permissions":"USE_DEFAULT"}`, SandboxMaybe},
		{"Bash", `{"command":"ls","sandbox_permissions":""}`, SandboxMaybe},
		{"Bash", `{"command":"ls","sandbox_permissions":false}`, SandboxMaybe},
		{"Bash", `{"command":"ls","sandbox_permissions":["use_default"]}`, SandboxMaybe},
		{"Bash", `{"command":"ls","sandbox_permissions":{}}`, SandboxMaybe},
		{"Bash", `{"command":"ls","additional_permissions":{"network":{"enabled":true}}}`, SandboxMaybe},
		{"Bash", `{"command":"ls","additional_permissions":{}}`, SandboxMaybe},
		{"Bash", `{"command":"ls","description":"Do you want to allow it?"}`, SandboxMaybe},
		{"Bash", `{"command":"ls","description":"network-access https://example.test:443"}`, SandboxMaybe},
		{"Bash", `{"command":"ls","description":1}`, SandboxMaybe},
		{"Bash", `{"command":"ls","description":"","Description":"Do you want to allow it?"}`, SandboxMaybe},
		{"write_stdin", `{"session_id":1,"chars":"y\n","sandbox_permissions":"use_default","additional_permissions":null}`, ""},
		{"write_stdin", `{"session_id":1,"chars":"y\n","sandbox_permissions":"require_escalated","additional_permissions":null}`, SandboxOutside},
		{"write_stdin", `{"session_id":1,"chars":"y\n"}`, SandboxMaybe},
		{"request_permissions", `{"reason":"to build","permissions":{}}`, SandboxMaybe},
		{"apply_patch", `{"command":"*** Begin Patch"}`, ""},
		{"mcp__shop__add", `{"description":"A cup"}`, ""},
	} {
		var input map[string]any
		if err := json.Unmarshal([]byte(tc.raw), &input); err != nil {
			t.Fatal(err)
		}
		if got := SandboxOf(molten.AgentIdCodex, tc.tool, input); got != tc.want {
			t.Errorf("Codex, %s %s: %q, want %q", tc.tool, tc.raw, got, tc.want)
		}
		if got := SandboxOf(molten.AgentIdClaude, tc.tool, input); got != "" {
			t.Errorf("Claude Code, %s %s: %q: the rule is Codex's alone", tc.tool, tc.raw, got)
		}
		for _, unknown := range []string{"", "gemini"} {
			if SandboxOf(unknown, tc.tool, input) == "" {
				t.Errorf("%q, %s %s: an agent MoltenTerm does not know asks", unknown, tc.tool, tc.raw)
			}
		}
	}
}

// The agent is the one MoltenTerm recorded for the terminal. A request that names another one is nobody's.
func TestProviderIsTheRecordedAgent(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		run, report, request, want string
	}{
		"the run's":                     {"codex", "claude", "codex", "codex"},
		"the launcher's, with no run":   {"", "claude", "claude", "claude"},
		"nothing recorded":              {"", "", "claude", ""},
		"Codex started by Claude Code":  {"claude", "claude", "codex", ""},
		"Claude Code started by Codex":  {"codex", "codex", "claude", ""},
		"an agent whose hook is not it": {"gemini", "", "gemini", ""},
		"a request that names no agent": {"claude", "claude", "", ""},
	} {
		g := makeGateService(t)
		g.runs["block-1"] = molten.AgentRunInfo{BlockId: "block-1", Agent: tc.run, Running: true}
		g.reports["block-1"] = molten.AgentIntegrationReport{BlockId: "block-1", Agent: tc.report}
		if tc.run == "" {
			delete(g.runs, "block-1")
		}
		if tc.report == "" {
			delete(g.reports, "block-1")
		}
		req := hookRequest("ls")
		req.Agent = tc.request
		if got := g.s.providerOf(req); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}

func TestDecidePermissionAsksForWhatLeavesTheSandbox(t *testing.T) {
	t.Parallel()
	for _, tool := range []string{"Bash", "PowerShell", "mcp__shop__run"} {
		check := PermissionCheck{Provider: molten.AgentIdClaude, Tool: tool, Input: map[string]any{"command": "go test ./...", testSandboxOption: true}}
		if answer, outcome, logged := DecidePermission(true, check); answer.Decision != "" || answer.Reason != reasonSandbox || outcome != ApprovalAsked || !logged {
			t.Errorf("%s: %+v %s %v", tool, answer, outcome, logged)
		}
	}
	// The deny list's own reason comes first: it keeps the request in the terminal.
	check := PermissionCheck{Provider: molten.AgentIdClaude, Tool: "Bash", Input: map[string]any{"command": "git push --force origin main", testSandboxOption: true}}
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

// Codex's modes approve what stays inside its sandbox and nothing else, and the window is told how much is known.
func TestCodexsModesLeaveWhatLeavesItsSandbox(t *testing.T) {
	t.Parallel()
	asks := map[string]struct {
		tool    string
		input   map[string]any
		sandbox string
	}{
		"escalated":      {"Bash", map[string]any{"command": "go test ./...", "sandbox_permissions": "require_escalated"}, SandboxOutside},
		"its reason":     {"Bash", map[string]any{"command": "go test ./...", "description": "May I run the tests?"}, SandboxMaybe},
		"network access": {"Bash", map[string]any{"command": "curl example.test", "description": "network-access https://example.test:443"}, SandboxMaybe},
		"input":          {"write_stdin", map[string]any{"session_id": 1.0, "chars": "y", "sandbox_permissions": "require_escalated"}, SandboxOutside},
		"permissions":    {"request_permissions", map[string]any{"reason": "to build", "permissions": map[string]any{}}, SandboxMaybe},
		"Claude's own":   {"Bash", map[string]any{"command": "go test ./...", testSandboxOption: true}, SandboxOutside},
	}
	for _, mode := range []string{"autonomous", "coffee"} {
		for name, tc := range asks {
			g := makeCodexGateService(t)
			g.hookRanInTheRun("block-1")
			if mode == "coffee" {
				g.env.work.Workspaces["ws-a"] = true
				if _, err := g.keeper.SetCoffee(context.Background(), "ws-a", true); err != nil {
					t.Fatal(err)
				}
			} else if got := g.autonomous(gateSession, ModeAlways, ""); got.Status != ModeSet {
				t.Fatalf("mode %+v", got)
			}
			if a := g.answerNow(codexRequest("Bash", map[string]any{"command": "go test ./..."})); a.Decision != PermissionAllow {
				t.Fatalf("%s: an ordinary command: %+v", mode, a)
			}
			out, shown := g.held(codexRequest(tc.tool, tc.input))
			if shown.Sandbox != tc.sandbox || !shown.Automatic {
				t.Errorf("%s, %s: shown %+v", mode, name, shown)
			}
			g.click(shown.Id, GateDeny)
			if a := recvAnswer(t, out); a.Decision != PermissionDeny {
				t.Errorf("%s, %s: %+v", mode, name, a)
			}
		}
	}
}

// A coffee approves nothing in a terminal whose agent MoltenTerm does not know, and says no more than it knows.
func TestACoffeeAsksWhereTheAgentIsUnknown(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	g.env.work.Workspaces["ws-a"] = true
	if _, err := g.keeper.SetCoffee(context.Background(), "ws-a", true); err != nil {
		t.Fatal(err)
	}
	nested := codexRequest("Bash", map[string]any{"command": "go test ./...", "sandbox_permissions": "require_escalated"})
	if a := g.answerNow(nested); a.Decision != "" || a.Reason != reasonSandboxMaybe {
		t.Errorf("Codex in Claude Code's terminal: %+v", a)
	}
	delete(g.runs, "block-1")
	delete(g.reports, "block-1")
	if a := g.answerNow(besideRequest("go test ./...")); a.Decision != "" || a.Reason != reasonSandboxMaybe {
		t.Errorf("no agent recorded: %+v", a)
	}
}
