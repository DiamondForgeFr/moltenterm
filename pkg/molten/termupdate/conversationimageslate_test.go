// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// FR-CONV-003 (#3070), AC-7, review of #3092: what an image that the agent did not take, or took late, leaves in the prompt.
// The watch of these tests is the real one (imageFixture.live): it hears every key as the terminal's input path tells it.

func clearAndSend(u *Updater, text string, ids ...string) ConversationResult {
	return u.typeConversation(context.Background(), ConversationRequest{
		BlockId: "b1", Agent: "claude", Text: text, Images: ids, ClearConfirmed: true,
	})
}

// A placeholder that does not come in time leaves the prompt not known: the agent may still draw it, so the next message
// needs the writer's "clear and send" before anything is typed, and that gesture is what sends it.
func TestAfterAMissedImageThePromptIsNotKnownAndTheNextMessageNeedsTheGesture(t *testing.T) {
	fx := makeImageFixture()
	fx.prime()
	first := imageSend(fx.updater(fx.live(), fx.agentEchoes()), "Look", "img1")
	if first.Reason != InputReasonImageMissing || first.Typed || typedKeys(fx.f) != keys(pasteStart+imageDir+"img1.png"+pasteEnd, "\x03") {
		t.Fatalf("got %+v, typed %q", first, typedKeys(fx.f))
	}
	if fx.watch.state("b1").Known {
		t.Fatal("the prompt is known after a paste the agent did not take: a late placeholder would go unseen")
	}
	typed := typedKeys(fx.f)

	again := imageSend(fx.updater(fx.live(), fx.agentDraws(firstNew)), "Look again", "img1")
	if again.Result != InputRefused || again.Reason != InputReasonUnknownPrompt || again.Offer != OfferClear || typedKeys(fx.f) != typed {
		t.Fatalf("a message was typed over a prompt that may hold a late image: %+v, typed %q", again, typedKeys(fx.f))
	}

	sent := clearAndSend(fx.updater(fx.live(), fx.agentDraws(firstNew)), "Look again", "img1")
	if sent.Result != InputSent || !sent.Submitted {
		t.Fatalf("the gesture did not send it: %+v", sent)
	}
	want := typed + "|\x03|" + keys(pasteStart+imageDir+"img1.png"+pasteEnd, pasteStart+" Look again"+pasteEnd, "\r")
	if got := typedKeys(fx.f); got != want {
		t.Fatalf("typed %q, want %q", got, want)
	}
}

// The agent draws the placeholder after the clear: the number is content of the prompt that nobody typed, so the prompt is not
// known again, once the developer emptied it and it was known.
func TestAPlaceholderDrawnAfterTheClearLeavesThePromptNotKnown(t *testing.T) {
	fx := makeImageFixture()
	fx.prime()
	u := fx.updater(fx.live(), fx.agentEchoes())
	if out := imageSend(u, "Look", "img1"); out.Reason != InputReasonImageMissing {
		t.Fatalf("got %+v", out)
	}
	// Ctrl+C: Ctrl+U does not make a prompt the watch does not know empty (#3094).
	fx.watch.input("b1", []byte("\x03"))
	if !fx.watch.state("b1").Known {
		t.Fatal("setup: the prompt was not known once the developer emptied it")
	}
	fx.watch.output("b1", []byte(fmt.Sprintf("\x1b[2m[Image #%d]\x1b[0m ", firstNew)))
	typed := typedKeys(fx.f)
	out := imageSend(u, "Next message")
	if out.Result != InputRefused || out.Reason != InputReasonUnknownPrompt || typedKeys(fx.f) != typed {
		t.Fatalf("the next message was typed over a late placeholder: %+v, typed %q", out, typedKeys(fx.f))
	}
}

// Ctrl+C on a prompt that may be empty already arms the agent's exit: when nothing of the paste shows in the agent's output,
// MoltenTerm cannot tell what the paste left, so it presses nothing, says so, and offers the terminal.
func TestTheClearKeyIsNotPressedWhenWhatThePasteLeftCannotBeTold(t *testing.T) {
	fx := makeImageFixture()
	fx.prime()
	out := imageSend(fx.updater(fx.live()), "Look", "img1")
	if out.Result != InputRefused || out.Reason != InputReasonImageMissing || out.Typed || out.Pasted || out.Offer != OfferGoto || out.Submitted ||
		out.MessageText == nil || out.MessageText.Code != "termupdate.conversation.image.missingleft" {
		t.Fatalf("got %+v", out)
	}
	if got := typedKeys(fx.f); got != keys(pasteStart+imageDir+"img1.png"+pasteEnd) {
		t.Fatalf("a key was pressed on a prompt that may be empty: %q", got)
	}
	if fx.watch.state("b1").Known {
		t.Fatal("the prompt is known after a way out that left the paste in it")
	}
}

