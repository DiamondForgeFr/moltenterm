// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoices"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
)

func TestMoltenRewriteArgsForLaunchers(t *testing.T) {
	cases := []struct {
		in   []string
		want []string
	}{
		{[]string{"claude"}, []string{"claude", "molten", "agent", "launch", "--agent", "claude", "--"}},
		{[]string{"/d/bin/agents/claude", "-p", "--version", "--", "x"}, []string{"/d/bin/agents/claude", "molten", "agent", "launch", "--agent", "claude", "--", "-p", "--version", "--", "x"}},
		{[]string{`C:\d\bin\agents\claude.exe`, "mcp"}, []string{`C:\d\bin\agents\claude.exe`, "molten", "agent", "launch", "--agent", "claude", "--", "mcp"}},
		{[]string{"/d/bin/claude-wrapper", "x"}, []string{"/d/bin/claude-wrapper", "x"}},
		{[]string{"Claude", "x"}, []string{"Claude", "molten", "agent", "launch", "--agent", "claude", "--", "x"}},
		{[]string{`C:\d\CLAUDE.EXE`}, []string{`C:\d\CLAUDE.EXE`, "molten", "agent", "launch", "--agent", "claude", "--"}},
		{[]string{"/c/bin/molten-editor", "+3", "--", "f.md"}, []string{"/c/bin/molten-editor", "molten", "editor", "--", "+3", "--", "f.md"}},
	}
	for _, c := range cases {
		if got := moltenRewriteArgs(c.in); !slices.Equal(got, c.want) {
			t.Errorf("moltenRewriteArgs(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	agent, rest, err := parseMoltenAgentLaunchArgs([]string{"--agent", "claude", "--", "-b", "--help"})
	if err != nil || agent != "claude" || !slices.Equal(rest, []string{"-b", "--help"}) {
		t.Fatalf("parse: %q %q %v", agent, rest, err)
	}
	if _, _, err := parseMoltenAgentLaunchArgs([]string{"claude"}); err == nil {
		t.Fatalf("a launch without --agent and -- must fail")
	}
	found, _, err := rootCmd.Find([]string{"molten", "agent", "integration", "status"})
	if err != nil || found != moltenAgentIntegrationStatusCmd {
		t.Fatalf("status routes to %v (%v)", found.Name(), err)
	}
	found, _, err = rootCmd.Find([]string{"molten", "agent", "launch"})
	if err != nil || found != moltenAgentLaunchCmd {
		t.Fatalf("launch routes to %v (%v)", found.Name(), err)
	}
}

// launchEnv is a pane's environment for the launcher's planning, with a home and a data folder of its own.
func launchEnv(t *testing.T) (map[string]string, string) {
	t.Helper()
	root := t.TempDir()
	home := filepath.Join(root, "home")
	data := filepath.Join(root, "data")
	os.MkdirAll(filepath.Join(data, "bin", "agents"), 0755)
	os.MkdirAll(home, 0755)
	t.Setenv("HOME", home)
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))
	t.Chdir(home)
	return map[string]string{
		"WAVETERM_BLOCKID":             "block-1",
		agentlaunch.AgentBinDirVarName: filepath.Join(data, "bin", "agents"),
		"CLAUDE_CONFIG_DIR":            filepath.Join(home, ".claude"),
	}, data
}

func TestPlanMoltenAgentLaunch(t *testing.T) {
	env, data := launchEnv(t)
	getenv := func(name string) string { return env[name] }
	report, args, procEnv := planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"-p", "hi"}, getenv, time.Now())
	if report.StepAside != "" || len(report.Added) != 4 || !report.HasCoffeeApproval() || report.RealPath != "/real/claude" || report.BlockId != "block-1" {
		t.Fatalf("report %+v", report)
	}
	if len(args) != 4 || args[0] != "--settings" || !strings.HasPrefix(args[1], agentlaunch.LaunchDir(data)) || !slices.Equal(args[2:], []string{"-p", "hi"}) {
		t.Fatalf("args %q", args)
	}
	if _, err := os.Stat(args[1]); err != nil {
		t.Fatalf("the settings file must exist: %v", err)
	}
	if !slices.Contains(procEnv, agentlaunch.LaunchedVarName+"=claude") {
		t.Fatalf("the agent's processes must be marked as nested")
	}
	if runtime.GOOS != "windows" && report.Pid != os.Getpid() {
		t.Fatalf("the agent keeps the launcher's pid: %d", report.Pid)
	}
}

