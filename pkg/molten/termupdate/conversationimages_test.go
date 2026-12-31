// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// FR-CONV-003 (#3070), AC-7: a message with images pastes each copy's path, presses Enter only once the agent drew a new
// placeholder for each, and reads every check again before each key, the wait included. Every picture is a name here: the
// copies are the ones the test says exist.

const imageDir = "/cache/conversation-images/b1/"
const firstNew = 5

// imageFixture is a Claude Code terminal that takes the paths MoltenTerm pastes for images, with a watch that hears what
// the agent draws.
type imageFixture struct {
	f     *inputTerm
	watch *inputWatch
	paths map[string]string
	// highest, named, counters: what the session's transcript says of the agent's process (companion.ImageNumbers).
	highest  int
	named    map[int]struct{}
	counters []int
}

func makeImageFixture() *imageFixture {
	f := convTerm()
	fx := &imageFixture{f: f, highest: firstNew - 1, paths: map[string]string{
		"img1": imageDir + "img1.png", "img2": imageDir + "img2.jpg", "img3": imageDir + "img3.webp",
	}}
	fx.watch = makeInputWatch(func(string) (molten.AgentRunInfo, bool) {
		f.lock.Lock()
		defer f.lock.Unlock()
		return f.run, true
	}, func(string) bool { return true })
	// The agent's process started while the watch heard the terminal, so its prompt is known to be out of the shell mode
	// (#3094): no key to leave it comes before the images.
	f.run.PidStartMs = fx.watch.since + 1
	return fx
}

func (fx *imageFixture) updater(tweak ...func(env *Env)) *Updater {
	base := func(env *Env) {
		env.ImagePath = func(blockId string, id string) (string, bool) {
			path, ok := fx.paths[id]
			return path, ok
		}
		env.ImageNumbers = func(context.Context, string, int64) (companion.ImageNumbers, error) {
			return companion.ImageNumbers{Highest: fx.highest, Named: fx.named, Counters: fx.counters}, nil
		}
		env.Placeholders = Placeholders{Base: fx.watch.placeholderBase, Watch: fx.watch.watchPlaceholders, Unknown: fx.watch.promptUnknown,
			Held: fx.watch.placeholdersHeld, Drawn: fx.watch.drawnPlaceholders}
	}
	return convUpdater(fx.f, append([]func(env *Env){base}, tweak...)...)
}

// noNumbers is a transcript whose numbers cannot be told.
func noNumbers(err error) func(context.Context, string, int64) (companion.ImageNumbers, error) {
	return func(context.Context, string, int64) (companion.ImageNumbers, error) {
		return companion.ImageNumbers{}, err
	}
}

// prime tells the watch the prompt was seen emptied, as it is once a message was sent or the developer pressed Enter.
func (fx *imageFixture) prime() {
	fx.watch.input("b1", []byte("\r"))
}

// live makes the state of the terminal's input the watch's own: it hears every key MoltenTerm types, as the terminal's input
// path tells it, so that what the paste leaves in the prompt, and what is known of it, is what the watch followed.
func (fx *imageFixture) live() func(env *Env) {
	return func(env *Env) {
		send := env.SendInput
		env.SendInput = func(blockId string, data []byte) error {
			err := send(blockId, data)
			if err == nil {
				fx.watch.input(blockId, data)
			}
			return err
		}
		env.InputState = fx.watch.state
		env.ExpectOwn = fx.watch.expectOwn
	}
}

// agentEchoes makes the agent show the path that is pasted, as it does when it keeps the path as text.
func (fx *imageFixture) agentEchoes() func(env *Env) {
	return func(env *Env) {
		send := env.SendInput
		env.SendInput = func(blockId string, data []byte) error {
			err := send(blockId, data)
			if err == nil && strings.HasPrefix(string(data), pasteStart+"/") {
				fx.watch.output(blockId, []byte("> "+strings.TrimSuffix(strings.TrimPrefix(string(data), pasteStart), pasteEnd)))
			}
			return err
		}
	}
}

