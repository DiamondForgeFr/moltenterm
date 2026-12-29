// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
)

// #3152, after the independent review: Codex is refused only where nothing safe can be done, and with words that hold.

// What the terminal answers to Codex as it starts, and each time the focus comes back to it (rust-v0.180.0,
// tui/event_stream.rs asks for its colours).
const terminalAnswers = "\x1b[I\x1b]10;rgb:dddd/dddd/dddd\x1b\\\x1b]11;rgb:1111/1111/1111\x07\x1b[5;1R\x1b[?1;2c"

// startedCodex is a Codex whose process the watch saw start: the record comes with the command, and the process tree
// finds the process a moment later. early runs between the command and the process; late runs before it is found.
func startedCodex(t *testing.T, early func(q *quitTerm), late func(q *quitTerm)) *quitTerm {
	q := makeQuitTerm(t, molten.AgentIdCodex)
	now := int64(10_000)
	q.w.since = now
	q.w.now = func() time.Time { return time.UnixMilli(now) }
	run := *q.run
	run.Started, run.Pid, run.PidStartMs = 0, 0, 0
	run.Running = false
	*q.run = run
	now += 10
	q.w.input("b1", []byte("codex\r"))
	now += 10
	q.run.Running, q.run.Started = true, now
	q.w.state("b1")
	if early != nil {
		early(q)
	}
	started := now + 10
	now += 500
	q.w.input("b1", []byte(terminalAnswers))
	if late != nil {
		late(q)
	}
	q.run.Pid, q.run.PidStartMs = 200, started
	return q
}

func TestACodexJustStartedTakesACommand(t *testing.T) {
	q := startedCodex(t, nil, nil)
	if out := q.ask(agentcontinuity.ActionNew, false); out.Result != InputSent || q.gone || q.lastSubmitted(t) != (simLine{text: "/new"}) {
		t.Fatalf("%+v, typed %q", out, q.f.input)
	}
	if slices.Contains(q.f.input, "\x03") {
		t.Fatalf("Ctrl+C on an empty composer: %q", q.f.input)
	}
	// A new run record of the same process keeps what the watch knows, a draft included.
	q.run.Started += 1000
	if out := q.ask(agentcontinuity.ActionNew, false); out.Result != InputSent || q.gone {
		t.Fatalf("a new record of the same process: %+v", out)
	}
	q.human("my note")
	q.run.Started += 1000
	if out := q.ask(agentcontinuity.ActionNew, false); out.Reason != InputReasonDraft {
		t.Fatalf("a new record lost the draft: %+v", out)
	}
}

// Typed after the command and before Codex ran, or before its process was found: the watch cannot say where it went.
func TestAKeyAroundCodexsStartProvesNothing(t *testing.T) {
	typed := func(keys string) func(q *quitTerm) {
		return func(q *quitTerm) { q.w.input("b1", []byte(keys)) }
	}
	for name, q := range map[string]*quitTerm{
		"before it ran":   startedCodex(t, typed("typed ahead"), nil),
		"before found":    startedCodex(t, nil, typed("\t")),
		"before the tree": startedCodex(t, nil, typed("a")),
	} {
		if s := q.w.state("b1"); s.Known {
			t.Errorf("%s: %+v", name, s)
		}
	}
	// Typed before Codex even had a record: the terminal hands it to the composer once Codex reads.
	// Alt+Enter, a new line of the draft, ends like Enter: after the process started, only its time tells.
	for keys, started := range map[string]int64{"my note": 10_020, "my note\x1b\r": 10_012} {
		early := makeQuitTerm(t, molten.AgentIdCodex)
		now := int64(10_010)
		early.w.since = 10_000
		early.w.now = func() time.Time { return time.UnixMilli(now) }
		early.run.Running = false
		early.w.input("b1", []byte("codex\r"))
		now += 5
		early.w.input("b1", []byte(keys))
		early.run.Running, early.run.Started, early.run.Pid, early.run.PidStartMs = true, now, 200, started
		if s := early.w.state("b1"); s.Known {
			t.Errorf("%q before the record: %+v", keys, s)
		}
	}
	// Claude Code and Kimi Code keep what they had: the mode, not the empty prompt.
	for _, agent := range []string{molten.AgentIdClaude, molten.AgentIdKimi} {
		q := makeQuitTerm(t, agent)
		q.w.since = 10
		q.run.Pid, q.run.PidStartMs = 200, 20
		if s := q.w.state("b1"); s.Known || !s.ShellKnown {
			t.Errorf("%s: %+v", agent, s)
		}
	}
}

func TestTheTerminalsAnswersAreNoCodexDraft(t *testing.T) {
	q := makeQuitTerm(t, molten.AgentIdCodex)
	q.human("done\r")
	q.w.input("b1", []byte(terminalAnswers))
	if out := q.ask(agentcontinuity.ActionNew, false); out.Result != InputSent || q.gone {
		t.Fatalf("%+v, typed %q", out, q.f.input)
	}
	q.human("my note")
	q.w.input("b1", []byte(terminalAnswers))
	if s := q.w.state("b1"); !s.Draft || !s.Foreign || !s.Holds {
		t.Fatalf("a draft after them: %+v", s)
	}
}

