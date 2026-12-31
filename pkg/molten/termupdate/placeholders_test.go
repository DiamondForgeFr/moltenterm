// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// FR-CONV-003 (#3070), AC-7: what the input watch counts as the agent's placeholder for an image MoltenTerm pasted. Only
// what is drawn after that image's own paste, above the number before it and not far above it, counts, and one number answers
// one paste. A number drawn when no paste waits for it makes the prompt not known.

func placeholderWatch() *inputWatch {
	// The run began after the watch did, so the watch heard it from its start.
	run := molten.AgentRunInfo{BlockId: "b1", Agent: molten.AgentIdClaude, Running: true, Started: time.Now().UnixMilli() + 60_000, StartKnown: true}
	return makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return run, true }, func(string) bool { return true })
}

// above is the base of a session whose images go up to n.
func above(n int) PlaceholderBase {
	return PlaceholderBase{Above: n, From: []int{n}}
}

// emptied tells the watch the prompt of "b1" was seen emptied (Enter).
func emptied(w *inputWatch) {
	w.input("b1", []byte("\r"))
}

func TestOnlyNumbersAboveTheBaseCountForAnArmedWatch(t *testing.T) {
	w := placeholderWatch()
	pw := w.watchPlaceholders("b1", above(4))
	defer pw.Release()
	pw.Expect("a1")
	for _, drawn := range []string{"[Image #1] [Image #4]", "[Image #2]"} {
		w.output("b1", []byte(drawn))
	}
	if pw.Seen() != 0 {
		t.Fatalf("an older placeholder counted: %d", pw.Seen())
	}
	w.output("b1", []byte("... [Image #5] ..."))
	if pw.Seen() != 1 {
		t.Fatalf("a new placeholder did not count: %d", pw.Seen())
	}
	w.output("b1", []byte("[Image #5] again, after a redraw"))
	if pw.Seen() != 1 {
		t.Fatalf("the same number counted twice: %d", pw.Seen())
	}
	pw.Expect("a2")
	w.output("b1", []byte("[Image #6]"))
	if pw.Seen() != 2 {
		t.Fatalf("got %d", pw.Seen())
	}
}

// One number answers one paste: a second number drawn before the next paste is not the next image's placeholder, so that an
// agent that prints the numbers ahead cannot answer a paste that was not made, nor when it draws them again after it (#3194).
func TestOneNumberAnswersOnePaste(t *testing.T) {
	w := placeholderWatch()
	pw := w.watchPlaceholders("b1", above(4))
	defer pw.Release()
	pw.Expect("a1")
	w.output("b1", []byte("[Image #5] [Image #6] [Image #7]"))
	if pw.Seen() != 1 {
		t.Fatalf("one paste was answered %d times", pw.Seen())
	}
	pw.Expect("a2")
	w.output("b1", []byte("[Image #6]"))
	if pw.Seen() != 1 {
		t.Fatalf("a number drawn before the paste answered it: %d", pw.Seen())
	}
	w.output("b1", []byte("[Image #8]"))
	if pw.Seen() != 2 {
		t.Fatalf("the second paste's own number did not count: %d", pw.Seen())
	}
}

// What the agent printed in an answer, far above the session's numbers, neither answers a paste nor raises what later images
// must be above.
func TestANumberFarAboveTheOthersIsNotAnAnswer(t *testing.T) {
	w := placeholderWatch()
	pw := w.watchPlaceholders("b1", above(4))
	defer pw.Release()
	pw.Expect("a1")
	w.output("b1", []byte("The agent says [Image #400] shows a cart."))
	if pw.Seen() != 0 {
		t.Fatalf("a printed number far above counted: %d", pw.Seen())
	}
	w.output("b1", []byte("[Image #5]"))
	if pw.Seen() != 1 {
		t.Fatalf("the real placeholder did not count after a printed one: %d", pw.Seen())
	}
	if drawn, own, _ := w.highestPlaceholder("b1"); drawn != 400 || own != 5 {
		t.Fatalf("drawn %d, own %d: only what answered a paste is the session's own number", drawn, own)
	}
}

func TestAnUnarmedWatchCountsNothingButKeepsTheNumbers(t *testing.T) {
	w := placeholderWatch()
	pw := w.watchPlaceholders("b1", above(0))
	pw.Expect("a1")
	pw.Release()
	w.output("b1", []byte("[Image #3] and [Image #7]"))
	if pw.Seen() != 0 {
		t.Fatalf("a released watch counted: %d", pw.Seen())
	}
	if drawn, own, heard := w.highestPlaceholder("b1"); drawn != 7 || own != 0 || !heard {
		t.Fatalf("drawn %d, own %d, heard %v", drawn, own, heard)
	}
	// A watch that did not hear the run from its start says so: a number it did not hear may be higher.
	w.since = time.Now().UnixMilli() + 3_600_000
	if _, _, heard := w.highestPlaceholder("b1"); heard {
		t.Fatal("the watch took a run it did not hear for one it did")
	}
}