// agentDrawsAfter makes the agent draw each placeholder delay after its path was pasted, on the clock of the test (a look at
// the screen moves it).
func (fx *imageFixture) agentDrawsAfter(first int, delay time.Duration) func(env *Env) {
	n := first
	var due []time.Time
	return func(env *Env) {
		send, sleep, now := env.SendInput, env.Sleep, env.Now
		env.SendInput = func(blockId string, data []byte) error {
			err := send(blockId, data)
			if err == nil && strings.HasPrefix(string(data), pasteStart+"/") {
				due = append(due, now().Add(delay))
			}
			return err
		}
		env.Sleep = func(d time.Duration) {
			sleep(d)
			for len(due) > 0 && !now().Before(due[0]) {
				due = due[1:]
				fx.watch.output("b1", []byte(fmt.Sprintf("\x1b[2m[Image #%d]\x1b[0m ", n)))
				n++
			}
		}
	}
}

// agentDraws makes the agent draw a placeholder for each path that is pasted, numbered from first.
func (fx *imageFixture) agentDraws(first int) func(env *Env) {
	n := first
	return func(env *Env) {
		send := env.SendInput
		env.SendInput = func(blockId string, data []byte) error {
			err := send(blockId, data)
			if err == nil && strings.HasPrefix(string(data), pasteStart+"/") {
				fx.watch.output(blockId, []byte(fmt.Sprintf("\x1b[2m[Image #%d]\x1b[0m ", n)))
				n++
			}
			return err
		}
	}
}

func imageSend(u *Updater, text string, ids ...string) ConversationResult {
	return u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "claude", Text: text, Images: ids})
}

func keys(parts ...string) string {
	return strings.Join(parts, "|")
}

func TestAMessageWithAnImageIsSentOnceThePlaceholderIsDrawn(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(fx.agentDraws(firstNew)), "What is on this screen?", "img1")
	if out.Result != InputSent || !out.Submitted || out.Kind != KindMessage || out.Typed {
		t.Fatalf("got %+v", out)
	}
	want := keys(pasteStart+imageDir+"img1.png"+pasteEnd, pasteStart+" What is on this screen?"+pasteEnd, "\r")
	if got := typedKeys(fx.f); got != want {
		t.Fatalf("typed %q, want %q", got, want)
	}
}

func TestSeveralImagesAreAttachedOneAfterTheOther(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(fx.agentDraws(firstNew)), "Compare them", "img2", "img1", "img3")
	if out.Result != InputSent || !out.Submitted {
		t.Fatalf("got %+v", out)
	}
	want := keys(
		pasteStart+imageDir+"img2.jpg"+pasteEnd, " ",
		pasteStart+imageDir+"img1.png"+pasteEnd, " ",
		pasteStart+imageDir+"img3.webp"+pasteEnd,
		pasteStart+" Compare them"+pasteEnd, "\r")
	if got := typedKeys(fx.f); got != want {
		t.Fatalf("typed %q, want %q", got, want)
	}
}

func TestAnImageAloneIsAMessage(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(fx.agentDraws(firstNew)), "", "img1")
	if out.Result != InputSent || !out.Submitted || typedKeys(fx.f) != keys(pasteStart+imageDir+"img1.png"+pasteEnd, "\r") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

