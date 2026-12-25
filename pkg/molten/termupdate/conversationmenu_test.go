// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// The review of #3088 (M2, S4, S5 and the first message of a fresh run): what the watch and the gate do with the agent's
// menus, with the messages it queues, and with a prompt nobody saw.

const (
	promptFooter = "? for shortcuts"
	menuFooter   = "Enter to select · Esc to cancel"
)

// menuTerm is the real watch on a fake terminal, whose run reports hooks (HookedAt) that a test moves forward.
func menuTerm(t *testing.T) (*inputTerm, *inputWatch, *Updater) {
	f, w, u, _ := watchedTerm(t)
	u.env.RequestInFlight = func(string) bool { return false }
	u.env.RequestsFollowed = func() bool { return true }
	u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	// Ctrl+C proves an unknown prompt empty; Ctrl+U does only once the watch knows it (#3094).
	w.input("b1", []byte("\x03"))
	return f, w, u
}

func hookReports(f *inputTerm) {
	f.setRun(func(run *molten.AgentRunInfo) { run.HookedAt++ })
}

func menuOf(w *inputWatch) bool { return w.state("b1").Menu }

// M2: Escape and Enter leave a picker of one level, but a menu with levels stays open after them: the prompt is back only
// when the agent drew its footer again or its own hook reported after the key.
func TestInputWatchKeepsAMenuWithLevelsOpenAfterItsKeys(t *testing.T) {
	for _, command := range []string{"/config", "/mcp", "/agents", "/hooks", "/plugin", "/permissions", "/status", "/memory"} {
		for _, key := range []string{"\x1b", "\r", "\x03"} {
			f, w, _ := menuTerm(t)
			w.input("b1", []byte(command+"\r"))
			if !menuOf(w) {
				t.Fatalf("%s: the watch did not see the menu open", command)
			}
			w.input("b1", []byte(key))
			if !menuOf(w) {
				t.Errorf("%s then %q: the menu was taken for closed with no sign of the prompt", command, key)
			}
			hookReports(f)
			if menuOf(w) {
				t.Errorf("%s then %q: the agent's hook reported and the menu is still open", command, key)
			}
		}
	}
}

// The agent drawing its prompt's footer again, after a key that closed the menu, is the other sign.
func TestInputWatchSeesThePromptBackByItsFooter(t *testing.T) {
	_, w, _ := menuTerm(t)
	w.input("b1", []byte("/config\r"))
	w.output("b1", []byte(promptFooter))
	if !menuOf(w) {
		t.Fatal("a footer drawn before any key closed the menu")
	}
	w.input("b1", []byte("\x1b"))
	if !menuOf(w) {
		t.Fatal("Escape alone closed a menu with levels")
	}
	w.output("b1", []byte(promptFooter))
	if menuOf(w) {
		t.Fatal("the footer was drawn after Escape and the menu is still open")
	}
}

// A menu inside a menu: the key that chooses an entry opens the next level, so a footer drawn between is the next menu's.
func TestInputWatchFollowsNestedMenus(t *testing.T) {
	_, w, _ := menuTerm(t)
	w.input("b1", []byte("/config\r"))
	w.input("b1", []byte("\r"))
	w.output("b1", []byte(menuFooter))
	if !menuOf(w) {
		t.Fatal("the second level is not seen")
	}
	w.input("b1", []byte("\x1b"))
	if !menuOf(w) {
		t.Fatal("Escape closed the second level only")
	}
	w.output("b1", []byte(menuFooter))
	w.input("b1", []byte("\x1b"))
	if !menuOf(w) {
		t.Fatal("two Escape keys and no sign of the prompt")
	}
	w.output("b1", []byte(promptFooter))
	if menuOf(w) {
		t.Fatal("the prompt is back and the menu is still open")
	}
}

// A command alone on a line that the view does not know may be a menu: it stays one until the agent's own hook reports after
// it, which a prompt of the developer's own does at once.
func TestInputWatchTakesAnUnknownCommandForAMenu(t *testing.T) {
	f, w, _ := menuTerm(t)
	w.input("b1", []byte("/somethingnew\r"))
	if !menuOf(w) {
		t.Fatal("an unknown command alone on its line is not followed")
	}
	hookReports(f)
	if menuOf(w) {
		t.Fatal("a prompt of the developer's own is answered by the agent's hook at once, and the menu is still open")
	}
	w.input("b1", []byte("/somethingnew\r"))
	w.input("b1", []byte("\x1b"))
	if !menuOf(w) {
		t.Fatal("Escape proves nothing of a command the view does not know")
	}
	hookReports(f)
	if menuOf(w) {
		t.Fatal("the agent's hook reported and the menu is still open")
	}
	w.input("b1", []byte("/somethingnew with arguments\r"))
	if menuOf(w) {
		t.Fatal("a command with arguments is not a menu")
	}
}

