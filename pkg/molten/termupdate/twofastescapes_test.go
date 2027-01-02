// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/keepawake"
)

// Two fast Escapes (#3253): on a request, the first one answers it and the second opens nothing; at the prompt, they open Claude
// Code's list of earlier messages, or nothing. Neither the keys nor the requests in flight tell which: the screen does.

const fastEscape = 130 * time.Millisecond

// escapes types n lone Escapes, each fastEscape and a tick after the one before.
func (j *joined) escapes(n int) {
	for i := range n {
		if i > 0 {
			j.r.Advance(fastEscape)
		}
		j.key("\x1b")
	}
}

// A card of MoltenTerm holds the request, so the agent's state says that it works, and both Escapes are counted. The window's word
// alone lets the message go.
func TestJoinedTwoFastEscapesOnARequest(t *testing.T) {
	t.Parallel()
	for what, footer := range map[string]string{"a permission": jPermWhole, "a question": jDialogWhole} {
		t.Run(what, func(t *testing.T) {
			t.Parallel()
			forBothRedraws(t, func(t *testing.T, cut bool) {
				j := joinedTerm(t)
				j.started(false)
				j.asks(footer)
				if run := j.run(); run.State != molten.AgentStateWorking {
					t.Fatalf("the run: %+v", run)
				}
				j.escapes(2)
				j.request(false)
				j.stops(cut)
				j.refuses("before the window's word", "Now the receipts", InputReasonMenuOpen)
				if answer := seenAs(j.w, true); answer.Open {
					t.Fatalf("the prompt stands: %+v", answer)
				}
				j.sendsAfterAStop("after two fast Escapes on "+what, "Now the receipts")
			})
		})
	}
}

// The agent rests, and a request of its background sub-agent was answered: it stays in flight until its tool ends, or for a
// while after a card's answer. Two Escapes at the prompt then open the real list, which no message may go in, whatever ends next.
func TestChainedTheListOpenedWhileARequestIsInFlight(t *testing.T) {
	t.Parallel()
	const rows = "\x1b[20;1H\x1b[2KRewind\r\n\r\n  Is the total right?\r\n❯ (current)\r\n\r\n"
	for footer, list := range map[string]string{
		"read":     rows + "\x1b[2mEnter to continue · Esc to exit\x1b[0m",
		"not read": rows + "\x1b[2mEnter to con\x1b[3Cue · Esc to ex\x1b[1Ct\x1b[0m",
	} {
		for _, how := range []string{"a card", "Enter", "Enter, its wait reported"} {
			t.Run("footer "+footer+", answered by "+how, func(t *testing.T) {
				t.Parallel()
				c := chainedTerm(t)
				c.started()
				c.write(`"type":"assistant","uuid":"a-1","message":{"id":"m-1","role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"The agents are at work."}]}`,
					`"type":"system","subtype":"turn_duration","durationMs":1000,"uuid":"td-1"`)
				c.out(jPromptWhole)
				c.hook(molten.AgentStateDone)
				c.r.Advance(5 * time.Second)
				seq := c.g.BeginRequest(keepawake.PermissionRequest{BlockId: "b1", Agent: "claude", AgentId: "s1", ToolCall: "call-s"})
				if how == "Enter, its wait reported" {
					c.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, Opened: true, WaitFor: "s1"})
				}
				c.out(jPermWhole)
				c.r.Advance(2 * time.Second)
				if how == "a card" {
					c.g.DecideRequest("b1", seq, keepawake.PermissionAllow)
					// The gate counts a request that a card answered beside its dialog for 3 s more (flight.closingUntil).
					until := c.r.Now().Add(3 * time.Second)
					c.u.env.RequestInFlight = func(blockId string) bool {
						return c.g.RequestInFlight(blockId) || c.r.Now().Before(until)
					}
				} else {
					c.key("\r")
				}
				c.out(jPromptWhole)
				c.r.Advance(time.Second)
				if !c.u.env.RequestInFlight("b1") {
					t.Fatal("no request is in flight, and this test proves nothing")
				}
				c.escapes(2)
				c.out(list)
				c.refuses("the list is open", "Now the receipts", InputReasonRequestPending)
				c.r.Advance(20 * time.Second)
				c.report(molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "s1", ToolCall: "call-s"})
				c.r.Advance(5 * time.Second)
				c.refuses("the sub-agent's tool ended", "Now the receipts", InputReasonMenuOpen)
				c.report(molten.AgentStateRequest{State: molten.AgentStateDone, Subagent: "s1"})
				c.r.Advance(5 * time.Second)
				c.refuses("the sub-agent stopped", "Now the receipts", InputReasonMenuOpen)
			})
		}
	}
}

