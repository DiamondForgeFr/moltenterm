// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoices"
)

// The options a restart loses (#3041), read from the command line of a running agent.

const flagSecret = "sk-made-up-0123456789"

func TestReadStartFlags(t *testing.T) {
	dir := filepath.Join("/data", "molten", "agent-launch")
	own := []string{"claude", "--mcp-config=" + filepath.Join(dir, "claude-mcp-01.json"), "--settings", filepath.Join(dir, "claude-02.json")}
	claude := func(args ...string) []string { return append(append([]string(nil), own...), args...) }
	bare := func(args ...string) []string { return append([]string{"claude"}, args...) }
	codex := func(args ...string) []string { return append([]string{"codex"}, args...) }
	kimi := func(args ...string) []string { return append([]string{"kimi"}, args...) }
	unread := StartFlags{Unread: true}
	for _, tc := range []struct {
		name     string
		agent    string
		exe      string
		argv     []string
		launched bool
		want     StartFlags
	}{
		{"nothing of the developer's", ClaudeAgentId, "", claude(), true, StartFlags{}},
		{"its conversation is resumed anyway", ClaudeAgentId, "", claude("--resume", "0a1b"), true, StartFlags{}},
		{"-c is Claude Code's --continue", ClaudeAgentId, "", claude("-c"), true, StartFlags{}},
		{"a first message is no option", ClaudeAgentId, "", claude("fix the tests"), true, StartFlags{}},
		{"tools refused", ClaudeAgentId, "", claude("--disallowedTools", "Bash", "Write"), true,
			StartFlags{Names: []string{"--disallowedTools"}, Limits: []string{"--disallowedTools"}}},
		{"plan mode, attached", ClaudeAgentId, "", claude("--permission-mode=plan"), true,
			StartFlags{Names: []string{"--permission-mode"}, Limits: []string{"--permission-mode"}}},
		{"a mode that asks nothing limits nothing", ClaudeAgentId, "", claude("--permission-mode", "bypassPermissions"), true,
			StartFlags{Names: []string{"--permission-mode"}}},
		{"only the servers given", ClaudeAgentId, "", claude("--strict-mcp-config", "--mcp-config", "/home/me/mcp.json"), true,
			StartFlags{Names: []string{"--strict-mcp-config", "--mcp-config"}, Limits: []string{"--strict-mcp-config"}}},
		{"the developer's settings, folded into the launcher's file", ClaudeAgentId, "",
			bare("--settings", filepath.Join(dir, claudeFlagFilePrefix+"-03.json")), true,
			StartFlags{Names: []string{"--settings"}, Limits: []string{"--settings"}}},
		{"the developer's settings, no launcher", ClaudeAgentId, "", bare("--settings", "/home/me/strict.json", "--model", "opus"), false,
			StartFlags{Names: []string{"--settings", "--model"}, Limits: []string{"--settings"}}},
		{"an option MoltenTerm does not know", ClaudeAgentId, "", claude("--new-limit", "3", "--model", "opus"), true,
			StartFlags{Names: []string{"--model"}, Others: 1}},
		{"after the end of the options", ClaudeAgentId, "", claude("--", "--disallowedTools"), true, StartFlags{}},
		{"under a runtime", ClaudeAgentId, "/usr/bin/node",
			append([]string{"node", "--max-old-space-size=4096", "/opt/claude/cli.js"}, own[1:]...), true, StartFlags{}},
		{"under a runtime, with an option", ClaudeAgentId, "/usr/bin/node", []string{"node", "/opt/claude/cli.js", "--tools", "Read"}, false,
			StartFlags{Names: []string{"--tools"}, Limits: []string{"--tools"}}},

		{"no arguments at all", ClaudeAgentId, "/opt/claude", nil, false, unread},
		{"a program that wrote over them", ClaudeAgentId, "/opt/claude", []string{"claude", "", "", ""}, true, unread},
		{"a runtime that hides its script", ClaudeAgentId, "/usr/bin/node", []string{"claude"}, false, unread},
		{"none of what the launcher added", ClaudeAgentId, "/opt/claude", []string{"claude"}, true, unread},
		{"none of what the launcher added to Codex", CodexAgentId, "/opt/codex", []string{"codex"}, true, unread},

		{"Codex's sandbox and approvals", CodexAgentId, "", codex("--sandbox", "read-only", "-a", "untrusted"), false,
			StartFlags{Names: []string{"--sandbox", "-a"}, Limits: []string{"--sandbox", "-a"}}},
		{"a short option with its value", CodexAgentId, "", codex("-sread-only", "-mgpt"), false,
			StartFlags{Names: []string{"-s", "-m"}, Limits: []string{"-s"}}},
		{"Codex with every right", CodexAgentId, "", codex("-s", "danger-full-access", "-a", "never"), false,
			StartFlags{Names: []string{"-s", "-a"}}},
		{"a sandbox set by its key", CodexAgentId, "", codex("-c", `sandbox_mode="read-only"`, "-c", `model="gpt"`), false,
			StartFlags{Names: []string{"-c"}, Limits: []string{"-c"}}},
		{"a key that only picks the model", CodexAgentId, "", codex("--config", `model="gpt"`), false, StartFlags{Names: []string{"--config"}}},
		{"a resumed conversation", CodexAgentId, "", codex("resume", "--last"), false, StartFlags{}},
		{"a server the developer took away himself", CodexAgentId, "", codex("-c", `mcp_servers={}`), false,
			StartFlags{Names: []string{"-c"}, Limits: []string{"-c"}}},

		{"Kimi Code's plan", molten.AgentIdKimi, "", kimi("--plan", "--session", "0a1b"), false,
			StartFlags{Names: []string{"--plan"}, Limits: []string{"--plan"}}},
		{"an agent whose options are not known", "gemini", "", []string{"gemini", "--approval-mode", "plan", "-m", "x"}, false, StartFlags{Others: 2}},
	} {
		if got := ReadStartFlags(tc.agent, tc.exe, tc.argv, tc.launched); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: %+v, want %+v", tc.name, got, tc.want)
		}
	}
}