// S5: the commands the view did not know, and the double Escape.
func TestInputWatchFollowsTheCommandsThatOpenMoreMenus(t *testing.T) {
	for _, command := range []string{"/export", "/tasks", "/sandbox", "/privacy-settings", "/feedback", "/add-dir", "/ide", "/statusline", "/usage"} {
		_, w, _ := menuTerm(t)
		w.input("b1", []byte(command+"\r"))
		if !menuOf(w) {
			t.Errorf("%s: the watch did not see a menu open", command)
		}
	}
	for _, command := range []string{"/clear", "/compact", "/cost", "/init", "/context", "/review", "/vim"} {
		_, w, _ := menuTerm(t)
		w.input("b1", []byte(command+"\r"))
		if menuOf(w) {
			t.Errorf("%s: a command that returns straight to the prompt is taken for a menu", command)
		}
	}
}

func TestInputWatchFollowsTheDoubleEscape(t *testing.T) {
	f, w, _ := menuTerm(t)
	clock := time.Unix(1_800_000_000, 0)
	w.now = func() time.Time { return clock }
	w.input("b1", []byte("\x1b"))
	if menuOf(w) {
		t.Fatal("one Escape opened a menu")
	}
	clock = clock.Add(doubleEscWindow / 2)
	w.input("b1", []byte("\x1b"))
	if !menuOf(w) {
		t.Fatal("two Escape keys close together are the list of earlier messages")
	}
	hookReports(f)
	w.input("b1", []byte("\x1b"))
	if !menuOf(w) {
		// The third Escape is a new first one: it closes nothing and opens nothing; the hook has not reported since it.
		t.Fatal("the list was left by a hook before the key that closes it")
	}
	hookReports(f)
	if menuOf(w) {
		t.Fatal("the list stays open after its key and a hook")
	}
	w.input("b1", []byte("hello"))
	w.input("b1", []byte("\x1b"))
	clock = clock.Add(10 * doubleEscWindow)
	w.input("b1", []byte("\x1b"))
	if menuOf(w) {
		t.Fatal("two Escape keys far apart opened a menu")
	}
}

// Screen text may only ever make the view refuse: a menu footer on the screen is a menu, and no text on it ever lets a
// message through.
func TestInputWatchRefusesWhileTheScreenShowsAMenuFooter(t *testing.T) {
	_, w, _ := menuTerm(t)
	w.output("b1", []byte("\x1b[1mEnter to select\x1b[0m · Esc to cancel"))
	if !menuOf(w) {
		t.Fatal("a menu footer on the screen did not make the watch refuse")
	}
	w.output("b1", []byte("some output "+menuFooter+" and then "+promptFooter))
	if menuOf(w) {
		t.Fatal("the prompt's footer, drawn last, did not end it")
	}
	w.output("b1", []byte(promptFooter+" then "+menuFooter))
	if !menuOf(w) {
		t.Fatal("a menu footer drawn after the prompt's did not make the watch refuse")
	}
}

func TestConversationRefusesWhileAMenuWithLevelsIsOpen(t *testing.T) {
	f, w, u := menuTerm(t)
	if out := convSend(u, "/config"); out.Result != InputSent || out.Kind != KindMenu {
		t.Fatalf("the menu command: %+v", out)
	}
	f.input = nil
	w.input("b1", []byte("\x1b"))
	if out := convSend(u, "hello"); out.Result != InputRefused || out.Reason != InputReasonMenuOpen || typedKeys(f) != "" {
		t.Fatalf("after Escape: %+v, typed %q", out, typedKeys(f))
	}
	hookReports(f)
	if out := convSend(u, "hello"); out.Result != InputSent {
		t.Fatalf("after the agent's hook: %+v", out)
	}
}