// One more Escape changes nothing to the time the list has to be drawn.
func TestAKeyAfterTwoEscapesDoesNotEndTheListAtOnce(t *testing.T) {
	_, w, _, at := supposedList(t)
	w.input("b1", []byte("\x1b"))
	*at = at.Add(echoWaitMs*time.Millisecond - time.Millisecond)
	if answer := seenAs(w, false); !answer.Open || !menuOf(w) {
		t.Fatalf("believed while the list may still be drawn: %+v", answer)
	}
	*at = at.Add(time.Millisecond)
	if answer := seenAs(w, false); answer.Open {
		t.Fatalf("the prompt stands: %+v", answer)
	}
}

// supposedList: two fast Escapes at the empty prompt of an agent at rest, on the test's own clock.
func supposedList(t *testing.T) (*inputTerm, *inputWatch, *Updater, *time.Time) {
	f, w, u := menuTerm(t)
	at := time.Unix(1_800_000_000, 0)
	w.now = func() time.Time { return at }
	w.input("b1", []byte("\x1b"))
	at = at.Add(fastEscape)
	w.input("b1", []byte("\x1b"))
	f.input = nil
	if out := convSend(u, "hello"); out.Reason != InputReasonMenuOpen || typedKeys(f) != "" {
		t.Fatalf("right after the two Escapes: %+v, typed %q", out, typedKeys(f))
	}
	return f, w, u, &at
}

// seenAs is seenPrompt for a prompt that reads as empty or not (a text of the developer's, or one that the agent suggests).
func seenAs(w *inputWatch, empty bool) PromptSeenAnswer {
	mark := w.promptSeen(PromptSeen{BlockId: "b1"}).Mark
	return w.promptSeen(PromptSeen{BlockId: "b1", Mark: mark, Empty: empty})
}

// The list never came: the message waits for as long as it may still be drawn, then goes with no key.
func TestASupposedListEndsOnceThePromptStands(t *testing.T) {
	for _, empty := range []bool{true, false} {
		f, w, u, at := supposedList(t)
		*at = at.Add(echoWaitMs*time.Millisecond - time.Millisecond)
		if answer := seenAs(w, empty); !answer.Open || answer.Mark == "" || !menuOf(w) {
			t.Fatalf("empty %v: believed while the list may still be drawn: %+v", empty, answer)
		}
		*at = at.Add(time.Millisecond)
		if answer := seenAs(w, empty); answer.Open || menuOf(w) {
			t.Fatalf("empty %v: the prompt stands and the list is still supposed open: %+v", empty, answer)
		}
		if out := convSend(u, "hello"); out.Result != InputSent {
			t.Fatalf("empty %v: the message: %s/%s", empty, out.Result, out.Reason)
		}
		f.input = nil
	}
}

// MoltenTerm presses Escape too, to stop a turn: its own two Escapes are followed by no key of a person's either.
func TestASupposedListOfMoltenTermsOwnEscapesEnds(t *testing.T) {
	_, w, u := menuTerm(t)
	at := time.Unix(1_800_000_000, 0)
	w.now = func() time.Time { return at }
	for range 2 {
		w.expectOwn("b1", []byte("\x1b"))
		w.input("b1", []byte("\x1b"))
	}
	if !menuOf(w) {
		t.Fatal("no list is supposed open, and this test proves nothing")
	}
	at = at.Add(echoWaitMs * time.Millisecond)
	if answer := seenAs(w, true); answer.Open {
		t.Fatalf("the prompt stands: %+v", answer)
	}
	if out := convSend(u, "hello"); out.Result != InputSent {
		t.Fatalf("the message: %s/%s", out.Result, out.Reason)
	}
}

