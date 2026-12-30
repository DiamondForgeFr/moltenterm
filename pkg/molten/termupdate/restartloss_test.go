// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// What a restart loses is asked before anything is typed or stopped, and the answer covers nothing else (#3041).

// agentRunKey is the run of the fake terminals' agent (agentTerm, codexTerm).
const agentRunKey = "run:200:4000"

const startSecret = "sk-made-up-0123456789"

func codesOf(text *uimsg.Text) string {
	if text == nil {
		return ""
	}
	if first, then := text.Parts["first"], text.Parts["then"]; first != nil && then != nil {
		return codesOf(first) + " " + codesOf(then)
	}
	return strings.TrimPrefix(text.Code, "termupdate.")
}

// restarts are the ways to restart an agent: the companion's Context block, the Sessions view's bulk restart and the
// browser's reconnection, and Update terminal.
var restarts = map[string]func(env Env, accepted ...string) Outcome{
	"careful": restartCarefully,
	"plain": func(env Env, accepted ...string) Outcome {
		return MakeUpdater(env).RestartAgent(context.Background(), AgentRestartRequest{BlockId: "b1", Accepted: accepted})
	},
	"update": func(env Env, accepted ...string) Outcome {
		env.Current = 100
		return MakeUpdater(env).Run(context.Background(), Request{BlockId: "b1", Confirmed: true, Accepted: accepted})
	},
}

func carefulCodexTerm() (*inputTerm, Env) {
	f := &inputTerm{fakeTerm: codexTerm(), state: AgentInputState{ShellKnown: true, Known: true, Precise: true}}
	f.run.HookedAt = f.run.Started + 5000
	f.session = companion.ResumeSession{Path: "/h/.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-" + sessionId + ".jsonl", LinkedBy: companion.LinkHook, Sure: true}
	// What a prompt known to be empty takes to exit.
	f.exitOn = "\x1b\x15/exit\r"
	env := currentShellEnv(f.fakeTerm)
	env.InputState = func(string) AgentInputState { return f.state }
	return f, env
}

