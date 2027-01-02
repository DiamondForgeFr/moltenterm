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
// Code's list of earlier messages, or nothing, and the keys alone do not tell which.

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

// A card of MoltenTerm holds the request, so the agent's state says that it works. No window says a word of the prompt here.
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
				j.sendsAfterAStop("after two fast Escapes on "+what, "Now the receipts")
			})
		})
	}
}

// Each request has its own Escape: the next one's is not taken for the first of a double Escape either.
func TestJoinedTwoFastEscapesOnEveryRequest(t *testing.T) {
	t.Parallel()
	j := joinedTerm(t)
	j.started(false)
	for range 3 {
		j.asks(jPermWhole)
		j.escapes(2)
		j.request(false)
		j.stops(true)
		j.sendsAfterAStop("after two fast Escapes", "Now the receipts")
		j.hook(molten.AgentStateWorking)
	}
}

// With the real gate, which still has the request in flight once the key was told to it: one Escape answers it, and the two after
// it are a double Escape at the prompt, whose list a message must not go in.
func TestChainedOneEscapeAnswersARequest(t *testing.T) {
	t.Parallel()
	for escapes, menu := range map[int]bool{2: false, 3: true} {
		c := chainedTerm(t)
		c.started()
		c.g.BeginRequest(keepawake.PermissionRequest{BlockId: "b1", Agent: "claude", ToolCall: "call-1"})
		c.out(jPermWhole)
		c.r.Advance(time.Second)
		c.escapes(escapes)
		c.out(jPromptWhole)
		if menuOf(c.w) != menu {
			t.Errorf("%d Escapes: the list is open: %v", escapes, !menu)
		}
	}
}

func TestTheServiceTellsTheWatchOfRequests(t *testing.T) {
	if makeService().inputs.requestOpen == nil {
		t.Fatal("the watch knows no request")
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
