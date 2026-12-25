// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
)

// promptSim is an agent's prompt as #3094 measured it on Claude Code 2.1.358 and read it in Codex rust-v0.180.0: "!"
// first, typed or at the start of a bracketed paste, opens the shell mode; Ctrl+U empties the line and keeps it; Ctrl+C
// keeps it in Claude Code and leaves it in Codex; Backspace on the empty line leaves it; Enter submits the line, as a
// shell command in that mode, and leaves it. Codex also runs a submitted text that starts with "!" once trimmed.
type promptSim struct {
	agent      string
	shell      bool
	text       string
	inPaste    bool
	pasteFirst bool
	submitted  []simLine
}

type simLine struct {
	text  string
	shell bool
}

func (p *promptSim) feed(data []byte) {
	for i := 0; i < len(data); i++ {
		c := data[i]
		switch {
		case c == 0x1b:
			rest := string(data[i:])
			switch {
			case strings.HasPrefix(rest, pasteStart):
				p.inPaste, p.pasteFirst = true, true
				i += len(pasteStart) - 1
			case strings.HasPrefix(rest, pasteEnd):
				p.inPaste = false
				i += len(pasteEnd) - 1
			default:
				i++
			}
		case c == '\r' && !p.inPaste:
			if p.text == "" && !p.shell {
				continue
			}
			shell := p.shell || (p.agent == molten.AgentIdCodex && strings.HasPrefix(strings.TrimSpace(p.text), "!"))
			p.submitted = append(p.submitted, simLine{text: p.text, shell: shell})
			p.text, p.shell = "", false
		case c == 0x15:
			p.text = ""
		case c == 0x03:
			p.text = ""
			if p.agent == molten.AgentIdCodex {
				p.shell = false
			}
		case c == 0x7f:
			if p.text == "" {
				p.shell = false
				continue
			}
			p.text = p.text[:len(p.text)-1]
		case c >= 0x20 || c == '\n':
			first := p.text == "" && !p.shell && (!p.inPaste || p.pasteFirst)
			p.pasteFirst = false
			if first && c == '!' {
				p.shell = true
				continue
			}
			p.text += string(c)
		}
	}
}

// shellTerm is an agent terminal with the real input watch and a simulated prompt: what MoltenTerm types and what
// the human types both go through them.
type shellTerm struct {
	f     *inputTerm
	w     *inputWatch
	u     *Updater
	sim   *promptSim
	run   *molten.AgentRunInfo
	human func(keys string)
}

func makeShellTerm(t *testing.T, agent string) *shellTerm {
	f := claudeInputTerm()
	f.procs[1].Name = agent
	f.run.Agent = agent
	run := f.run
	run.Started = 1
	st := &shellTerm{f: f, run: &run, sim: &promptSim{agent: agent}}
	st.w = makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return *st.run, true }, func(string) bool { return true })
	env := f.env()
	send := env.SendInput
	env.SendInput = func(blockId string, data []byte) error {
		if err := send(blockId, data); err != nil {
			return err
		}
		st.w.input(blockId, data)
		st.sim.feed(data)
		return nil
	}
	env.InputState = st.w.state
	env.ExpectOwn = st.w.expectOwn
	env.WatchOwn = st.w.watchOwn
	st.u = MakeUpdater(env)
	st.human = func(keys string) {
		st.w.input("b1", []byte(keys))
		st.sim.feed([]byte(keys))
	}
	return st
}

// lastSubmitted is what the agent took last with Enter.
func (st *shellTerm) lastSubmitted(t *testing.T) simLine {
	t.Helper()
	if len(st.sim.submitted) == 0 {
		t.Fatalf("nothing was submitted; typed %q", st.f.input)
	}
	return st.sim.submitted[len(st.sim.submitted)-1]
}