// #3159: the paths go first, as they always did, and the text names each image at the place the writer gave it, by the number
// the agent drew for it. A mark that opens the text is where its image already is.
func TestAnImageIsNamedAtItsPlaceInTheText(t *testing.T) {
	img := func(name string) string { return pasteStart + imageDir + name + pasteEnd }
	cases := []struct {
		name string
		text string
		ids  []string
		want string
	}{
		{"in the middle", "The basket says \uFFFC but the invoice \uFFFC, why?", []string{"img1", "img2"},
			keys(img("img1.png"), " ", img("img2.jpg"), pasteStart+" The basket says [Image #5] but the invoice [Image #6], why?"+pasteEnd, "\r")},
		{"at the start", "\uFFFC What is on it?", []string{"img1"},
			keys(img("img1.png"), pasteStart+" What is on it?"+pasteEnd, "\r")},
		{"one at the start, one after", "\uFFFC is not \uFFFC", []string{"img1", "img2"},
			keys(img("img1.png"), " ", img("img2.jpg"), pasteStart+" is not [Image #6]"+pasteEnd, "\r")},
		{"marks alone", "\uFFFC \uFFFC", []string{"img1", "img2"},
			keys(img("img1.png"), " ", img("img2.jpg"), "\r")},
		{"at the end, after a mention", "Like @src/cart.ts \uFFFC", []string{"img1"},
			keys(img("img1.png"), pasteStart+" Like @src/cart.ts [Image #5]"+pasteEnd, "\r")},
		{"as many marks as images or none", "One \uFFFC only", []string{"img1", "img2"},
			keys(img("img1.png"), " ", img("img2.jpg"), pasteStart+" One  only"+pasteEnd, "\r")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fx := makeImageFixture()
			out := imageSend(fx.updater(fx.agentDraws(firstNew)), tc.text, tc.ids...)
			if out.Result != InputSent || !out.Submitted {
				t.Fatalf("got %+v", out)
			}
			if got := typedKeys(fx.f); got != tc.want {
				t.Fatalf("typed %q, want %q", got, tc.want)
			}
		})
	}
}

// The agent may skip a number (a picture pasted and removed took it): the text names the one it drew.
func TestAnImageIsNamedByTheNumberTheAgentDrew(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(fx.agentDraws(firstNew+2)), "Look at \uFFFC now", "img1")
	if out.Result != InputSent || !strings.Contains(typedKeys(fx.f), " Look at [Image #7] now") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

