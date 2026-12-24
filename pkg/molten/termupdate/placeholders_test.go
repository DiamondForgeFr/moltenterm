// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// FR-CONV-003 (#3070), AC-7: what the input watch counts as the agent's placeholder for an image MoltenTerm pasted. Only
// what is drawn after the paste, above every number the session had, as many distinct ones as images, counts.

func placeholderWatch() *inputWatch {
	// The run began after the watch did, so the watch heard it from its start.
	run := molten.AgentRunInfo{BlockId: "b1", Agent: molten.AgentIdClaude, Running: true, Started: time.Now().UnixMilli() + 60_000, StartKnown: true}
	return makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return run, true }, func(string) bool { return true })
}

func TestOnlyNumbersAboveTheBaseCountForAnArmedWatch(t *testing.T) {
	w := placeholderWatch()
	seen, release := w.watchPlaceholders("b1", 4)
	defer release()
	for _, drawn := range []string{"[Image #1] [Image #4]", "[Image #2]"} {
		w.output("b1", []byte(drawn))
	}
	if seen() != 0 {
		t.Fatalf("an older placeholder counted: %d", seen())
	}
	w.output("b1", []byte("... [Image #5] ..."))
	if seen() != 1 {
		t.Fatalf("a new placeholder did not count: %d", seen())
	}
	w.output("b1", []byte("[Image #5] again, after a redraw"))
	if seen() != 1 {
		t.Fatalf("the same number counted twice: %d", seen())
	}
	w.output("b1", []byte("[Image #6]"))
	if seen() != 2 {
		t.Fatalf("got %d", seen())
	}
}

func TestAnUnarmedWatchCountsNothingButKeepsTheHighestNumber(t *testing.T) {
	w := placeholderWatch()
	seen, release := w.watchPlaceholders("b1", 0)
	release()
	w.output("b1", []byte("[Image #3] and [Image #7]"))
	if seen() != 0 {
		t.Fatalf("a released watch counted: %d", seen())
	}
	if highest, heard := w.highestPlaceholder("b1"); highest != 7 || !heard {
		t.Fatalf("highest %d, heard %v", highest, heard)
	}
	// A watch that did not hear the run from its start says so: a number it did not hear may be higher.
	w.since = time.Now().UnixMilli() + 3_600_000
	if _, heard := w.highestPlaceholder("b1"); heard {
		t.Fatal("the watch took a run it did not hear for one it did")
	}
}

func TestAPlaceholderSplitBetweenTwoChunksCounts(t *testing.T) {
	w := placeholderWatch()
	seen, release := w.watchPlaceholders("b1", 0)
	defer release()
	w.output("b1", []byte("> [Ima"))
	if seen() != 0 {
		t.Fatalf("half a placeholder counted: %d", seen())
	}
	w.output("b1", []byte("ge #2] hello"))
	if seen() != 1 {
		t.Fatalf("got %d", seen())
	}
}

func TestAPlaceholderInStylesCounts(t *testing.T) {
	w := placeholderWatch()
	seen, release := w.watchPlaceholders("b1", 0)
	defer release()
	w.output("b1", []byte("\x1b[2K\x1b[1G\x1b[38;5;214m[Image #3]\x1b[0m \x1b[7m \x1b[0m"))
	if seen() != 1 {
		t.Fatalf("got %d", seen())
	}
}

func TestWhatIsNotAPlaceholderDoesNotCount(t *testing.T) {
	w := placeholderWatch()
	seen, release := w.watchPlaceholders("b1", 0)
	defer release()
	for _, drawn := range []string{
		"[Image #]", "[Image #x]", "[image #4]", "Image #5", "[Image 6]", "[Image #0]", "[Image #12345678]",
		"[Image  #7]", "(Image #8)", "[Image #9",
	} {
		w.output("b1", []byte(drawn))
	}
	if seen() != 0 {
		t.Fatalf("counted %d", seen())
	}
}

func TestEachTerminalHasItsOwnCount(t *testing.T) {
	w := placeholderWatch()
	seenA, releaseA := w.watchPlaceholders("a", 0)
	defer releaseA()
	seenB, releaseB := w.watchPlaceholders("b", 0)
	defer releaseB()
	w.output("a", []byte("[Image #1]"))
	if seenA() != 1 || seenB() != 0 {
		t.Fatalf("a %d, b %d", seenA(), seenB())
	}
}

func TestReleasingAWatchLeavesTheOthersArmed(t *testing.T) {
	w := placeholderWatch()
	_, releaseA := w.watchPlaceholders("a", 0)
	seenB, releaseB := w.watchPlaceholders("b", 0)
	defer releaseB()
	releaseA()
	releaseA()
	if w.armed.Load() != 1 {
		t.Fatalf("armed %d", w.armed.Load())
	}
	w.output("b", []byte("[Image #1]"))
	if seenB() != 1 {
		t.Fatalf("got %d", seenB())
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
