// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3194: the numbers of the images are those of the agent's process, not of the session's file. A process that starts after a
// compaction may count from 1 again, long pastes take numbers too, and only a number the process cannot draw again answers a
// paste.

// resumedAfterCompaction is a process that loaded no image: the 325 of its session's file come before the last compaction.
func resumedAfterCompaction() *imageFixture {
	fx := makeImageFixture()
	fx.highest, fx.counters = 0, []int{0, 325}
	fx.prime()
	return fx
}

func TestAProcessThatCountsFromOneAgainTakesImages(t *testing.T) {
	fx := resumedAfterCompaction()
	out := imageSend(fx.updater(fx.live(), fx.agentDraws(1)), "Compare \uFFFC with \uFFFC", "img1", "img2")
	if out.Result != InputSent || !strings.Contains(typedKeys(fx.f), "Compare [Image #1] with [Image #2]") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
	if fmt.Sprint(out.ImageNumbers) != "[1 2]" {
		t.Fatalf("the window is told the numbers %v", out.ImageNumbers)
	}
}

// Whether the process goes on from the file's highest or from a number a summary names is not known: each is taken, and the
// number the summary names is not.
func TestAProcessMayCountOnFromANumberItsSummaryNames(t *testing.T) {
	for drawn, sent := range map[int]bool{1: true, 326: true, 403: true, 402: false, 320: false, 200: false} {
		fx := resumedAfterCompaction()
		fx.named, fx.counters = map[int]struct{}{402: {}}, []int{402, 325}
		out := imageSend(fx.updater(fx.live(), fx.agentDraws(drawn)), "Look", "img1")
		if (out.Result == InputSent) != sent || strings.Contains(typedKeys(fx.f), "\r") != sent {
			t.Errorf("%d: got %+v, typed %q", drawn, out, typedKeys(fx.f))
		}
	}
}

// Five long pastes since the last image took the numbers up to 9: their placeholders were drawn, whole or wrapped.
func TestLongPastesTakeTheNumbersOfImages(t *testing.T) {
	fx := makeImageFixture()
	for n := firstNew; n < firstNew+4; n++ {
		fx.watch.output("b1", []byte(fmt.Sprintf("> \x1b[2m[Pasted text #%d +8 lines]\x1b[0m", n)))
	}
	fx.watch.output("b1", []byte(fmt.Sprintf("> [Pasted text\r\n  #%d +12 lines]", firstNew+4)))
	fx.prime()
	if out := imageSend(fx.updater(fx.live(), fx.agentDraws(firstNew+5)), "Look", "img1"); out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
}

// A number far above the last image that nothing explains (long pastes the watch did not see) is refused once: the message sent
// again goes on from it.
func TestAJumpThatNothingExplainsIsRefusedOnce(t *testing.T) {
	fx := makeImageFixture()
	fx.prime()
	out := imageSend(fx.updater(fx.live(), fx.agentDraws(firstNew+5)), "Look", "img1")
	if out.Reason != InputReasonImageMissing || strings.Contains(typedKeys(fx.f), "\r") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
	if out := clearAndSend(fx.updater(fx.live(), fx.agentDraws(firstNew+6)), "Look", "img1"); out.Result != InputSent {
		t.Fatalf("sent again: %+v", out)
	}
}

// An agent that prints the placeholder of a long paste with a high number hides no number the counter really reached. One more
// number was taken before the message is sent again.
func TestAPrintedLongPasteDoesNotHideWhereTheCounterIs(t *testing.T) {
	fx := makeImageFixture()
	fx.watch.output("b1", []byte("it showed [Pasted text #900 +8 lines] then\r\n"))
	fx.prime()
	if out := imageSend(fx.updater(fx.live(), fx.agentDraws(firstNew+10)), "Look", "img1"); out.Reason != InputReasonImageMissing {
		t.Fatalf("got %+v", out)
	}
	if out := clearAndSend(fx.updater(fx.live(), fx.agentDraws(firstNew+12)), "Look", "img1"); out.Result != InputSent {
		t.Fatalf("sent again: %+v", out)
	}
}

// The loaded texts name 1 to 12, and the process starts again from 1: the first number is refused, and the ones that follow it
// paste after paste are taken, two in one message too.
func TestNumbersTheTextsNameAreRefusedOnce(t *testing.T) {
	fx := resumedAfterCompaction()
	fx.named = map[int]struct{}{}
	for n := 1; n <= 12; n++ {
		fx.named[n] = struct{}{}
	}
	if out := imageSend(fx.updater(fx.live(), fx.agentDraws(1)), "Look", "img1"); out.Reason != InputReasonImageMissing {
		t.Fatalf("got %+v", out)
	}
	if out := clearAndSend(fx.updater(fx.live(), fx.agentDraws(2)), "Look \uFFFC and \uFFFC", "img1", "img2"); out.Result != InputSent {
		t.Fatalf("sent again: %+v", out)
	}
	for n := 4; n <= 14; n++ {
		if out := imageSend(fx.updater(fx.live(), fx.agentDraws(n)), "Look", "img1"); out.Result != InputSent {
			t.Fatalf("%d: %+v", n, out)
		}
	}
}

