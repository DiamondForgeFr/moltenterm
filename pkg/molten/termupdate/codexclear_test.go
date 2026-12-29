// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// quitTerm is an agent terminal whose agent can leave: what is typed after that reaches the shell. For Codex it adds to
// promptSim what its source says of an empty composer (rust-v0.180.0, chatwidget/interaction.rs and
// bottom_pane/chat_composer.rs, read and not played on a real Codex): Ctrl+C and Ctrl+D quit it, a composer that holds
// something is emptied by Ctrl+C and kept by Ctrl+D, and Escape leaves the shell mode of an empty line.
type quitTerm struct {
	*shellTerm
	gone bool
	// emptyCtrlC: Ctrl+C reached a composer that held nothing.
	emptyCtrlC bool
	toShell    []string
	// leaveAfter: the agent leaves by itself once this step was typed.
	leaveAfter string
}

func (q *quitTerm) leave() {
	q.f.lock.Lock()
	defer q.f.lock.Unlock()
	q.gone = true
	q.f.procs = []proctree.Proc{shellAt(true)}
}

func makeQuitTerm(t *testing.T, agent string) *quitTerm {
	q := &quitTerm{shellTerm: makeShellTerm(t, agent)}
	send := q.u.env.SendInput
	q.u.env.SendInput = func(blockId string, data []byte) error {
		if q.gone {
			q.toShell = append(q.toShell, string(data))
			return nil
		}
		empty := q.sim.text == "" && !q.sim.shell
		submitted := len(q.sim.submitted)
		if err := send(blockId, data); err != nil {
			return err
		}
		key := string(data)
		exits := len(q.sim.submitted) > submitted && q.sim.submitted[submitted] == simLine{text: "/exit"}
		if agent == molten.AgentIdCodex {
			switch {
			case key == "\x03" && empty:
				q.emptyCtrlC, exits = true, true
			case key == "\x04" && empty:
				exits = true
			case key == keyEscape && q.sim.text == "":
				q.sim.shell = false
			}
		}
		if exits || (q.leaveAfter != "" && key == q.leaveAfter) {
			q.leave()
		}
		return nil
	}
	return q
}

func (q *quitTerm) ask(action string, confirmed bool) AgentInputResult {
	return q.u.AgentInput(context.Background(), AgentInputRequest{BlockId: "b1", Agent: q.sim.agent, Action: action, ConfirmedDraft: confirmed})
}

func (q *quitTerm) stop() string {
	agent := molten.AgentProcess{Agent: q.sim.agent, Pid: 200, StartMs: 4000}
	return q.u.StopAgent("b1", agentcontinuity.Find(q.sim.agent), agent, 100)
}

// codexPrompts: the ways a Codex composer comes to hold something the watch cannot tell, with what it really holds.
var codexPrompts = []struct {
	name  string
	setup func(q *quitTerm)
	holds string
}{
	{"never seen emptied, empty", func(q *quitTerm) {}, ""},
	{"never seen emptied, a draft from before", func(q *quitTerm) {}, "my note\nof two lines"},
	{"queued with Tab, sent since", func(q *quitTerm) {
		q.human("first\r")
		q.run.State = molten.AgentStateWorking
		q.human("next step")
		q.human("\t")
		q.run.State = molten.AgentStateIdle
	}, ""},
	{"a second message while it worked, then Escape: sent again by itself", func(q *quitTerm) {
		q.human("first\r")
		q.run.State = molten.AgentStateWorking
		q.human("second\r")
		q.human("\x1b")
		q.run.State = molten.AgentStateIdle
	}, ""},
	{"a second message while it worked, then Escape: put back", func(q *quitTerm) {
		q.human("first\r")
		q.run.State = molten.AgentStateWorking
		q.human("second\r")
		q.human("\x1b")
		q.run.State = molten.AgentStateIdle
	}, "second\nthird"},
	{"a recalled line", func(q *quitTerm) {
		q.human("first\r")
		q.human("\x1b[A\x1b[B")
	}, ""},
	{"a recalled message of several lines, one emptied", func(q *quitTerm) {
		q.human("first\r")
		q.human("\x1b[A")
		q.human("\x15")
	}, "first\n"},
}