// The panel never asks to clear a prompt it then refuses to clear.
func TestNoClearIsAskedThatCannotBeDone(t *testing.T) {
	for _, tc := range codexPrompts {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		tc.setup(q)
		if out := q.ask(agentcontinuity.ActionNew, false); out.Reason != InputReasonClearUnsafe {
			t.Errorf("%s: %+v", tc.name, out)
		}
	}
}

// Quit from the panel takes the restart's way out on a prompt nobody knows: Codex closes when it is empty, and keeps a
// person's text, still running, when it is not.
func TestQuitClosesACodexWhosePromptIsUnknown(t *testing.T) {
	for _, tc := range codexPrompts {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		tc.setup(q)
		q.sim.text, q.sim.shell = tc.holds, false
		before := len(q.sim.submitted)
		out := q.ask(agentcontinuity.ActionQuit, false)
		if out.Result != InputSent || out.MessageText.Code != "termupdate.input.askedquit" {
			t.Errorf("%s: %+v", tc.name, out)
		}
		if q.gone != (tc.holds == "") || slices.Contains(q.f.input, "\x03") || len(q.toShell) != 0 || q.sim.text != tc.holds || len(q.sim.submitted) != before {
			t.Errorf("%s: typed %q, to the shell %q, composer %q", tc.name, q.f.input, q.toShell, q.sim.text)
		}
	}
	q := makeQuitTerm(t, molten.AgentIdCodex)
	q.human("done\r")
	if out := q.ask(agentcontinuity.ActionQuit, false); out.Result != InputSent || !q.gone || strings.Join(q.f.input, "|") != "\x15|/exit|\r" {
		t.Errorf("a prompt seen emptied: %+v, typed %q", out, q.f.input)
	}
	// A draft the watch saw is cleared by Quit as by any command: it still asks first.
	q = makeQuitTerm(t, molten.AgentIdCodex)
	q.human("done\r")
	q.human("my note")
	if out := q.ask(agentcontinuity.ActionQuit, false); out.Reason != InputReasonDraft || len(q.f.input) != 0 {
		t.Errorf("a draft: %+v, typed %q", out, q.f.input)
	}
}

// Without hooks nothing says that Codex is at rest: Escape could stop a turn, so Quit is refused as before.
func TestQuitNeverStopsATurnNobodyCanRuleOut(t *testing.T) {
	q := makeQuitTerm(t, molten.AgentIdCodex)
	q.w.precise = func(string) bool { return false }
	if out := q.ask(agentcontinuity.ActionQuit, true); out.Reason != InputReasonShellMode || len(q.f.input) != 0 {
		t.Fatalf("%+v, typed %q", out, q.f.input)
	}
}

// A message of MoltenTerm's own session is refused at once with the reason that holds: "Clear his prompt and send" is
// never offered where it can only fail.
func TestOwnMessageOffersNoClearThatCannotBeDone(t *testing.T) {
	for _, tc := range codexPrompts {
		for _, facts := range []OwnPromptFacts{{}, {HumanTyped: true}} {
			q := makeQuitTerm(t, molten.AgentIdCodex)
			tc.setup(q)
			if out := q.u.typeOwnMessage(context.Background(), "b1", "hello", facts); out.Reason != InputReasonClearUnsafe || len(q.f.input) != 0 {
				t.Errorf("%s, %+v: %+v, typed %q", tc.name, facts, out, q.f.input)
			}
		}
	}
}

// A whole restart: /exit where the prompt was seen emptied, Ctrl+D where it is unknown, then the session again; a text
// nobody saw keeps Codex running, and the message says why.
func TestRestartOfCodexEndToEnd(t *testing.T) {
	restart := func(setup func(q *quitTerm)) (*quitTerm, Outcome) {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		setup(q)
		q.u.env.LoadJob = currentShellEnv(q.f.fakeTerm).LoadJob
		return q, q.u.RestartAgent(context.Background(), AgentRestartRequest{BlockId: "b1", Agent: "codex"})
	}
	for want, setup := range map[string]func(q *quitTerm){
		"\x1b|\x15|/exit|\r":                           func(q *quitTerm) { q.human("done\r") },
		"\x1b|" + strings.Repeat("\x05", 64) + "|\x04": func(q *quitTerm) {},
	} {
		q, out := restart(setup)
		if out.Status != StatusRestarted || strings.Join(q.f.input, "|") != want {
			t.Errorf("%+v, typed %q, want %q", out, q.f.input, want)
		}
		if strings.Join(q.toShell, "|") != "codex resume --last\r" {
			t.Errorf("to the shell %q", q.toShell)
		}
	}
	q, out := restart(func(q *quitTerm) { q.sim.text = "my note" })
	if out.Status != StatusAgentStuck || out.MessageText.Code != "termupdate.restart.agentheld" || q.sim.text != "my note" || len(q.toShell) != 0 {
		t.Errorf("a text nobody saw: %+v, composer %q, to the shell %q", out, q.sim.text, q.toShell)
	}
}
