// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// The restart the companion's Context block asks for (FR-LRN-009, #3041): it applies one change of one agent, so it never
// costs a conversation, a draft or work that still runs.

func sureSession() companion.ResumeSession {
	return companion.ResumeSession{Path: "/h/.claude/projects/-work/" + sessionId + ".jsonl", LinkedBy: companion.LinkHook, Sure: true}
}

// carefulTerm is an agent at rest on a session MoltenTerm is sure of, its prompt known to be empty.
func carefulTerm() (*inputTerm, Env) {
	f := &inputTerm{fakeTerm: agentTerm(), state: AgentInputState{ShellKnown: true, Known: true, Precise: true}}
	f.session = sureSession()
	f.run.HookedAt = f.run.Started + 5000
	f.exitOn = "\x1b\x15/exit\r"
	env := currentShellEnv(f.fakeTerm)
	env.InputState = func(string) AgentInputState { return f.state }
	return f, env
}

func restartCarefully(env Env, accepted ...string) Outcome {
	return MakeUpdater(env).RestartAgent(context.Background(), AgentRestartRequest{BlockId: "b1", Agent: "claude", Careful: true, Accepted: accepted})
}

func TestCarefulRestartResumesTheConversation(t *testing.T) {
	f, env := carefulTerm()
	out := restartCarefully(env)
	want := "claude --resume " + sessionId
	if out.Status != StatusRestarted || out.Command != want || out.Guessed || out.Fresh {
		t.Fatalf("%+v, typed %q", out, f.input)
	}
	if last := f.input[len(f.input)-1]; last != want+"\r" {
		t.Errorf("typed %q last", last)
	}
}

func TestCarefulRestartIsRefusedWhileSomethingWouldBeLost(t *testing.T) {
	for _, tc := range []struct {
		name   string
		setup  func(f *inputTerm, env *Env)
		status string
		code   string
	}{
		{"at work", func(f *inputTerm, _ *Env) { f.run.State = molten.AgentStateWorking }, StatusAgentBusy, "termupdate.restart.agentworking"},
		{"waiting for an answer", func(f *inputTerm, _ *Env) { f.run.State = molten.AgentStateWaiting }, StatusAgentBusy, "termupdate.restart.agentwaiting"},
		{"sub-agents at work", func(f *inputTerm, _ *Env) { f.run.Subagents = 2 }, StatusAgentBusy, "termupdate.restart.subagents"},
		{"commands left running", func(_ *inputTerm, env *Env) {
			env.LeftRunning = func(string) (int, []string) { return 1, nil }
		}, StatusAgentBusy, "termupdate.restart.commands"},
		{"a call that waits for its result", func(_ *inputTerm, env *Env) {
			env.ConversationRest = func(string) string { return companion.RestPending }
		}, StatusAgentBusy, "termupdate.restart.agentworking"},
		{"a guessed conversation", func(f *inputTerm, _ *Env) { f.session.Sure = false }, StatusUnavailable, "termupdate.restart.unsuresession"},
		{"no conversation found", func(f *inputTerm, _ *Env) { f.session = companion.ResumeSession{} }, StatusUnavailable, "termupdate.restart.unsuresession"},
		{"another agent's conversation", func(f *inputTerm, _ *Env) {
			f.session.Path = "/h/.codex/sessions/rollout-2026-01-01T00-00-00-" + sessionId + ".jsonl"
		}, StatusUnavailable, "termupdate.restart.unsuresession"},
	} {
		for _, confirmed := range []bool{false, true} {
			f, env := carefulTerm()
			tc.setup(f, &env)
			var accepted []string
			if confirmed {
				accepted = []string{agentRunKey, lossDraftKey, lossServiceKey + "dev"}
			}
			out := restartCarefully(env, accepted...)
			if out.Status != tc.status || out.MessageText == nil || out.MessageText.Code != tc.code {
				t.Errorf("%s (confirmed %v): %+v", tc.name, confirmed, out)
			}
			if len(f.input) != 0 || len(f.replaced) != 0 {
				t.Errorf("%s (confirmed %v): touched the terminal: %q %v", tc.name, confirmed, f.input, f.replaced)
			}
		}
	}
}

// Without hooks of this run's own, only a transcript at rest, or not written yet, tells that no turn would be stopped.
func TestCarefulRestartNeedsASignThatTheAgentRests(t *testing.T) {
	noHooks := map[string]func(f *inputTerm){
		"imprecise states":            func(f *inputTerm) { f.state.Precise = false },
		"no report of this run":       func(f *inputTerm) { f.run.HookedAt = 0 },
		"idle because a key was seen": func(f *inputTerm) { f.run.StateAnswered = true },
	}
	for rest, goesOn := range map[string]bool{
		companion.RestAtRest: true, companion.RestNone: true,
		companion.RestTurn: false, companion.RestUnanswered: false, companion.RestUnknown: false, companion.RestPending: false,
	} {
		for name, setup := range noHooks {
			f, env := carefulTerm()
			setup(f)
			env.ConversationRest = func(string) string { return rest }
			out := restartCarefully(env, agentRunKey, lossDraftKey)
			if goesOn {
				if out.Status != StatusRestarted {
					t.Errorf("%s, %s: %+v", name, rest, out)
				}
				continue
			}
			code := "termupdate.restart.unsettled"
			if rest == companion.RestPending {
				code = "termupdate.restart.agentworking"
			}
			if out.Status != StatusAgentBusy || out.MessageText == nil || out.MessageText.Code != code {
				t.Errorf("%s, %s: %+v", name, rest, out)
			}
			if len(f.input) != 0 || len(f.replaced) != 0 {
				t.Errorf("%s, %s: typed %q, replaced %v", name, rest, f.input, f.replaced)
			}
		}
	}
	// The hooks of this run say it is idle: its turn has ended, whatever the transcript shows of it.
	f, env := carefulTerm()
	env.ConversationRest = func(string) string { return companion.RestTurn }
	if out := restartCarefully(env); out.Status != StatusRestarted {
		t.Errorf("idle by its hooks: %+v, typed %q", out, f.input)
	}
}