// FR-SHELL-037: with MoltenTerm's molten installed, the run also gets --mcp-config=<file> first, and the report names it.
func TestPlanMoltenAgentLaunchBrowser(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks")
	}
	env, data := launchEnv(t)
	getenv := func(name string) string { return env[name] }
	os.WriteFile(filepath.Join(data, "bin", "wsh"), []byte("#!/bin/sh\n"), 0755)
	os.Symlink("wsh", filepath.Join(data, "bin", "molten"))
	report, args, _ := planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"fix it"}, getenv, time.Now())
	mcp, ok := strings.CutPrefix(args[0], "--mcp-config=")
	if !ok || report.McpConfig != mcp || args[1] != "--settings" || args[2] != report.Settings || !slices.Equal(args[3:], []string{"fix it"}) {
		t.Fatalf("args %q report %+v", args, report)
	}
	if !strings.HasPrefix(filepath.Base(mcp), "claude-mcp-") {
		t.Fatalf("mcp file %q", mcp)
	}
	content, err := os.ReadFile(mcp)
	if err != nil || !strings.Contains(string(content), `"command": "`+filepath.Join(data, "bin", "molten")+`"`) {
		t.Fatalf("mcp file content %s (%v)", content, err)
	}
	if info, _ := os.Stat(mcp); info.Mode().Perm() != 0600 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}
	if !slices.ContainsFunc(report.Added, func(it molten.IntegrationItem) bool { return it.Kind == molten.IntegrationBrowser }) {
		t.Fatalf("added %+v", report.Added)
	}
	dry := planMoltenAgentLaunchDry(agentlaunch.FindAdapter("claude"), "/real/claude", getenv)
	if dry.McpConfig != report.McpConfig || dry.Settings == "" {
		t.Fatalf("dry run %+v", dry)
	}
	report, args, _ = planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"--strict-mcp-config", "x"}, getenv, time.Now())
	if report.McpConfig != "" || args[0] != "--settings" || !strings.Contains(formatMoltenIntegrationStatus(MoltenIntegrationStatus{Agent: "claude", Running: true, Report: &report}), "MoltenTerm browser: you passed --strict-mcp-config") {
		t.Fatalf("strict: %q %+v", args, report)
	}
}

