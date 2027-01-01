// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"math/rand"
	"slices"
	"strings"
	"testing"
)

// drafted reads a text of the tests: "{a}" is an image MoltenTerm keeps under the id a, "{#2}" one only the prompt holds.
func drafted(text string) draftText {
	var images []DraftImage
	var b strings.Builder
	for {
		before, rest, found := strings.Cut(text, "{")
		b.WriteString(before)
		if !found {
			break
		}
		name, after, _ := strings.Cut(rest, "}")
		image := DraftImage{Id: name}
		if n, ok := strings.CutPrefix(name, "#"); ok {
			image = DraftImage{}
			fmt.Sscan(n, &image.N)
		}
		images = append(images, image)
		b.WriteString(imageMark)
		text = after
	}
	return draftText{Text: b.String(), Images: images}
}

// shown is a draft in the form drafted reads.
func shown(d draftText) string {
	at := 0
	var b strings.Builder
	for _, r := range d.Text {
		if string(r) != imageMark {
			b.WriteRune(r)
			continue
		}
		b.WriteString("{" + d.Images[at].key() + "}")
		at++
	}
	return b.String()
}

func TestMergeDrafts(t *testing.T) {
	for _, c := range []struct{ name, base, first, second, want string }{
		{"nobody changed", "fix the bug", "fix the bug", "fix the bug", "fix the bug"},
		{"the first one changed", "fix the bug", "fix the big bug\n\n", "fix the bug", "fix the big bug\n\n"},
		{"the second one changed", "fix the bug", "fix the bug", "fix that", "fix that"},
		{"both wrote the same", "fix", "fix it", "fix it", "fix it"},
		{"both began", "", "from the terminal", "from the field", "from the terminal\nfrom the field"},
		{"two places", "one two three four five six", "zero one two three four five six", "one two three four five six seven", "zero one two three four five six seven"},
		{"both went on", "fix the bug", "fix the bug now", "fix the bug please", "fix the bug now\n please"},
		{"a last word changed, and more after it", "fix the bug", "fix the typo", "fix the bug now", "fix the typo now"},
		{"the same words changed", "fix the bug now", "write the docs now", "call the bank now", "write the docs\ncall the bank now"},
		{"one deleted all of it, one wrote in it", "fix the bug now", "fix the very bug right now", "", "very right"},
		{"one wrote in it, one deleted all of it", "fix the bug now", "", "fix the very bug right now", "very right"},
		{"both deleted", "one two three", "one", "three", ""},
		{"an image added on one side", "look", "look {a}", "look", "look {a}"},
		{"an image added on both sides is there once", "look", "look {a}", "{a} look", "{a} look "},
		{"an image deleted", "look {a} here", "look here", "look {a} here", "look here"},
		{"an image only the prompt holds", "look", "look {#2}", "look again", "look {#2}\n again"},
		{"deleted on one side, in a place the other one wrote in", "{a} now", "one", "two {a} now", "two one"},
		{"blanks, and a word on each end", "two\n\none \n\n ", " four two\n\none \n\n ", "two\n\none \n\n\nfive ", " four two\n\none \n\n\nfive "},
		{"lines", "one\ntwo\nthree", "one\n2\nthree", "one\ntwo\nthree\nfour", "one\n2\nthree\nfour"},
	} {
		got := mergeDrafts(drafted(c.base), drafted(c.first), drafted(c.second))
		if shown(got) != c.want {
			t.Errorf("%s: %q, want %q", c.name, shown(got), c.want)
		}
	}
}

func TestMergeFromWhatIsSharedDeletesNothing(t *testing.T) {
	for _, c := range []struct{ name, prompt, draft, want string }{
		{"the prompt holds part of it", "{a} ", "{a} look at this", "{a} look at this"},
		{"the prompt holds more", "look at this now", "look at this", "look at this now"},
		{"nothing in common", "one", "two", "one\ntwo"},
		{"each has words of its own", "fix the bug today", "please fix the bug", "please fix the bug today"},
		{"words and images of both, apart", "w1\n {#5} w4 w5 {#6} w7  w11 ", "\n{c} \n {#5} \nw9 w4 w5 {#6}\n w7  w13 w11 w12", "w1\n \n{c} \n {#5} \nw9 w4 w5 {#6}\n w7  w13 w11 w12"},
	} {
		prompt, draft := drafted(c.prompt), drafted(c.draft)
		shared, _ := splitText(prompt, draft)
		got := mergeDrafts(shared, prompt, draft)
		if strings.TrimSpace(shown(got)) != c.want {
			t.Errorf("%s: %q, want %q", c.name, shown(got), c.want)
		}
	}
}