func TestARestartAsksBeforeItDropsTheAgentsOptions(t *testing.T) {
	for _, tc := range []struct {
		name  string
		codex bool
		args  []string
		codes string
		keys  []string
		told  []string
	}{
		{"tools refused", false, []string{"claude", "--disallowedTools", "Bash(rm:*)", startSecret},
			"restart.onlylimit restart.optionsonly", []string{"option:--disallowedTools"},
			[]string{"does not repeat --disallowedTools: Claude Code may then do more than now.", "Only its options are checked, not its environment or a sandbox around it."}},
		{"plan mode and its own settings", false, []string{"claude", "--permission-mode", "plan", "--settings", `{"env":{"K":"` + startSecret + `"}}`},
			"restart.onlylimits restart.optionsonly", []string{"option:--permission-mode", "option:--settings"}, []string{"does not repeat --permission-mode or --settings: Claude Code may then do more than now."}},
		{"three limits", false, []string{"claude", "--permission-mode", "plan", "--tools", "Read", "--disallowedTools", "Bash(rm:*)"},
			"restart.onlylimits restart.optionsonly", []string{"option:--permission-mode", "option:--tools", "option:--disallowedTools"}, []string{"--permission-mode, --tools or --disallowedTools: Claude Code"}},
		{"a limit and unknown ones", false, []string{"claude", "--fence", startSecret, "--tools", "Read"},
			"restart.onlylimitsmore restart.optionsonly", []string{"option:--tools", "unknownoptions:1"}, []string{"does not repeat --tools, nor other options that MoltenTerm does not know (1): Claude Code may then do more than now."}},
		{"only its servers", false, []string{"claude", "--strict-mcp-config", "--mcp-config", startSecret},
			"restart.options restart.limits restart.optionsonly", []string{"option:--strict-mcp-config", "option:--mcp-config"}, []string{"--strict-mcp-config can limit"}},
		{"a model", false, []string{"claude", "--model", startSecret}, "restart.options restart.optionsonly", []string{"option:--model"}, []string{"--model"}},
		{"unknown ones", false, []string{"claude", "--fence", startSecret, "--model", "opus"}, "restart.optionsmore restart.optionsonly",
			[]string{"option:--model", "unknownoptions:1"}, []string{"may limit what Claude Code may do"}},
		{"only unknown ones", false, []string{"claude", "--fence=" + startSecret}, "restart.optionsunknown restart.optionsonly", []string{"unknownoptions:1"}, []string{"may limit"}},
		{"unreadable", false, []string{}, "restart.optionsunread", []string{"unreadoptions"}, []string{"cannot read", "may then do more than now"}},
		{"written over", false, []string{"claude", "", ""}, "restart.optionsunread", []string{"unreadoptions"}, []string{"cannot read"}},
		{"Codex's sandbox and approvals", true, []string{"codex", "--sandbox", "read-only", "--ask-for-approval", "untrusted"},
			"restart.onlylimits restart.optionsonly", []string{"option:--sandbox", "option:--ask-for-approval"}, []string{"--sandbox or --ask-for-approval: Codex may then do more than now."}},
		{"Codex's configuration", true, []string{"codex", "-c", `mcp_servers.x.env={K="` + startSecret + `"}`},
			"restart.onlylimit restart.optionsonly", []string{"option:-c"}, []string{"does not repeat -c: Codex may then do more than now."}},
	} {
		for way, restart := range restarts {
			if way == "careful" && tc.codex {
				// Its request names Claude Code.
				continue
			}
			f, env := carefulTerm()
			if tc.codex {
				f, env = carefulCodexTerm()
			}
			f.args = tc.args
			out := restart(env)
			if out.Status != StatusNeedConfirm || len(f.input) != 0 || len(f.replaced) != 0 {
				t.Errorf("%s, %s: %+v, typed %q", tc.name, way, out, f.input)
				continue
			}
			if got := codesOf(out.MessageText); got != tc.codes {
				t.Errorf("%s, %s: asks %q, want %q", tc.name, way, got, tc.codes)
			}
			if want := append([]string{agentRunKey}, tc.keys...); !reflect.DeepEqual(out.Losses, want) {
				t.Errorf("%s, %s: losses %q, want %q", tc.name, way, out.Losses, want)
			}
			for _, part := range tc.told {
				if !strings.Contains(out.Message, part) {
					t.Errorf("%s, %s: %q does not say %q", tc.name, way, out.Message, part)
				}
			}
			for _, key := range tc.keys {
				option, named := strings.CutPrefix(key, "option:")
				if named && !strings.Contains(tc.codes, "restart.limits") && strings.Count(out.Message, option) != 1 {
					t.Errorf("%s, %s: %q does not name %s once", tc.name, way, out.Message, option)
				}
			}
			if all, _ := json.Marshal(out); strings.Contains(string(all), "made-up") || strings.Contains(string(all), "rm:") {
				t.Errorf("%s, %s: a value is told: %s", tc.name, way, all)
			}
			out = restart(env, out.Losses...)
			line := f.input[max(len(f.input)-1, 0)]
			want := "claude --resume " + sessionId + "\r"
			if tc.codex {
				want = "codex resume " + sessionId + "\r"
			}
			if (out.Status != StatusRestarted && out.Status != StatusUpdated) || line != want {
				t.Errorf("%s, %s, once agreed: %+v, typed %q", tc.name, way, out, f.input)
			}
		}
	}
}

// Update terminal tells it before its own confirmation too, in place of the plain question.
func TestUpdateTerminalChecksTheAgentsOptions(t *testing.T) {
	f, env := carefulTerm()
	env.Current = 100
	if out := MakeUpdater(env).Check(context.Background(), Request{BlockId: "b1"}); out.Status != StatusNeedConfirm || out.Losses != nil || codesOf(out.MessageText) != "update.needconfirm" {
		t.Errorf("nothing to lose: %+v", out)
	}
	f.args = []string{"claude", "--tools", "Read"}
	for name, out := range map[string]Outcome{
		"check":       MakeUpdater(env).Check(context.Background(), Request{BlockId: "b1"}),
		"unconfirmed": MakeUpdater(env).Run(context.Background(), Request{BlockId: "b1"}),
	} {
		if out.Status != StatusNeedConfirm || !reflect.DeepEqual(out.Losses, []string{agentRunKey, "option:--tools"}) || codesOf(out.MessageText) != "restart.onlylimit restart.optionsonly" {
			t.Errorf("%s: %+v", name, out)
		}
	}
	if len(f.input) != 0 {
		t.Errorf("typed %q", f.input)
	}
}