// #3197: the run alone gets the helper as its VISUAL, with the developer's own kept beside it, and the report says so. A run
// that gets nothing added, or whose helper is not installed, keeps the developer's environment.
func TestPlanMoltenAgentLaunchGivesThePromptEditor(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("no prompt is read on Windows")
	}
	env, data := launchEnv(t)
	interactive := moltenLaunchInteractive
	t.Cleanup(func() { moltenLaunchInteractive = interactive })
	moltenLaunchInteractive = func() bool { return true }
	getenv := func(name string) string { return env[name] }
	t.Setenv("VISUAL", "my-editor --wait")
	visual := func(procEnv []string) []string {
		var rtn []string
		for _, kv := range procEnv {
			if strings.HasPrefix(kv, "VISUAL=") || strings.HasPrefix(kv, "MOLTENTERM_EDITOR_") {
				rtn = append(rtn, kv)
			}
		}
		return rtn
	}
	plan := func(agent string, gate func() string) (molten.AgentIntegrationReport, []string) {
		report, _, procEnv := planMoltenAgentLaunchWith(agentlaunch.FindAdapter(agent), "/real/"+agent, []string{"hi"}, getenv, time.Now(), gate)
		return report, visual(procEnv)
	}
	mine := []string{"VISUAL=my-editor --wait"}
	if report, got := plan("claude", nil); report.ReadsPrompt || !slices.Equal(got, mine) {
		t.Fatalf("no helper installed: %v %q", report.ReadsPrompt, got)
	}
	helper := filepath.Join(data, "bin", agenteditor.ProgramName)
	if err := os.WriteFile(helper, []byte("#!/bin/sh\n"), 0755); err != nil {
		t.Fatal(err)
	}
	want := []string{"MOLTENTERM_EDITOR_VISUAL=my-editor --wait", "VISUAL=" + helper, "MOLTENTERM_EDITOR_AGENTPID=" + strconv.Itoa(os.Getpid())}
	if agenteditor.HelperPath(filepath.Join(data, "bin")) == "" {
		t.Skip("the temporary folder's path has a blank")
	}
	if report, got := plan("claude", nil); !report.ReadsPrompt || !slices.Equal(got, want) {
		t.Errorf("claude: %v %q, want %q", report.ReadsPrompt, got, want)
	}
	if report, got := plan("codex", nil); report.ReadsPrompt || !slices.Equal(got, mine) {
		t.Errorf("codex: %v %q", report.ReadsPrompt, got)
	}
	if report, got := plan("claude", func() string { return "turned off" }); report.ReadsPrompt || !slices.Equal(got, mine) {
		t.Errorf("the integration is off: %v %q", report.ReadsPrompt, got)
	}
	// The generated files cannot be written: nothing is added.
	if err := os.RemoveAll(agentlaunch.LaunchDir(data)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(agentlaunch.LaunchDir(data), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if report, got := plan("claude", nil); report.StepAside == "" || report.ReadsPrompt || !slices.Equal(got, mine) {
		t.Errorf("nothing could be written: %q %v %q", report.StepAside, report.ReadsPrompt, got)
	}
}

// #3197: an agent started from another one's shell inherits its environment. The launcher steps aside there, and its run gets
// the developer's editor, not the other run's helper.
func TestALaunchThatStepsAsideGivesTheDevelopersEditor(t *testing.T) {
	env, data := launchEnv(t)
	getenv := func(name string) string { return env[name] }
	inherited := agenteditor.LaunchEnv([]string{"VISUAL=code", "EDITOR=vim"}, filepath.Join(data, "bin", agenteditor.ProgramName), 4242)
	got := moltenLaunchStepAsideEnv(inherited, "claude", getenv)
	for _, want := range []string{"VISUAL=code", "EDITOR=vim"} {
		if !slices.Contains(got, want) {
			t.Errorf("the run has no %s: %q", want, got)
		}
	}
	for _, kv := range got {
		if strings.Contains(kv, agenteditor.ProgramName) || strings.HasPrefix(kv, "MOLTENTERM_EDITOR_") {
			t.Errorf("the run keeps %s", kv)
		}
	}
}

// #3203: the report says how long the run's own settings let the permission hook wait, from the program really started.
func TestPlanMoltenAgentLaunchReportsTheApprovalBudget(t *testing.T) {
	env, _ := launchEnv(t)
	interactive := moltenLaunchInteractive
	t.Cleanup(func() { moltenLaunchInteractive = interactive })
	moltenLaunchInteractive = func() bool { return true }
	getenv := func(name string) string { return env[name] }
	real := filepath.Join(t.TempDir(), "versions", molten.ClaudeDialogBesideHookVersion)
	if err := os.MkdirAll(filepath.Dir(real), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(real, []byte("#!/bin/sh\n"), 0755); err != nil {
		t.Fatal(err)
	}
	report, _, _ := planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), real, []string{"hi"}, getenv, time.Now())
	report.Agent = molten.AgentIdClaude
	if want := molten.ClaudeHeldPermissionHookTimeout; report.ApprovalBudget != want || report.ApprovalHoldWithoutWindow() != time.Duration(want)*time.Second-molten.PermissionHookMargin {
		t.Fatalf("report %+v", report)
	}
	content, err := os.ReadFile(report.Settings)
	if err != nil || !strings.Contains(string(content), `"timeout": 43200`) {
		t.Fatalf("settings %s (%v)", content, err)
	}
	if dry := planMoltenAgentLaunchDry(agentlaunch.FindAdapter("claude"), real, getenv); dry.ApprovalBudget != report.ApprovalBudget {
		t.Fatalf("dry run %+v", dry)
	}
	older, _, _ := planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"hi"}, getenv, time.Now())
	if older.ApprovalBudget != 0 || !older.CanHoldApprovals() || older.ApprovalHoldWithoutWindow() != 0 {
		t.Fatalf("an unknown version %+v", older)
	}
	moltenLaunchInteractive = func() bool { return false }
	if piped, _, _ := planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), real, []string{"hi"}, getenv, time.Now()); piped.ApprovalBudget != 0 {
		t.Fatalf("a run without a terminal %+v", piped)
	}
}

