// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"strings"
	"testing"
	"unicode"
	"unicode/utf8"
)

func TestAValidAnswerKeepsOnlyWhatItSays(t *testing.T) {
	t.Parallel()
	got, ok := parseAnswer([]byte(validEnglish))
	if !ok {
		t.Fatalf("a valid answer was refused")
	}
	if got.Title != "The cart total is counted once" || got.Tech.Cause == "" || got.Tech.Fix == "" || got.Tech.Tests == "" {
		t.Errorf("fields: %+v", got)
	}
	if got.Tech.Approach != "" || got.Tech.Changes != "" || got.Tech.Left != "" {
		t.Errorf("rows the answer left empty are filled: %+v", got.Tech)
	}
}

func TestTheObjectIsFoundInWhatTheAgentPrinted(t *testing.T) {
	t.Parallel()
	for name, out := range map[string]string{
		"a code fence":  "```json\n" + validEnglish + "\n```",
		"words around":  "Here is the explanation:\n" + validEnglish + "\nI hope it helps.",
		"white space":   "\n\n   " + validEnglish + "   \n",
		"invalid utf-8": "\xff\xfe" + validEnglish,
	} {
		if _, ok := parseAnswer([]byte(out)); !ok {
			t.Errorf("%s: the object was not found", name)
		}
	}
}

// AC-3: what the answer does not say is not shown: an empty row, a row that says none, a row too short to say anything.
func TestAnEmptyRowIsNotShown(t *testing.T) {
	t.Parallel()
	got, ok := parseAnswer([]byte(`{"title":"The cart total is counted once","goal":"","done":"The total now adds each item one time.","tech":{"cause":"","fix":"None","approach":"N/A","changes":"-","tests":"null","left":"…"}}`))
	if !ok {
		t.Fatal("refused")
	}
	if got.Goal != "" || got.Done == "" || !got.Tech.empty() {
		t.Errorf("empty rows: %+v", got)
	}
	if _, ok := parseAnswer([]byte(`{"title":"The cart total is counted once","goal":"","done":""}`)); ok {
		t.Errorf("a text that says nothing of the goal or of what was done is not a text")
	}
	if _, ok := parseAnswer([]byte(`{"goal":"Customers saw a wrong total.","done":"The total is right."}`)); ok {
		t.Errorf("a text with no title is not a text")
	}
}

// AC-1, AC-3 and the constraints: whatever is not the shape is refused whole, never repaired.
func TestAnAnswerThatDoesNotHoldIsRefused(t *testing.T) {
	t.Parallel()
	base := func(field string, value string) string {
		title, goal, done, tech := `"The cart total is counted once"`, `"Customers saw a wrong total."`, `"The total is right."`, `"The sum was removed."`
		quoted := `"` + strings.ReplaceAll(value, `"`, `\"`) + `"`
		switch field {
		case "title":
			title = quoted
		case "goal":
			goal = quoted
		case "done":
			done = quoted
		case "tech":
			tech = quoted
		}
		return `{"title":` + title + `,"goal":` + goal + `,"done":` + done + `,"tech":{"fix":` + tech + `}}`
	}
	for name, c := range map[string]struct{ field, value string }{
		"a web address":        {"goal", "See " + fakeLinkHttp + " for the details."},
		"a bare web address":   {"done", "The page www.example.test now loads."},
		"a path of an address": {"tech", "Calls shop.example.com/api/total to read the cart."},
		"a markdown link":      {"done", "The [total](somewhere) is right."},
		"an e-mail address":    {"goal", "Ask " + fakeMailbox + " about it."},
		"an html tag":          {"done", "The <b>total</b> is right."},
		"a script":             {"tech", "Adds <script>run()</script> to the page."},
		"an html comment":      {"goal", "Customers <!-- hidden --> saw a wrong total."},
		"a link in the title":  {"title", "Approve at " + fakeLinkHttp},
		"an e-mail in tech":    {"tech", "Sends the cart to " + fakeMailbox + "."},
	} {
		if _, ok := parseAnswer([]byte(base(c.field, c.value))); ok {
			t.Errorf("%s: the answer was taken", name)
		}
	}
	for name, out := range map[string]string{
		"not json":           "The cart total is counted once.",
		"an array":           `["a","b"]`,
		"a number title":     `{"title":12,"goal":"Customers saw a wrong total.","done":"The total is right."}`,
		"a list for a row":   `{"title":"The cart total is counted once","goal":"Customers saw a wrong total.","done":"The total is right.","tech":{"changes":["one","two"]}}`,
		"tech not an object": `{"title":"The cart total is counted once","goal":"Customers saw a wrong total.","done":"The total is right.","tech":"none"}`,
		"cut json":           `{"title":"The cart total is counted once","goal":"Customers saw`,
		"too long":           `{"title":"The cart total is counted once","goal":"` + strings.Repeat("word ", 3000) + `","done":"x"}`,
	} {
		if _, ok := parseAnswer([]byte(out)); ok {
			t.Errorf("%s: the answer was taken", name)
		}
	}
}

