// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// #3194: a long session drawn again (resumed, resized, scrolled) shows the numbers of images its transcript holds already.
// They are no content of the prompt, so a prompt that is proven empty still takes a message at once.

const longSessionImages = 418

// longSession is a resumed session whose transcript holds longSessionImages images. Its watch is the real one, and wavesrv
// started a moment before the agent did.
func longSession() *imageFixture {
	fx := makeImageFixture()
	fx.highest = longSessionImages
	return fx
}

// redraws draws a part of the conversation again, as a resume, a resize or a scroll does.
func (fx *imageFixture) redraws(from int, to int) {
	for n := from; n <= to; n++ {
		fx.watch.output("b1", []byte(fmt.Sprintf("\x1b[2K> \x1b[2m[Image #%d]\x1b[0m look at this\r\n", n)))
	}
}

func TestAResumedSessionThatDrawsItsOldImagesAgainTakesAMessageAtOnce(t *testing.T) {
	fx := longSession()
	fx.redraws(300, longSessionImages)
	out := imageSend(fx.updater(fx.live(), fx.agentDraws(longSessionImages+1)), "Compare \uFFFC with \uFFFC", "img1", "img2")
	if out.Result != InputSent || !out.Submitted {
		t.Fatalf("got %+v", out)
	}
	if got := typedKeys(fx.f); !strings.Contains(got, "Compare [Image #419] with [Image #420]") || strings.Contains(got, "\x03") {
		t.Fatalf("typed %q", got)
	}
	// Scrolled further up since: numbers the watch never saw drawn.
	fx.redraws(1, 299)
	fx.highest = longSessionImages + 2
	if out := imageSend(fx.updater(fx.live(), fx.agentDraws(longSessionImages+3)), "And this one", "img3"); out.Result != InputSent {
		t.Fatalf("after a scroll: %+v", out)
	}
	fx.redraws(1, longSessionImages+3)
	if out := imageSend(fx.updater(fx.live()), "No image"); out.Result != InputSent {
		t.Fatalf("a text alone: %+v", out)
	}
}