// The ways MoltenTerm types text with Enter: its own session's message, a hand-off, a message of Brokk's field.
var submitPaths = []struct {
	name string
	send func(st *shellTerm, text string) AgentInputResult
}{
	{"own message", func(st *shellTerm, text string) AgentInputResult {
		return st.u.typeOwnMessage(context.Background(), "b1", cleanMessage(text), OwnPromptFacts{})
	}},
	{"hand-off", func(st *shellTerm, text string) AgentInputResult {
		return st.u.typeLine(context.Background(), "b1", text, true)
	}},
	{"message line", func(st *shellTerm, text string) AgentInputResult {
		return st.u.typeTextUpTo(context.Background(), "b1", cleanMessage(text), true, MaxTypedMessage)
	}},
}

// #3094 AC-1: after "!…" then Ctrl+C or Ctrl+U typed by a human, a message, a hand-off and a line are read as messages:
// Backspace leaves the shell mode first.
func TestNoTextIsSubmittedIntoClaudesShellMode(t *testing.T) {
	for _, path := range submitPaths {
		for _, clear := range []string{"\x03", "\x15"} {
			st := makeShellTerm(t, molten.AgentIdClaude)
			st.human("!ls")
			st.human(clear)
			if s := st.w.state("b1"); !s.Shell || s.Draft {
				t.Fatalf("%s, %q: the watch did not follow the shell mode: %+v", path.name, clear, s)
			}
			out := path.send(st, "echo AFTERCTRLC")
			if out.Result != InputSent || !out.Submitted {
				t.Fatalf("%s, %q: %+v, typed %q", path.name, clear, out, st.f.input)
			}
			if got := st.lastSubmitted(t); got.shell || got.text != "echo AFTERCTRLC" {
				t.Errorf("%s, %q: submitted %+v, typed %q", path.name, clear, got, st.f.input)
			}
			if st.f.input[0] != keyBackspace {
				t.Errorf("%s, %q: Backspace is not first: %q", path.name, clear, st.f.input)
			}
		}
	}
}

// #3094: the watch can miss the "!" (typed before wavesrv started, a line recalled from the history): a prompt whose
// mode it did not follow gets the Backspace too.
func TestAShellModeTheWatchDidNotSeeIsLeftToo(t *testing.T) {
	for _, path := range submitPaths {
		st := makeShellTerm(t, molten.AgentIdClaude)
		// Before the watch: "!ls" then Ctrl+C reached the agent only.
		st.sim.feed([]byte("!ls\x03"))
		st.human("\x15")
		out := path.send(st, "hello")
		if got := st.lastSubmitted(t); out.Result != InputSent || got.shell {
			t.Errorf("%s: %+v, submitted %+v", path.name, out, got)
		}
		st = makeShellTerm(t, molten.AgentIdClaude)
		st.human("!ls\r")
		// A recalled "!ls", emptied: the recall wrote nothing the watch could read.
		st.human("\x1b[A")
		st.sim.text, st.sim.shell = "ls", true
		st.human("\x15")
		out = path.send(st, "hello")
		if got := st.lastSubmitted(t); out.Result != InputSent || got.shell || got.text != "hello" {
			t.Errorf("%s, recalled: %+v, submitted %+v, typed %q", path.name, out, got, st.f.input)
		}
	}
}

// #3094 AC-1: a line typed without Enter (the share line) into an emptied shell-mode prompt is a message too.
func TestAShareLineLeavesTheShellModeFirst(t *testing.T) {
	st := makeShellTerm(t, molten.AgentIdClaude)
	st.human("!ls\x03")
	if out := st.u.TypeLine(context.Background(), "b1", "[Shared tab] example.test"); out.Result != InputSent || out.Submitted {
		t.Fatalf("%+v", out)
	}
	if st.sim.shell || st.sim.text != "[Shared tab] example.test" {
		t.Fatalf("the line is in the shell mode: %+v, typed %q", st.sim, st.f.input)
	}
}