// The watch no longer sees the paste as the prompt's content when the developer emptied the prompt meanwhile: Ctrl+C would
// land on an empty prompt.
func TestTheClearKeyIsNotPressedOnAPromptThatWasEmptiedMeanwhile(t *testing.T) {
	fx := makeImageFixture()
	fx.prime()
	out := imageSend(fx.updater(fx.live(), fx.agentEchoes(), afterKey(pasteStart+"/", func() {
		fx.watch.input("b1", []byte("\x15"))
	})), "Look", "img1")
	if out.Reason != InputReasonImageMissing || out.MessageText == nil || out.MessageText.Code != "termupdate.conversation.image.missingleft" {
		t.Fatalf("got %+v", out)
	}
	if strings.Contains(typedKeys(fx.f), "\x03") {
		t.Fatalf("Ctrl+C was pressed on a prompt the developer emptied: %q", typedKeys(fx.f))
	}
}

// Every way out after a first image is pasted leaves what stays in the prompt recorded, so that a later message is never sent
// over it without the gesture.
func TestEveryWayOutAfterAFirstImageLeavesThePromptNotKnown(t *testing.T) {
	failing := func(match func(data string) bool) func(env *Env) {
		return func(env *Env) {
			send := env.SendInput
			env.SendInput = func(blockId string, data []byte) error {
				if match(string(data)) {
					return errors.New("the terminal is gone")
				}
				return send(blockId, data)
			}
		}
	}
	var dialog atomic.Bool
	for name, tc := range map[string]struct {
		images []string
		tweak  []func(fx *imageFixture) func(env *Env)
	}{
		"a dialog": {[]string{"img1"}, []func(fx *imageFixture) func(env *Env){
			func(fx *imageFixture) func(env *Env) { return afterKey(pasteStart+"/", func() { dialog.Store(true) }) },
			func(fx *imageFixture) func(env *Env) {
				return func(env *Env) { env.RequestInFlight = func(string) bool { return dialog.Load() } }
			},
		}},
		"a human's key": {[]string{"img1"}, []func(fx *imageFixture) func(env *Env){
			func(fx *imageFixture) func(env *Env) {
				return afterKey(pasteStart+"/", func() { fx.watch.input("b1", []byte("x")) })
			},
		}},
		"the agent starting to work": {[]string{"img1"}, []func(fx *imageFixture) func(env *Env){
			func(fx *imageFixture) func(env *Env) {
				return afterKey(pasteStart+"/", func() {
					fx.f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
				})
			},
		}},
		"a failure on the second image": {[]string{"img1", "img2"}, []func(fx *imageFixture) func(env *Env){
			func(fx *imageFixture) func(env *Env) { return fx.agentDraws(firstNew) },
			func(fx *imageFixture) func(env *Env) {
				return failing(func(data string) bool { return strings.Contains(data, "img2.jpg") })
			},
		}},
		"a placeholder that never comes": {[]string{"img1"}, []func(fx *imageFixture) func(env *Env){
			func(fx *imageFixture) func(env *Env) { return fx.agentEchoes() },
		}},
		"the text refused after the images": {[]string{"img1"}, []func(fx *imageFixture) func(env *Env){
			func(fx *imageFixture) func(env *Env) { return fx.agentDraws(firstNew) },
			func(fx *imageFixture) func(env *Env) {
				return failing(func(data string) bool { return strings.HasPrefix(data, pasteStart+" Look") })
			},
		}},
		"Enter refused after the images": {[]string{"img1"}, []func(fx *imageFixture) func(env *Env){
			func(fx *imageFixture) func(env *Env) { return fx.agentDraws(firstNew) },
			func(fx *imageFixture) func(env *Env) { return failing(func(data string) bool { return data == "\r" }) },
		}},
	} {
		dialog.Store(false)
		fx := makeImageFixture()
		fx.prime()
		tweaks := []func(env *Env){fx.live()}
		for _, mk := range tc.tweak {
			tweaks = append(tweaks, mk(fx))
		}
		out := imageSend(fx.updater(tweaks...), "Look", tc.images...)
		if out.Result == InputSent || out.Submitted {
			t.Errorf("%s: got %+v", name, out)
			continue
		}
		if fx.watch.state("b1").Known {
			t.Errorf("%s: the prompt is known after a way out that left images in it (%+v, typed %q)", name, out, typedKeys(fx.f))
		}
	}
}