// What the launcher adds is no loss: the new command line goes through it again. A run it says it changed, whose command
// line shows nothing of it, was not read.
func TestARestartKnowsTheLaunchersOwnOptions(t *testing.T) {
	f, env := carefulTerm()
	env.Integration = func(string) (molten.AgentIntegrationReport, bool) {
		return molten.AgentIntegrationReport{BlockId: "b1", Agent: "claude", Added: []molten.IntegrationItem{{Kind: molten.IntegrationStateHooks}}}, true
	}
	if out := restartCarefully(env); !reflect.DeepEqual(out.Losses, []string{agentRunKey, "unreadoptions"}) {
		t.Errorf("hidden: %+v", out)
	}
	f.args = []string{"claude", "--settings", "/data/molten/agent-launch/claude-0123.json"}
	if out := restartCarefully(env); out.Status != StatusRestarted {
		t.Errorf("its own: %+v", out)
	}
}

// The mode the restart itself sets is not lost.
func TestARestartInAModeDoesNotAskAboutTheMode(t *testing.T) {
	f, env := carefulTerm()
	f.args = []string{"claude", "--permission-mode", "plan"}
	out := MakeUpdater(env).RestartAgent(context.Background(), AgentRestartRequest{BlockId: "b1", Mode: ModeAcceptEdits})
	if out.Status != StatusRestarted {
		t.Errorf("%+v", out)
	}
}

// The answer covers what was shown: one thing more to lose, or another run of the agent, is asked again.
func TestAnAnswerCoversOnlyWhatWasShown(t *testing.T) {
	shown := func(f *inputTerm, env *Env) {
		f.args = []string{"claude", "--model", "opus"}
		env.LeftRunning = func(string) (int, []string) { return 0, []string{"web"} }
	}
	for _, tc := range []struct {
		name   string
		change func(f *inputTerm, env *Env)
		asks   bool
	}{
		{"nothing changed", func(*inputTerm, *Env) {}, false},
		{"a service less", func(_ *inputTerm, env *Env) { env.LeftRunning = nil }, false},
		{"another service", func(_ *inputTerm, env *Env) {
			env.LeftRunning = func(string) (int, []string) { return 0, []string{"db"} }
		}, true},
		{"one service more", func(_ *inputTerm, env *Env) {
			env.LeftRunning = func(string) (int, []string) { return 0, []string{"web", "db"} }
		}, true},
		{"a text typed since", func(f *inputTerm, _ *Env) { f.state.Draft = true }, true},
		{"another option", func(f *inputTerm, _ *Env) { f.args = append(f.args, "--tools", "Read") }, true},
		{"options that cannot be read any more", func(f *inputTerm, _ *Env) { f.args = []string{} }, true},
		{"another run of the agent", func(f *inputTerm, _ *Env) { f.procs[1].StartMs++ }, true},
	} {
		f, env := carefulTerm()
		shown(f, &env)
		first := restartCarefully(env)
		if first.Status != StatusNeedConfirm || codesOf(first.MessageText) != "restart.services restart.options restart.optionsonly" {
			t.Fatalf("%s: %+v", tc.name, first)
		}
		tc.change(f, &env)
		out := restartCarefully(env, first.Losses...)
		if tc.asks {
			if out.Status != StatusNeedConfirm || len(f.input) != 0 || len(f.replaced) != 0 {
				t.Errorf("%s: %+v, typed %q", tc.name, out, f.input)
				continue
			}
			out = restartCarefully(env, out.Losses...)
		}
		if out.Status != StatusRestarted {
			t.Errorf("%s: %+v", tc.name, out)
		}
	}
}