func TestAPlaceholderSplitBetweenTwoChunksCounts(t *testing.T) {
	w := placeholderWatch()
	pw := w.watchPlaceholders("b1", above(0))
	defer pw.Release()
	pw.Expect("a1")
	w.output("b1", []byte("> [Ima"))
	if pw.Seen() != 0 {
		t.Fatalf("half a placeholder counted: %d", pw.Seen())
	}
	w.output("b1", []byte("ge #2] hello"))
	if pw.Seen() != 1 {
		t.Fatalf("got %d", pw.Seen())
	}
}

// The end kept between chunks is the end of what was joined, not of the last chunk: three small chunks, or a style that two
// chunks split, make one placeholder.
func TestAPlaceholderDrawnInManySmallChunksCounts(t *testing.T) {
	for name, chunks := range map[string][]string{
		"single letters":        {"[", "I", "m", "a", "g", "e", " ", "#", "1", "2", "]"},
		"three chunks":          {"[Im", "age ", "#12]"},
		"a style split":         {"[Image #12\x1b[0", "m]"},
		"a style split earlier": {"x [Im", "age\x1b[", "1m #12", "\x1b[22m]"},
		"a wrap split":          {"[Image\r", "\n  #1", "2]"},
	} {
		w := placeholderWatch()
		pw := w.watchPlaceholders("b1", above(10))
		pw.Expect("a1")
		for _, c := range chunks {
			w.output("b1", []byte(c))
		}
		if pw.Seen() != 1 {
			t.Errorf("%s: got %d", name, pw.Seen())
		}
		if drawn, _, _ := w.highestPlaceholder("b1"); drawn != 12 {
			t.Errorf("%s: the number read is %d", name, drawn)
		}
		pw.Release()
	}
}

// What was drawn in two places of the screen is not one placeholder: a cursor move or an erase between its parts is a
// separator. A move of one column to the right is how a space may be drawn.
func TestACursorMoveBetweenTwoPlacesIsNotPartOfAPlaceholder(t *testing.T) {
	for name, tc := range map[string]struct {
		drawn string
		want  int
	}{
		"a move to another line":   {"[Image\x1b[5;1H #3]", 0},
		"an erase of the line":     {"[Image\x1b[2K #3]", 0},
		"a move to a column":       {"[Image #\x1b[20G3]", 0},
		"a move up":                {"[Image #\x1b[A3]", 0},
		"a saved cursor restored":  {"[Image\x1b8 #3]", 0},
		"a carriage return":        {"[Image\r #3]", 0},
		"a backspace":              {"[Image \b#3]", 0},
		"a wide move to the right": {"[Image\x1b[9C#3]", 0},
		"one column to the right":  {"[Image\x1b[1C#3]", 1},
		"one column, bare":         {"[Image\x1b[C#3]", 1},
		"colours":                  {"\x1b[1m[Image\x1b[0m\x1b[38;5;214m #3\x1b[0m]", 1},
		"a title":                  {"[Image\x1b]0;a title\x07 #3]", 1},
		// #3194: the agent wraps a line at the space.
		"the end of a line":                     {"[Image\r\n#3]", 1},
		"the end of a line, the next indented":  {"[Image \x1b[0m\r\n\x1b[2m  #3]", 1},
		"the rest of the line erased, then cut": {"[Image\x1b[K\r\n  #3]", 1},
		"a wrap and a move to another place":    {"[Image\r\n\x1b[7;4H#3]", 0},
		"two lines between":                     {"[Image\r\n\r\n#3]", 0},
		"a line feed alone":                     {"[Image\n#3]", 0},
		"cut inside the number":                 {"[Image #1\r\n3]", 0},
		"another text on the next line":         {"[Image\r\n> #3]", 0},
	} {
		w := placeholderWatch()
		pw := w.watchPlaceholders("b1", above(0))
		pw.Expect("a1")
		w.output("b1", []byte(tc.drawn))
		if pw.Seen() != tc.want {
			t.Errorf("%s: %q counted %d, want %d", name, tc.drawn, pw.Seen(), tc.want)
		}
		pw.Release()
	}
}