// edited is base with some of its words deleted and new ones written, each one of its own.
func edited(r *rand.Rand, base []string, next func() string) []string {
	out := slices.Clone(base)
	for range r.Intn(4) {
		at := r.Intn(len(out) + 1)
		switch r.Intn(3) {
		case 0:
			until := min(len(out), at+r.Intn(4))
			out = slices.Delete(out, at, until)
		default:
			out = slices.Insert(out, at, next())
		}
	}
	return out
}

func TestMergeDraftsKeepsEveryWord(t *testing.T) {
	r := rand.New(rand.NewSource(3197))
	n := 0
	next := func() string { n++; return fmt.Sprintf("w%d", n) }
	join := func(words []string) draftText {
		var b strings.Builder
		for i, w := range words {
			if i > 0 {
				b.WriteString([]string{" ", " ", " ", "\n", "  "}[len(w)%5])
			}
			b.WriteString(w)
		}
		return draftText{Text: b.String()}
	}
	for range 20000 {
		var base []string
		for range r.Intn(14) {
			base = append(base, next())
		}
		first, second := edited(r, base, next), edited(r, base, next)
		got := strings.Fields(mergeDrafts(join(base), join(first), join(second)).Text)
		for _, side := range [][]string{first, second} {
			for _, w := range side {
				if slices.Contains(base, w) {
					continue
				}
				if c := len(slices.DeleteFunc(slices.Clone(got), func(g string) bool { return g != w })); c != 1 {
					t.Fatalf("%s is there %d times:\n base %v\n first %v\n second %v\n got %v", w, c, base, first, second, got)
				}
			}
		}
		for _, w := range base {
			if slices.Contains(first, w) && slices.Contains(second, w) && !slices.Contains(got, w) {
				t.Fatalf("%s is lost:\n base %v\n first %v\n second %v\n got %v", w, base, first, second, got)
			}
		}
		if len(second) == 0 {
			for _, w := range got {
				if slices.Contains(base, w) {
					t.Fatalf("%s comes back after it was deleted:\n base %v\n first %v\n got %v", w, base, first, got)
				}
			}
		}
	}
}

func TestChangesOfVeryDifferentTexts(t *testing.T) {
	var a, b []string
	for i := range 3 * maxDraftEdits {
		a, b = append(a, fmt.Sprintf("a%d", i)), append(b, fmt.Sprintf("b%d", i))
	}
	base, side := draftText{Text: strings.Join(a, " ")}, draftText{Text: strings.Join(b, " ")}
	got := mergeDrafts(base, side, draftText{Text: base.Text + " more"})
	for _, w := range append(b, "more") {
		if !strings.Contains(got.Text+" ", w+" ") && !strings.Contains(got.Text, w+"\n") {
			t.Fatalf("%s is lost", w)
		}
	}
}

func TestPromptText(t *testing.T) {
	known := []DraftImage{{Id: "a", N: 2}}
	got := fromPrompt("see [Image #2] and [Image #5], [Image #2] [Pasted text #1] /tmp/x.png", false, known, []string{"/tmp/x.png"})
	if shown(got) != "see {a} and {#5}, {a} [Pasted text #1] " {
		t.Fatalf("read %q", shown(got))
	}
	held := []DraftImage{{Id: "a", N: 2}, {N: 5}}
	if raw := toPrompt(drafted("{#5} then {a}{b}"), held); raw != "[Image #5] then [Image #2]" {
		t.Fatalf("written %q", raw)
	}
	if got := fromPrompt("ls", true, nil, nil); got.Text != "!ls" {
		t.Fatalf("shell mode %q", got.Text)
	}
	if got := fromPrompt("a"+imageMark+"b", false, nil, nil); got.Text != "ab" || len(got.Images) != 0 {
		t.Fatalf("a mark typed as a character is an image: %+v", got)
	}
}

func TestDraftTextAgreesWithItsImages(t *testing.T) {
	a, b := DraftImage{Id: "a"}, DraftImage{Id: "b"}
	for _, c := range []struct {
		text   string
		images []DraftImage
		want   string
	}{
		{"x " + imageMark + " y", nil, "x  y"},
		{"x", []DraftImage{a}, "x"},
		{imageMark + imageMark, []DraftImage{a, a}, "{a}{a}"},
		{imageMark + " " + imageMark, []DraftImage{a, b}, "{a} {b}"},
	} {
		got := makeDraftText(c.text, c.images)
		if shown(got) != c.want || strings.Count(got.Text, imageMark) != len(got.Images) {
			t.Errorf("%q: %q with %d images, want %q", c.text, shown(got), len(got.Images), c.want)
		}
	}
	if got := drafted("{a} look {b} here").without(func(i DraftImage) bool { return true }); got.Text != "look here" {
		t.Errorf("without its images %q", got.Text)
	}
	if !drafted("{a} {b} look here").alike(drafted("look {b} here {a}")) || drafted("look").alike(drafted("look here")) {
		t.Error("alike")
	}
}