// #3094 AC-2: when MoltenTerm empties a prompt itself (its own leftover, the developer's clear, a command of the
// panel), the shell mode goes too.
func TestMoltenTermsOwnClearLeavesTheShellMode(t *testing.T) {
	st := makeShellTerm(t, molten.AgentIdClaude)
	st.human("!rm -r build")
	out := st.u.typeOwnMessage(context.Background(), "b1", "hello", OwnPromptFacts{ClearConfirmed: true})
	if got := st.lastSubmitted(t); out.Result != InputSent || got.shell || got.text != "hello" {
		t.Fatalf("the developer's clear: %+v, submitted %+v, typed %q", out, got, st.f.input)
	}
	if strings.Join(st.f.input[:2], "|") != keyClearInput+"|"+keyBackspace {
		t.Fatalf("not Ctrl+C then Backspace: %q", st.f.input)
	}

	st = makeShellTerm(t, molten.AgentIdClaude)
	st.human("!git push")
	r := st.u.AgentInput(context.Background(), AgentInputRequest{BlockId: "b1", Agent: "claude", Action: agentcontinuity.ActionClear, ConfirmedDraft: true})
	if got := st.lastSubmitted(t); r.Result != InputSent || got.shell || got.text != "/clear" {
		t.Fatalf("a slash command: %+v, submitted %+v, typed %q", r, got, st.f.input)
	}

	st = makeShellTerm(t, molten.AgentIdClaude)
	st.human("!ls\x15")
	agent := molten.AgentProcess{Agent: "claude", Pid: 200, StartMs: 4000}
	st.u.StopAgent("b1", agentcontinuity.Find("claude"), agent, 100)
	if got := st.lastSubmitted(t); got.shell || got.text != "/exit" {
		t.Fatalf("the exit command: submitted %+v, typed %q", got, st.f.input)
	}
}

// #3094 AC-3: once the watch followed the mode and saw it off, the keys are those of before; an agent without a shell
// mode MoltenTerm knows gets no new key.
func TestTheNormalCaseKeepsItsKeys(t *testing.T) {
	for _, path := range submitPaths {
		st := makeShellTerm(t, molten.AgentIdClaude)
		st.human("a first message\r")
		st.f.input = nil
		if out := path.send(st, "hello"); out.Result != InputSent || strings.Join(st.f.input, "|") != pasteStart+"hello"+pasteEnd+"|\r" {
			t.Errorf("%s: %+v, typed %q", path.name, out, st.f.input)
		}
	}
	for _, agent := range []string{molten.AgentIdCodex, molten.AgentIdKimi} {
		for _, path := range submitPaths {
			st := makeShellTerm(t, agent)
			st.human("\x15")
			if out := path.send(st, "hello"); out.Result != InputSent || strings.Join(st.f.input, "|") != pasteStart+"hello"+pasteEnd+"|\r" {
				t.Errorf("%s, %s: %+v, typed %q", agent, path.name, out, st.f.input)
			}
		}
	}
	// Backspace on an empty prompt in the normal mode changes nothing: the message is the same.
	st := makeShellTerm(t, molten.AgentIdClaude)
	st.human("\x15")
	if out := st.u.typeLine(context.Background(), "b1", "[From Camille] look at #12", true); out.Result != InputSent {
		t.Fatalf("%+v", out)
	}
	if got := st.lastSubmitted(t); got.shell || got.text != "[From Camille] look at #12" {
		t.Fatalf("submitted %+v", got)
	}
}

// #3094: a human's text is never erased nor submitted: a line after their draft is typed without Enter and without
// Backspace, as before, also when the draft is a shell command.
func TestAHumansDraftKeepsEveryCharacter(t *testing.T) {
	for _, draft := range []string{"my note", "!ls"} {
		st := makeShellTerm(t, molten.AgentIdClaude)
		st.human("\x15")
		st.human(draft)
		out := st.u.typeLine(context.Background(), "b1", "[From Camille] look", true)
		if out.Result != InputSent || out.Submitted || strings.Contains(strings.Join(st.f.input, ""), keyBackspace) {
			t.Errorf("%q: %+v, typed %q", draft, out, st.f.input)
		}
		if len(st.sim.submitted) != 0 {
			t.Errorf("%q: submitted %+v", draft, st.sim.submitted)
		}
		if out := st.u.typeOwnMessage(context.Background(), "b1", "hello", OwnPromptFacts{}); out.Reason != InputReasonHumanDraft {
			t.Errorf("%q, own message: %+v", draft, out)
		}
	}
}

