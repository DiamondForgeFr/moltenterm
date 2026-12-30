// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
)

const testNotifyPayload = `{"type":"agent-turn-complete","thread-id":"0199a8b2-4c1d-7e3f-9a0b-1c2d3e4f5a6b","turn-id":"1","cwd":"/x","input-messages":["fix it 'now' \"please\""],"last-assistant-message":"done\nok"}`

func TestParseMoltenAgentNotifyArgs(t *testing.T) {
	p, err := parseMoltenAgentNotifyArgs([]string{"--agent", "codex", "--", "/bin/notify", "--title", "x", testNotifyPayload})
	if err != nil || p.agent != "codex" || p.sessionOnly || !slices.Equal(p.program, []string{"/bin/notify", "--title", "x"}) || p.payload != testNotifyPayload {
		t.Fatalf("parse: %+v %v", p, err)
	}
	p, err = parseMoltenAgentNotifyArgs([]string{"--agent", "codex", "--", testNotifyPayload})
	if err != nil || len(p.program) != 0 || p.payload != testNotifyPayload {
		t.Fatalf("no user notify: %+v %v", p, err)
	}
	p, err = parseMoltenAgentNotifyArgs([]string{"--agent", "codex", "--session-only", "--", "sh", "-c", "x", testNotifyPayload})
	if err != nil || !p.sessionOnly || !slices.Equal(p.program, []string{"sh", "-c", "x"}) {
		t.Fatalf("session only: %+v %v", p, err)
	}
	for _, bad := range [][]string{{"--agent", "Bad Name", "--", "x"}, {"x"}, {"--agent", "codex", "--session-only"}, {"--agent", "codex", "-x", "--"}} {
		if _, err := parseMoltenAgentNotifyArgs(bad); err == nil {
			t.Fatalf("%q must be refused", bad)
		}
	}
	found, _, err := rootCmd.Find([]string{"molten", "agent", "notify"})
	if err != nil || found != moltenAgentNotifyCmd {
		t.Fatalf("notify routes to %v (%v)", found.Name(), err)
	}
}

// #3104: the done names the turn that ended, so the states can tell a late done of an earlier turn.
func TestMoltenAgentNotifyNamesItsTurn(t *testing.T) {
	var event moltenNotifyPayload
	if err := json.Unmarshal([]byte(testNotifyPayload), &event); err != nil || event.TurnId != "1" {
		t.Fatalf("the payload's turn id: %+v %v", event, err)
	}
	// The thread too, and whether it has a transcript: the states tell a hidden turn's end from the pane's by them.
	want := molten.AgentStateRequest{BlockId: "b1", State: molten.AgentStateDone, Agent: "codex", TurnEnd: true, TurnId: "1",
		SessionId: "0199a8b2-4c1d-7e3f-9a0b-1c2d3e4f5a6b", SessionUnknown: true}
	if got := notifyTurnEnd("b1", "codex", event, true); got != want {
		t.Fatalf("the turn's end: %+v", got)
	}
	if got := notifyTurnEnd("b1", "codex", event, false); got.SessionUnknown {
		t.Fatalf("a thread that was found: %+v", got)
	}
	if got := notifyTurnId(" 019b-turn \n"); got != "019b-turn" {
		t.Fatalf("an id is trimmed: %q", got)
	}
	if got := notifyTurnId(strings.Repeat("x", moltenNotifyTurnIdMax+1)); got != "" {
		t.Fatalf("a longer id is none: %q", got)
	}
}