func TestConversationRefusesAMenuFooterOnTheScreen(t *testing.T) {
	f, w, u := menuTerm(t)
	w.output("b1", []byte(menuFooter))
	if out := convSend(u, "hello"); out.Result != InputRefused || out.Reason != InputReasonMenuOpen || typedKeys(f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// S4: a message sent while the agent works is queued by it, and stopping the agent may put the queue back in its prompt: what
// the watch followed of the prompt holds no more.
func TestConversationStopWithQueuedMessagesMakesThePromptUnknown(t *testing.T) {
	f, w, u := menuTerm(t)
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
	if out := convSend(u, "also add a test"); out.Result != InputSent {
		t.Fatalf("the queued message: %+v", out)
	}
	if st := w.state("b1"); !st.Known || st.Draft {
		t.Fatalf("a queued message left the prompt as it was: %+v", st)
	}
	w.input("b1", []byte("\x1b"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateIdle })
	st := w.state("b1")
	if st.Known || !st.Draft || st.Foreign {
		t.Fatalf("after the stop: %+v", st)
	}
	f.input = nil
	out := convSend(u, "hello")
	if out.Result != InputRefused || out.Reason != InputReasonUnknownPrompt || out.Offer != OfferClear || typedKeys(f) != "" {
		t.Fatalf("after the stop: %+v, typed %q", out, typedKeys(f))
	}
}

// Without anything queued, stopping changes nothing about the prompt; a queued line a human typed makes the text there theirs.
func TestWatchStopWithoutQueuedMessagesKeepsThePrompt(t *testing.T) {
	f, w, _ := menuTerm(t)
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
	w.input("b1", []byte("\x1b"))
	if st := w.state("b1"); !st.Known || st.Draft {
		t.Fatalf("a stop with nothing queued: %+v", st)
	}
	w.input("b1", []byte("a human's line\r"))
	w.input("b1", []byte("\x03"))
	if st := w.state("b1"); st.Known || !st.Foreign {
		t.Fatalf("a stop after a human's queued line: %+v", st)
	}
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateIdle })
	// The queue put back may hold several lines, which Ctrl+U does not empty (#3094): Ctrl+C does.
	w.input("b1", []byte("\x15"))
	if st := w.state("b1"); st.Known {
		t.Fatalf("Ctrl+U emptied a prompt the watch did not follow: %+v", st)
	}
	w.input("b1", []byte("\x03"))
	if st := w.state("b1"); !st.Known || st.Draft {
		t.Fatalf("the human emptied the prompt: %+v", st)
	}
}

// The first message of a fresh run needs "Clear the terminal's prompt and send" unless all five conditions hold. Each test
// below breaks one.
func freshTerm(t *testing.T) (*inputTerm, *inputWatch, *Updater) {
	f, w, u := menuTerm(t)
	// Nothing was typed in this terminal since the watch listened: menuTerm's own Ctrl+U is the only key it saw.
	w.heard = map[string]int64{}
	w.panes = map[string]*paneInput{}
	f.setRun(func(run *molten.AgentRunInfo) {
		run.StartKnown = true
		run.SessionStartAt = run.Started + 1000
	})
	w.since = f.run.Started - 10
	// Its process is older than the watch (a new session in it): one the watch saw start has its prompt known empty without
	// this rule (#3102), and the mode of this one is not known, so Backspace leaves it before the first message (#3094).
	f.setRun(func(run *molten.AgentRunInfo) { run.PidStartMs = w.since - 1 })
	u.env.ConversationRest = restOf(companion.RestAtRest)
	return f, w, u
}

func TestConversationFirstMessageOfAFreshRunNeedsNoClear(t *testing.T) {
	for _, rest := range []string{companion.RestAtRest, companion.RestNone} {
		f, _, u := freshTerm(t)
		u.env.ConversationRest = restOf(rest)
		out := convSend(u, "hello")
		if out.Result != InputSent || typedKeys(f) != keyBackspace+"|"+pasteStart+"hello"+pasteEnd+"|\r" {
			t.Fatalf("transcript %q: got %+v, typed %q", rest, out, typedKeys(f))
		}
	}
}