// A message with no image, refused after its text was typed, keeps the rule it had: the next one empties its own text first.
func TestAMessageWithoutImagesLeavesThePromptKnown(t *testing.T) {
	fx := makeImageFixture()
	fx.prime()
	var dialog atomic.Bool
	out := imageSend(fx.updater(fx.live(), afterKey(pasteStart+"Look", func() { dialog.Store(true) }),
		func(env *Env) { env.RequestInFlight = func(string) bool { return dialog.Load() } }), "Look")
	if out.Result != InputRefused || !out.Typed || out.Pasted {
		t.Fatalf("got %+v", out)
	}
	if !fx.watch.state("b1").Known {
		t.Fatal("a refusal that has no image in it made the prompt not known")
	}
}

// The agent printed "[Image #400]" in an answer: with the transcript readable, the floor of the next image is the transcript's
// own number, and the image is taken.
func TestANumberThePrintedAnswerHoldsDoesNotRefuseTheNextImages(t *testing.T) {
	fx := makeImageFixture()
	fx.watch.output("b1", []byte("The agent says [Image #400] shows the cart."))
	if base, err := fx.updater().placeholderBase(context.Background(), "b1", &sendTrace{}); base.Above != firstNew-1 || len(base.From) != 1 || err != nil {
		t.Fatalf("base %+v, %v: a number the agent printed raised it", base, err)
	}
	out := imageSend(fx.updater(fx.agentDraws(firstNew)), "Look", "img1")
	if out.Result != InputSent || !out.Submitted {
		t.Fatalf("got %+v", out)
	}
	out = imageSend(fx.updater(fx.agentDraws(firstNew+1)), "And another", "img2")
	if out.Result != InputSent || !out.Submitted {
		t.Fatalf("the image that follows was refused: %+v", out)
	}
}

// An agent that prints numbers during the wait does not answer a paste: the rule that tells the printed from the drawn is that
// a number counts when it is the next one, or one of the two after it, above the one before, and drawn after the paste. A
// number far above, a number at or below what the session had, and a second number before the next paste count for nothing.
func TestNumbersThePrintedWaitHoldsDoNotAllowEnter(t *testing.T) {
	for name, printed := range map[string]string{
		"far above":                       fmt.Sprintf("[Image #%d]", firstNew+395),
		"above, out of reach":             fmt.Sprintf("[Image #%d] [Image #%d]", firstNew+10, firstNew+11),
		"the numbers the session had":     "[Image #1] [Image #2] [Image #3] [Image #4]",
		"words that look like one":        "[Image #x] [image #5] Image #5 [Image 5]",
		"a number split by a cursor move": fmt.Sprintf("[Image\x1b[3;1H #%d]", firstNew),
	} {
		fx := makeImageFixture()
		prints := func(env *Env) {
			send := env.SendInput
			env.SendInput = func(blockId string, data []byte) error {
				err := send(blockId, data)
				if err == nil && strings.HasPrefix(string(data), pasteStart+"/") {
					fx.watch.output(blockId, []byte(printed))
				}
				return err
			}
		}
		out := imageSend(fx.updater(prints), "Look", "img1")
		if out.Reason != InputReasonImageMissing || strings.Contains(typedKeys(fx.f), "\r") {
			t.Errorf("%s: got %+v, typed %q", name, out, typedKeys(fx.f))
		}
	}
}

// A second number drawn before the next paste is not that image's placeholder.
func TestOnePlaceholderIsNotTakenForTheNextImagesToo(t *testing.T) {
	fx := makeImageFixture()
	both := func(env *Env) {
		send := env.SendInput
		env.SendInput = func(blockId string, data []byte) error {
			err := send(blockId, data)
			if err == nil && strings.HasPrefix(string(data), pasteStart+"/") && strings.Contains(string(data), "img1") {
				fx.watch.output(blockId, []byte(fmt.Sprintf("[Image #%d] [Image #%d]", firstNew, firstNew+1)))
			}
			return err
		}
	}
	out := imageSend(fx.updater(both), "Look", "img1", "img2")
	if out.Reason != InputReasonImageMissing || strings.Contains(typedKeys(fx.f), "\r") {
		t.Fatalf("two images were taken with one placeholder each drawn for the first: %+v, typed %q", out, typedKeys(fx.f))
	}
}