// FR-LRN-009 (#3041): the launcher reads what the developer turned off for this terminal's agent, hands it over in the run's
// own settings file and says what it applied. Another terminal's agent is started as before.
func TestPlanMoltenAgentLaunchTurnsOffTheChoices(t *testing.T) {
	env, data := launchEnv(t)
	getenv := func(name string) string { return env[name] }
	name := `docs"; touch pwned`
	item := agentchoices.Item{AgentPart: molten.AgentPart{Kind: molten.AgentPartServer, Name: name}, Keys: []string{name}}
	if _, err := agentchoices.Set(data, "block-1", "claude", item, true); err != nil {
		t.Fatal(err)
	}
	report, args, _ := planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"hi"}, getenv, time.Now())
	if len(report.TurnedOff) != 1 || report.TurnedOff[0].Name != name || len(report.KeptOn) != 0 {
		t.Fatalf("report %+v", report)
	}
	content, err := os.ReadFile(report.Settings)
	if err != nil || !strings.Contains(string(content), "deniedMcpServers") {
		t.Fatalf("settings %s (%v)", content, err)
	}
	if strings.Contains(strings.Join(args, " "), "pwned") {
		t.Errorf("the name is on the command line: %q", args)
	}
	status := formatMoltenIntegrationStatus(MoltenIntegrationStatus{Agent: "claude", Running: true, Report: &report})
	if !strings.Contains(status, "Turned off for this agent") || !strings.Contains(status, "MCP server "+name) {
		t.Errorf("status: %s", status)
	}
	env["WAVETERM_BLOCKID"] = "block-2"
	if report, _, _ = planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"hi"}, getenv, time.Now()); len(report.TurnedOff) != 0 {
		t.Errorf("another terminal's agent: %+v", report.TurnedOff)
	}

	// Files that cannot be read or written never pass for applied.
	env["WAVETERM_BLOCKID"] = "block-1"
	choices := filepath.Join(data, "molten", "agent-choices", "block-1.json")
	os.WriteFile(choices, []byte("{broken"), 0600)
	if report, _, _ = planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", nil, getenv, time.Now()); report.StepAside != "" || len(report.TurnedOff) != 0 {
		t.Errorf("unreadable choices: %+v", report)
	}
}