// Only the number right after the only one the paste before drew is taken: a text drawn again shows several, or another one, and
// an image that was simply answered says nothing of a named number.
func TestANamedNumberOutOfStepIsRefused(t *testing.T) {
	named := map[int]struct{}{2: {}, 3: {}, 4: {}, 5: {}}
	for name, tc := range map[string]struct{ first, second string }{
		"a number was skipped":        {"[Image #2]", "[Image #4]"},
		"several drawn at first":      {"[Image #2] [Image #3]", "[Image #4]"},
		"another one drawn before it": {"[Image #2]", "[Image #5] [Image #3]"},
		"an image answered before":    {"[Image #1]", "[Image #2]"},
	} {
		fx := resumedAfterCompaction()
		fx.named = named
		draws := tc.first
		tweak := afterKey(pasteStart+"/", func() { fx.watch.output("b1", []byte(draws)) })
		imageSend(fx.updater(fx.live(), tweak), "Look", "img1")
		draws = tc.second
		if out := clearAndSend(fx.updater(fx.live(), tweak), "Look", "img1"); out.Result == InputSent {
			t.Errorf("%s: %+v", name, out)
		}
	}
}

// The first message of a new session holds an image: no transcript is written yet, and nothing was typed before.
func TestTheFirstMessageOfANewSessionMayHoldAnImage(t *testing.T) {
	fx := makeImageFixture()
	fx.highest = 0
	if out := imageSend(fx.updater(fx.live(), fx.agentDraws(1)), "Look", "img1"); out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
}

// The process drew an old #1 already, or holds a text that names it: that number again, while the image's own is awaited, is
// no answer, and the image's own is, once it comes.
func TestAnOldNumberDrawnAgainIsNoAnswer(t *testing.T) {
	for name, tc := range map[string]struct {
		setup func(fx *imageFixture)
		then  string
		sent  bool
	}{
		"drawn before":                {func(fx *imageFixture) { fx.redraws(1, 1); fx.prime() }, "", false},
		"named in a text":             {func(fx *imageFixture) { fx.named = map[int]struct{}{1: {}} }, "", false},
		"loaded with the session":     {func(fx *imageFixture) { fx.highest = 1 }, "", false},
		"drawn before, then its own":  {func(fx *imageFixture) { fx.redraws(1, 1); fx.prime() }, "[Image #2]", true},
		"named, then the image's own": {func(fx *imageFixture) { fx.named = map[int]struct{}{1: {}} }, "[Image #2]", true},
	} {
		fx := resumedAfterCompaction()
		tc.setup(fx)
		out := imageSend(fx.updater(fx.live(), afterKey(pasteStart+"/", func() {
			fx.watch.output("b1", []byte("[Image #1] an old message "+tc.then))
		})), "Look", "img1")
		if (out.Result == InputSent) != tc.sent || strings.Contains(typedKeys(fx.f), "\r") != tc.sent {
			t.Errorf("%s: got %+v, typed %q", name, out, typedKeys(fx.f))
		}
	}
}

// A person's own picture has a low number too in such a process: the 325 of the file say nothing of it.
func TestAPicturePastedInAProcessThatCountsFromOneAgainIsNoOldNumber(t *testing.T) {
	fx := resumedAfterCompaction()
	fx.watch.output("b1", []byte("> [Image #1]"))
	out := imageSend(fx.updater(fx.live(), fx.agentDraws(2)), "Look", "img1")
	if out.Reason != InputReasonUnknownPrompt || typedKeys(fx.f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(fx.f))
	}
}

// A new process forgets what the one before drew, counted and was told: it starts from its own transcript.
func TestANewProcessForgetsTheNumbersOfTheOneBefore(t *testing.T) {
	fx := longSession()
	fx.prime()
	if out := imageSend(fx.updater(fx.live(), fx.agentDraws(longSessionImages+1)), "Look", "img1"); out.Result != InputSent {
		t.Fatalf("before: %+v", out)
	}
	fx.f.setRun(func(run *molten.AgentRunInfo) { run.Started += 60_000; run.PidStartMs += 60_000; run.Pid++ })
	fx.highest, fx.counters = 0, []int{0, longSessionImages + 1}
	fx.watch.output("b1", []byte("> [Image #1]"))
	if st := fx.watch.state("b1"); st.ImageDoubt != 1 || st.Known {
		t.Fatalf("a picture of the new process is taken for an old number: %+v", st)
	}
	fx.watch.input("b1", []byte("\x03"))
	if out := imageSend(fx.updater(fx.live(), fx.agentDraws(2)), "Look", "img1"); out.Result != InputSent {
		t.Fatalf("after: %+v", out)
	}
}

// After /clear the same process may count from 1 again, or go on: both are taken.
func TestAfterAClearCommandTheNumbersStartAgainOrGoOn(t *testing.T) {
	for _, drawn := range []int{1, longSessionImages + 2} {
		fx := longSession()
		fx.prime()
		if out := imageSend(fx.updater(fx.live(), fx.agentDraws(longSessionImages+1)), "Look", "img1"); out.Result != InputSent {
			t.Fatalf("before: %+v", out)
		}
		fx.watch.input("b1", []byte("/clear\r"))
		fx.f.setRun(func(run *molten.AgentRunInfo) { run.SessionStartAt = run.Started + 5000 })
		fx.highest = 0
		if out := imageSend(fx.updater(fx.live(), fx.agentDraws(drawn)), "Look", "img1"); out.Result != InputSent {
			t.Errorf("%d: %+v", drawn, out)
		}
	}
}