// AC-1: the plain part names no file, function, library or branch; the technical part may.
func TestThePlainPartNamesNoCode(t *testing.T) {
	t.Parallel()
	codeLike := map[string]string{
		"backticks":      "The `total` helper now adds items once.",
		"a file name":    "The file total.ts now adds items once.",
		"a call":         "The function sum() now adds items once.",
		"a camel case":   "The getTotal helper now adds items once.",
		"a path":         "The code in src/cart/total now adds items once.",
		"a snake case":   "The cart_total value now adds items once.",
		"a scope":        "The Cart::total method now adds items once.",
		"an arrow":       "The total => now adds items once.",
		"a branch":       "The branch fix/41-checkout/total is merged.",
		"a lock file":    "The package-lock.json was updated.",
		"a shell script": "The release.sh script was updated.",
	}
	for name, text := range codeLike {
		for _, field := range []string{"title", "goal", "done"} {
			var out string
			switch field {
			case "title":
				out = `{"title":"` + text + `","goal":"Customers saw a wrong total.","done":"The total is right."}`
			case "goal":
				out = `{"title":"The cart total is counted once","goal":"` + text + `","done":"The total is right."}`
			default:
				out = `{"title":"The cart total is counted once","goal":"Customers saw a wrong total.","done":"` + text + `"}`
			}
			if _, ok := parseAnswer([]byte(out)); ok {
				t.Errorf("%s in the %s: the plain part names code", name, field)
			}
		}
		out := `{"title":"The cart total is counted once","goal":"Customers saw a wrong total.","done":"The total is right.","tech":{"changes":"` + text + `"}}`
		if _, ok := parseAnswer([]byte(out)); !ok {
			t.Errorf("%s: the technical part may name code", name)
		}
	}
	for _, text := range []string{
		"Customers saw the total of 12/05/2026 counted twice.", "MoltenTerm now shows the total once.",
		"The total is shown for iOS and Android customers.", "It works with GitHub and TypeScript sources.", "The built-in cart is faster, and/or lighter.",
	} {
		out := `{"title":"The cart total is counted once","goal":"` + text + `","done":"The total is right."}`
		if _, ok := parseAnswer([]byte(out)); !ok {
			t.Errorf("plain words were taken for code: %q", text)
		}
	}
}

func TestTheMarkupGoesAndAMentionLosesItsAtSign(t *testing.T) {
	t.Parallel()
	got, ok := parseAnswer([]byte(`{"title":"**The cart total** is counted once.","goal":"- Customers saw a wrong total.","done":"1. The total is right, thanks to ` + fakeMentionAt + ` and others.","tech":{"approach":"Adds the @Component decorator and the @scope/package dependency; Promise<void> is returned.","changes":"> Quoted ~~text~~ with __marks__."}}`))
	if !ok {
		t.Fatal("refused")
	}
	all := strings.Join([]string{got.Title, got.Goal, got.Done, got.Tech.Approach, got.Tech.Changes}, "\n")
	for _, mark := range []string{"*", "`", "~~", "__", "@", "\n> ", "- Customers", "1. The"} {
		if strings.Contains(all, mark) {
			t.Errorf("%q is left in %q", mark, all)
		}
	}
	if strings.HasPrefix(got.Tech.Changes, ">") {
		t.Errorf("a quote mark is left: %q", got.Tech.Changes)
	}
	if got.Title != "The cart total is counted once" || got.Goal != "Customers saw a wrong total." {
		t.Errorf("the words are changed: %q, %q", got.Title, got.Goal)
	}
	if !strings.Contains(got.Tech.Approach, "Component decorator") || !strings.Contains(got.Tech.Approach, "Promise<void>") {
		t.Errorf("a type in the technical part is not markup: %q", got.Tech.Approach)
	}
	if !strings.Contains(got.Done, "reviewer-bot") {
		t.Errorf("a mention keeps its name: %q", got.Done)
	}
}

