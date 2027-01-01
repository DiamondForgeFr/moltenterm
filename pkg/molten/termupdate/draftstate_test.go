// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"strings"
	"testing"
)

// MoltenTerm was putting a text in the prompt, and nothing said whether the prompt took it: what the prompt holds after is told
// from the text it had and from the one it was to take.
func TestDraftStateAfterARewriteNobodyAnswered(t *testing.T) {
	for _, c := range []struct{ name, draft, prompt, next, now, want string }{
		{"it took it", "one two three", "one", "one two three", "one two three", "one two three"},
		{"it did not", "one two three", "one", "one two three", "one", "one two three"},
		{"it took it, and somebody went on", "one two three", "one", "one two three", "one two three four", "one two three four"},
		{"it did not, and somebody went on", "one two three", "one", "one two three", "one four", "one four\ntwo three"},
		{"somebody took out the end of what it had", "nine {#5} four", "one {#5} four seven", "nine {#5} four", "one {#5} four", "nine {#5} four"},
		{"with a word and more blanks in the draft", "nine four seven   ten eleven twelve", "one four seven  eleven twelve", "nine four", "one four seven  eleven ", "nine four seven   ten eleven twelve"},
		{"somebody took out its end, and wrote", "six one nine four five", "four five", "six one four five", "four eight eleven", "six one nine four eight eleven\n five"},
		{"nobody knows where the text comes from", "one two", "three", "one two", "six seven", "six seven\none two"},
	} {
		next := drafted(c.next)
		s := draftState{Draft: drafted(c.draft), Prompt: drafted(c.prompt), LookedAt: 10, Next: &next}
		s.promptIs(drafted(c.now), "", true, true, 20)
		if got := shown(s.Draft); got != c.want {
			t.Errorf("%s: the draft is %q, want %q", c.name, got, c.want)
		}
	}
}

// Somebody pressed Enter or Ctrl+C in the terminal: what was in the prompt for sure leaves the draft, and nothing else does.
func TestDraftStateEmptiedPrompt(t *testing.T) {
	for _, c := range []struct{ name, draft, prompt, next, want, later string }{
		{"the prompt held the draft", "one two", "one two", "", "", ""},
		{"the draft has more", "one two\nand three", "one two", "", "and three", ""},
		{"the draft has less", "two", "one two", "", "", ""},
		{"images and words in another order", "{c} four {#5} three", "three {#5}{c}", "", "four", ""},
		{"nobody knew whether the prompt took the rest", "one two {c}", "one", "one two {c}", "two {c}", "two {c}"},
		{"nobody knew whether the prompt was emptied", "one two", "one", "{none}", "one two", ""},
	} {
		s := draftState{Draft: drafted(c.draft), Prompt: drafted(c.prompt), LookedAt: 10}
		if c.next != "" {
			next := drafted(c.next).without(func(i DraftImage) bool { return i.Id == "none" })
			s.Next = &next
		}
		s.promptEmptied()
		if got := strings.TrimSpace(shown(s.Draft)); got != c.want {
			t.Errorf("%s: the draft is %q, want %q", c.name, got, c.want)
		}
		if s.Next != nil && strings.TrimSpace(shown(*s.Next)) != c.later {
			t.Errorf("%s: the prompt may hold %q, want %q", c.name, shown(*s.Next), c.later)
		}
	}
}

// MoltenTerm's own key emptied the prompt, or did not: the draft keeps its words, once, and a person's key after it takes none.
func TestDraftStateClearedPrompt(t *testing.T) {
	for _, c := range []struct {
		name, draft, prompt string
		enter               bool
		now, want           string
	}{
		{"and it is empty", "one two", "one two", false, "", "one two"},
		{"and a person wrote there", "one two", "one two", false, "three", "three\none two"},
		{"and a person sent something else", "one two", "one two", true, "", "one two"},
		{"the key did nothing", "one two", "one two", false, "one two", "one two"},
		{"the key did nothing, and a person went on", "one two", "one two", false, "one two three", "one two three"},
		{"the draft has more", "one two three", "one two", false, "", "one two three"},
	} {
		s := draftState{Draft: drafted(c.draft), Prompt: drafted(c.prompt), LookedAt: 10}
		s.promptCleared()
		if c.enter {
			s.promptEmptied()
		}
		s.promptIs(drafted(c.now), "", true, true, 20)
		if got := strings.TrimSpace(shown(s.Draft)); got != c.want {
			t.Errorf("%s: the draft is %q, want %q", c.name, got, c.want)
		}
	}
}

// The key that seemed to empty the prompt chose a completion: what the prompt holds comes back in the draft.
func TestDraftStateAfterAKeyThatEmptiedNothing(t *testing.T) {
	next := drafted("one two three")
	s := draftState{Draft: next, Prompt: drafted("one two"), LookedAt: 10, Next: &next}
	s.promptEmptied()
	s.promptIs(drafted("one two three"), "", true, true, 20)
	if got := strings.TrimSpace(shown(s.Draft)); got != "one two three" {
		t.Errorf("the draft is %q", got)
	}
}

// What the random sequences found of a prompt where the agent refused an image, or that names one twice.
func TestDraftStateOfRefusedAndRepeatedImages(t *testing.T) {
	same := drafted("see {#7} and {#7} {c}")
	if drafted("see {#7} and {#8} {c}").alike(same) || !drafted("see {#7} and {#7} {c}").alike(same) {
		t.Errorf("an image more hides behind one that is there twice")
	}

	// One of the two marks of an image is taken out in the prompt: the draft keeps the image.
	s := draftState{Draft: drafted("{c} there {#5}"), Prompt: drafted("{#5}{c} there {#5}"), LookedAt: 10}
	s.promptIs(drafted("{#5}{c} there"), "", true, true, 20)
	if !s.Draft.holds(DraftImage{N: 5}) {
		t.Errorf("the draft lost the image the prompt still holds: %q", shown(s.Draft))
	}

	// A word typed against the last one of a message on its way: the message that comes back has its own word once.
	s = draftState{Draft: drafted("one two"), LookedAt: 10}
	s.leaving(drafted("one two"), 11)
	next := drafted("one two")
	s.Next = &next
	s.promptIs(drafted("one twothree"), "", true, true, 20)
	if got := strings.TrimSpace(shown(s.Draft)); got != "three" {
		t.Errorf("beside the message, the draft is %q", got)
	}

	// What was typed on both sides of a path that is taken out is no one word, and no letter of it goes.
	path := draftImageDir + strings.Repeat("0", 32) + ".png"
	text := "one" + path + "two " + path + " three"
	if got := fromPrompt(text, false, nil, litterOf(draftImageDir, text)).words(); strings.Join(got, " ") != "one two three" {
		t.Errorf("the words are %q", got)
	}
}

// An image is laid behind a word that stands after it in the draft, and somebody goes on with that word: it is there once.
func TestDraftStateOfAnImageLaidOnTheOtherSide(t *testing.T) {
	for _, c := range []struct{ next, now, want string }{
		{"one{c}", "onetwo{c}", "{c}\nonetwo"},
		{"one{c}", "one{c}two", "{c}\none two"},
		{"one{c}", "one two{c}", "{c}\none two"},
	} {
		next := drafted(c.next)
		s := draftState{Draft: drafted("{c}\none"), Prompt: drafted("one"), Next: &next}
		s.promptIs(drafted(c.now), "", true, false, 20)
		if got := strings.TrimSpace(shown(s.Draft)); got != c.want {
			t.Errorf("%q with %q: the draft is %q, want %q", c.next, c.now, got, c.want)
		}
	}
}