// #3094: the Backspace is a key like the others: a human typing between MoltenTerm's clear and it holds it.
func TestTheBackspaceIsAskedForLikeEveryKey(t *testing.T) {
	st := makeShellTerm(t, molten.AgentIdClaude)
	st.human("\x15")
	st.w.expectOwn("b1", []byte(pasteStart+"left"+pasteEnd))
	st.human(pasteStart + "left" + pasteEnd)
	env := st.u.env
	send := env.SendInput
	env.SendInput = func(blockId string, data []byte) error {
		if err := send(blockId, data); err != nil {
			return err
		}
		if string(data) == keyClearInput {
			st.human("x")
		}
		return nil
	}
	out := MakeUpdater(env).typeOwnMessage(context.Background(), "b1", "hello", OwnPromptFacts{})
	if out.Reason != InputReasonHumanDraft || strings.Contains(strings.Join(st.f.input, ""), keyBackspace) {
		t.Fatalf("%+v, typed %q", out, st.f.input)
	}
	if st.sim.text != "x" {
		t.Fatalf("the human's text lost a character: %q", st.sim.text)
	}
}

// #3094 AC-4: a text that itself starts with "!" stays a message: Claude Code gets it after a space, which it reads as
// a message; Codex trims what it takes, so it is refused.
func TestATextStartingWithABangStaysAMessage(t *testing.T) {
	for _, path := range submitPaths {
		st := makeShellTerm(t, molten.AgentIdClaude)
		st.human("done\r")
		out := path.send(st, "!echo X")
		if got := st.lastSubmitted(t); out.Result != InputSent || got.shell || got.text != " !echo X" {
			t.Errorf("claude, %s: %+v, submitted %+v", path.name, out, got)
		}
		for _, agent := range []string{molten.AgentIdCodex, molten.AgentIdKimi} {
			st := makeShellTerm(t, agent)
			st.human("\x15")
			out := path.send(st, "!echo X")
			if out.Result != InputRefused || out.Reason != InputReasonShellText || len(st.f.input) != 0 {
				t.Errorf("%s, %s: %+v, typed %q", agent, path.name, out, st.f.input)
			}
		}
	}
	if out := makeShellTerm(t, molten.AgentIdCodex).u.TypeLine(context.Background(), "b1", "!x"); out.Reason != InputReasonShellText {
		t.Fatalf("a line without Enter: %+v", out)
	}
}

// #3094 AC-5: Codex's shell mode. Its Ctrl+C leaves it, so a prompt a human emptied with Ctrl+C takes the message; its
// Ctrl+U keeps it, and no key MoltenTerm may send is documented to leave it: nothing is typed, and the refusal says so.
func TestCodexShellMode(t *testing.T) {
	for _, path := range submitPaths {
		st := makeShellTerm(t, molten.AgentIdCodex)
		st.human("!ls\x03")
		out := path.send(st, "hello")
		if got := st.lastSubmitted(t); out.Result != InputSent || got.shell || strings.Join(st.f.input, "|") != pasteStart+"hello"+pasteEnd+"|\r" {
			t.Errorf("Ctrl+C, %s: %+v, submitted %+v, typed %q", path.name, out, got, st.f.input)
		}
		st = makeShellTerm(t, molten.AgentIdCodex)
		st.human("!ls\x15")
		out = path.send(st, "hello")
		if out.Result != InputRefused || out.Reason != InputReasonShellMode || len(st.f.input) != 0 || out.MessageText == nil {
			t.Errorf("Ctrl+U, %s: %+v, typed %q", path.name, out, st.f.input)
		}
		// The human leaves it with Backspace: the message goes.
		st.human("\x7f")
		if out := path.send(st, "hello"); out.Result != InputSent {
			t.Errorf("after Backspace, %s: %+v", path.name, out)
		}
	}
	st := makeShellTerm(t, molten.AgentIdCodex)
	st.human("!ls\x15")
	r := st.u.AgentInput(context.Background(), AgentInputRequest{BlockId: "b1", Agent: "codex", Action: agentcontinuity.ActionNew})
	if r.Reason != InputReasonShellMode || len(st.f.input) != 0 {
		t.Fatalf("a slash command: %+v, typed %q", r, st.f.input)
	}
	// Ctrl+C while Codex works interrupts its turn: the composer, and its mode, stay.
	st = makeShellTerm(t, molten.AgentIdCodex)
	st.run.State = molten.AgentStateWorking
	st.human("!ls\x15\x03")
	if s := st.w.state("b1"); !s.Shell {
		t.Fatalf("Ctrl+C during a turn left the mode: %+v", s)
	}
}