// A refusal inside the images types no text: the marks go back to the window with the rest of the message.
func TestNoTextWithAMarkIsTypedWithoutItsImage(t *testing.T) {
	fx := makeImageFixture()
	fx.prime()
	out := imageSend(fx.updater(fx.live(), fx.agentEchoes()), "Look at \uFFFC now", "img1")
	if out.Reason != InputReasonImageMissing || strings.Contains(typedKeys(fx.f), "Look") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

func TestAMessageWithoutImagesKeepsItsText(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(), "A \uFFFC of a document")
	if out.Result != InputSent || typedKeys(fx.f) != keys(pasteStart+"A \uFFFC of a document"+pasteEnd, "\r") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

func TestAPathWithASpaceIsTypedEscaped(t *testing.T) {
	fx := makeImageFixture()
	fx.paths["img1"] = "/Users/me/Library/Application Support/app/conversation-images/b1/img1.png"
	out := imageSend(fx.updater(fx.agentDraws(firstNew)), "Look", "img1")
	if out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
	if !strings.HasPrefix(typedKeys(fx.f), pasteStart+`/Users/me/Library/Application\ Support/app/conversation-images/b1/img1.png`+pasteEnd+"|") {
		t.Fatalf("typed %q", typedKeys(fx.f))
	}
}

// Without the placeholder Enter is not pressed: what MoltenTerm pasted is emptied again, nothing is sent and the message
// comes back.
func TestNoPlaceholderMeansNoEnterAndThePasteIsEmptied(t *testing.T) {
	fx := makeImageFixture()
	fx.prime()
	out := imageSend(fx.updater(fx.live(), fx.agentEchoes()), "Look at this", "img1")
	if out.Result != InputRefused || out.Reason != InputReasonImageMissing || out.Submitted || out.Typed || out.MessageText == nil ||
		out.MessageText.Code != "termupdate.conversation.image.missing" {
		t.Fatalf("got %+v", out)
	}
	if got := typedKeys(fx.f); got != keys(pasteStart+imageDir+"img1.png"+pasteEnd, "\x03") {
		t.Fatalf("typed %q", got)
	}
}

func TestOnlyANewPlaceholderCounts(t *testing.T) {
	fx := makeImageFixture()
	// The agent redraws what the session had: every number is at or below the highest, which the transcript says is firstNew-1.
	old := func(env *Env) {
		send := env.SendInput
		env.SendInput = func(blockId string, data []byte) error {
			err := send(blockId, data)
			if err == nil && strings.HasPrefix(string(data), pasteStart+"/") {
				fx.watch.output(blockId, []byte("[Image #1] [Image #2] [Image #3] [Image #4]"))
			}
			return err
		}
	}
	out := imageSend(fx.updater(old), "Look", "img1")
	if out.Reason != InputReasonImageMissing || strings.Contains(typedKeys(fx.f), "\r") {
		t.Fatalf("an old placeholder was taken for a new one: %+v, typed %q", out, typedKeys(fx.f))
	}
}

// What the agent printed before the paste, or what the session has not had before but was drawn before MoltenTerm pasted, is
// not the answer to the paste.
func TestAPlaceholderDrawnBeforeThePasteDoesNotCount(t *testing.T) {
	fx := makeImageFixture()
	fx.watch.output("b1", []byte("The agent printed [Image #9] in an answer."))
	out := imageSend(fx.updater(), "Look", "img1")
	if out.Reason != InputReasonImageMissing || strings.Contains(typedKeys(fx.f), "\r") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

func TestOnePlaceholderIsNotEnoughForTwoImages(t *testing.T) {
	fx := makeImageFixture()
	once := func(env *Env) {
		send := env.SendInput
		env.SendInput = func(blockId string, data []byte) error {
			err := send(blockId, data)
			if err == nil && strings.HasPrefix(string(data), pasteStart+"/") {
				fx.watch.output(blockId, []byte(fmt.Sprintf("[Image #%d]", firstNew)))
			}
			return err
		}
	}
	fx.prime()
	out := imageSend(fx.updater(fx.live(), once), "Look", "img1", "img2")
	if out.Reason != InputReasonImageMissing || strings.Contains(typedKeys(fx.f), "\r") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
	if !strings.HasSuffix(typedKeys(fx.f), pasteEnd+"|\x03") {
		t.Fatalf("the second image was typed after only one placeholder, or the paste was not emptied: %q", typedKeys(fx.f))
	}
}

// The message's own text follows the placeholders: a text that looks like one cannot stand for the agent's.
func TestATextThatLooksLikeAPlaceholderIsNeverTypedBeforeTheWaitEnds(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(), fmt.Sprintf("[Image #%d] is what I mean", firstNew), "img1")
	if out.Reason != InputReasonImageMissing {
		t.Fatalf("got %+v", out)
	}
	if strings.Contains(typedKeys(fx.f), "is what I mean") {
		t.Fatalf("the text was typed before the placeholder was seen: %q", typedKeys(fx.f))
	}
}

func TestADialogDuringTheWaitStopsEverythingAndNothingIsPressed(t *testing.T) {
	fx := makeImageFixture()
	var dialog atomic.Bool
	out := imageSend(fx.updater(
		afterKey(pasteStart+"/", func() { dialog.Store(true) }),
		func(env *Env) { env.RequestInFlight = func(string) bool { return dialog.Load() } },
	), "Look", "img1")
	if out.Result != InputRefused || out.Reason != InputReasonRequestPending || !out.Pasted || out.Typed || out.Submitted {
		t.Fatalf("got %+v", out)
	}
	if got := typedKeys(fx.f); got != keys(pasteStart+imageDir+"img1.png"+pasteEnd) {
		t.Fatalf("a key was pressed with a dialog open: %q", got)
	}
}

func TestAMenuDuringTheWaitStopsEverything(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(afterKey(pasteStart+"/", func() {
		fx.f.lock.Lock()
		defer fx.f.lock.Unlock()
		fx.f.state.Menu = true
	})), "Look", "img1")
	if out.Reason != InputReasonMenuOpen || !out.Pasted || out.Typed || typedKeys(fx.f) != keys(pasteStart+imageDir+"img1.png"+pasteEnd) {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

func TestTheAgentAskingAQuestionDuringTheWaitStopsEverything(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(afterKey(pasteStart+"/", func() {
		fx.f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWaiting })
	})), "Look", "img1")
	if out.Reason != InputReasonWaiting || !out.Pasted || out.Typed || typedKeys(fx.f) != keys(pasteStart+imageDir+"img1.png"+pasteEnd) {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

func TestAHumansTextDuringTheWaitStopsEverything(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(afterKey(pasteStart+"/", func() {
		fx.f.lock.Lock()
		defer fx.f.lock.Unlock()
		fx.f.state.Foreign = true
	})), "Look", "img1")
	if out.Reason != InputReasonHumanDraft || !out.Pasted || out.Typed || typedKeys(fx.f) != keys(pasteStart+imageDir+"img1.png"+pasteEnd) {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

func TestTheAgentStartingToWorkDuringTheWaitStopsEverything(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(afterKey(pasteStart+"/", func() {
		fx.f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
	})), "Look", "img1")
	if out.Reason != InputReasonWorking || typedKeys(fx.f) != keys(pasteStart+imageDir+"img1.png"+pasteEnd) {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

// The clear key is a key like the others: with a dialog that appeared after the last look it is not pressed, and the
// refusal says the paste stays.
func TestThePasteIsKeptWhenADialogMayBeThereAtTheTimeToEmptyIt(t *testing.T) {
	fx := makeImageFixture()
	var late, pasted atomic.Bool
	var first atomic.Int64
	// The dialog appears after the last look of the wait, at the moment its time is over, and before the key that empties.
	fx.prime()
	out := imageSend(fx.updater(fx.live(), fx.agentEchoes(), afterKey(pasteStart+"/", func() { pasted.Store(true) }), func(env *Env) {
		now := env.Now
		env.Now = func() time.Time {
			at := now()
			if pasted.Load() {
				if first.CompareAndSwap(0, at.UnixNano()) {
					return at
				}
				if !at.Before(time.Unix(0, first.Load()).Add(placeholderWait)) {
					late.Store(true)
				}
			}
			return at
		}
		env.RequestInFlight = func(string) bool { return late.Load() }
	}), "Look", "img1")
	if out.Result != InputRefused || out.Reason != InputReasonImageMissing || out.Typed || out.Pasted || out.Offer != OfferGoto ||
		out.MessageText == nil || out.MessageText.Code != "termupdate.conversation.image.missingkept" {
		t.Fatalf("got %+v", out)
	}
	if strings.Contains(typedKeys(fx.f), "\x03") || strings.Contains(typedKeys(fx.f), "\r") {
		t.Fatalf("a key was pressed with a dialog that may be open: %q", typedKeys(fx.f))
	}
}

func TestAnImageIsNeverTypedWhileTheAgentWorksEvenWhereAMessageIsQueued(t *testing.T) {
	fx := makeImageFixture()
	fx.f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
	out := imageSend(fx.updater(fx.agentDraws(firstNew)), "Look", "img1")
	if out.Reason != InputReasonWorking || typedKeys(fx.f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
	g := convTerm()
	g.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
	if out := convSend(convUpdater(g), "no image: queued"); out.Result != InputSent {
		t.Fatalf("a message without an image is queued: %+v", out)
	}
}

func TestEveryCheckOfAMessageHoldsWithImagesToo(t *testing.T) {
	for name, tc := range map[string]struct {
		setup  func(fx *imageFixture)
		tweak  func(env *Env)
		reason string
	}{
		"a permission request": {tweak: func(env *Env) { env.RequestInFlight = func(string) bool { return true } }, reason: InputReasonRequestPending},
		"a menu":               {setup: func(fx *imageFixture) { fx.f.state.Menu = true }, reason: InputReasonMenuOpen},
		"the agent waits":      {setup: func(fx *imageFixture) { fx.f.run.State = molten.AgentStateWaiting }, reason: InputReasonWaiting},
		"a human's text": {setup: func(fx *imageFixture) {
			fx.f.state = AgentInputState{Known: true, Precise: true, Draft: true, Foreign: true}
		}, reason: InputReasonHumanDraft},
		"another run":                            {setup: func(fx *imageFixture) { fx.f.run.Started++ }, reason: InputReasonOtherRun},
		"a transcript that shows a call waiting": {tweak: func(env *Env) { env.ConversationRest = restOf("pending") }, reason: InputReasonUnsettled},
	} {
		fx := makeImageFixture()
		if tc.setup != nil {
			tc.setup(fx)
		}
		tweak := []func(env *Env){fx.agentDraws(firstNew)}
		if tc.tweak != nil {
			tweak = append(tweak, tc.tweak)
		}
		u := fx.updater(tweak...)
		out := u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "claude", Text: "Look", Images: []string{"img1"}, RunStarted: 1_700_000_000_000})
		if out.Result != InputRefused || out.Reason != tc.reason || typedKeys(fx.f) != "" {
			t.Errorf("%s: got %+v, typed %q", name, out, typedKeys(fx.f))
		}
	}
}

func TestImagesAreRefusedBeforeAnythingIsTyped(t *testing.T) {
	fx := makeImageFixture()
	many := make([]string, MaxConversationImages+1)
	for i := range many {
		many[i] = fmt.Sprintf("img%d", i)
	}
	for name, tc := range map[string]struct {
		ids    []string
		reason string
	}{
		"an id that is gone":   {[]string{"img1", "gone"}, InputReasonImageGone},
		"the same image twice": {[]string{"img1", "img1"}, InputReasonImageGone},
		"too many images":      {many, InputReasonImageTooMany},
		"an id that is a path": {[]string{"../../etc/passwd"}, InputReasonImageGone},
	} {
		out := imageSend(fx.updater(fx.agentDraws(firstNew)), "Look", tc.ids...)
		if out.Result != InputRefused || out.Reason != tc.reason || typedKeys(fx.f) != "" || out.MessageText == nil {
			t.Errorf("%s: got %+v, typed %q", name, out, typedKeys(fx.f))
		}
	}
	if out := convSend(convUpdater(fx.f), "x"); out.Result != InputSent {
		t.Fatal("a plain message is refused")
	}
	g := convTerm()
	if out := imageSend(convUpdater(g), "Look", "img1"); out.Reason != InputReasonImageGone || typedKeys(g) != "" {
		t.Fatalf("a terminal that keeps no images accepted one: %+v", out)
	}
}

func TestAPathThatCouldActAsAKeyIsNotTyped(t *testing.T) {
	for _, bad := range []string{
		"/c/b1/a\nb.png", "/c/b1/a\rb.png", "/c/b1/a\x1b[201~b.png", "/c/b1/a\x03b.png", "/c/b1/'a.png", `/c/b1/"a.png`,
		"/c/b1/$(x).png", "/c/b1/a;b.png", "/c/b1/a b\\.png", "/c/b1/\u202ea.png",
	} {
		fx := makeImageFixture()
		fx.paths["img1"] = bad
		out := imageSend(fx.updater(fx.agentDraws(firstNew)), "Look", "img1")
		if out.Result != InputRefused || out.Reason != InputReasonImageUnsafe || typedKeys(fx.f) != "" {
			t.Errorf("%q: got %+v, typed %q", bad, out, typedKeys(fx.f))
		}
	}
}

func TestAnImageDoesNotGoWithACommand(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(fx.agentDraws(firstNew)), "/compact", "img1")
	if out.Result != InputRefused || out.Reason != InputReasonImageCommand || typedKeys(fx.f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

// A message that starts with !, ends with a mention or is too long is refused with its images as without.
func TestWhatIsRefusedWithoutImagesIsRefusedWithThem(t *testing.T) {
	for text, reason := range map[string]string{
		"!ls":              InputReasonModeStart,
		"look at @src/app": InputReasonMentionEnd, strings.Repeat("x", MaxConversationText+1): InputReasonTooLong,
		"/nope now": InputReasonSlashStart,
	} {
		fx := makeImageFixture()
		out := imageSend(fx.updater(fx.agentDraws(firstNew)), text, "img1")
		if out.Result != InputRefused || out.Reason != reason || typedKeys(fx.f) != "" {
			t.Errorf("%.20q: got %+v, typed %q", text, out, typedKeys(fx.f))
		}
	}
}

func TestWithoutAKnownBaseNoPlaceholderCanBeToldFromAnOlderOne(t *testing.T) {
	fx := makeImageFixture()
	out := imageSend(fx.updater(fx.agentDraws(firstNew), func(env *Env) {
		env.ImageNumbers = noNumbers(errors.New("not readable"))
	}), "Look", "img1")
	// The fixture's run record does not say its start is known: the watch did not hear the run from its start.
	if out.Reason != InputReasonImageBase || typedKeys(fx.f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

// #3157: only a transcript still being read is worth sending again for. That refusal does not fall back on the numbers the
// watch saw, even when it heard the run from its start: a resumed session has older ones in the part not read.
func TestOnlyATranscriptStillBeingReadAsksToSendAgain(t *testing.T) {
	for _, c := range []struct {
		err          error
		reason, code string
		again        bool
	}{
		{companion.ErrImagesReading, InputReasonImageReading, "termupdate.conversation.image.reading", true},
		{errors.New("not readable"), InputReasonImageBase, "termupdate.conversation.image.base", false},
	} {
		fx := makeImageFixture()
		if c.again {
			fx.f.setRun(func(run *molten.AgentRunInfo) { run.StartKnown = true; run.Started = fx.watch.since + 1000 })
		}
		out := imageSend(fx.updater(fx.agentDraws(firstNew), func(env *Env) {
			env.ImageNumbers = noNumbers(c.err)
		}), "Look", "img1")
		if out.Result != InputRefused || out.Reason != c.reason || out.MessageText == nil || out.MessageText.Code != c.code || typedKeys(fx.f) != "" {
			t.Fatalf("%v: got %+v, typed %q", c.err, out, typedKeys(fx.f))
		}
		if strings.Contains(out.Message, "again") != c.again || strings.Contains(out.Message, "moment") {
			t.Errorf("%v: the words ask for what does not help: %q", c.err, out.Message)
		}
	}
}

// The read of the transcript ends early enough for an image and for what a refusal needs before the route's deadline.
func TestTheReadOfTheTranscriptLeavesTimeForTheImage(t *testing.T) {
	routeCtx, cancel := context.WithTimeout(context.Background(), imagesReserve+placeholderWaitMax+imageBaseBudget/2)
	defer cancel()
	routeEnd, _ := routeCtx.Deadline()
	fx := makeImageFixture()
	var end time.Time
	var bounded bool
	u := fx.updater(fx.agentDraws(firstNew), func(env *Env) {
		env.ImageNumbers = func(ctx context.Context, _ string, _ int64) (companion.ImageNumbers, error) {
			end, bounded = ctx.Deadline()
			return companion.ImageNumbers{Highest: fx.highest}, nil
		}
	})
	out := u.typeConversation(routeCtx, ConversationRequest{BlockId: "b1", Agent: "claude", Text: "Look", Images: []string{"img1"}})
	if out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
	if left := routeEnd.Sub(end); !bounded || left < imagesReserve+placeholderWaitMax {
		t.Fatalf("the read may last until %v before the route's deadline", left)
	}
}

// With the transcript unreadable but the whole run heard by the watch, the numbers it drew are the base.
func TestTheWatchAloneIsABaseWhenItHeardTheRunFromItsStart(t *testing.T) {
	fx := makeImageFixture()
	fx.f.setRun(func(run *molten.AgentRunInfo) { run.StartKnown = true; run.Started = fx.watch.since + 1000 })
	fx.watch.output("b1", []byte("[Image #1] [Image #2]"))
	out := imageSend(fx.updater(fx.agentDraws(3), func(env *Env) {
		env.ImageNumbers = noNumbers(errors.New("not readable"))
	}), "Look", "img1")
	if out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
}

func TestTheClearConfirmedKeyComesBeforeTheImages(t *testing.T) {
	fx := makeImageFixture()
	fx.f.state = AgentInputState{Known: true, Precise: true, Draft: true, Own: true, ShellKnown: true}
	u := fx.updater(fx.agentDraws(firstNew))
	out := u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "claude", Text: "Look", Images: []string{"img1"}, ClearConfirmed: true})
	if out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
	if got := typedKeys(fx.f); got != keys("\x03", pasteStart+imageDir+"img1.png"+pasteEnd, pasteStart+" Look"+pasteEnd, "\r") {
		t.Fatalf("typed %q", got)
	}
}

// A shell mode the watch could not rule out is left before the images, so no image path is pasted in it (#3094).
func TestTheShellModeIsLeftBeforeTheImages(t *testing.T) {
	fx := makeImageFixture()
	fx.f.state = AgentInputState{Known: true, Precise: true, Draft: true, Own: true}
	u := fx.updater(fx.agentDraws(firstNew))
	out := u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "claude", Text: "Look", Images: []string{"img1"}, ClearConfirmed: true})
	if out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
	if got := typedKeys(fx.f); got != keys("\x03", keyBackspace, pasteStart+imageDir+"img1.png"+pasteEnd, pasteStart+" Look"+pasteEnd, "\r") {
		t.Fatalf("typed %q", got)
	}
}

func TestEveryKeyOfTheImagePathIsOwn(t *testing.T) {
	fx := makeImageFixture()
	var told []string
	out := imageSend(fx.updater(fx.agentDraws(firstNew), func(env *Env) {
		env.ExpectOwn = func(blockId string, data []byte) func() {
			told = append(told, string(data))
			return func() {}
		}
	}), "Look", "img1", "img2")
	if out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
	if strings.Join(told, "|") != typedKeys(fx.f) {
		t.Fatalf("the watch was told %q of what was typed %q", told, typedKeys(fx.f))
	}
}

// #3097: the real trials sent "#3070 ..." and "&..." as messages of the session, and the developer settled # and & as
// ordinary starts: they are typed as they are, with no space in front.
func TestAMessageThatStartsWithHashOrAmpersandIsSentAsItIs(t *testing.T) {
	for _, text := range []string{"#note", "&task", "#3070 fix the title"} {
		f := convTerm()
		out := convSend(convUpdater(f), text)
		if out.Result != InputSent || typedKeys(f) != keys(pasteStart+text+pasteEnd, "\r") {
			t.Errorf("%q: got %+v, typed %q", text, out, typedKeys(f))
		}
	}
}

// The state of the leading-space change, which E5 decides: off, a message that starts with ! is refused whatever follows; on,
// it is typed with a space in front. Both are the same rule through modeStartText.
func TestAMessageThatStartsLikeAModeIsTypedWithASpaceOnlyWhenTheChangeIsOn(t *testing.T) {
	if ModeStartWithSpace {
		t.Fatal("the leading-space change is on before experiment E5 decided it")
	}
	for _, text := range []string{"!ls", "! git status"} {
		f := convTerm()
		out := convSend(convUpdater(f), text)
		if out.Result != InputRefused || out.Reason != InputReasonModeStart || typedKeys(f) != "" {
			t.Errorf("%q: got %+v, typed %q", text, out, typedKeys(f))
		}
		if got, ok := modeStartText(text, true); !ok || got != " "+text {
			t.Errorf("%q with the change on: %q %v", text, got, ok)
		}
		if got, ok := modeStartText(text, false); ok || got != "" {
			t.Errorf("%q with the change off: %q %v", text, got, ok)
		}
	}
}