// What the launcher really writes is never taken for the developer's, and what the developer adds after it always is.
func TestReadStartFlagsOfALaunchedCodex(t *testing.T) {
	tree := makeFakeTree(t)
	tree.write(t, tree.codexConfig(), codexTwoServers)
	for _, tc := range []struct {
		name string
		user []string
		want StartFlags
	}{
		{"nothing added", nil, StartFlags{}},
		{"a sandbox", []string{"-s", "read-only"}, StartFlags{Names: []string{"-s"}, Limits: []string{"-s"}}},
		{"a key", []string{"-c", `approval_policy="untrusted"`}, StartFlags{Names: []string{"-c"}, Limits: []string{"-c"}}},
		{"a server of his own turned off", []string{"-c", "mcp_servers.kept.enabled=false"}, StartFlags{Names: []string{"-c"}, Limits: []string{"-c"}}},
		{"his own notify", []string{"-c", `notify=["say"]`}, StartFlags{Names: []string{"-c"}}},
	} {
		for _, off := range [][]agentchoices.Item{nil, {offServer("docs"), offSkill("tests")}} {
			ctx := tree.codexCtx(tc.user...)
			ctx.Off = off
			plan, args := codexPlanAll(t, ctx)
			if len(plan.TurnedOff) != len(off) {
				t.Fatalf("%s: turned off %+v, kept %+v", tc.name, plan.TurnedOff, plan.KeptOn)
			}
			argv := append([]string{"codex"}, args...)
			if got := ReadStartFlags(CodexAgentId, "/opt/codex", argv, true); !reflect.DeepEqual(got, tc.want) {
				t.Errorf("%s, %d off: %+v, want %+v, from %q", tc.name, len(off), got, tc.want, argv)
			}
		}
	}
}

func TestReadStartFlagsOfALaunchedClaudeCode(t *testing.T) {
	tree := makeFakeTree(t)
	for _, tc := range []struct {
		name string
		user []string
		want StartFlags
	}{
		{"nothing added", nil, StartFlags{}},
		{"tools refused", []string{"--disallowedTools", "Bash"}, StartFlags{Names: []string{"--disallowedTools"}, Limits: []string{"--disallowedTools"}}},
		{"his own settings", []string{"--settings", `{"permissions":{"deny":["Bash"]}}`}, StartFlags{Names: []string{"--settings"}, Limits: []string{"--settings"}}},
		{"only his servers", []string{"--strict-mcp-config"}, StartFlags{Names: []string{"--strict-mcp-config"}, Limits: []string{"--strict-mcp-config"}}},
	} {
		ctx := tree.browserCtx(tc.user...)
		ctx.Off = []agentchoices.Item{offServer("docs"), offSkill("tests")}
		plan, _, _ := planOf(t, ctx)
		paths := make([]string, len(plan.Files))
		for i, f := range plan.Files {
			paths[i] = filepath.Join("/data", "molten", "agent-launch", f.Prefix+"-01.json")
		}
		argv := append([]string{"claude"}, plan.MakeArgs(paths)...)
		if got := ReadStartFlags(ClaudeAgentId, "/opt/claude", argv, true); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: %+v, want %+v, from %q", tc.name, got, tc.want, argv)
		}
	}
}

// Nothing of a value is ever told: a key, a path, or a word made to look like an option.
func TestStartFlagsNeverHoldAValue(t *testing.T) {
	for agent, argv := range map[string][]string{
		ClaudeAgentId: {"claude", "--settings", `{"env":{"API_KEY":"` + flagSecret + `"}}`, "--append-system-prompt", "--" + flagSecret,
			"--mcp-config", `{"mcpServers":{"x":{"headers":{"Authorization":"` + flagSecret + `"}}}}`, "--unknown=" + flagSecret, "-" + flagSecret},
		CodexAgentId:       {"codex", "-c", `mcp_servers.x.bearer_token="` + flagSecret + `"`, "-c" + flagSecret, "--remote=" + flagSecret, "--other", "--" + flagSecret},
		molten.AgentIdKimi: {"kimi", "--prompt", flagSecret, "--" + flagSecret},
		"gemini":           {"gemini", "--key=" + flagSecret, "--" + flagSecret},
	} {
		got := ReadStartFlags(agent, "", argv, false)
		if !got.Lost() {
			t.Errorf("%s: nothing lost in %q", agent, argv)
		}
		if told := fmt.Sprintf("%+v", got); strings.Contains(told, "made-up") {
			t.Errorf("%s: a value is told: %s", agent, told)
		}
	}
}

func TestStartFlagsWithout(t *testing.T) {
	flags := StartFlags{Names: []string{"--permission-mode", "--tools"}, Limits: []string{"--permission-mode", "--tools"}}
	want := StartFlags{Names: []string{"--tools"}, Limits: []string{"--tools"}}
	if got := flags.Without([]string{"--permission-mode", "plan"}); !reflect.DeepEqual(got, want) {
		t.Errorf("%+v, want %+v", got, want)
	}
	if len(flags.Names) != 2 {
		t.Errorf("the original changed: %+v", flags)
	}
}