func TestConversationFirstMessageOfAFreshRunWithOneConditionMissing(t *testing.T) {
	for _, tc := range []struct {
		name   string
		break_ func(f *inputTerm, w *inputWatch, u *Updater)
		reason string
		offer  string
	}{
		{"the run began before this wavesrv listened", func(f *inputTerm, w *inputWatch, u *Updater) { w.since = f.run.Started + 1 },
			InputReasonUnknownPrompt, OfferClear},
		{"its start is not its own (a hook made the record)", func(f *inputTerm, w *inputWatch, u *Updater) {
			f.setRun(func(run *molten.AgentRunInfo) { run.StartKnown = false })
		}, InputReasonUnknownPrompt, OfferClear},
		{"its session start was never reported", func(f *inputTerm, w *inputWatch, u *Updater) {
			f.setRun(func(run *molten.AgentRunInfo) { run.SessionStartAt = 0 })
		}, InputReasonUnknownPrompt, OfferClear},
		{"the session start is an earlier run's", func(f *inputTerm, w *inputWatch, u *Updater) {
			f.setRun(func(run *molten.AgentRunInfo) { run.SessionStartAt = run.Started - 1 })
		}, InputReasonUnknownPrompt, OfferClear},
		// A key that writes nothing in the line (Ctrl+L redraws): an arrow is a recalled line of the history since #3094, which
		// is refused as a person's text before this rule is read.
		{"a key was typed in the terminal since", func(f *inputTerm, w *inputWatch, u *Updater) {
			w.input("b1", []byte("\x0c"))
		}, InputReasonUnknownPrompt, OfferClear},
		{"an arrow key was typed in the terminal since", func(f *inputTerm, w *inputWatch, u *Updater) {
			w.input("b1", []byte("\x1b[A"))
		}, InputReasonHumanDraft, OfferGoto},
		{"no hook of this run reported", func(f *inputTerm, w *inputWatch, u *Updater) {
			f.setRun(func(run *molten.AgentRunInfo) { run.HookedAt = 0 })
		}, InputReasonUnknownPrompt, OfferClear},
		{"its state is not one a hook of this run reported", func(f *inputTerm, w *inputWatch, u *Updater) {
			f.setRun(func(run *molten.AgentRunInfo) { run.StateByHook = false })
		}, InputReasonUnknownPrompt, OfferClear},
		{"its idle was made by a key", func(f *inputTerm, w *inputWatch, u *Updater) {
			f.setRun(func(run *molten.AgentRunInfo) { run.StateAnswered, run.StateByHook = true, false })
		}, InputReasonUnknownPrompt, OfferClear},
		{"the agent works", func(f *inputTerm, w *inputWatch, u *Updater) {
			f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
		}, InputReasonUnknownPrompt, ""},
		{"the transcript shows a call waiting", func(f *inputTerm, w *inputWatch, u *Updater) {
			u.env.ConversationRest = restOf(companion.RestPending)
		}, InputReasonUnsettled, ""},
		{"the transcript shows a turn that did not end", func(f *inputTerm, w *inputWatch, u *Updater) {
			u.env.ConversationRest = restOf(companion.RestTurn)
		}, InputReasonUnknownPrompt, OfferClear},
		{"the transcript cannot be read", func(f *inputTerm, w *inputWatch, u *Updater) {
			u.env.ConversationRest = restOf(companion.RestUnknown)
		}, InputReasonUnknownPrompt, OfferClear},
	} {
		f, w, u := freshTerm(t)
		tc.break_(f, w, u)
		f.input = nil
		out := convSend(u, "hello")
		if out.Result != InputRefused || out.Reason != tc.reason || out.Offer != tc.offer || typedKeys(f) != "" {
			t.Errorf("%s: got %+v, typed %q", tc.name, out, typedKeys(f))
		}
	}
}

// The writer who chose "clear and send" on a fresh run still gets the clear key where the rule does not hold.
func TestConversationTheGestureStillClearsWhereTheFreshRuleDoesNotHold(t *testing.T) {
	f, w, u := freshTerm(t)
	w.since = f.run.Started + 1
	out := u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Text: "hello", ClearConfirmed: true})
	// Its process ran before the watch too, so its shell mode is not known: Backspace follows the clear (#3094).
	if out.Result != InputSent || typedKeys(f) != keyClearInput+"|"+keyBackspace+"|"+pasteStart+"hello"+pasteEnd+"|\r" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

func TestInputWatchFreshRunIsTheRunsOwn(t *testing.T) {
	f, w, _ := freshTerm(t)
	w.now = func() time.Time { return time.UnixMilli(f.run.Started + 500) }
	if !w.state("b1").Fresh {
		t.Fatal("a run that began while the watch listened, with nothing typed since, is not fresh")
	}
	w.input("b1", []byte("\x1b[I"))
	if !w.state("b1").Fresh {
		t.Fatal("the terminal's own focus report counts as a key typed")
	}
	w.input("b1", []byte("x"))
	if w.state("b1").Fresh {
		t.Fatal("a key typed since the run began left it fresh")
	}
	f.setRun(func(run *molten.AgentRunInfo) { run.Started += 100000 })
	if !w.state("b1").Fresh {
		t.Fatal("a run that began after the last key is fresh")
	}
}

// A context that ended stops the keys between two of them: the message may wait in the prompt, but no Enter is pressed.
func TestConversationStopsBetweenKeysWhenTheContextEnded(t *testing.T) {
	f := convTerm()
	ctx, cancel := context.WithCancel(context.Background())
	u := convUpdater(f, afterKey(pasteStart, cancel))
	out := u.typeConversation(ctx, ConversationRequest{BlockId: "b1", Agent: "claude", Text: "hello"})
	if out.Result != InputRefused || !out.Typed || out.Submitted || typedKeys(f) != pasteStart+"hello"+pasteEnd {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// With the permission requests unfollowed (the gate never started), no request is seen: nothing is queued, and the gate's
// absence is not taken for "no request in flight".
func TestConversationDoesNotQueueWhenNoGateIsFollowing(t *testing.T) {
	f := convTerm()
	f.run.State = molten.AgentStateWorking
	u := convUpdater(f, func(env *Env) { env.RequestsFollowed = func() bool { return false } })
	if out := convSend(u, "hello"); out.Result != InputRefused || out.Reason != InputReasonWorking || typedKeys(f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}