func TestAPlaceholderInStylesCounts(t *testing.T) {
	w := placeholderWatch()
	pw := w.watchPlaceholders("b1", above(0))
	defer pw.Release()
	pw.Expect("a1")
	w.output("b1", []byte("\x1b[2K\x1b[1G\x1b[38;5;214m[Image #3]\x1b[0m \x1b[7m \x1b[0m"))
	if pw.Seen() != 1 {
		t.Fatalf("got %d", pw.Seen())
	}
}

func TestWhatIsNotAPlaceholderDoesNotCount(t *testing.T) {
	w := placeholderWatch()
	pw := w.watchPlaceholders("b1", above(0))
	defer pw.Release()
	pw.Expect("a1")
	for _, drawn := range []string{
		"[Image #]", "[Image #x]", "[image #4]", "Image #5", "[Image 6]", "[Image #0]", "[Image #12345678]",
		"[Image  #7]", "(Image #8)", "[Image #9",
	} {
		w.output("b1", []byte(drawn))
	}
	if pw.Seen() != 0 {
		t.Fatalf("counted %d", pw.Seen())
	}
}

func TestEachTerminalHasItsOwnCount(t *testing.T) {
	w := placeholderWatch()
	a := w.watchPlaceholders("a", above(0))
	defer a.Release()
	b := w.watchPlaceholders("b", above(0))
	defer b.Release()
	a.Expect("a1")
	b.Expect("b1")
	w.output("a", []byte("[Image #1]"))
	if a.Seen() != 1 || b.Seen() != 0 {
		t.Fatalf("a %d, b %d", a.Seen(), b.Seen())
	}
}

func TestReleasingAWatchLeavesTheOthersArmed(t *testing.T) {
	w := placeholderWatch()
	a := w.watchPlaceholders("a", above(0))
	b := w.watchPlaceholders("b", above(0))
	defer b.Release()
	b.Expect("b1")
	a.Release()
	a.Release()
	if len(w.holders) != 1 {
		t.Fatalf("holders %d", len(w.holders))
	}
	w.output("b", []byte("[Image #1]"))
	if b.Seen() != 1 {
		t.Fatalf("got %d", b.Seen())
	}
}

// A number drawn when no paste waits for it is content of the prompt that nobody typed (a late placeholder, a picture a
// human pasted): the prompt is not known until it is seen emptied. A number the watch saw before, as a redraw shows it, is not.
func TestANumberDrawnWithNoPasteWaitingMakesThePromptNotKnown(t *testing.T) {
	w := placeholderWatch()
	emptied(w)
	if !w.state("b1").Known {
		t.Fatal("the prompt was not known after Enter")
	}
	w.output("b1", []byte("[Image #5]"))
	if w.state("b1").Known {
		t.Fatal("a placeholder nobody waited for left the prompt known")
	}
	w.input("b1", []byte("\x03"))
	if !w.state("b1").Known {
		t.Fatal("the prompt was not known again once it was seen emptied")
	}
	w.output("b1", []byte("a redraw: [Image #5]"))
	if !w.state("b1").Known {
		t.Fatal("a redrawn number that was seen before made the prompt not known")
	}
	w.output("b1", []byte("no number at all, and \x1b[2K a cursor move"))
	if !w.state("b1").Known {
		t.Fatal("output without a placeholder made the prompt not known")
	}
}

// What answered a paste is not content nobody expected, but once the way out of the message is taken the prompt is recorded
// as not known (typeImages), and a late number after that is caught by the same rule.
func TestAPlaceholderAfterTheWatchWasReleasedIsLate(t *testing.T) {
	w := placeholderWatch()
	emptied(w)
	pw := w.watchPlaceholders("b1", above(4))
	pw.Expect("a1")
	pw.Release()
	w.input("b1", []byte("\x03"))
	if !w.state("b1").Known {
		t.Fatal("setup")
	}
	w.output("b1", []byte("[Image #5]"))
	if w.state("b1").Known {
		t.Fatal("a late placeholder, drawn once nothing waited for it, left the prompt known")
	}
}

func TestAnAnswerToAPasteDoesNotMakeThePromptNotKnown(t *testing.T) {
	w := placeholderWatch()
	emptied(w)
	pw := w.watchPlaceholders("b1", above(4))
	defer pw.Release()
	pw.Expect("a1")
	w.output("b1", []byte("[Image #5]"))
	if !w.state("b1").Known {
		t.Fatal("the placeholder of a paste that waited for it made the prompt not known")
	}
}