// #3152: what proves that a draft is still there: the cursor moves and the focus reports of the terminal keep the
// proof, a key that may have deleted it all ends it.
func TestWhatProvesACodexDraft(t *testing.T) {
	for key, holds := range map[string]bool{
		"\x1b[O": true, "\x1b[I": true, "\x1b[D": true, "\x1b[H": true, "\x01": true, "\x1b[Z": true, "\x7f": true,
		"\x17": false, "\x0b": false, "\x04": false, "\x15": false, "\x03": false, "\r": false, "\x1b\x7f": false,
		"\x1b[3~": false, "\x7f\x7f": false, "\x1b[A": false, "\t": false,
	} {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		q.human("done\r")
		q.human("ab")
		q.human(key)
		if s := q.w.state("b1"); s.Holds != holds {
			t.Errorf("%q: %+v", key, s)
		}
	}
}

// #3152: a command of the panel never sends Ctrl+C to a Codex whose composer may be empty, nor types over what it may
// hold: it is refused, confirmed or not, and says what to do.
func TestNoCommandIsTypedIntoACodexPromptNobodyKnows(t *testing.T) {
	for _, tc := range codexPrompts {
		for _, action := range []string{agentcontinuity.ActionNew, agentcontinuity.ActionCompact} {
			q := makeQuitTerm(t, molten.AgentIdCodex)
			tc.setup(q)
			q.sim.text, q.sim.shell = tc.holds, false
			before := len(q.sim.submitted)
			out := q.ask(action, true)
			if out.Result != InputRefused || out.Reason != InputReasonClearUnsafe || out.MessageText == nil {
				t.Errorf("%s, %s: %+v", tc.name, action, out)
			}
			if len(q.f.input) != 0 || q.gone || len(q.toShell) != 0 || q.sim.text != tc.holds || len(q.sim.submitted) != before {
				t.Errorf("%s, %s: typed %q, to the shell %q, composer %q", tc.name, action, q.f.input, q.toShell, q.sim.text)
			}
		}
	}
}

// #3152: the state the queue tracking of #3088 gives after a second message and Escape (a draft, no longer known) is
// refused by the keys themselves, whoever typed it.
func TestCodexKeysNeedAPromptThatHoldsSomething(t *testing.T) {
	for _, in := range []AgentInputState{
		{Precise: true},
		{Precise: true, ShellKnown: true},
		{Precise: true, Draft: true, Foreign: true},
		{Precise: true, Draft: true, Own: true},
		{Precise: true, Draft: true, Foreign: true, Known: true, ShellKnown: true},
	} {
		if keys, ok := clearLineKeys(molten.AgentIdCodex, in, false, true); ok || len(keys) != 0 {
			t.Errorf("%+v: %q", in, keys)
		}
	}
}

// #3152: right after a normal turn, /new and /compact go through, with no question.
func TestCodexTakesACommandAfterANormalTurn(t *testing.T) {
	for _, action := range []string{agentcontinuity.ActionNew, agentcontinuity.ActionCompact} {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		q.human("do this")
		q.human("\r")
		q.run.State = molten.AgentStateWorking
		q.run.State = molten.AgentStateIdle
		out := q.ask(action, false)
		if out.Result != InputSent || q.lastSubmitted(t) != (simLine{text: "/" + action}) || q.gone {
			t.Errorf("%s: %+v, typed %q", action, out, q.f.input)
		}
		if slices.Contains(q.f.input, "\x03") {
			t.Errorf("%s: Ctrl+C on an empty composer: %q", action, q.f.input)
		}
	}
}

// #3152: the way out the refusal names: Enter on the emptied prompt lets the next command through.
func TestTheRefusalsWayOutWorks(t *testing.T) {
	q := makeQuitTerm(t, molten.AgentIdCodex)
	if out := q.ask(agentcontinuity.ActionNew, false); out.Reason != InputReasonClearUnsafe {
		t.Fatalf("%+v", out)
	}
	q.human("\r")
	out := q.ask(agentcontinuity.ActionNew, false)
	if out.Result != InputSent || q.lastSubmitted(t) != (simLine{text: "/new"}) || q.gone {
		t.Fatalf("%+v, typed %q", out, q.f.input)
	}
	// The same when the emptied line was left in the shell mode.
	q = makeQuitTerm(t, molten.AgentIdCodex)
	q.sim.shell = true
	q.w.input("b1", []byte("\r"))
	if out := q.ask(agentcontinuity.ActionNew, false); out.Result != InputSent || q.lastSubmitted(t) != (simLine{text: "/new"}) {
		t.Fatalf("shell mode: %+v, submitted %+v", out, q.sim.submitted)
	}
}

