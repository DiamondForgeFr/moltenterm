// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// The rules of #3097 (the terminal's strings, the message a stop puts back) and of #3152 (what a Codex composer holds) on the
// same keys.

// Codex pastes the clipboard reply it asked for in its composer: the prompt is no longer known empty, whole or cut anywhere,
// and a draft before it is no longer known whole. A colour reply cut the same way changes nothing on an empty prompt.
func TestAClipboardReplyHidesWhatACodexPromptHolds(t *testing.T) {
	const reply = "\x1b]52;c;YWJj\x07"
	const colour = "\x1b]11;rgb:1111/1111/1111\x07"
	for cut := 0; cut < len(reply); cut++ {
		for _, draft := range []string{"", "my note"} {
			q := makeQuitTerm(t, molten.AgentIdCodex)
			q.human("done\r")
			q.human(draft)
			q.w.input("b1", []byte(reply[:cut]))
			q.w.input("b1", []byte(reply[cut:]))
			q.sim.text = draft + "abc"
			if s := q.w.state("b1"); s.Holds || !s.Draft || !s.Foreign {
				t.Errorf("cut at %d, draft %q: %+v", cut, draft, s)
			}
			if out := q.ask(agentcontinuity.ActionNew, true); out.Reason != InputReasonClearUnsafe || q.sim.text != draft+"abc" || q.gone {
				t.Errorf("cut at %d, draft %q: %+v, typed %q", cut, draft, out, q.f.input)
			}
		}
	}
	for cut := 2; cut < len(colour); cut++ {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		q.human("done\r")
		q.w.input("b1", []byte(colour[:cut]))
		q.w.input("b1", []byte(colour[cut:]))
		if out := q.ask(agentcontinuity.ActionNew, false); out.Result != InputSent || q.gone {
			t.Errorf("a colour cut at %d: %+v", cut, out)
		}
	}
	if isTerminalChatter([]byte(reply)) || isTerminalChatter([]byte("\x1b[<0;5;9M")) || !isTerminalChatter([]byte(colour)) {
		t.Error("a clipboard reply and a mouse report are a person's, a colour is the terminal's")
	}
}

// A paste may hold what looks like a string of the terminal's: it is text, and the prompt is not empty.
func TestAStringInsideAPasteIsText(t *testing.T) {
	for _, agent := range []string{molten.AgentIdClaude, molten.AgentIdCodex} {
		q := makeQuitTerm(t, agent)
		q.human("done\r")
		q.w.input("b1", []byte(pasteStart+"\x1b]0;title\x07"+pasteEnd))
		if s := q.w.state("b1"); !s.Draft || !s.Foreign {
			t.Errorf("%s: %+v", agent, s)
		}
	}
}

// Alt+] starts like a string of the terminal's, and Ctrl+G or Alt+\ ends one: the text typed between them is not counted, so
// Backspaces after it prove no empty prompt, and a hand-off never goes out with what is left of the person's text.
func TestTextTypedAfterAltBracketIsNeverCountedAway(t *testing.T) {
	for _, agent := range []string{molten.AgentIdClaude, molten.AgentIdCodex} {
		for _, end := range []string{"\x07", "\x1b\\"} {
			q := makeQuitTerm(t, agent)
			q.human("done\r")
			for _, key := range []string{"a", "b", "\x1b]", "c", "d", end, "\x7f", "\x7f"} {
				q.w.input("b1", []byte(key))
			}
			q.sim.text = "ab"
			if s := q.w.state("b1"); !s.Draft || !s.Foreign {
				t.Errorf("%s, %q: %+v", agent, end, s)
			}
			q.u.typeLine(context.Background(), "b1", "a hand-off", true)
			if len(q.sim.submitted) != 1 {
				t.Errorf("%s, %q: the text left went out with the hand-off: %+v", agent, end, q.sim.submitted)
			}
		}
	}
}