// Whatever a window says, and however long passes, nothing but a key ends a list that was drawn. Nor does the word end one while
// the agent does not rest, or prints while the screen is read.
func TestASupposedListStaysWhileInDoubt(t *testing.T) {
	for name, tc := range map[string]struct {
		before, between func(f *inputTerm, w *inputWatch)
	}{
		"the list was drawn": {before: func(f *inputTerm, w *inputWatch) { w.output("b1", []byte(menuFooter)) }},
		"the list was drawn, and something after it": {before: func(f *inputTerm, w *inputWatch) {
			w.output("b1", []byte(menuFooter))
			w.output("b1", []byte(cutFooters["default"]))
		}},
		"the list is drawn while the screen is read": {between: func(f *inputTerm, w *inputWatch) { w.output("b1", []byte("Rewind")) }},
		"the agent works": {before: func(f *inputTerm, w *inputWatch) {
			f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
		}},
		"the agent waits": {before: func(f *inputTerm, w *inputWatch) {
			f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWaiting })
		}},
	} {
		f, w, u, at := supposedList(t)
		*at = at.Add(time.Minute)
		if tc.before != nil {
			tc.before(f, w)
		}
		*at = at.Add(time.Minute)
		for _, empty := range []bool{true, false} {
			mark := w.promptSeen(PromptSeen{BlockId: "b1"}).Mark
			if tc.between != nil {
				tc.between(f, w)
			}
			if answer := w.promptSeen(PromptSeen{BlockId: "b1", Mark: mark, Empty: empty}); !answer.Open || !menuOf(w) {
				t.Errorf("%s: the list was ended (%+v)", name, answer)
			}
		}
		if out := convSend(u, "hello"); out.Result == InputSent || typedKeys(f) != "" {
			t.Errorf("%s: the message went: typed %q", name, typedKeys(f))
		}
	}
}

// The list really opened: the message waits, then goes once the developer closed it.
func TestAMessageWaitsForTheListToClose(t *testing.T) {
	f, w, u, at := supposedList(t)
	w.output("b1", []byte(menuFooter))
	*at = at.Add(time.Minute)
	if answer := seenAs(w, true); !answer.Open {
		t.Fatalf("the list is open: %+v", answer)
	}
	w.input("b1", []byte("\x1b"))
	w.output("b1", []byte(cutFooters["default"]))
	if out := convSend(u, "hello"); out.Reason != InputReasonMenuOpen || typedKeys(f) != "" {
		t.Fatalf("before the prompt was seen: %+v, typed %q", out, typedKeys(f))
	}
	*at = at.Add(echoWaitMs * time.Millisecond)
	if answer := seenAs(w, true); answer.Open {
		t.Fatalf("the list is closed: %+v", answer)
	}
	if out := convSend(u, "hello"); out.Result != InputSent {
		t.Fatalf("the message: %s/%s", out.Result, out.Reason)
	}
}

// A person's text stands in the prompt: the list ends, and the text is never sent with the message.
func TestTheEndOfASupposedListKeepsAText(t *testing.T) {
	f, w, u := menuTerm(t)
	at := time.Unix(1_800_000_000, 0)
	w.now = func() time.Time { return at }
	for _, key := range []string{"half a line", "\x1b", "\x1b"} {
		w.input("b1", []byte(key))
	}
	at = at.Add(echoWaitMs * time.Millisecond)
	if answer := seenAs(w, false); answer.Open {
		t.Fatalf("the prompt stands: %+v", answer)
	}
	f.input = nil
	if out := convSend(u, "hello"); out.Reason != InputReasonHumanDraft || typedKeys(f) != "" {
		t.Fatalf("the message over a person's text: %+v, typed %q", out, typedKeys(f))
	}
}
