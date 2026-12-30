// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// FR-CONV-003 (#3070): the message written in the conversation view types into a real agent's terminal. Every refusal types
// nothing, or types nothing that cannot be undone, and the checks are read again right before each key.

func holdingReport() molten.AgentIntegrationReport {
	return molten.AgentIntegrationReport{
		BlockId: "b1", Agent: molten.AgentIdClaude, HoldsApprovals: true,
		Added: []molten.IntegrationItem{{Kind: molten.IntegrationCoffeeApproval}},
	}
}

// convTerm is a Claude Code terminal whose hooks report its states (this run's own, a moment after it started) and whose
// prompt the watch saw emptied, in the normal mode (#3094: no shell mode).
func convTerm() *inputTerm {
	f := claudeInputTerm()
	f.now = time.Unix(1_800_000_000, 0)
	f.state = AgentInputState{Known: true, Precise: true, ShellKnown: true}
	f.run.Started = 1_700_000_000_000
	f.run.HookedAt = f.run.Started + 5000
	f.run.StateByHook = true
	return f
}

func convUpdater(f *inputTerm, tweak ...func(env *Env)) *Updater {
	env := f.env()
	env.RequestInFlight = func(string) bool { return false }
	env.RequestsFollowed = func() bool { return true }
	env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	env.Repository = func(string) string { return "/work" }
	for _, fn := range tweak {
		fn(&env)
	}
	return MakeUpdater(env)
}

func convSend(u *Updater, text string) ConversationResult {
	return u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "claude", Text: text})
}

// restOf is a transcript that shows the given look (companion.Rest*).
func restOf(rest string) func(string) string {
	return func(string) string { return rest }
}

func typedKeys(f *inputTerm) string {
	f.lock.Lock()
	defer f.lock.Unlock()
	return strings.Join(f.input, "|")
}

func (f *inputTerm) setRun(fn func(run *molten.AgentRunInfo)) {
	f.lock.Lock()
	defer f.lock.Unlock()
	fn(&f.run)
}

// afterKey runs fn once a key that starts with prefix was sent, for what changes in the agent's life between two keys.
func afterKey(prefix string, fn func()) func(env *Env) {
	return func(env *Env) {
		send := env.SendInput
		env.SendInput = func(blockId string, data []byte) error {
			if err := send(blockId, data); err != nil {
				return err
			}
			if strings.HasPrefix(string(data), prefix) {
				fn()
			}
			return nil
		}
	}
}

func TestConversationMessageIsSubmitted(t *testing.T) {
	f := convTerm()
	out := convSend(convUpdater(f), "Fix the cart total")
	if out.Result != InputSent || !out.Submitted || out.Kind != KindMessage || out.Typed {
		t.Fatalf("got %+v", out)
	}
	if got := typedKeys(f); got != pasteStart+"Fix the cart total"+pasteEnd+"|\r" {
		t.Fatalf("typed %q", got)
	}
	if out.SentAt == 0 || out.SentAt >= f.now.UnixMilli() {
		t.Fatalf("SentAt %d is not the moment of the key (now %d)", out.SentAt, f.now.UnixMilli())
	}
}

// Several lines are one paste: the line feeds are text, the only Enter is the last key.
func TestConversationMessageKeepsItsLines(t *testing.T) {
	f := convTerm()
	out := convSend(convUpdater(f), "first line\r\nsecond line\n\nthird")
	if out.Result != InputSent || typedKeys(f) != pasteStart+"first line\nsecond line\n\nthird"+pasteEnd+"|\r" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
	g := convTerm()
	out = convSend(convUpdater(g), "no \x1b[201~ end \x03 to the paste")
	if strings.Contains(typedKeys(g), pasteEnd+" ") || strings.ContainsAny(typedKeys(g), "\x03") || out.Result != InputSent {
		t.Fatalf("a control character got into the paste: %q", typedKeys(g))
	}
}

// A single line that starts with a command's name is typed as a command, unbracketed so that the agent completes it.
func TestConversationSlashCommandIsTypedAsACommand(t *testing.T) {
	for _, tc := range []struct {
		text string
		kind string
	}{
		{"/compact", KindSlash},
		{"/clear", KindSlash},
		{"/model opus", KindSlash},
		{"/mcp reconnect molten-browser", KindSlash},
		{"/model", KindMenu},
		{"/RESUME", KindMenu},
		{"/permissions", KindMenu},
		{"/export", KindMenu},
		{"/tasks", KindMenu},
		{"/sandbox", KindMenu},
		{"/privacy-settings", KindMenu},
		{"/feedback", KindMenu},
		{"/add-dir", KindMenu},
		{"/ide", KindMenu},
		{"/statusline", KindMenu},
		{"/usage", KindMenu},
		{"/context", KindSlash},
		{"/vim", KindSlash},
	} {
		f := convTerm()
		out := convSend(convUpdater(f), tc.text)
		if out.Result != InputSent || out.Kind != tc.kind || typedKeys(f) != tc.text+"|\r" {
			t.Errorf("%q: got %+v, typed %q", tc.text, out, typedKeys(f))
		}
	}
}