// Words typed after the command and before the process starts wait in its prompt: MoltenTerm's own message never goes out with
// them, as before #3102 took the prompt of a new process as empty. With nothing typed ahead, that rule still sends.
func TestTextTypedAheadOfAProcessIsNeverSentWithAMessage(t *testing.T) {
	for _, agent := range []string{molten.AgentIdClaude, molten.AgentIdKimi} {
		for ahead, reason := range map[string]string{"": "", "fix it": InputReasonUnknownPrompt} {
			q := makeQuitTerm(t, agent)
			now := int64(10_000)
			q.w.since = now
			q.w.now = func() time.Time { return time.UnixMilli(now) }
			q.run.Started, q.run.Pid, q.run.PidStartMs, q.run.Running = 0, 0, 0, false
			now += 10
			q.w.input("b1", []byte(agent+"\r"))
			if ahead != "" {
				q.w.input("b1", []byte(ahead))
			}
			q.sim.text = ahead
			q.run.Running, q.run.Started, q.run.Pid, q.run.PidStartMs = true, now+10, 200, now+20
			now += 500
			q.run.HookedAt = now
			out := q.u.typeOwnMessage(context.Background(), "b1", "hello", OwnPromptFacts{})
			if out.Reason != reason || (reason == "") != (len(q.sim.submitted) == 1) || (reason != "" && len(q.f.input) != 0) {
				t.Errorf("%s, %q typed ahead: %+v, typed %q", agent, ahead, out, q.f.input)
			}
		}
	}
}

// A click, then Backspaces, before a message of the Conversation view: the person's text is neither erased nor sent.
func TestTheConversationKeepsWhatAClickHides(t *testing.T) {
	for _, keys := range []string{strings.Repeat("\x7f", 30), "\x15", "x\x7f"} {
		for _, clear := range []bool{false, true} {
			q := makeQuitTerm(t, molten.AgentIdCodex).opened()
			q.human("done\r")
			q.human("abc")
			q.w.input("b1", []byte("\x1b[<0;5;9M\x1b[<0;5;9m"))
			q.w.input("b1", []byte(keys))
			out := q.converse("hello", clear)
			if out.Reason != InputReasonClearUnsafe || len(q.f.input) != 0 || q.sim.text != "abc" || len(q.sim.submitted) != 1 {
				t.Errorf("%q, clear %v: %+v, typed %q", keys, clear, out, q.f.input)
			}
		}
	}
}

// After a stop, nothing says that Codex's prompt is empty nor that it holds text, whatever #3088's queue counted.
func TestAStopWithAQueueLeavesNothingKnownOfACodexPrompt(t *testing.T) {
	for _, stop := range []string{"\x1b", "\x03"} {
		for _, draft := range []string{"", "half a line"} {
			q := makeQuitTerm(t, molten.AgentIdCodex)
			q.human("first\r")
			q.run.State = molten.AgentStateWorking
			q.human("second\r")
			q.human(draft)
			q.human(stop)
			q.run.State = molten.AgentStateIdle
			if s := q.w.state("b1"); s.Known || s.Holds || s.ShellKnown || s.Restored {
				t.Errorf("%q, draft %q: %+v", stop, draft, s)
			}
		}
	}
}

// A line recalled from the history and sent during the turn is one #3088's queue cannot count: the stop still leaves nothing
// known (stopsQueueLocked).
func TestAStopAfterARecalledLineLeavesNothingKnown(t *testing.T) {
	q := makeQuitTerm(t, molten.AgentIdCodex)
	q.human("first\r")
	q.run.State = molten.AgentStateWorking
	q.human("\x1b[A")
	q.human("\r")
	q.human("\x1b")
	q.run.State = molten.AgentStateIdle
	q.sim.text = "first"
	if out := q.ask(agentcontinuity.ActionNew, true); out.Reason != InputReasonClearUnsafe || q.sim.text != "first" {
		t.Fatalf("%+v, typed %q", out, q.f.input)
	}
	if got := q.stop(); got != StopHeld || q.sim.text != "first" {
		t.Fatalf("a restart: %q, typed %q", got, q.f.input)
	}
}

// The answers of a terminal that cannot touch the composer keep the proof of a draft, those only #3152 knows included.
func TestTheTerminalsStatusKeepsTheProofOfADraft(t *testing.T) {
	for _, answer := range []string{"\x1b[0n", "\x1b[?5;1R", "\x1b]11;rgb:1111/1111/1111\x07"} {
		q := makeQuitTerm(t, molten.AgentIdCodex)
		q.human("done\r")
		q.human("my note")
		q.w.input("b1", []byte(answer))
		if s := q.w.state("b1"); !s.Holds {
			t.Errorf("%q: %+v", answer, s)
		}
	}
}

// Codex's prompt is never taken as empty by the first message of a fresh run: only its own proof counts.
func TestACodexIsNeverAFreshRun(t *testing.T) {
	for agent, fresh := range map[string]bool{molten.AgentIdClaude: true, molten.AgentIdCodex: false} {
		q := makeQuitTerm(t, agent)
		q.w.since = q.run.Started - 1
		q.run.StartKnown = true
		if s := q.w.state("b1"); s.Fresh != fresh {
			t.Errorf("%s: %+v", agent, s)
		}
	}
}