func TestPromptUnknownLasts(t *testing.T) {
	w := placeholderWatch()
	emptied(w)
	w.promptUnknown("b1")
	if w.state("b1").Known {
		t.Fatal("still known")
	}
	// Ctrl+U empties one line of a prompt the watch no longer knows, which may hold more (#3094): Ctrl+C empties it whole.
	w.input("b1", []byte("\x15"))
	if w.state("b1").Known {
		t.Fatal("Ctrl+U made a prompt that may hold several lines known")
	}
	w.input("b1", []byte("\x03"))
	if !w.state("b1").Known {
		t.Fatal("not known again after the prompt was emptied")
	}
}

// Landed: what was pasted shows in the output, whole or wrapped on the screen, or a number that is not the answer was drawn.
func TestWhatThePasteLeftInThePromptShowsInTheOutput(t *testing.T) {
	for name, tc := range map[string]struct {
		drawn string
		want  bool
	}{
		"nothing":                 {"", false},
		"something else":          {"> hello\n", false},
		"the name echoed":         {"> /cache/conversation-images/b1/a1b2c3d4e5f6.png", true},
		"the name wrapped":        {"> /cache/conversation-images/b1/a1b2c3\n  \x1b[2m│\x1b[0m d4e5f6.png", true},
		"a number above the base": {"[Image #400]", true},
		"a number at the base":    {"[Image #4]", false},
	} {
		w := placeholderWatch()
		pw := w.watchPlaceholders("b1", above(4))
		pw.Expect("a1b2c3d4e5f6")
		if tc.drawn != "" {
			w.output("b1", []byte(tc.drawn))
		}
		if got := pw.Landed(); got != tc.want {
			t.Errorf("%s: landed %v, want %v", name, got, tc.want)
		}
		pw.Release()
	}
	w := placeholderWatch()
	pw := w.watchPlaceholders("b1", above(4))
	defer pw.Release()
	pw.Expect("a1b2c3d4e5f6")
	w.output("b1", []byte("[Image #5]"))
	if !pw.Landed() {
		t.Error("a counted placeholder is a paste that landed")
	}
}

func TestTheEndKeptBetweenChunksIsBounded(t *testing.T) {
	w := placeholderWatch()
	w.output("b1", []byte("[ "+strings.Repeat("x", 4*placeholderTail)))
	if got := len(w.tails["b1"]); got != 0 {
		t.Fatalf("an old open bracket far from the end is kept: %d bytes", got)
	}
	w.output("b1", []byte("[Image"))
	if got := string(w.tails["b1"]); got != "[Image" {
		t.Fatalf("tail %q", got)
	}
	w.output("b1", []byte(" #1] done"))
	if got := len(w.tails["b1"]); got != 0 {
		t.Fatalf("a finished placeholder is kept: %d bytes", got)
	}
}

func TestImagePathsAreTypedInTheFormATerminalDropsThem(t *testing.T) {
	for path, want := range map[string]string{
		"/cache/conversation-images/b1/a.png":              "/cache/conversation-images/b1/a.png",
		"/Users/me/Library/Application Support/x/b1/a.png": `/Users/me/Library/Application\ Support/x/b1/a.png`,
		"/home/mé/cache_1/b1/0123456789abcdef.webp":        "/home/mé/cache_1/b1/0123456789abcdef.webp",
		"/a/b+c,d@e=f~g:h/i.gif":                           "/a/b+c,d@e=f~g:h/i.gif",
	} {
		if got, ok := typedImagePath(path); !ok || got != want {
			t.Errorf("%q: got %q %v", path, got, ok)
		}
	}
}

// What is typed for an image cannot hold a character that acts as a key, a line, a quote or a shell word.
func TestAnImagePathWithACharacterThatCouldActIsNotTyped(t *testing.T) {
	for _, bad := range []string{
		"", "/a/b\nc.png", "/a/b\rc.png", "/a/b\x1bc.png", "/a/b\x03c.png", "/a/b\x15c.png", "/a/b\x7fc.png", "/a/b\tc.png",
		"/a/b\x00c.png", "/a/'b.png", `/a/"b.png`, `/a/b\c.png`, "/a/`b`.png", "/a/$HOME.png", "/a/b;c.png", "/a/b&c.png", "/a/b|c.png",
		"/a/(b).png", "/a/b<c.png", "/a/b>c.png", "/a/b*c.png", "/a/b?c.png", "/a/!b.png", "/a/#b.png", "/a/b\u202ec.png",
		"/a/b\u2028c.png", "/a/" + string(rune(0x1b)) + "[201~.png",
	} {
		if got, ok := typedImagePath(bad); ok {
			t.Errorf("%q was typed as %q", bad, got)
		}
	}
}
