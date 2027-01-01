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