// #3152: a draft the watch saw typed is still emptied once confirmed, whole, and never submitted; without the
// confirmation nothing is typed.
func TestAConfirmedCodexDraftIsStillEmptied(t *testing.T) {
	for _, draft := range []string{"my note", "!ls", "a\nb", pasteStart + "a\nb" + pasteEnd} {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		q.human("done\r")
		q.human(draft)
		if out := q.ask(agentcontinuity.ActionNew, false); out.Reason != InputReasonDraft || len(q.f.input) != 0 {
			t.Errorf("%q, not confirmed: %+v, typed %q", draft, out, q.f.input)
		}
		out := q.ask(agentcontinuity.ActionNew, true)
		if out.Result != InputSent || len(q.sim.submitted) != 2 || q.lastSubmitted(t) != (simLine{text: "/new"}) || q.gone {
			t.Errorf("%q: %+v, typed %q, submitted %+v", draft, out, q.f.input, q.sim.submitted)
		}
	}
}

// #3152: a key the watch counts as text may have gone to a menu of Codex's, or opened its shortcuts ("?"), and left the
// composer empty: Ctrl+C never finds it so.
func TestAKeyAMenuTookIsNoProofOfACodexDraft(t *testing.T) {
	for _, keys := range [][]string{{"/model\r", "2"}, {"?"}} {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		q.human("done\r")
		for _, k := range keys {
			q.human(k)
		}
		q.sim.text = ""
		out := q.ask(agentcontinuity.ActionNew, true)
		if out.Result != InputSent || q.emptyCtrlC || q.gone || q.lastSubmitted(t) != (simLine{text: "/new"}) {
			t.Errorf("%q: %+v, typed %q, to the shell %q", keys, out, q.f.input, q.toShell)
		}
	}
}

// #3152: a restart ends Codex when its composer is empty, whatever the watch knows, and never types /exit into a shell
// nor sends Ctrl+C there; text nobody saw keeps Codex running, untouched.
func TestStopAgentEndsCodexWithoutCtrlCOnAnEmptyComposer(t *testing.T) {
	for _, tc := range codexPrompts {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		tc.setup(q)
		q.sim.text, q.sim.shell = tc.holds, false
		before := len(q.sim.submitted)
		want := StopExited
		if tc.holds != "" {
			want = StopHeld
		}
		if got := q.stop(); got != want || q.gone != (want == StopExited) {
			t.Errorf("%s: %q, want %q, typed %q", tc.name, got, want, q.f.input)
		}
		if slices.Contains(q.f.input, "\x03") || len(q.toShell) != 0 || q.sim.text != tc.holds || len(q.sim.submitted) != before {
			t.Errorf("%s: typed %q, to the shell %q, composer %q", tc.name, q.f.input, q.toShell, q.sim.text)
		}
	}
	for _, keys := range [][]string{{"done\r"}, {"done\r", "my note"}, {"done\r", "!ls\x15"}, {"done\r", "?"}} {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		for _, k := range keys {
			q.human(k)
		}
		if keys[len(keys)-1] == "?" {
			q.sim.text = ""
		}
		if got := q.stop(); got != StopExited || q.emptyCtrlC || len(q.toShell) != 0 || q.lastSubmitted(t) != (simLine{text: "/exit"}) {
			t.Errorf("%q: %q, typed %q, to the shell %q", keys, got, q.f.input, q.toShell)
		}
	}
}