// The agent outlived a restart of wavesrv: nothing proves its prompt empty, whatever its transcript holds, until a key does.
func TestASessionOlderThanTheWatchKeepsTheGestureUntilItsPromptIsSeenEmptied(t *testing.T) {
	fx := longSession()
	fx.f.setRun(func(run *molten.AgentRunInfo) { run.PidStartMs = fx.watch.since - 60_000 })
	fx.redraws(300, longSessionImages)
	u := fx.updater(fx.live(), fx.agentDraws(longSessionImages+1))
	out := imageSend(u, "Look", "img1")
	if out.Reason != InputReasonUnknownPrompt || out.Offer != OfferClear || typedKeys(fx.f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
	fx.watch.input("b1", []byte("\r"))
	fx.redraws(1, 299)
	if out := imageSend(u, "Look", "img1"); out.Result != InputSent {
		t.Fatalf("after the developer's Enter: %+v", out)
	}
}

// agentRedrawsOnClear makes the agent answer a Ctrl+C as it does at rest: the end of the conversation again, an empty prompt and
// the words that say a second one leaves it.
func (fx *imageFixture) agentRedrawsOnClear() func(env *Env) {
	return afterKey("\x03", func() { fx.redrawsAfterClear() })
}

func (fx *imageFixture) redrawsAfterClear() {
	fx.redraws(200, longSessionImages)
	fx.watch.output("b1", []byte("\x1b[2K> \r\n  Press Ctrl-C again to exit"))
}

// What the developer saw (#3194), from the start: a session the watch did not see begin, its old numbers drawn, a first refusal
// for a prompt nothing proves empty, then the clear, and the same message with the same images. The clear is the view's own or a
// key in the terminal, and the agent draws its old numbers again after it. The second send goes through, with one Ctrl+C in all.
func TestAfterTheClearTheSameMessageWithItsImagesGoesThrough(t *testing.T) {
	images := []string{"img1", "img2", "img3"}
	for name, tc := range map[string]struct {
		clear func(fx *imageFixture)
		send  func(u *Updater, text string, ids ...string) ConversationResult
		first string
	}{
		"the view's own": {func(*imageFixture) {}, clearAndSend, "\x03|" + keyBackspace + "|"},
		"a Ctrl+C in the terminal": {func(fx *imageFixture) {
			fx.watch.input("b1", []byte("\x03"))
			fx.redrawsAfterClear()
		}, imageSend, keyBackspace + "|"},
	} {
		fx := longSession()
		fx.f.setRun(func(run *molten.AgentRunInfo) { run.PidStartMs = fx.watch.since - 60_000 })
		fx.redraws(300, longSessionImages)
		var lines []string
		u := fx.updater(fx.live(), fx.agentDraws(longSessionImages+1), fx.agentRedrawsOnClear(), logged(&lines))
		refusal := imageSend(u, "Compare them", images...)
		if refusal.Reason != InputReasonUnknownPrompt || refusal.Offer != OfferClear || refusal.Typed || refusal.Pasted || typedKeys(fx.f) != "" {
			t.Errorf("%s: first %+v, typed %q", name, refusal, typedKeys(fx.f))
			continue
		}
		tc.clear(fx)
		out := tc.send(u, "Compare them", images...)
		if out.Result != InputSent || !out.Submitted {
			t.Errorf("%s: second %+v, logged %q", name, out, lines)
			continue
		}
		want := tc.first + keys(pasteStart+imageDir+"img1.png"+pasteEnd, " ", pasteStart+imageDir+"img2.jpg"+pasteEnd, " ",
			pasteStart+imageDir+"img3.webp"+pasteEnd, pasteStart+" Compare them"+pasteEnd, "\r")
		if got := typedKeys(fx.f); got != want {
			t.Errorf("%s: typed %q, want %q", name, got, want)
		}
		if st := fx.watch.state("b1"); !st.Known || st.Own || st.Foreign || st.ImageDoubt != 0 {
			t.Errorf("%s: the prompt after it is %+v", name, st)
		}
		if floor, _ := fx.watch.placeholderFloor("b1", longSessionImages, true); floor != longSessionImages+len(images) {
			t.Errorf("%s: floor %d", name, floor)
		}
	}
}

// An Escape alone empties nothing: the same refusal, with the same way out, and never one about the images.
func TestAnEscapeInTheTerminalDoesNotProveThePromptEmpty(t *testing.T) {
	fx := longSession()
	fx.f.setRun(func(run *molten.AgentRunInfo) { run.PidStartMs = fx.watch.since - 60_000 })
	fx.redraws(300, longSessionImages)
	u := fx.updater(fx.live(), fx.agentDraws(longSessionImages+1), fx.agentRedrawsOnClear())
	fx.watch.input("b1", []byte("\x1b"))
	out := imageSend(u, "Look", "img1")
	if out.Reason != InputReasonUnknownPrompt || out.Offer != OfferClear || typedKeys(fx.f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
	if out := clearAndSend(u, "Look", "img1"); out.Result != InputSent {
		t.Fatalf("the gesture: %+v", out)
	}
}

// A person who goes back to an earlier message has it in the prompt again, with its images, whose numbers the transcript holds:
// the Enter that chose it emptied nothing, so it is never sent with the next message.
func TestAnEarlierMessagePutBackInThePromptKeepsItNotKnown(t *testing.T) {
	for name, opens := range map[string][]string{"two Escapes": {"\x1b", "\x1b"}, "the command": {"/rewind\r"}} {
		fx := longSession()
		fx.watch.input("b1", []byte("\r"))
		for _, data := range opens {
			fx.watch.input("b1", []byte(data))
		}
		fx.watch.input("b1", []byte("\x1b[A"))
		fx.watch.input("b1", []byte("\r"))
		fx.redraws(300, 300)
		// The agent's own footer: its prompt is back.
		fx.watch.output("b1", []byte("  ? for shortcuts"))
		if st := fx.watch.state("b1"); st.Menu || st.Known || st.ImageDoubt != 0 {
			t.Errorf("%s: the prompt that holds the earlier message is %+v", name, st)
		}
		out := imageSend(fx.updater(fx.live(), fx.agentDraws(longSessionImages+1)), "Look", "img1")
		if out.Reason != InputReasonUnknownPrompt || typedKeys(fx.f) != "" {
			t.Errorf("%s: got %+v, typed %q", name, out, typedKeys(fx.f))
		}
		fx.watch.input("b1", []byte("\r"))
		if !fx.watch.state("b1").Known {
			t.Errorf("%s: the prompt is not known once the message was sent", name)
		}
	}
}

// Every way to that list: another name of the command, a prefix that Enter completes, a digit that moves in the list.
func TestEveryWayToTheListOfEarlierMessagesKeepsThePromptNotKnown(t *testing.T) {
	for name, keys := range map[string][]string{
		"the other name": {"/checkpoint\r", "\r"}, "a prefix": {"/rew\r", "\r"}, "a digit": {"\x1b", "\x1b", "2", "\r"},
	} {
		fx := longSession()
		fx.watch.input("b1", []byte("\r"))
		for _, data := range keys {
			fx.watch.input("b1", []byte(data))
		}
		if st := fx.watch.state("b1"); st.Known {
			t.Errorf("%s: %+v", name, st)
		}
	}
}

// Two Escapes that opened no list, or one the person left: the message typed after them is a message, and its Enter empties the
// prompt.
func TestAMessageTypedAfterTwoEscapesLeavesThePromptKnown(t *testing.T) {
	fx := longSession()
	fx.watch.input("b1", []byte("\r"))
	for _, data := range []string{"\x1b", "\x1b", "h", "i", "\r"} {
		fx.watch.input("b1", []byte(data))
	}
	fx.watch.output("b1", []byte("  ? for shortcuts"))
	if out := imageSend(fx.updater(fx.live(), fx.agentDraws(longSessionImages+1)), "Look", "img1"); out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
}

// Ctrl+U at the start of the line deletes nothing: the picture a person pasted is still there.
func TestCtrlUDoesNotProveAPromptWithAPastedPictureEmpty(t *testing.T) {
	fx := longSession()
	fx.watch.input("b1", []byte("\r"))
	fx.watch.output("b1", []byte(fmt.Sprintf("> [Image #%d]", longSessionImages+1)))
	fx.watch.input("b1", []byte("\x1b[H"))
	fx.watch.input("b1", []byte("\x15"))
	out := imageSend(fx.updater(fx.live(), fx.agentDraws(longSessionImages+2)), "Look", "img1")
	if out.Reason != InputReasonUnknownPrompt || typedKeys(fx.f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

// /clear starts another session in the same run: a picture a person pastes there has a low number, which the transcript before
// it held. 2 was drawn before the /clear too.
func TestAPicturePastedAfterAClearCommandIsNoOldNumber(t *testing.T) {
	fx := longSession()
	fx.watch.input("b1", []byte("\r"))
	fx.redraws(1, 3)
	u := fx.updater(fx.live(), fx.agentDraws(longSessionImages+1))
	if out := imageSend(u, "Look", "img1"); out.Result != InputSent {
		t.Fatalf("before: %+v", out)
	}
	sent := typedKeys(fx.f)
	fx.watch.input("b1", []byte("/clear\r"))
	fx.f.setRun(func(run *molten.AgentRunInfo) { run.SessionStartAt = run.Started + 5000 })
	fx.highest = 0
	fx.watch.input("b1", []byte("\x03"))
	fx.watch.output("b1", []byte("> [Image #2]"))
	out := imageSend(u, "Look again", "img2")
	if out.Reason != InputReasonUnknownPrompt || typedKeys(fx.f) != sent {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

// A compaction reports a start as /clear does, in the same transcript: its old numbers drawn again refuse nothing.
func TestACompactionDoesNotMakeOldNumbersADoubt(t *testing.T) {
	fx := longSession()
	fx.redraws(300, longSessionImages)
	u := fx.updater(fx.live(), fx.agentDraws(longSessionImages+1))
	if out := imageSend(u, "Look", "img1"); out.Result != InputSent {
		t.Fatalf("before: %+v", out)
	}
	fx.highest = longSessionImages + 1
	fx.f.setRun(func(run *molten.AgentRunInfo) { run.SessionStartAt = run.Started + 5000 })
	fx.redraws(300, longSessionImages+1)
	if out := imageSend(fx.updater(fx.live(), fx.agentDraws(longSessionImages+2)), "Look again", "img2"); out.Result != InputSent {
		t.Fatalf("after: %+v", out)
	}
}

// What a transcript held says nothing of the numbers of the session that follows in the same process.
func TestAnotherSessionOfTheSameProcessStartsWithNoNumberHeld(t *testing.T) {
	fx := longSession()
	fx.f.setRun(func(run *molten.AgentRunInfo) { run.Pid = 42 })
	fx.watch.input("b1", []byte("\r"))
	fx.watch.placeholdersHeld("b1", longSessionImages)
	fx.redraws(2, 2)
	if !fx.watch.state("b1").Known {
		t.Fatal("a number the transcript holds made the prompt not known")
	}
	fx.f.setRun(func(run *molten.AgentRunInfo) { run.Started += 1000 })
	fx.redraws(3, 3)
	if st := fx.watch.state("b1"); st.Known || st.ImageDoubt != 3 {
		t.Fatalf("a number of the new session is taken for an old one: %+v", st)
	}
}

// A number above what the transcript holds may be a picture a person pasted, or a late one of MoltenTerm's: it keeps the prompt
// not known, and so does one the transcript cannot be asked about.
func TestANumberTheTranscriptDoesNotHoldKeepsThePromptNotKnown(t *testing.T) {
	for name, tc := range map[string]struct {
		drawn   int
		max     func(fx *imageFixture) (int, error)
		reason  string
		message string
	}{
		"the next number":          {longSessionImages + 1, func(fx *imageFixture) (int, error) { return fx.highest, nil }, InputReasonUnknownPrompt, "Look"},
		"a number far above":       {900, func(fx *imageFixture) (int, error) { return fx.highest, nil }, InputReasonUnknownPrompt, "Look"},
		"an unreadable transcript": {12, func(*imageFixture) (int, error) { return 0, errors.New("not readable") }, InputReasonUnknownPrompt, "Look"},
		"one still being read":     {12, func(*imageFixture) (int, error) { return 0, companion.ErrImagesReading }, InputReasonImageReading, "Look"},
	} {
		fx := longSession()
		fx.redraws(tc.drawn, tc.drawn)
		fx.redraws(7, 7)
		out := imageSend(fx.updater(fx.live(), fx.agentDraws(longSessionImages+1), func(env *Env) {
			env.ImageMax = func(context.Context, string) (int, error) { return tc.max(fx) }
		}), tc.message, "img1")
		if out.Result != InputRefused || out.Reason != tc.reason || typedKeys(fx.f) != "" {
			t.Errorf("%s: got %+v, typed %q", name, out, typedKeys(fx.f))
		}
	}
}