// A message that starts with a slash but is not one of the agent's commands alone on a line would be read as one, or Enter
// would complete a prefix of one instead of submitting it (S3 of the review of #3088): nothing is typed.
func TestConversationRefusesATextThatStartsWithASlash(t *testing.T) {
	for _, text := range []string{
		"/Users/me/app/main.go is broken", "/model\nand then rewrite it", "/ alone", "//comment", "/9lives",
		"/mod", "/compactx now", "/project:review the diff", "/sf-workflow status",
	} {
		f := convTerm()
		out := convSend(convUpdater(f), text)
		if out.Result != InputRefused || out.Reason != InputReasonSlashStart || typedKeys(f) != "" {
			t.Errorf("%q: got %+v, typed %q", text, out, typedKeys(f))
		}
	}
}

// S3 of the review of #3088: Enter after a backslash adds a line instead of submitting, so a message that ends with one gets a
// space after it. A mention in the middle of a message is no hindrance, and a character that only starts a word is none.
func TestConversationSubmitsTextThatEnterWouldNotSubmit(t *testing.T) {
	for _, tc := range []struct{ text, typed string }{
		{`copy it to C:\`, `copy it to C:\ `},
		{"first line \\\n", "first line \\ "},
		{"look at @src/app.ts please", "look at @src/app.ts please"},
		{"mail me at a@b.c", "mail me at a@b.c"},
		{"what is #123 about", "what is #123 about"},
		{"is 5 > 3 && 2 < 4", "is 5 > 3 && 2 < 4"},
	} {
		f := convTerm()
		out := convSend(convUpdater(f), tc.text)
		if out.Result != InputSent || typedKeys(f) != pasteStart+tc.typed+pasteEnd+"|\r" {
			t.Errorf("%q: got %+v, typed %q", tc.text, out, typedKeys(f))
		}
	}
}

// #842: a message may end with an agent of MoltenTerm the writer chose, which the window closes with a space. The space is
// typed, so that Enter submits instead of choosing in the agent's list of files; a mention nobody closed is refused as before.
func TestConversationTypesTheSpaceThatClosesAMention(t *testing.T) {
	for _, tc := range []struct{ text, typed string }{
		{"ask @Zoé ", "ask @Zoé "},
		{"@Zoé ", "@Zoé "},
		{"ask @Zoé. ", "ask @Zoé. "},
		{"ask Zoé ", "ask Zoé"},
		{"ask @Zoé about it ", "ask @Zoé about it"},
	} {
		f := convTerm()
		out := convSend(convUpdater(f), tc.text)
		if out.Result != InputSent || typedKeys(f) != pasteStart+tc.typed+pasteEnd+"|\r" {
			t.Errorf("%q: got %+v, typed %q", tc.text, out, typedKeys(f))
		}
	}
	for _, text := range []string{"ask @Zoé", "ask @Zoé\n", "ask @Zoé\t"} {
		f := convTerm()
		out := convSend(convUpdater(f), text)
		if out.Result != InputRefused || out.Reason != InputReasonMentionEnd || typedKeys(f) != "" {
			t.Errorf("%q: got %+v, typed %q", text, out, typedKeys(f))
		}
	}
}

// A slash command is never typed while the agent works: it would run at once, or be taken for a message.
func TestConversationSlashCommandWaitsForTheAgent(t *testing.T) {
	f := convTerm()
	f.run.State = molten.AgentStateWorking
	out := convSend(convUpdater(f), "/compact")
	if out.Result != InputRefused || out.Reason != InputReasonWorking || out.Offer != OfferInterrupt || typedKeys(f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

func TestConversationRefusals(t *testing.T) {
	for _, tc := range []struct {
		name   string
		setup  func(f *inputTerm)
		tweak  func(env *Env)
		text   string
		reason string
		offer  string
	}{
		{name: "empty", text: " \r\n ", reason: InputReasonUnknownAction},
		{name: "too long", text: strings.Repeat("x", MaxConversationText+1), reason: InputReasonTooLong},
		{name: "waiting for an answer", setup: func(f *inputTerm) { f.run.State = molten.AgentStateWaiting }, reason: InputReasonWaiting, offer: OfferGoto},
		{name: "working, without the permission hook", setup: func(f *inputTerm) { f.run.State = molten.AgentStateWorking },
			tweak: func(env *Env) {
				env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return molten.AgentIntegrationReport{}, false }
			},
			reason: InputReasonWorking, offer: OfferInterrupt},
		{name: "working, a hook that cannot hold approvals", setup: func(f *inputTerm) { f.run.State = molten.AgentStateWorking },
			tweak: func(env *Env) {
				env.Integration = func(string) (molten.AgentIntegrationReport, bool) {
					r := holdingReport()
					r.StepAside = "the developer's own hook"
					return r, true
				}
			},
			reason: InputReasonWorking, offer: OfferInterrupt},
		{name: "working, the report is another agent's", setup: func(f *inputTerm) { f.run.State = molten.AgentStateWorking },
			tweak: func(env *Env) {
				env.Integration = func(string) (molten.AgentIntegrationReport, bool) {
					r := holdingReport()
					r.Agent = molten.AgentIdCodex
					return r, true
				}
			},
			reason: InputReasonWorking, offer: OfferInterrupt},
		{name: "working, no precise states", setup: func(f *inputTerm) {
			f.run.State = molten.AgentStateWorking
			f.state.Precise = false
		}, reason: InputReasonWorking, offer: OfferInterrupt},
		{name: "no state and no transcript", setup: func(f *inputTerm) { f.state.Precise = false }, reason: InputReasonUnsettled},
		{name: "a transcript that is not at rest", setup: func(f *inputTerm) { f.state.Precise = false },
			tweak:  func(env *Env) { env.ConversationRest = restOf(companion.RestTurn) },
			reason: InputReasonUnsettled},
		// M1 of the review of #3088: a call that waits for its result is a dialog that may be open, whatever the hooks say.
		{name: "the hooks say idle and the transcript shows a call waiting", tweak: func(env *Env) { env.ConversationRest = restOf(companion.RestPending) },
			reason: InputReasonUnsettled},
		// M1: an idle that an Enter made is the agent's own words about nothing.
		{name: "an idle that a key made", setup: func(f *inputTerm) { f.run.StateAnswered, f.run.StateByHook = true, false },
			reason: InputReasonUnsettled},
		{name: "the hooks of this run never reported", setup: func(f *inputTerm) { f.run.HookedAt = 0 }, reason: InputReasonUnsettled},
		{name: "working, the permission requests are not followed", setup: func(f *inputTerm) { f.run.State = molten.AgentStateWorking },
			tweak:  func(env *Env) { env.RequestsFollowed = func() bool { return false } },
			reason: InputReasonWorking, offer: OfferInterrupt},
		{name: "working, no gate to follow them", setup: func(f *inputTerm) { f.run.State = molten.AgentStateWorking },
			tweak:  func(env *Env) { env.RequestsFollowed = nil },
			reason: InputReasonWorking, offer: OfferInterrupt},
		{name: "a message that starts with !", text: "!rm -rf build", reason: InputReasonModeStart},
		{name: "a message that ends with a mention", text: "look at @src/app", reason: InputReasonMentionEnd},
		{name: "a lone mention", text: "@", reason: InputReasonMentionEnd},
		{name: "a permission request in flight", tweak: func(env *Env) { env.RequestInFlight = func(string) bool { return true } },
			reason: InputReasonRequestPending, offer: OfferGoto},
		{name: "a menu is open", setup: func(f *inputTerm) { f.state.Menu = true }, reason: InputReasonMenuOpen, offer: OfferGoto},
		{name: "a human's text in the prompt", setup: func(f *inputTerm) { f.state.Draft, f.state.Foreign = true, true },
			reason: InputReasonHumanDraft, offer: OfferGoto},
		{name: "a prompt nobody saw emptied", setup: func(f *inputTerm) { f.state.Known = false },
			reason: InputReasonUnknownPrompt, offer: OfferClear},
		{name: "a full-screen program under the agent", setup: func(f *inputTerm) {
			f.procs = append(f.procs, proctree.Proc{Pid: 300, Ppid: 200, Pgid: 300, Tpgid: 200, Name: "vim", StartMs: 5000})
		}, reason: InputReasonNotForeground},
		{name: "the shell is at its prompt", setup: func(f *inputTerm) { f.procs = f.procs[:1]; f.procs[0] = shellAt(true) }, reason: InputReasonNoAgent},
		{name: "the terminal is closed", setup: func(f *inputTerm) { f.closed = true }, reason: InputReasonTerminalGone},
		{name: "the terminal took no input", setup: func(f *inputTerm) { f.sendErr = ErrNoController }, reason: InputReasonTerminalGone},
		{name: "the permission requests are not followed", tweak: func(env *Env) { env.RequestInFlight = nil }, reason: InputReasonUnavailable},
		{name: "an agent the view cannot write to yet", setup: func(f *inputTerm) {
			f.procs[1].Name = "codex"
			f.run.Agent = "codex"
		}, reason: InputReasonNotYet, offer: OfferGoto},
	} {
		f := convTerm()
		if tc.setup != nil {
			tc.setup(f)
		}
		var tweaks []func(*Env)
		if tc.tweak != nil {
			tweaks = append(tweaks, tc.tweak)
		}
		text := tc.text
		if text == "" {
			text = "hello"
		}
		req := ConversationRequest{BlockId: "b1", Agent: "", Text: text}
		out := convUpdater(f, tweaks...).typeConversation(context.Background(), req)
		if out.Result != InputRefused || out.Reason != tc.reason || out.Offer != tc.offer || out.Typed || out.Submitted || typedKeys(f) != "" {
			t.Errorf("%s: got %+v, typed %q", tc.name, out, typedKeys(f))
		}
		if out.MessageText == nil || out.Message == "" {
			t.Errorf("%s: the refusal has no words: %+v", tc.name, out)
		}
	}
}

// The view shows one agent: a terminal that runs another one is not typed into.
func TestConversationNamesTheAgentItShowed(t *testing.T) {
	f := convTerm()
	out := convUpdater(f).typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "codex", Text: "hello"})
	if out.Result != InputRefused || out.Reason != InputReasonNotForeground || typedKeys(f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// A run whose hooks report no states is written to only when its transcript shows it at its prompt.
func TestConversationWithoutHooksNeedsTheTranscriptAtRest(t *testing.T) {
	f := convTerm()
	f.state.Precise = false
	out := convSend(convUpdater(f, func(env *Env) { env.ConversationRest = restOf(companion.RestAtRest) }), "hello")
	if out.Result != InputSent || typedKeys(f) != pasteStart+"hello"+pasteEnd+"|\r" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// S1 of the review of #3088: a pane that an earlier run hooked says nothing of a new run. Its hooks must have reported since
// the run began, or the transcript is the only sign there is.
func TestConversationANewRunDoesNotInheritThePanesPreciseState(t *testing.T) {
	f := convTerm()
	f.run.HookedAt = 0
	out := convSend(convUpdater(f), "hello")
	if out.Result != InputRefused || out.Reason != InputReasonUnsettled || typedKeys(f) != "" {
		t.Fatalf("the pane is hooked, the run is not: %+v, typed %q", out, typedKeys(f))
	}
	g := convTerm()
	g.run.HookedAt = 0
	out = convSend(convUpdater(g, func(env *Env) { env.ConversationRest = restOf(companion.RestAtRest) }), "hello")
	if out.Result != InputSent {
		t.Fatalf("a transcript at rest is a sign of its own: %+v", out)
	}
}

// M1: the idle that an Enter made after an answer is not the agent moving on. The transcript must then show it at rest.
func TestConversationAnIdleThatAKeyMadeNeedsTheTranscript(t *testing.T) {
	f := convTerm()
	f.run.StateAnswered, f.run.StateByHook = true, false
	if out := convSend(convUpdater(f), "hello"); out.Reason != InputReasonUnsettled || typedKeys(f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
	g := convTerm()
	g.run.StateAnswered, g.run.StateByHook = true, false
	if out := convSend(convUpdater(g, func(env *Env) { env.ConversationRest = restOf(companion.RestAtRest) }), "hello"); out.Result != InputSent {
		t.Fatalf("the transcript shows it at rest: %+v", out)
	}
}

// AC-6: while Claude Code works, with its permission hook active, the message is typed and Enter pressed: the agent
// queues it. MoltenTerm sends nothing later on its own.
func TestConversationMessageWhileTheAgentWorks(t *testing.T) {
	f := convTerm()
	f.run.State = molten.AgentStateWorking
	out := convSend(convUpdater(f), "also add a test")
	if out.Result != InputSent || !out.Submitted || typedKeys(f) != pasteStart+"also add a test"+pasteEnd+"|\r" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// While the agent works, no key that empties a prompt is ever pressed: Ctrl+C would interrupt the turn.
func TestConversationNeverClearsWhileTheAgentWorks(t *testing.T) {
	f := convTerm()
	f.run.State = molten.AgentStateWorking
	f.state.Draft, f.state.Own = true, true
	out := convSend(convUpdater(f), "again")
	if out.Result != InputRefused || out.Reason != InputReasonLeftover || typedKeys(f) != "" {
		t.Fatalf("a leftover while working: %+v, typed %q", out, typedKeys(f))
	}
	g := convTerm()
	g.run.State = molten.AgentStateWorking
	g.state.Known = false
	out = convUpdater(g).typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Text: "again", ClearConfirmed: true})
	if out.Result != InputRefused || out.Reason != InputReasonWorking || typedKeys(g) != "" {
		t.Fatalf("a clear while working: %+v, typed %q", out, typedKeys(g))
	}
}

// What MoltenTerm left in the prompt is emptied first, so a retry never stacks the message.
func TestConversationClearsWhatMoltenTermLeft(t *testing.T) {
	f := convTerm()
	f.state.Draft, f.state.Own = true, true
	out := convSend(convUpdater(f), "again")
	if out.Result != InputSent || typedKeys(f) != keyClearInput+"|"+pasteStart+"again"+pasteEnd+"|\r" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// A human's text is never sent, cleared or changed, and the gesture does not change that (S2 of the review of #3088): the
// offer to clear was made for a prompt that held none, and what is there now was typed after it.
func TestConversationNeverTouchesAHumansText(t *testing.T) {
	f := convTerm()
	f.state.Draft, f.state.Foreign = true, true
	for _, text := range []string{"hello", "/compact"} {
		if out := convSend(convUpdater(f), text); out.Result != InputRefused || out.Reason != InputReasonHumanDraft || typedKeys(f) != "" {
			t.Fatalf("%q over a human's text: %+v, typed %q", text, out, typedKeys(f))
		}
	}
	out := convUpdater(f).typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Text: "hello", ClearConfirmed: true})
	if out.Result != InputRefused || out.Reason != InputReasonHumanDraft || out.Offer != OfferGoto || typedKeys(f) != "" {
		t.Fatalf("the gesture over a human's text: %+v, typed %q", out, typedKeys(f))
	}
	// Refused before any key, by the first look, and not only stopped by the one before the clear key.
	if !strings.Contains(out.Message, "Nothing was typed") {
		t.Fatalf("the gesture got as far as a key: %q", out.Message)
	}
}

// S2, end to end with the watch: the writer was offered "clear and send" for a prompt the watch had not followed, a human
// typed, and the writer chose it: the human's words stay.
func TestConversationTheGestureNeverErasesWhatAHumanTypedAfterTheOffer(t *testing.T) {
	f, w, u, _ := watchedTerm(t)
	u.env.RequestInFlight = func(string) bool { return false }
	u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	offer := convSend(u, "hello")
	if offer.Reason != InputReasonUnknownPrompt || offer.Offer != OfferClear || typedKeys(f) != "" {
		t.Fatalf("the offer: %+v, typed %q", offer, typedKeys(f))
	}
	w.input("b1", []byte("my own note"))
	out := u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Text: "hello", ClearConfirmed: true})
	if out.Result != InputRefused || out.Reason != InputReasonHumanDraft || typedKeys(f) != "" {
		t.Fatalf("the gesture after the human typed: %+v, typed %q", out, typedKeys(f))
	}
}

// S2: a human who types between the writer's click and the clear key stops that key too: the clear is read again like the
// others.
func TestConversationAHumanWhoTypesBeforeTheClearKeyStopsIt(t *testing.T) {
	f := convTerm()
	f.state.Known = false
	var calls atomic.Int32
	u := convUpdater(f, func(env *Env) {
		state := env.InputState
		env.InputState = func(blockId string) AgentInputState {
			in := state(blockId)
			if calls.Add(1) >= 3 {
				in.Draft, in.Foreign = true, true
			}
			return in
		}
	})
	out := u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Text: "hello", ClearConfirmed: true})
	if out.Result != InputRefused || out.Reason != InputReasonHumanDraft || typedKeys(f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// The message the writer composed is bound to the run it was written for: another run in the terminal gets nothing.
func TestConversationOtherRunGetsNothing(t *testing.T) {
	f := convTerm()
	req := ConversationRequest{BlockId: "b1", Text: "hello", RunStarted: f.run.Started + 1}
	out := convUpdater(f).typeConversation(context.Background(), req)
	if out.Result != InputRefused || out.Reason != InputReasonOtherRun || typedKeys(f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
	req.RunStarted = f.run.Started
	if out = convUpdater(f).typeConversation(context.Background(), req); out.Result != InputSent {
		t.Fatalf("the run it was written for: %+v", out)
	}
}

func TestConversationExplicitClearOfAPromptNobodySaw(t *testing.T) {
	f := convTerm()
	f.state.Known = false
	out := convUpdater(f).typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Text: "hello", ClearConfirmed: true})
	if out.Result != InputSent || typedKeys(f) != keyClearInput+"|"+pasteStart+"hello"+pasteEnd+"|\r" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
	// A prompt known to be empty has nothing to clear: Ctrl+C there would arm the agent's exit.
	g := convTerm()
	out = convUpdater(g).typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Text: "hello", ClearConfirmed: true})
	if out.Result != InputSent || typedKeys(g) != pasteStart+"hello"+pasteEnd+"|\r" {
		t.Fatalf("an empty prompt: %+v, typed %q", out, typedKeys(g))
	}
}

// Check 6, way 1: a request that arrives between the text and Enter holds Enter. Nothing is pressed after it, and in
// particular nothing that empties the prompt, since the key that does would cancel the dialog.
func TestConversationRequestBetweenTheTextAndEnterHoldsEnter(t *testing.T) {
	f := convTerm()
	var inFlight atomic.Bool
	u := convUpdater(f,
		func(env *Env) { env.RequestInFlight = func(string) bool { return inFlight.Load() } },
		afterKey(pasteStart, func() { inFlight.Store(true) }),
	)
	out := convSend(u, "hello")
	if out.Result != InputRefused || out.Reason != InputReasonRequestPending || !out.Typed || out.Submitted || out.Offer != OfferGoto {
		t.Fatalf("got %+v", out)
	}
	if got := typedKeys(f); got != pasteStart+"hello"+pasteEnd {
		t.Fatalf("typed %q: no Enter, no clear", got)
	}
}

// Check 6, way 2: a request that arrives while the very key is being prepared. Each key asks again right before it, after
// the foreground look and the attach that can take time.
func TestConversationEveryKeyAsksAgainJustBeforeItself(t *testing.T) {
	for _, want := range []struct {
		name  string
		flip  int
		typed string
	}{
		{"before the text", 2, ""},
		{"before Enter", 3, pasteStart + "hello" + pasteEnd},
	} {
		f := convTerm()
		var calls atomic.Int32
		u := convUpdater(f, func(env *Env) {
			env.RequestInFlight = func(string) bool { return int(calls.Add(1)) >= want.flip }
		})
		out := convSend(u, "hello")
		if out.Result != InputRefused || out.Reason != InputReasonRequestPending || typedKeys(f) != want.typed {
			t.Errorf("%s: got %+v, typed %q", want.name, out, typedKeys(f))
		}
		if want.typed != "" && !out.Typed {
			t.Errorf("%s: the text waits in the prompt and the result does not say so", want.name)
		}
	}
	// A request that is there before the clear key stops the clear key too.
	g := convTerm()
	g.state.Draft, g.state.Own = true, true
	var calls atomic.Int32
	out := convSend(convUpdater(g, func(env *Env) {
		env.RequestInFlight = func(string) bool { return calls.Add(1) >= 2 }
	}), "hello")
	if out.Result != InputRefused || out.Reason != InputReasonRequestPending || typedKeys(g) != "" {
		t.Fatalf("before the clear: %+v, typed %q", out, typedKeys(g))
	}
}

// A question that opens between the text and Enter is not answered by Enter.
func TestConversationQuestionBetweenTheTextAndEnterHoldsEnter(t *testing.T) {
	f := convTerm()
	u := convUpdater(f, afterKey(pasteStart, func() {
		f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWaiting })
	}))
	out := convSend(u, "hello")
	if out.Result != InputRefused || out.Reason != InputReasonWaiting || !out.Typed || typedKeys(f) != pasteStart+"hello"+pasteEnd {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// A turn the agent starts meanwhile is a reason to hold Enter when the agent cannot queue it: a message the agent has not
// taken is never typed over a turn it does not queue for.
func TestConversationTurnStartingBeforeEnterNeedsTheHook(t *testing.T) {
	f := convTerm()
	hooked := true
	u := convUpdater(f,
		func(env *Env) {
			env.Integration = func(string) (molten.AgentIntegrationReport, bool) {
				if hooked {
					return holdingReport(), true
				}
				return molten.AgentIntegrationReport{}, false
			}
		},
		afterKey(pasteStart, func() {
			hooked = false
			f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
		}),
	)
	out := convSend(u, "hello")
	if out.Result != InputRefused || out.Reason != InputReasonWorking || !out.Typed || strings.Contains(typedKeys(f), "\r") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// With the watch: a human who types after the text holds Enter, which would send their words with the message; and the next
// try empties MoltenTerm's own text only when every check is met.
func TestConversationWithTheWatchFollowsWhoseTextIsInThePrompt(t *testing.T) {
	f, w, u, _ := watchedTerm(t)
	u.env.RequestInFlight = func(string) bool { return false }
	u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	// Ctrl+C proves an unknown prompt empty; Ctrl+U does only once the watch knows it (#3094).
	w.input("b1", []byte("\x03"))
	humanTypes := atomic.Bool{}
	send := u.env.SendInput
	u.env.SendInput = func(blockId string, data []byte) error {
		if err := send(blockId, data); err != nil {
			return err
		}
		if strings.HasPrefix(string(data), pasteStart) && humanTypes.Load() {
			w.input(blockId, []byte(" and mine"))
		}
		return nil
	}
	humanTypes.Store(true)
	out := convSend(u, "hello")
	if out.Result != InputRefused || out.Reason != InputReasonHumanDraft || !out.Typed || strings.Contains(typedKeys(f), "\r") {
		t.Fatalf("a human typed before Enter: %+v, typed %q", out, typedKeys(f))
	}
	if !strings.Contains(out.Message, "nothing more was pressed") {
		t.Fatalf("the refusal does not say so: %q", out.Message)
	}
	// What is in the prompt now is a human's and MoltenTerm's together: no try touches it.
	f.input = nil
	humanTypes.Store(false)
	if again := convSend(u, "hello"); again.Result != InputRefused || again.Reason != InputReasonHumanDraft || typedKeys(f) != "" {
		t.Fatalf("a retry over the human's text: %+v, typed %q", again, typedKeys(f))
	}
	// They empty the prompt themselves: the message goes without clearing anything. Ctrl+C and Ctrl+U keep a shell mode the
	// watch never saw settled, so Backspace goes first (#3094); the message's Enter settles it.
	w.input("b1", []byte("\x15"))
	if sent := convSend(u, "hello"); sent.Result != InputSent || typedKeys(f) != keyBackspace+"|"+pasteStart+"hello"+pasteEnd+"|\r" {
		t.Fatalf("an emptied prompt: %+v, typed %q", sent, typedKeys(f))
	}
	f.input = nil
	if sent := convSend(u, "again"); sent.Result != InputSent || typedKeys(f) != pasteStart+"again"+pasteEnd+"|\r" {
		t.Fatalf("a settled prompt: %+v, typed %q", sent, typedKeys(f))
	}
}

// A refusal after the text leaves it, as MoltenTerm's own; the next try empties it first, once nothing is in the way.
func TestConversationLeftoverIsEmptiedByTheNextTry(t *testing.T) {
	f, w, u, _ := watchedTerm(t)
	var inFlight atomic.Bool
	u.env.RequestInFlight = func(string) bool { return inFlight.Load() }
	u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	w.input("b1", []byte("\x03"))
	send := u.env.SendInput
	u.env.SendInput = func(blockId string, data []byte) error {
		if err := send(blockId, data); err != nil {
			return err
		}
		if strings.HasPrefix(string(data), pasteStart) {
			inFlight.Store(true)
		}
		return nil
	}
	if out := convSend(u, "first"); out.Reason != InputReasonRequestPending || !out.Typed {
		t.Fatalf("got %+v", out)
	}
	if st := w.state("b1"); !st.Own || st.Foreign {
		t.Fatalf("the leftover: %+v", st)
	}
	// While the request is in flight, a retry types nothing at all, the clear included.
	f.input = nil
	if out := convSend(u, "second"); out.Reason != InputReasonRequestPending || typedKeys(f) != "" {
		t.Fatalf("a retry while the request is in flight: %+v, typed %q", out, typedKeys(f))
	}
	// The request is answered: the leftover is emptied, the shell mode left (no Enter settled it yet, #3094), then the
	// message goes.
	inFlight.Store(false)
	u.env.SendInput = send
	if out := convSend(u, "second"); out.Result != InputSent || typedKeys(f) != keyClearInput+"|"+keyBackspace+"|"+pasteStart+"second"+pasteEnd+"|\r" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// A command that opens one of the agent's menus is followed by the watch, whoever typed it; the next message waits until a
// key closes the menu, since Enter would choose an entry of it.
func TestConversationWaitsForAMenuToClose(t *testing.T) {
	f, w, u, _ := watchedTerm(t)
	u.env.RequestInFlight = func(string) bool { return false }
	u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	w.input("b1", []byte("\x03"))
	if out := convSend(u, "/model"); out.Result != InputSent || out.Kind != KindMenu {
		t.Fatalf("the menu command: %+v", out)
	}
	if !w.state("b1").Menu {
		t.Fatal("the watch did not see the menu open")
	}
	f.input = nil
	if out := convSend(u, "hello"); out.Result != InputRefused || out.Reason != InputReasonMenuOpen || typedKeys(f) != "" {
		t.Fatalf("a message in front of a menu: %+v, typed %q", out, typedKeys(f))
	}
	// Arrow keys move in the menu; Escape closes it.
	w.input("b1", []byte("\x1b[B"))
	if !w.state("b1").Menu {
		t.Fatal("an arrow key closed the menu")
	}
	w.input("b1", []byte("\x1b"))
	if w.state("b1").Menu {
		t.Fatal("Escape did not close the menu")
	}
	// The watch cannot tell an arrow in a menu from one that recalls a line of the history into the prompt (#3094): the
	// prompt may hold that line, so nothing is typed until it is seen emptied.
	if out := convSend(u, "hello"); out.Result != InputRefused || out.Reason != InputReasonHumanDraft {
		t.Fatalf("after an arrow key: %+v", out)
	}
	w.input("b1", []byte("\x15"))
	if out := convSend(u, "hello"); out.Result != InputSent {
		t.Fatalf("after the menu: %+v", out)
	}
}

// A picker of one level is left by the key that closes it, whoever typed its command.
func TestInputWatchFollowsTheSingleLevelMenusOfTheHumansToo(t *testing.T) {
	_, w, _, _ := watchedTerm(t)
	type step struct {
		keys string
		menu bool
	}
	for _, s := range []step{
		{"\x15", false},
		{"/model", false},
		{"\r", true},
		{"\x1b[A", true},
		{"\r", false},
		{"/model opus", false},
		{"\r", false},
		{"/mcp reconnect molten-browser\r", false},
		{"/theme\r", true},
		{"\x03", false},
		{"/res\x7f\x7f\x7fresume\r", true},
		{"\x1b", false},
		{"say /model\r", false},
		{"\x1b[200~/model\x1b[201~\r", true},
		{"\x1b", false},
		{"/compact\r", false},
	} {
		w.input("b1", []byte(s.keys))
		if got := w.state("b1").Menu; got != s.menu {
			t.Fatalf("after %q: menu %v, want %v", s.keys, got, s.menu)
		}
	}
}

// convShellTerm is a Claude Code terminal with the real input watch and the simulated prompt of #3094 (shellmode_test.go),
// written to from the conversation view.
func convShellTerm(t *testing.T) *shellTerm {
	st := makeShellTerm(t, molten.AgentIdClaude)
	// This run's own hooks report its states, as in convTerm.
	st.f.setRun(func(run *molten.AgentRunInfo) {
		run.HookedAt = run.Started + 5000
		run.StateByHook = true
	})
	st.u.env.RequestInFlight = func(string) bool { return false }
	st.u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	return st
}

// #3094 on the conversation's path: a message or a command written in the view never runs in the agent's shell mode,
// whether the watch saw the "!" or not, and the writer's clear leaves the mode with the text.
func TestConversationNeverSubmitsIntoTheShellMode(t *testing.T) {
	for _, text := range []string{"echo AFTERCTRLC", "/compact"} {
		for _, clear := range []string{"\x03", "\x15"} {
			st := convShellTerm(t)
			st.human("\x03")
			st.human("!ls")
			st.human(clear)
			out := convSend(st.u, text)
			if got := st.lastSubmitted(t); out.Result != InputSent || got.shell || got.text != text {
				t.Errorf("%q after %q: %+v, submitted %+v, typed %q", text, clear, out, got, st.f.input)
			}
			if st.f.input[0] != keyBackspace {
				t.Errorf("%q after %q: Backspace is not first: %q", text, clear, st.f.input)
			}
		}
	}
	// A "!" the watch never saw (typed before wavesrv started).
	st := convShellTerm(t)
	st.sim.feed([]byte("!ls\x03"))
	st.human("\x03")
	if out := convSend(st.u, "hello"); out.Result != InputSent || st.lastSubmitted(t).shell {
		t.Errorf("a mode the watch did not see: %+v, submitted %+v", out, st.sim.submitted)
	}
	// The writer's clear of a prompt nobody saw, holding "!rm -r build" from before the watch: the whole input goes with
	// Ctrl+C, then Backspace leaves the mode.
	st = convShellTerm(t)
	st.sim.feed([]byte("!rm -r build"))
	out := st.u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Text: "hello", ClearConfirmed: true})
	if got := st.lastSubmitted(t); out.Result != InputSent || got.shell || got.text != "hello" {
		t.Fatalf("the writer's clear: %+v, submitted %+v, typed %q", out, got, st.f.input)
	}
	if strings.Join(st.f.input[:2], "|") != keyClearInput+"|"+keyBackspace {
		t.Fatalf("not Ctrl+C then Backspace: %q", st.f.input)
	}
	// A person's "!rm -r build" is not cleared, not even by the writer's gesture.
	st = convShellTerm(t)
	st.human("\x03")
	st.human("!rm -r build")
	out = st.u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Text: "hello", ClearConfirmed: true})
	if out.Result != InputRefused || out.Reason != InputReasonHumanDraft || len(st.f.input) != 0 || len(st.sim.submitted) != 0 {
		t.Fatalf("a person's shell command: %+v, typed %q, submitted %+v", out, st.f.input, st.sim.submitted)
	}
	// Shift+Enter after "!echo hi" is a new line of a person's draft: nothing is typed over it.
	st = convShellTerm(t)
	st.human("\x03")
	st.human("!echo hi")
	st.human("\n")
	if out := convSend(st.u, "hello"); out.Result != InputRefused || len(st.sim.submitted) != 0 {
		t.Errorf("over a draft of two lines: %+v, submitted %+v", out, st.sim.submitted)
	}
}

// Shift+Enter sends a line feed, a new line of the draft (#3094): the menu command it follows is not submitted by it.
func TestALineFeedDoesNotSubmitAMenuCommand(t *testing.T) {
	_, w, _, _ := watchedTerm(t)
	w.input("b1", []byte("\x03"))
	w.input("b1", []byte("/model\n"))
	if w.state("b1").Menu {
		t.Fatal("a line feed submitted the menu command")
	}
	w.input("b1", []byte("\r"))
	if !w.state("b1").Menu {
		t.Fatal("Enter after the line feed did not open the menu")
	}
}

func TestLineTrackerIsBounded(t *testing.T) {
	var tr lineTracker
	submitted, _, _ := tr.feed([]byte(strings.Repeat("a", 10*maxTrackedLine)+"\r"), time.Time{})
	if len(submitted) != 1 || len(submitted[0]) != maxTrackedLine {
		t.Fatalf("submitted %d lines, the first of %d bytes", len(submitted), len(submitted[0]))
	}
}

// The reasons MoltenTerm refuses with are words the windows know, and the result keeps the flat shape the window reads.
func TestConversationResultShape(t *testing.T) {
	f := convTerm()
	out := convSend(convUpdater(f), "/model")
	data, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	var wire map[string]any
	if err := json.Unmarshal(data, &wire); err != nil {
		t.Fatal(err)
	}
	if wire["result"] != "sent" || wire["kind"] != "menu" || wire["submitted"] != true || wire["agent"] != "claude" {
		t.Fatalf("wire %s", data)
	}
	if wire["sentat"] == nil || wire["agentname"] != "Claude Code" {
		t.Fatalf("wire %s", data)
	}
	if _, nested := wire["AgentInputResult"]; nested {
		t.Fatalf("the result is nested: %s", data)
	}
}

func TestConversationWithoutAnUpdaterTypesNothing(t *testing.T) {
	setRunningUpdater(nil)
	out := TypeConversationMessage(context.Background(), ConversationRequest{BlockId: "b1", Text: "hello"})
	if out.Result != InputRefused || out.Reason != InputReasonUnavailable {
		t.Fatalf("got %+v", out)
	}
}
