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
	q.run.Pid, q.run.PidStartMs, q.run.HookedAt = 200, started, now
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
		"a line ahead":    startedCodex(t, typed("hi\r"), nil),
		"before found":    startedCodex(t, nil, typed("\t")),
		"before the tree": startedCodex(t, nil, typed("a")),
	} {
		if s := q.w.state("b1"); s.Known {
			t.Errorf("%s: %+v", name, s)
		}
	}
	// Typed before Codex even had a record: the terminal hands it to the composer once Codex reads.
	// Alt+Enter, a new line of the draft, ends like Enter: after the process started, only its time tells.
	for keys, started := range map[string]int64{"my note": 10_020, "hi\r": 10_020, "codex\rhi\r": 10_020, "my note\x1b\r": 10_012, "codex\x1b\r": 10_012, "codex\r": 10_012} {
		early := makeQuitTerm(t, molten.AgentIdCodex)
		now := int64(10_010)
		early.w.since = 10_000
		early.w.now = func() time.Time { return time.UnixMilli(now) }
		early.run.Running = false
		early.w.input("b1", []byte("codex\r"))
		now += 5
		early.w.input("b1", []byte(keys))
		early.run.Running, early.run.Started, early.run.Pid, early.run.PidStartMs = true, now, 200, started
		early.run.HookedAt = 20_000
		if s := early.w.state("b1"); s.Known {
			t.Errorf("%q before the record: %+v", keys, s)
		}
	}
	// Claude Code and Kimi Code have their own rule: a process the watch saw start has its prompt known empty (#3102).
	for _, agent := range []string{molten.AgentIdClaude, molten.AgentIdKimi} {
		q := makeQuitTerm(t, agent)
		q.w.since = 10
		q.w.launched["b1"] = true
		q.run.Pid, q.run.PidStartMs = 200, 20
		if s := q.w.state("b1"); !s.Known || !s.ShellKnown {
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

// A click moves Codex's cursor: the Backspaces and the Ctrl+U after it no longer prove that the text is gone, whatever
// the encoding of the report and wherever it is cut. The person's text is neither erased nor submitted.
func TestAClickInCodexsPromptHidesWhatItHolds(t *testing.T) {
	clicks := map[string]string{"SGR": "\x1b[<0;5;9M\x1b[<0;5;9m", "X10": "\x1b[M %)", "urxvt": "\x1b[32;5;9M"}
	after := map[string]string{"Backspaces": strings.Repeat("\x7f", 30), "Ctrl+U": "\x15", "a letter erased": "x\x7f"}
	for encoding, click := range clicks {
		for key, keys := range after {
			var ways [][]string
			ways = append(ways, []string{click + keys})
			for cut := 1; cut <= len(click); cut++ {
				ways = append(ways, []string{click[:cut], click[cut:], keys}, []string{click[:cut], click[cut:] + keys})
			}
			for _, chunks := range ways {
				clicked := func() *quitTerm {
					q := makeQuitTerm(t, molten.AgentIdCodex)
					q.human("done\r")
					q.human("abc")
					// The simulated composer has no cursor: with it at the start of the line, none of these keys deletes.
					for _, chunk := range chunks {
						q.w.input("b1", []byte(chunk))
					}
					return q
				}
				check := func(path string, q *quitTerm, ok bool) {
					if !ok || q.gone || len(q.sim.submitted) != 1 || !strings.HasPrefix(q.sim.text, "abc") {
						t.Errorf("%s, %s, %q, %s: composer %q, submitted %+v, typed %q", encoding, key, chunks, path, q.sim.text, q.sim.submitted, q.f.input)
					}
				}
				for _, confirmed := range []bool{false, true} {
					q := clicked()
					check("panel", q, q.ask(agentcontinuity.ActionNew, confirmed).Reason == InputReasonClearUnsafe)
				}
				q := clicked()
				check("restart", q, q.stop() == StopHeld)
				q = clicked()
				q.u.typeLine(context.Background(), "b1", "a hand-off", true)
				check("hand-off", q, true)
				q = clicked()
				check("own message", q, q.u.typeOwnMessage(context.Background(), "b1", "hello", OwnPromptFacts{ClearConfirmed: true}).Reason == InputReasonClearUnsafe)
			}
		}
	}
	// Enter sends whatever is there: the prompt is known again.
	q := makeQuitTerm(t, molten.AgentIdCodex)
	q.human("done\r")
	q.human("abc")
	q.w.input("b1", []byte(clicks["SGR"]))
	q.human("\r")
	if out := q.ask(agentcontinuity.ActionNew, false); out.Result != InputSent || q.gone {
		t.Errorf("after Enter: %+v", out)
	}
}

// What the mouse does on an empty composer: nothing, but for a press of the right or the middle button where Codex pastes
// the clipboard by itself, which is not macOS (rust-v0.180.0, app/right_click_paste.rs).
func TestTheMouseOnAnEmptyCodexPrompt(t *testing.T) {
	before := codexPastesOnClick
	t.Cleanup(func() { codexPastesOnClick = before })
	for _, codexPastesOnClick = range []bool{false, true} {
		for report, pastes := range map[string]bool{
			"\x1b[<35;5;9M": false, "\x1b[<64;5;9M": false, "\x1b[<0;5;9M\x1b[<0;5;9m": false, "\x1b[<2;5;9M": true, "\x1b[<1;5;9M": true,
		} {
			q := makeQuitTerm(t, molten.AgentIdCodex)
			q.human("done\r")
			q.w.input("b1", []byte(report))
			out := q.ask(agentcontinuity.ActionNew, false)
			refused := pastes && codexPastesOnClick
			if (out.Reason == InputReasonClearUnsafe) != refused || (out.Result == InputSent) == refused || q.gone {
				t.Errorf("pastes %v, %q: %+v", codexPastesOnClick, report, out)
			}
		}
	}
}

// startupQuestions is a Codex that still shows "update now?", then "trust this folder?": both start on yes, Enter takes
// it, Escape and Ctrl+D never do (rust-v0.180.0, tui/src/update_prompt.rs, tui/src/onboarding/trust_directory.rs).
func startupQuestions(t *testing.T, hooked bool, keys ...string) (q *quitTerm, accepted *bool) {
	q = startedCodex(t, nil, nil)
	if !hooked {
		q.run.HookedAt = 0
	}
	accepted = new(bool)
	for _, key := range keys {
		q.w.input("b1", []byte(key))
	}
	left := 2
	q.u.env.SendInput = func(blockId string, data []byte) error {
		if q.gone {
			q.toShell = append(q.toShell, string(data))
			return nil
		}
		q.w.input(blockId, data)
		switch key := string(data); {
		case key == "\r":
			*accepted = true
		case key == keyEscape || key == keyExitIfEmpty || key == keyClearInput:
			if left--; left == 0 {
				q.leave()
			}
		}
		return nil
	}
	return q, accepted
}

// A Codex that just started may still ask to update or to trust the folder: no key MoltenTerm types says yes, whatever a
// person answered to the first question, and whatever the terminal's earlier runs reported.
func TestTheQuestionsOfAStartingCodexAreNeverAccepted(t *testing.T) {
	for name, keys := range map[string][]string{
		"nothing typed": nil, "not now, with Enter": {"\x1b[B", "\r"}, "a digit": {"2"}, "Enter": {"\r"},
	} {
		for _, precise := range []bool{true, false} {
			for _, action := range []string{agentcontinuity.ActionNew, agentcontinuity.ActionModel, agentcontinuity.ActionCompact, agentcontinuity.ActionQuit} {
				for _, confirmed := range []bool{false, true} {
					q, accepted := startupQuestions(t, false, keys...)
					q.w.precise = func(string) bool { return precise }
					out := q.ask(action, confirmed)
					quits := action == agentcontinuity.ActionQuit && precise
					if *accepted || (!quits && (out.Reason != InputReasonClearUnsafe || out.MessageText.Code != "termupdate.line.mayask")) {
						t.Errorf("%s, precise %v, %s, confirmed %v: accepted %v, %+v", name, precise, action, confirmed, *accepted, out)
					}
				}
			}
			q, accepted := startupQuestions(t, false, keys...)
			q.w.precise = func(string) bool { return precise }
			if status := q.stop(); *accepted || len(q.toShell) != 0 {
				t.Errorf("%s, precise %v, restart: %s, accepted %v, to the shell %q", name, precise, status, *accepted, q.toShell)
			}
			q, accepted = startupQuestions(t, false, keys...)
			q.w.precise = func(string) bool { return precise }
			q.u.typeLine(context.Background(), "b1", "a hand-off", true)
			if *accepted {
				t.Errorf("%s, precise %v: the hand-off accepted a question", name, precise)
			}
		}
	}
	// A hook of an earlier process is not this one's; its own hook is.
	q := startedCodex(t, nil, nil)
	q.run.HookedAt = q.run.PidStartMs - 1
	if out := q.ask(agentcontinuity.ActionNew, true); out.MessageText.Code != "termupdate.line.mayask" {
		t.Errorf("an earlier hook: %+v", out)
	}
	q.run.HookedAt = q.run.PidStartMs + 1
	if out := q.ask(agentcontinuity.ActionNew, false); out.Result != InputSent || q.gone {
		t.Errorf("its own hook: %+v", out)
	}
	// A Codex with no hook reports its turn's end through its notify program: it is past its questions too.
	for _, late := range []int64{-1, 1} {
		q = startedCodex(t, nil, nil)
		q.run.HookedAt, q.run.NotifiedAt = 0, q.run.PidStartMs+late
		if out := q.ask(agentcontinuity.ActionNew, false); (out.Result == InputSent) != (late > 0) || q.gone {
			t.Errorf("a notice %d ms after the start: %+v", late, out)
		}
	}
	// A Codex that ran before the watch is past its questions: an Enter seen since still proves its prompt empty.
	q = makeQuitTerm(t, molten.AgentIdCodex)
	q.run.Pid, q.run.PidStartMs = 200, 1
	q.human("done\r")
	if out := q.ask(agentcontinuity.ActionNew, false); out.Result != InputSent || q.gone {
		t.Errorf("an older Codex: %+v", out)
	}
}

// Only what cannot touch the composer is ignored: a paste, a key report and a clipboard reply are not.
func TestWhatCodexsPromptIgnores(t *testing.T) {
	for data, ignored := range map[string]bool{
		terminalAnswers: true, "\x1b[?2026;2$y": true, "\x1b[0n": true, "\x1bP>|term 1\x1b\\": true, "\x1b]4;1;rgb:0/0/0\x07": true,
		"\x1b[<0;5;9M": false, "\x1b[<35;5;9M": false, "\x1b[M %)": false, "\x1b[32;5;9M": false, "\x1b[I\x1b[<0;5;9M": false,
		"\x1b[200~a\x1b[201~": false, "\x1b[97u": false, "\x1b[97;5u": false, "\x1b[27;5;97~": false, "\x1b]52;c;YWJj\x07": false,
		"\x1b[Ix": false, "\x1b": false, "a": false,
	} {
		if got := leavesPrompt([]byte(data)); got != ignored {
			t.Errorf("%q: %v", data, got)
		}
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