// A restart of Claude Code with a message of several lines put back: the exit command goes alone, never after what is left.
func TestARestartClearsTheWholeMessagePutBack(t *testing.T) {
	q := makeQuitTerm(t, molten.AgentIdClaude)
	q.u.env.ConversationRest = restOf(companion.RestUnanswered)
	q.human("fix the title\r")
	q.run.State = molten.AgentStateWorking
	q.human("\x1b")
	q.run.State = molten.AgentStateIdle
	q.sim.text = "fix\nthe title"
	if got := q.stop(); got != StopExited || q.lastSubmitted(t) != (simLine{text: "/exit"}) {
		t.Fatalf("%q, typed %q, submitted %+v", got, q.f.input, q.sim.submitted)
	}
}

// A stopped Codex turn puts nothing back, so the Conversation view sends at once; Claude Code may, so the view asks, and a
// person's message is left alone.
func TestTheConversationAfterAStoppedTurn(t *testing.T) {
	for _, tc := range []struct {
		agent  string
		reason string
	}{{molten.AgentIdCodex, ""}, {molten.AgentIdClaude, InputReasonHumanDraft}} {
		q := makeQuitTerm(t, tc.agent).opened()
		q.u.env.ConversationRest = restOf(companion.RestUnanswered)
		q.run.StateByHook = true
		q.human("fix the title\r")
		q.run.State = molten.AgentStateWorking
		q.human("\x1b")
		q.run.State = molten.AgentStateIdle
		if tc.agent == molten.AgentIdClaude {
			q.sim.text = "fix the title"
		}
		out := q.converse("hello", true)
		if out.Reason != tc.reason || q.emptyCtrlC || (tc.reason != "" && (len(q.f.input) != 0 || q.sim.text != "fix the title")) {
			t.Errorf("%s: %+v, typed %q", tc.agent, out, q.f.input)
		}
	}
}

// The real states and the real watch (#3104): in a Codex just started, a sub-agent's reports prove nothing of the main session's
// composer; the main session's hook does, even while the sub-agent's dialog holds the pane's state.
func TestASubagentsDialogProvesNothingOfAStartingCodex(t *testing.T) {
	r := attention.MakeStatesReplay(time.UnixMilli(1_700_000_000_000))
	w := makeInputWatch(r.Run, r.Precise)
	w.now, w.since = r.Now, r.Now().UnixMilli()
	report := func(req molten.AgentStateRequest) {
		t.Helper()
		r.Advance(20 * time.Millisecond)
		req.BlockId, req.Agent = "b1", molten.AgentIdCodex
		if err := r.Report(req); err != nil {
			t.Fatal(err)
		}
	}
	r.Advance(20 * time.Millisecond)
	r.Input("b1", []byte("codex\r"))
	w.input("b1", []byte("codex\r"))
	r.Advance(20 * time.Millisecond)
	r.Process("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: joinedPid, StartMs: r.Now().UnixMilli()})
	report(molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-1"})
	report(molten.AgentStateRequest{State: molten.AgentStateWaiting, WaitFor: "sub-1", TurnId: "turn-1", Message: "Approve sub-1"})
	if s := w.state("b1"); s.Known || s.ShellKnown {
		t.Fatalf("only a sub-agent reported: %+v", s)
	}
	report(molten.AgentStateRequest{State: molten.AgentStateDone, TurnId: "turn-1"})
	if s := w.state("b1"); !s.Known || !s.ShellKnown {
		t.Fatalf("the main session's Stop reported: %+v", s)
	}
	if run, _ := r.Run("b1"); run.State != molten.AgentStateWaiting {
		t.Fatalf("the dialog is still open: %+v", run)
	}
}

// A new record of the same process, or its process found late, keeps what proves a draft and forgets nothing typed ahead.
func TestANewRecordKeepsTheProofOfACodexDraft(t *testing.T) {
	q := startedCodex(t, nil, nil)
	q.human("my note")
	q.run.Started += 1000
	if s := q.w.state("b1"); !s.Holds || !s.Foreign {
		t.Fatalf("%+v", s)
	}
	out := q.ask(agentcontinuity.ActionNew, true)
	if out.Result != InputSent || q.emptyCtrlC || q.lastSubmitted(t) != (simLine{text: "/new"}) {
		t.Fatalf("%+v, typed %q", out, q.f.input)
	}
	q = startedCodex(t, func(q *quitTerm) { q.w.input("b1", []byte("hi\r")) }, nil)
	q.u.typeLine(context.Background(), "b1", "a hand-off", true)
	if len(q.sim.submitted) != 0 {
		t.Fatalf("a hand-off after a line typed ahead was submitted: %+v", q.sim.submitted)
	}
}