// Ten images that each take almost their whole wait do not run past the route's deadline: the images' time ends first, with
// the time left to empty the prompt or to say what stays, and the message says that the time ran out.
func TestImagesThatAreSlowEndBeforeTheDeadlineAndTheClearStillHasItsTime(t *testing.T) {
	fx := makeImageFixture()
	ids := make([]string, 0, 10)
	for i := 1; i <= 10; i++ {
		id := fmt.Sprintf("img%d", i)
		fx.paths[id] = fmt.Sprintf("%simg%d.png", imageDir, i)
		ids = append(ids, id)
	}
	fx.prime()
	started := fx.f.now
	var pastes atomic.Int32
	count := func(env *Env) {
		send := env.SendInput
		env.SendInput = func(blockId string, data []byte) error {
			if strings.HasPrefix(string(data), pasteStart+"/") {
				pastes.Add(1)
			}
			return send(blockId, data)
		}
	}
	out := imageSend(fx.updater(fx.live(), fx.agentDrawsAfter(firstNew, placeholderWait-300*time.Millisecond), count), "Look at all of them", ids...)
	if out.Result != InputRefused || out.Reason != InputReasonImageMissing || out.Submitted || out.Typed ||
		out.MessageText == nil || out.MessageText.Code != "termupdate.conversation.image.slow" {
		t.Fatalf("got %+v", out)
	}
	if n := int(pastes.Load()); n < 2 || n >= len(ids) {
		t.Fatalf("%d images were pasted: the time of the images did not stop them, or stopped them at once", n)
	}
	if !strings.HasSuffix(typedKeys(fx.f), "\x03") {
		t.Fatalf("the pastes were left in the prompt: %q", typedKeys(fx.f))
	}
	if elapsed := fx.f.now.Sub(started); elapsed > imagesBudget+time.Second {
		t.Fatalf("the images took %s", elapsed)
	}
	if fx.watch.state("b1").Known {
		t.Fatal("the prompt is known after the pastes were emptied for a late image")
	}
}

// The images' time also ends before the deadline of the route that carries them.
func TestTheImagesTimeEndsBeforeTheRoutesDeadline(t *testing.T) {
	fx := makeImageFixture()
	fx.prime()
	ctx, cancel := context.WithTimeout(context.Background(), imagesReserve+2*time.Second)
	defer cancel()
	u := fx.updater(fx.live(), fx.agentDrawsAfter(firstNew, placeholderWait-300*time.Millisecond))
	end := u.imagesEnd(ctx)
	if room := end.Sub(fx.f.now); room > 2*time.Second || room < 0 {
		t.Fatalf("the images have %s, with only 2 s before the reserve", room)
	}
	expired, stop := context.WithTimeout(context.Background(), time.Second)
	defer stop()
	if room := u.imagesEnd(expired).Sub(fx.f.now); room != 0 {
		t.Fatalf("a deadline already within the reserve left %s for the images", room)
	}
}

// A big copy takes the agent longer to read: it gets more time than the small one before it is called missing.
func TestABigImageGetsALongerWait(t *testing.T) {
	dir := t.TempDir()
	big := filepath.Join(dir, "bigimage.png")
	if err := os.WriteFile(big, make([]byte, 3<<20), 0o600); err != nil {
		t.Fatal(err)
	}
	small := filepath.Join(dir, "smallimage.png")
	if err := os.WriteFile(small, make([]byte, 100), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, want := imageWait(big), placeholderWait+3*placeholderWaitPerMiB; got != want {
		t.Fatalf("a 3 MiB copy waits %s, want %s", got, want)
	}
	if got := imageWait(small); got != placeholderWait {
		t.Fatalf("a small copy waits %s", got)
	}
	if got := imageWait(filepath.Join(dir, "gone.png")); got != placeholderWait {
		t.Fatalf("a copy that is not there waits %s", got)
	}
	huge := filepath.Join(dir, "hugeimage.png")
	if err := os.WriteFile(huge, make([]byte, 30<<20), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := imageWait(huge); got != placeholderWaitMax {
		t.Fatalf("a huge copy waits %s, not the most of %s", got, placeholderWaitMax)
	}

	delay := placeholderWait + 2*time.Second
	for name, tc := range map[string]struct {
		path string
		sent bool
	}{"the big copy": {big, true}, "the small copy": {small, false}} {
		fx := makeImageFixture()
		fx.paths["img1"] = tc.path
		fx.prime()
		out := imageSend(fx.updater(fx.live(), fx.agentDrawsAfter(firstNew, delay)), "Look", "img1")
		if (out.Result == InputSent) != tc.sent {
			t.Errorf("%s: got %+v", name, out)
		}
	}
}