// #3094: what the watch reads of the mode, key by key.
func TestTheWatchFollowsTheShellMode(t *testing.T) {
	for _, tc := range []struct {
		name  string
		agent string
		keys  []string
		shell bool
		known bool
	}{
		{"typed first", "claude", []string{"\x15", "!"}, true, true},
		{"pasted first", "claude", []string{"\x15", pasteStart + "!ls" + pasteEnd}, true, true},
		{"a space first", "claude", []string{"\x15", pasteStart + " !ls" + pasteEnd}, false, false},
		{"not first", "claude", []string{"\x15", "a!"}, false, false},
		{"Ctrl+C keeps it", "claude", []string{"\x15", "!ls", "\x03"}, true, true},
		{"Backspace on the emptied line", "claude", []string{"\x15", "!ls", "\x03", "\x7f"}, false, true},
		{"Enter runs it", "claude", []string{"\x15", "!ls", "\r"}, false, true},
		{"a Backspace on a prompt not followed proves nothing", "claude", []string{"\x7f"}, false, false},
		{"history", "claude", []string{"x\r", "\x1b[A", "\x15"}, false, false},
		{"Codex's Ctrl+C", "codex", []string{"\x15", "!ls", "\x03"}, false, true},
		{"Codex's Ctrl+U", "codex", []string{"\x15", "!ls", "\x15"}, true, true},
		{"another agent", "kimi", []string{"\x15", "!ls", "\x15"}, false, false},
	} {
		run := molten.AgentRunInfo{BlockId: "b1", Agent: tc.agent, Running: true, Started: 1, State: molten.AgentStateIdle}
		w := makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return run, true }, func(string) bool { return true })
		for _, k := range tc.keys {
			w.input("b1", []byte(k))
		}
		if s := w.state("b1"); s.Shell != tc.shell || s.ShellKnown != tc.known {
			t.Errorf("%s: %+v", tc.name, s)
		}
	}
	// Claude Code's footer is a sign the mode is on, never that it is off; only Claude Code draws it.
	run := molten.AgentRunInfo{BlockId: "b1", Agent: "claude", Running: true, Started: 1}
	w := makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return run, true }, func(string) bool { return true })
	w.input("b1", []byte("x\r"))
	w.output("b1", []byte("\x1b[2K\x1b[38;5;213m! for shell mode\x1b[39m"))
	if s := w.state("b1"); !s.Shell {
		t.Fatalf("the footer: %+v", s)
	}
	w.output("b1", []byte("? for shortcuts"))
	if s := w.state("b1"); !s.Shell {
		t.Fatalf("another footer took the mode for off: %+v", s)
	}
	run.Agent, run.Started = "codex", 2
	w.output("b1", []byte("! for shell mode"))
	if s := w.state("b1"); s.Shell {
		t.Fatalf("Codex does not draw this footer: %+v", s)
	}
}