// AC-1: the plain fields are one to three short sentences; whatever is longer is cut, at a sentence.
func TestTheFieldsAreCut(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("The total of the cart is counted one time only. ", 12)
	got, ok := parseAnswer([]byte(`{"title":"` + strings.Repeat("word ", 60) + `","goal":"` + long + `","done":"` + long + `","tech":{"changes":"` + strings.Repeat("A long sentence about the change. ", 60) + `"}}`))
	if !ok {
		t.Fatal("refused")
	}
	if n := utf8.RuneCountInString(got.Title); n > maxTitleOut+1 {
		t.Errorf("title: %d runes", n)
	}
	for name, field := range map[string]string{"goal": got.Goal, "done": got.Done} {
		if n := len(sentencesOf(field)); n != maxSentences {
			t.Errorf("%s: %d sentences, want %d", name, n, maxSentences)
		}
		if n := utf8.RuneCountInString(field); n > maxPlainRunes {
			t.Errorf("%s: %d runes", name, n)
		}
	}
	if n := utf8.RuneCountInString(got.Tech.Changes); n > maxTechRunes+1 {
		t.Errorf("changes: %d runes", n)
	}
}

func TestSentencesAreSplitAtTheEndOfAWord(t *testing.T) {
	t.Parallel()
	got := sentencesOf("Version 1.2 is out. It counts once! Does it? Yes… and no. Go to a.b now")
	want := []string{"Version 1.2 is out.", "It counts once!", "Does it?", "Yes…", "and no.", "Go to a.b now"}
	if len(got) != len(want) {
		t.Fatalf("sentences: %q", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("sentence %d: %q, want %q", i, got[i], want[i])
		}
	}
}

// What comes back from the store is checked like an answer: the file is outside wavesrv's control.
func TestAStoredTextIsCheckedLikeAnAnswer(t *testing.T) {
	t.Parallel()
	e := Entry{Title: "The cart total is counted once", Goal: "Customers saw a wrong total.", Done: "The total is right.", Tech: Tech{Fix: "The sum was removed."}}
	if _, ok := cleanEntryText(e); !ok {
		t.Fatal("a good text was refused")
	}
	e.Tech.Fix = "See " + fakeLinkHttp
	if _, ok := cleanEntryText(e); ok {
		t.Errorf("a link was read back from the store")
	}
}