// FR-SHELL-036 AC10: when preparing fails, the user's arguments run unchanged and the report says why.
func TestPlanMoltenAgentLaunchFailures(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("permissions")
	}
	env, data := launchEnv(t)
	getenv := func(name string) string { return env[name] }
	os.MkdirAll(filepath.Join(data, "molten"), 0755)
	os.WriteFile(agentlaunch.LaunchDir(data), []byte("not a folder"), 0644)
	report, args, procEnv := planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"-p", "hi"}, getenv, time.Now())
	if !strings.Contains(report.StepAside, "could not be written") || len(report.Added) != 0 || !slices.Equal(args, []string{"-p", "hi"}) {
		t.Fatalf("unwritable folder: %+v %q", report, args)
	}
	if !slices.Contains(procEnv, agentlaunch.LaunchedVarName+"=claude") {
		t.Fatalf("still the pane's agent: its subprocesses are nested")
	}
	report, args, _ = planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"--settings", "nope.json"}, getenv, time.Now())
	if !strings.Contains(report.StepAside, "could not be prepared") || !slices.Equal(args, []string{"--settings", "nope.json"}) {
		t.Fatalf("unreadable --settings: %+v %q", report, args)
	}
}

func TestFormatMoltenIntegrationStatus(t *testing.T) {
	running := MoltenIntegrationStatus{Agent: "claude", Running: true, Launcher: true, Report: &molten.AgentIntegrationReport{
		Agent: "claude", RealPath: "/h/.local/bin/claude", Settings: "/d/molten/agent-launch/claude-1.json", McpConfig: "/d/molten/agent-launch/claude-mcp-1.json",
		Added:   []molten.IntegrationItem{{Kind: molten.IntegrationStateHooks, Name: "Agent state hooks (Stop)"}},
		Skipped: []molten.IntegrationItem{{Kind: molten.IntegrationSession, Name: "Session link", Reason: "already yours, in ~/.claude/settings.json"}},
	}}
	out := formatMoltenIntegrationStatus(running)
	for _, want := range []string{"Claude Code", "Real binary: /h/.local/bin/claude", "Added to this run", "Agent state hooks (Stop)", "--settings /d/molten", "--mcp-config /d/molten/agent-launch/claude-mcp-1.json", "Session link: already yours"} {
		if !strings.Contains(out, want) {
			t.Errorf("running status misses %q:\n%s", want, out)
		}
	}
	planned := MoltenIntegrationStatus{Agent: "claude", OnPath: "/h/.local/bin/claude", Report: &molten.AgentIntegrationReport{RealPath: "/h/.local/bin/claude", StepAside: "`claude` does not run MoltenTerm's launcher in this shell"}}
	out = formatMoltenIntegrationStatus(planned)
	for _, want := range []string{"not MoltenTerm's launcher", "Nothing added"} {
		if !strings.Contains(out, want) {
			t.Errorf("planned status misses %q:\n%s", want, out)
		}
	}
	missing := formatMoltenIntegrationStatus(MoltenIntegrationStatus{Agent: "claude", Note: "no Claude Code found on PATH"})
	if !strings.Contains(missing, "No Claude Code found on PATH") {
		t.Errorf("missing: %s", missing)
	}
}

// FR-SHELL-036 AC3: through the relay, the user's status line prints the same bytes as when Claude Code runs it.
func TestStatusLineRelayOutputIsTheUsers(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("sh")
	}
	user := `printf '[%s]' "$(cat)"; printf 'end\n' >&2; exit 3`
	input := []byte(`{"cwd":"/x","rate_limits":{"five_hour":{"used_percentage":40}}}`)
	var relayOut, relayErr bytes.Buffer
	code := runStatusLineRelay(bytes.NewReader(input), &relayOut, &relayErr, []string{user}, func(molten.AgentStatusLineRequest) {})
	var plainOut, plainErr bytes.Buffer
	plainCode := runStatusLineCommand([]string{user}, bytes.NewReader(input), &plainOut, &plainErr)
	if relayOut.String() != plainOut.String() || relayErr.String() != plainErr.String() || code != plainCode {
		t.Fatalf("relay %q %q %d, plain %q %q %d", relayOut.String(), relayErr.String(), code, plainOut.String(), plainErr.String(), plainCode)
	}
}