// #3152: the foreground is read again before every key: an agent that leaves after any of them gets nothing more, and
// the shell gets none of it.
func TestNothingReachesTheShellWhenTheAgentLeavesBetweenTwoKeys(t *testing.T) {
	for _, agent := range []string{molten.AgentIdClaude, molten.AgentIdCodex, molten.AgentIdKimi} {
		for _, after := range []string{"\x15", "/new"} {
			action := agentcontinuity.ActionNew
			if agent != molten.AgentIdCodex {
				action = agentcontinuity.ActionCompact
				after = strings.Replace(after, "/new", "/compact", 1)
			}
			q := makeQuitTerm(t, agent)
			q.human("done\r")
			q.leaveAfter = after
			out := q.ask(action, true)
			if !q.gone || len(q.toShell) != 0 || out.Result != InputRefused || out.Reason != InputReasonNotForeground {
				t.Errorf("%s, after %q: %+v, typed %q, to the shell %q", agent, after, out, q.f.input, q.toShell)
			}
			if out.MessageText == nil || out.MessageText.Code != "termupdate.input.leftmidway" {
				t.Errorf("%s, after %q: says nothing was typed: %+v", agent, after, out)
			}
		}
		q := makeQuitTerm(t, agent)
		q.human("done\r")
		q.leaveAfter = "\x15"
		if got := q.stop(); got != StopExited || len(q.toShell) != 0 {
			t.Errorf("%s, a restart: %q, to the shell %q", agent, got, q.toShell)
		}
	}
	q := makeQuitTerm(t, molten.AgentIdClaude)
	q.human("done\r")
	q.leaveAfter = "\x15"
	q.u.env.EffortLevels = func(string, string) []string { return []string{"low", "high"} }
	out := q.u.AgentInput(context.Background(), AgentInputRequest{BlockId: "b1", Agent: "claude", Action: agentcontinuity.ActionEffort, Effort: "high", ConfirmedDraft: true})
	if !q.gone || len(q.toShell) != 0 || out.Reason != InputReasonNotForeground {
		t.Errorf("the effort command: %+v, typed %q, to the shell %q", out, q.f.input, q.toShell)
	}
}

// #3152: MoltenTerm's own session on Codex. A prompt nobody followed is refused even when the developer asks to empty it;
// what MoltenTerm left there itself is emptied; once the prompt was seen emptied, his clear goes through.
func TestOwnMessageNeverQuitsCodex(t *testing.T) {
	say := func(q *quitTerm, facts OwnPromptFacts) AgentInputResult {
		return q.u.typeOwnMessage(context.Background(), "b1", "hello", facts)
	}
	q := makeQuitTerm(t, molten.AgentIdCodex)
	if out := say(q, OwnPromptFacts{ClearConfirmed: true}); out.Reason != InputReasonClearUnsafe || len(q.f.input) != 0 {
		t.Fatalf("an unknown prompt: %+v, typed %q", out, q.f.input)
	}
	q.human("\r")
	if out := say(q, OwnPromptFacts{ClearConfirmed: true}); !out.Submitted || q.gone || q.lastSubmitted(t) != (simLine{text: "hello"}) {
		t.Fatalf("a prompt seen emptied: %+v, typed %q", out, q.f.input)
	}
	left := pasteStart + "left" + pasteEnd
	q.w.expectOwn("b1", []byte(left))
	q.human(left)
	if out := say(q, OwnPromptFacts{}); !out.Submitted || q.emptyCtrlC || q.lastSubmitted(t) != (simLine{text: "hello"}) {
		t.Fatalf("a leftover: %+v, typed %q", out, q.f.input)
	}
	q.human("my note")
	if out := say(q, OwnPromptFacts{}); out.Reason != InputReasonHumanDraft || q.sim.text != "my note" {
		t.Fatalf("a person's draft: %+v, composer %q", out, q.sim.text)
	}
	if out := say(q, OwnPromptFacts{ClearConfirmed: true}); !out.Submitted || q.lastSubmitted(t) != (simLine{text: "hello"}) {
		t.Fatalf("a person's draft, his clear: %+v, typed %q", out, q.f.input)
	}
	q = makeQuitTerm(t, molten.AgentIdCodex)
	q.w.panes["b1"] = &paneInput{run: 1, shellKnown: true}
	if out := say(q, OwnPromptFacts{Fresh: true, ClearConfirmed: true}); !out.Submitted || q.gone {
		t.Fatalf("a session just started: %+v, typed %q", out, q.f.input)
	}
}

// #3152: Claude Code and Kimi Code keep their keys on a prompt nobody saw emptied.
func TestTheOtherAgentsKeepTheirClear(t *testing.T) {
	for agent, want := range map[string]string{molten.AgentIdClaude: "\x03|\x7f|/compact|\r", molten.AgentIdKimi: "\x15|/compact|\r"} {
		q := makeQuitTerm(t, agent)
		if out := q.ask(agentcontinuity.ActionCompact, false); out.Result != InputSent || strings.Join(q.f.input, "|") != want {
			t.Errorf("%s: %+v, typed %q", agent, out, q.f.input)
		}
	}
}