// A web address with no scheme is a link all the same, in the part a person who does not code reads: it empties that
// field, which the ticket's own text stands in for, and never the whole answer. The technical part names packages and hosts
// as it needs to.
func TestABareDomainEmptiesThePlainFieldItIsInOnly(t *testing.T) {
	t.Parallel()
	answer := func(field string, text string) string {
		title, goal, done, tech := "The cart total is counted once", "Customers saw a wrong total.", "The total is right.", "The sum was removed."
		switch field {
		case "title":
			title = text
		case "goal":
			goal = text
		case "done":
			done = text
		case "tech":
			tech = text
		}
		return `{"title":"` + title + `","goal":"` + goal + `","done":"` + done + `","tech":{"fix":"` + tech + `"}}`
	}
	for _, text := range []string{
		"Open example.com to see the total.", "The help is at docs.example.dev now.", "Read about it on example.org.", "It was moved to claude.ai",
		"Sign in at login.example.io, then check.", "See EXAMPLE.COM for more.", "The page is on shop.example.co.uk today.",
		"Example.com is where the total is shown.",
	} {
		for _, field := range []string{"title", "goal", "done"} {
			got, ok := parseAnswer([]byte(answer(field, text)))
			if !ok {
				t.Errorf("a bare domain in the %s failed the whole answer: %q", field, text)
				continue
			}
			shown := map[string]string{"title": got.Title, "goal": got.Goal, "done": got.Done}
			if shown[field] != "" {
				t.Errorf("a bare domain in the %s was shown: %q", field, shown[field])
			}
			for other, otherText := range shown {
				if other != field && otherText == "" {
					t.Errorf("a bare domain in the %s emptied the %s too", field, other)
				}
			}
		}
	}
	if _, ok := parseAnswer([]byte(`{"title":"Open example.com now","goal":"Read it on example.org.","done":"See docs.example.dev for more."}`)); ok {
		t.Errorf("an answer with nothing left of its plain part was taken")
	}
	both, ok := parseAnswer([]byte(`{"title":"The cart total is counted once","goal":"Read it on example.org.","done":"See docs.example.dev for more."}`))
	if !ok || both.Title == "" || both.Goal != "" || both.Done != "" {
		t.Errorf("a title with a goal and a done that a domain emptied: %+v, %v", both, ok)
	}
	if again, ok := cleanEntryText(Entry{Title: both.Title}); !ok || again.Title != both.Title {
		t.Errorf("a text kept with no goal and no done is not read back: %+v, %v", again, ok)
	}
	if _, ok := cleanEntryText(Entry{Goal: "Customers saw a wrong total."}); ok {
		t.Errorf("a text with no title was read back: the store tells a text from a failure by its title")
	}
	for _, text := range []string{
		"Socket.io keeps the cart in step.", "It was done.In the end the total was right.", "The step ended.Next the cart is read.",
		"The total of two carts is right.So customers pay once.",
	} {
		for _, field := range []string{"goal", "done"} {
			got, ok := parseAnswer([]byte(answer(field, text)))
			shown := map[string]string{"goal": got.Goal, "done": got.Done}
			if !ok || shown[field] == "" {
				t.Errorf("plain words were taken for a domain in the %s: %q", field, text)
			}
		}
	}
	for _, text := range []string{"The client of socket.io reconnects.", "Calls the example.com host with a timeout."} {
		if _, ok := parseAnswer([]byte(answer("tech", text))); !ok {
			t.Errorf("the technical part may name a host: %q", text)
		}
	}
	for _, text := range []string{
		"Customers saw the total of 12.5 euros counted twice.", "The total, e.g. of two items, is now right.", "It works with GitHub and TypeScript sources.",
		"The cart now counts 1.2 times fewer items.", "Version 2.0 shows the total once.",
	} {
		if _, ok := parseAnswer([]byte(answer("goal", text))); !ok {
			t.Errorf("plain words were taken for a domain: %q", text)
		}
	}
}

// What cannot be seen is dropped from the answer, before any check: a link or a word split by a hidden character is read
// whole, and no hidden character is shown.
func TestHiddenCharactersInTheAnswerAreDropped(t *testing.T) {
	t.Parallel()
	got, ok := parseAnswer([]byte(`{"title":"The cart` + "\u200b" + ` total is counted once ` + "\U000E0049\U000E0067" + `","goal":"Customers saw a` + "\u202e" + ` wrong total.\u2028","done":"The total is` + "\u2066" + ` right.","tech":{"fix":"The sum` + "\ufeff" + ` was removed.\u200d"}}`))
	if !ok {
		t.Fatal("refused")
	}
	for _, text := range []string{got.Title, got.Goal, got.Done, got.Tech.Fix} {
		for _, r := range text {
			if unicode.Is(unicode.Cf, r) || r == '\u2028' || r == '\u2029' {
				t.Errorf("%U is shown in %q", r, text)
			}
		}
	}
	if got.Title != "The cart total is counted once" || got.Tech.Fix != "The sum was removed." {
		t.Errorf("the words are changed: %q, %q", got.Title, got.Tech.Fix)
	}
	if _, ok := parseAnswer([]byte(`{"title":"The cart total is counted once","goal":"See ht` + "\u200b" + `tps://evil.example/approve now.","done":"The total is right."}`)); ok {
		t.Errorf("a link split by a hidden character: the answer was taken")
	}
	split, ok := parseAnswer([]byte(`{"title":"The cart total is counted once","goal":"Open exam` + "\u200d" + `ple.com now.","done":"The total is right."}`))
	if !ok || split.Goal != "" || split.Done != "The total is right." {
		t.Errorf("a domain split by a hidden character was shown: %+v, %v", split, ok)
	}
	for _, kept := range []string{"Le café du coin", "Naïve façon de compter", "日本語のテキスト"} {
		out := `{"title":"` + kept + `","goal":"Customers saw a wrong total.","done":"The total is right."}`
		if parsed, ok := parseAnswer([]byte(out)); !ok || parsed.Title != kept {
			t.Errorf("a letter is changed: %q -> %q", kept, parsed.Title)
		}
	}
}