// AC2: the user's notify gets exactly Codex's argument, once, and its exit code is the wrapper's; outside a pane
// nothing else happens.
func TestRunMoltenAgentNotifyRunsTheUsersProgram(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("sh")
	}
	dir := t.TempDir()
	log := filepath.Join(dir, "log")
	script := filepath.Join(dir, "notify.sh")
	os.WriteFile(script, []byte("#!/bin/sh\nfor a in \"$@\"; do printf '%s\\0' \"$a\" >>\""+log+"\"; done\nexit 5\n"), 0755)
	noPane := func(string) string { return "" }
	code := runMoltenAgentNotify(moltenNotifyArgs{agent: "codex", program: []string{script, "--title", "a b"}, payload: testNotifyPayload}, noPane)
	if code != 5 {
		t.Fatalf("exit code %d, want the program's 5", code)
	}
	data, _ := os.ReadFile(log)
	got := strings.Split(strings.TrimSuffix(string(data), "\x00"), "\x00")
	if !slices.Equal(got, []string{"--title", "a b", testNotifyPayload}) {
		t.Fatalf("the program got %q", got)
	}
	if code := runMoltenAgentNotify(moltenNotifyArgs{agent: "codex", payload: testNotifyPayload}, noPane); code != 0 {
		t.Fatalf("no user notify: %d", code)
	}
	if code := runMoltenAgentNotify(moltenNotifyArgs{agent: "codex", program: []string{filepath.Join(dir, "missing")}, payload: testNotifyPayload}, noPane); code != 127 {
		t.Fatalf("a missing program: %d", code)
	}
	// A pane whose wavesrv does not answer: the report is given up within its cap, and the program still ran.
	os.Remove(log)
	inPane := func(name string) string {
		return map[string]string{"WAVETERM_BLOCKID": "b", "WAVETERM_JWT": "not-a-token"}[name]
	}
	// No duration is checked: a loaded machine can take seconds to start the script (#1208).
	if code := runMoltenAgentNotify(moltenNotifyArgs{agent: "codex", program: []string{script}, payload: testNotifyPayload}, inPane); code != 5 {
		t.Fatalf("in a pane: %d", code)
	}
	if data, _ := os.ReadFile(log); string(data) != testNotifyPayload+"\x00" {
		t.Fatalf("in a pane the program still gets the payload: %q", data)
	}
}

// FR-SHELL-038: the codex launcher's plan writes no file; its -c overrides come first and the report lists them.
func TestPlanMoltenAgentLaunchCodex(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks")
	}
	env, data := launchEnv(t)
	t.Setenv("CODEX_HOME", filepath.Join(filepath.Dir(data), "home", ".codex"))
	getenv := func(name string) string { return env[name] }
	os.WriteFile(filepath.Join(data, "bin", "wsh"), []byte("#!/bin/sh\n"), 0755)
	os.Symlink("wsh", filepath.Join(data, "bin", "molten"))
	report, args, procEnv := planMoltenAgentLaunch(agentlaunch.FindAdapter("codex"), "/real/codex", []string{"fix it"}, getenv, time.Now())
	n := len(args) - 1
	if report.StepAside != "" || n != 30 || args[n] != "fix it" || !slices.Equal(report.Args, args[:n]) ||
		!slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, "hooks.PermissionRequest=") }) ||
		!slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, "hooks.SessionStart=") }) {
		t.Fatalf("args %q report %+v", args, report)
	}
	moltenPath := filepath.Join(data, "bin", "molten")
	if args[7] != `notify=["`+moltenPath+`","agent","notify","--agent","codex","--"]` {
		t.Fatalf("notify override %q", args[7])
	}
	if report.Settings != "" || report.McpConfig != "" {
		t.Fatalf("no file for codex: %+v", report)
	}
	if entries, _ := os.ReadDir(agentlaunch.LaunchDir(data)); len(entries) != 0 {
		t.Fatalf("nothing written: %v", entries)
	}
	if !slices.Contains(procEnv, agentlaunch.LaunchedVarName+"=codex") {
		t.Fatalf("the agent's processes must be marked as nested")
	}
	out := formatMoltenIntegrationStatus(MoltenIntegrationStatus{Agent: "codex", Running: true, Report: &report})
	for _, want := range []string{"Codex", "Done state at each turn's end", "-c notify=", "-c mcp_servers.molten-browser.command=", "Agent state hooks (SessionStart, UserPromptSubmit, PostToolUse, Stop, SubagentStart, SubagentStop, PreToolUse), once you trust", "-c tui.notification_condition=\"always\""} {
		if !strings.Contains(out, want) {
			t.Errorf("status misses %q:\n%s", want, out)
		}
	}
	dry := planMoltenAgentLaunchDry(agentlaunch.FindAdapter("codex"), "/real/codex", getenv)
	if !slices.Equal(dry.Args, report.Args) {
		t.Fatalf("dry run %+v", dry)
	}
	if !slices.ContainsFunc(report.Added, func(it molten.IntegrationItem) bool { return it.Kind == molten.IntegrationNotify }) {
		t.Fatalf("added %+v", report.Added)
	}
}