func TestCarefulRestartAsksBeforeItStopsOrClears(t *testing.T) {
	services := func(_ *inputTerm, env *Env) {
		env.LeftRunning = func(string) (int, []string) { return 0, []string{"a", "b", "c"} }
	}
	draft := func(f *inputTerm, _ *Env) { f.state.Draft = true }
	for _, tc := range []struct {
		name  string
		setup []func(f *inputTerm, env *Env)
		code  string
		vars  map[string]string
	}{
		{"services", []func(*inputTerm, *Env){services}, "termupdate.restart.services", map[string]string{"count": "3", "agent": "Claude Code"}},
		{"a draft", []func(*inputTerm, *Env){draft}, "termupdate.input.draft", map[string]string{"agent": "Claude Code"}},
		{"both", []func(*inputTerm, *Env){services, draft}, "termupdate.restart.servicesdraft", map[string]string{"count": "3"}},
	} {
		f, env := carefulTerm()
		for _, setup := range tc.setup {
			setup(f, &env)
		}
		out := restartCarefully(env)
		if out.Status != StatusNeedConfirm || len(f.input) != 0 || len(f.replaced) != 0 {
			t.Errorf("%s: %+v, typed %q", tc.name, out, f.input)
			continue
		}
		checkText(t, tc.name, out.MessageText, tc.code, tc.vars)
		if out := restartCarefully(env, out.Losses...); out.Status != StatusRestarted {
			t.Errorf("%s, once agreed: %+v", tc.name, out)
		}
	}
}

// The terminal of an agent whose hooks do not report has a prompt nobody can vouch for: the developer is asked.
func TestCarefulRestartAsksWhenThePromptIsNotKnown(t *testing.T) {
	f, env := carefulTerm()
	env.InputState = nil
	env.ConversationRest = func(string) string { return companion.RestAtRest }
	if out := restartCarefully(env); out.Status != StatusNeedConfirm || len(f.input) != 0 {
		t.Errorf("%+v, typed %q", out, f.input)
	}
}

// Before the first message no file holds the conversation: the agent's --resume would find nothing and not start.
func TestCarefulRestartOfAConversationNotStarted(t *testing.T) {
	f, env := carefulTerm()
	env.ConversationRest = func(string) string { return companion.RestNone }
	out := restartCarefully(env)
	if out.Status != StatusRestarted || !out.Fresh || out.Command != "claude" || f.input[len(f.input)-1] != "claude\r" {
		t.Fatalf("%+v, typed %q", out, f.input)
	}
	checkText(t, "fresh", out.MessageText, "termupdate.restart.donefresh", map[string]string{"agent": "Claude Code"})
}

// The line typed to start the agent again never holds the name of what was turned off: the launcher reads it from
// MoltenTerm's own file (agentchoices), and no shell sees it.
func TestARestartTypesOnlyTheAgentAndItsSession(t *testing.T) {
	f, env := carefulTerm()
	restartCarefully(env)
	if line := f.input[len(f.input)-1]; line != "claude --resume "+sessionId+"\r" {
		t.Errorf("typed %q", line)
	}
}

// The bulk restart of the Sessions view is the developer's own choice for many agents: it keeps its rules.
func TestAPlainRestartIsNotCareful(t *testing.T) {
	f, env := carefulTerm()
	f.run.Subagents = 1
	env.LeftRunning = func(string) (int, []string) { return 1, []string{"dev"} }
	out := MakeUpdater(env).RestartAgent(context.Background(), AgentRestartRequest{BlockId: "b1", Agent: "claude"})
	if out.Status != StatusRestarted {
		t.Errorf("%+v", out)
	}
}

// Claude Code alone says what fills its context; the command is a fixed text of its table.
func TestOnlyClaudeCodeIsAskedForItsContext(t *testing.T) {
	f := claudeInputTerm()
	out := ask(f, AgentInputRequest{Action: agentcontinuity.ActionContext})
	if out.Result != InputSent || strings.Join(f.input, "|") != "\x15|/context all|\r" {
		t.Fatalf("%+v, typed %q", out, f.input)
	}
	for _, agent := range []string{molten.AgentIdCodex, molten.AgentIdKimi} {
		if _, ok := agentcontinuity.FindAgentCommand(agent, agentcontinuity.ActionContext); ok {
			t.Errorf("%s has no command that tells its context", agent)
		}
	}
	f = claudeInputTerm()
	f.state.Draft = true
	out = ask(f, AgentInputRequest{Action: agentcontinuity.ActionContext})
	if out.Reason != InputReasonDraft || len(f.input) != 0 {
		t.Errorf("a draft: %+v, typed %q", out, f.input)
	}
}
