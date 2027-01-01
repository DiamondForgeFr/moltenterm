// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"io"
	"log"
	"math/rand"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// AC-4: whatever the prompt holds, a message written in the conversation leaves alone, once, and the rest is in the draft.
func TestDraftSendWithATextInThePrompt(t *testing.T) {
	for _, c := range []struct {
		name    string
		before  func(f *draftTerm, w *draftWindow)
		message string
		brought bool
		left    string
	}{
		{name: "nothing there", message: "do it"},
		{name: "a text typed there", before: func(f *draftTerm, _ *draftWindow) { f.types("half a thought") }, message: "do it", brought: true, left: "half a thought"},
		{name: "several lines and an image of ours", message: "{b} do\nit", brought: true, left: "half a thought",
			before: func(f *draftTerm, _ *draftWindow) { f.types("half a thought") }},
		{name: "the same draft", before: func(f *draftTerm, w *draftWindow) { w.writes("do it").syncs(DraftToPrompt); f.step(0) }, message: "do it"},
		{name: "the same draft, changed since", before: func(f *draftTerm, w *draftWindow) { w.writes("do").syncs(DraftToPrompt); f.step(0) }, message: "do it now"},
		{name: "the same draft, with an image", before: func(f *draftTerm, w *draftWindow) { w.writes("see {a}").syncs(DraftToPrompt); f.step(0) }, message: "see {a} there"},
		{name: "a shell command", before: func(f *draftTerm, _ *draftWindow) { f.types("!", "ls") }, message: "do it", brought: true, left: "!ls"},
		{name: "the shell mode alone", before: func(f *draftTerm, _ *draftWindow) { f.types("!") }, message: "do it"},
		{name: "a command", before: func(f *draftTerm, _ *draftWindow) { f.types("half a thought") }, message: "/compact", brought: true, left: "half a thought"},
		{name: "a prompt whose state is not known", before: func(f *draftTerm, _ *draftWindow) { f.types("half a thought"); f.quiet(); f.restartApp() }, message: "do it", brought: true, left: "half a thought"},
		{name: "a text left by a refused send", before: func(f *draftTerm, w *draftWindow) {
			f.u.env.RequestInFlight = afterPaste(f, "do")
			if res := w.writes("do").sends(); res.Reason != InputReasonRequestPending || !res.Typed || w.shows() != "do" {
				f.t.Errorf("a request before Enter: %+v, the field shows %q", res, w.shows())
			}
			f.u.env.RequestInFlight = func(string) bool { return false }
		}, message: "do it"},
	} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		if c.before != nil {
			c.before(f, w)
			f.quiet()
		}
		want := strings.ReplaceAll(c.message, "{b} do", "{b} do")
		res := w.writes(c.message).sends()
		if res.Result != InputSent || res.Brought != c.brought {
			t.Errorf("%s: %+v", c.name, res)
		}
		if got := w.shows(); got != c.left {
			t.Errorf("%s: the field shows %q after the send, want %q", c.name, got, c.left)
		}
		expectDraft(t, f, c.name, "", c.left, want)
	}
}

// afterPaste is a permission request that comes once text is in the prompt.
func afterPaste(f *draftTerm, text string) func(string) bool {
	return func(string) bool { return f.prompt == text }
}

// A prompt that is known to be empty is not read before each message.
func TestDraftSendPressesNoKeyForNothing(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	for i := range 3 {
		if res := w.writes(fmt.Sprint("message ", i)).sends(); res.Result != InputSent {
			t.Fatalf("%+v", res)
		}
		f.rests()
		f.quiet()
	}
	if typed := typedKeys(f.inputTerm); strings.Contains(typed, keyEditor) {
		t.Errorf("typed %q", typed)
	}
	expectDraft(t, f, "three messages", "", "", "message 0", "message 1", "message 2")
}

// An image that only the prompt holds goes with the message that names it, and is never lost by another one.
func TestDraftSendWithAnImageOfThePrompt(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	f.types("look ")
	f.pastes("shot")
	f.quiet()
	res := w.writes("do it").sends()
	if res.Reason != InputReasonPromptImage || res.Typed || !res.Brought {
		t.Errorf("an image nobody saw: %+v", res)
	}
	expectDraft(t, f, "an image nobody saw", "look {shot}", "look {#5}\ndo it")
	w.writes("do it, look at {#5} and {a}")
	if res := w.sends(); res.Result != InputSent || !slices.Equal(res.ImageNumbers, []int{5, 6}) {
		t.Errorf("with the image: %+v", res)
	}
	expectDraft(t, f, "with the image", "", "", "do it, look at {shot} and {a}")
	if w.shows() != "" {
		t.Errorf("the field shows %q", w.shows())
	}

	// Taken out of the field on purpose, it leaves the prompt.
	f.rests()
	f.pastes("other")
	f.quiet()
	w.syncs(DraftToField)
	f.step(0)
	w.syncs("")
	if res := w.writes("without it").sends(); res.Result != InputSent {
		t.Errorf("without the image: %+v", res)
	}
	expectDraft(t, f, "without it", "", "", "do it, look at {shot} and {a}", "without it")
}

// What keeps a message from leaving loses nothing, types nothing, and the message is in the draft again.
func TestDraftSendRefused(t *testing.T) {
	for _, c := range []struct {
		name   string
		before func(f *draftTerm)
		reason string
		prompt string
		draft  string
	}{
		{"a person types", func(f *draftTerm) {
			f.types("typing")
			f.ticks = func() { f.watch.typed["b1"] = heardKeys{PromptKeys: PromptKeys{Typed: f.nowMs()}} }
		}, InputReasonTyping, "typing", "do it"},
		{"an editor is open", func(f *draftTerm) { f.types("typing", "\x07"); f.quiet() }, InputReasonEditorOpen, "typing", "do it"},
		{"a question", func(f *draftTerm) { f.types("typing"); f.quiet(); f.waits() }, InputReasonWaiting, "typing", "do it"},
		{"a menu nobody knows of", func(f *draftTerm) { f.types("typing"); f.quiet(); f.asks = true }, InputReasonPromptBusy, "typing", "do it"},
		{"an image that is gone", func(f *draftTerm) { f.gone["a"] = true }, InputReasonImageGone, "", "do it"},
	} {
		f := makeDraftTerm(t, "")
		c.before(f)
		w := f.window("w1")
		message := "do it"
		if c.reason == InputReasonImageGone {
			message, c.draft = "do {a} it", "do {a} it"
		}
		res := w.writes(message).sends()
		if res.Result == InputSent || res.Reason != c.reason || res.Typed {
			t.Errorf("%s: %+v", c.name, res)
		}
		if w.shows() != c.draft {
			t.Errorf("%s: the field shows %q", c.name, w.shows())
		}
		expectDraft(t, f, c.name, c.prompt, c.draft)
	}
}

// A person who types while the message is on its way: it does not leave with their text, and both stay.
func TestDraftSendWhileSomebodyStartsToType(t *testing.T) {
	for _, message := range []string{"do it", "{a} do it"} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		first := true
		f.ticks = func() {
			if strings.Contains(f.prompt, "do it") && first {
				first = false
				f.types("me")
			}
		}
		res := w.writes(message).sends()
		f.ticks = nil
		if res.Result == InputSent || len(f.sent) != 0 {
			t.Errorf("%q: %+v, sent %q", message, res, f.sent)
		}
		f.quiet()
		w.syncs(DraftToField)
		f.settles()
		w.syncs("")
		if got := w.shows(); strings.Count(got, "do it") != 1 || strings.Count(got, "me") != 1 || strings.Count(got, "{a}") != strings.Count(message, "{a}") {
			t.Errorf("%q: the field shows %q", message, got)
		}
	}
}

// The app stops in the middle of a send: the message is in the draft, and leaves once when it is sent again.
func TestDraftSendAndACrash(t *testing.T) {
	f := makeDraftTerm(t, t.TempDir())
	w := f.window("w1")
	f.ticks = func() {
		if f.prompt == "do it" {
			panic("the app stops")
		}
	}
	func() {
		defer func() { recover() }()
		w.writes("do it").sends()
	}()
	f.ticks = nil
	f.restartApp()
	w = f.window("w2")
	if w.syncs(""); w.shows() != "do it" {
		t.Errorf("after the crash, the field shows %q", w.shows())
	}
	if res := w.sends(); res.Result != InputSent {
		t.Errorf("sent again: %+v", res)
	}
	expectDraft(t, f, "sent again", "", "", "do it")
}

// AC-8: a message that left from another window, or from the terminal, before this one heard of it does not leave again.
func TestDraftSendOfWhatLeftAlready(t *testing.T) {
	for name, leaves := range map[string]func(f *draftTerm){
		"another window": func(f *draftTerm) { w := f.window("w2"); w.syncs(""); w.sends() },
		"the terminal":   func(f *draftTerm) { f.types("\r"); f.quiet() },
	} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		w.writes("do it").syncs(DraftToPrompt)
		f.step(0)
		leaves(f)
		f.rests()
		if res := w.sends(); res.Reason != InputReasonDraftChanged || w.shows() != "" {
			t.Errorf("%s: %+v, the field shows %q", name, res, w.shows())
		}
		expectDraft(t, f, name, "", "", "do it")
	}
}

// AC-8: a send while another one types its message. It is refused, whatever for, and the message on its way is the other one's to
// settle: it leaves once.
func TestDraftSendDuringAnother(t *testing.T) {
	for _, c := range []struct {
		name, first, second string
		breaks              func(f *draftTerm)
		left                string
	}{
		{name: "the same message", first: "do it", second: "do it"},
		{name: "the same message with an image", first: "{a} do it", second: "{a} do it"},
		{name: "another message", first: "do it", second: "do it and other", left: " and other"},
		{name: "nothing", first: "do it", second: ""},
		{name: "an image that is gone", first: "do it", second: "{b} other", left: "{b} other", breaks: func(f *draftTerm) { f.gone["b"] = true }},
	} {
		f := makeDraftTerm(t, "")
		if c.breaks != nil {
			c.breaks(f)
		}
		one, two := f.window("w1"), f.window("w2")
		one.writes(c.first).syncs("")
		two.syncs("")
		during := 0
		f.ticks = func() {
			// The pause before Enter: the message is in the prompt.
			if during++; during != 2 {
				return
			}
			if res := two.writes(c.second).sends(); res.Result == InputSent {
				t.Errorf("%s: the second send went too", c.name)
			}
		}
		if res := one.sends(); res.Result != InputSent || during < 2 {
			t.Errorf("%s: %+v, after %d waits", c.name, res, during)
		}
		f.ticks = nil
		one.syncs("")
		expectDraft(t, f, c.name, "", c.left, c.first)
		if one.shows() != c.left {
			t.Errorf("%s: the first window shows %q", c.name, one.shows())
		}
	}
}

// The answer of a send never came: what left does not come back as a draft to send again.
func TestDraftSendWithoutAnAnswer(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	w.writes("do").syncs("")
	w.lost = true
	w.writes("do it").sends()
	w.writes("do it and more")
	w.syncs("")
	if strings.TrimSpace(w.shows()) != "and more" {
		t.Errorf("the field shows %q", w.shows())
	}
}

// Without the helper, nothing is read: the refusals of before stay, and the message too.
func TestDraftSendWithoutTheHelper(t *testing.T) {
	f := makeDraftTerm(t, "")
	f.u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	w := f.window("w1")
	if res := w.writes("do it").sends(); res.Result != InputSent {
		t.Errorf("an empty prompt: %+v", res)
	}
	f.rests()
	f.types("typed")
	f.quiet()
	if res := w.writes("do that").sends(); res.Reason != InputReasonHumanDraft || w.shows() != "do that" {
		t.Errorf("a text in the prompt: %+v, the field shows %q", res, w.shows())
	}
	expectDraft(t, f, "a text in the prompt", "typed", "do that", "do it")
}

// draftRun is a developer who does anything, in any order, on both sides. Each word they write is written once in the run, so
// that what becomes of it is told from it alone.
type draftRun struct {
	f       *draftTerm
	r       *rand.Rand
	windows []*draftWindow
	words   int
	// out: the words the developer took out themselves. maybe: those of a send that a crash or a lost key cut, which may stay in
	// the draft though they left.
	out, maybe map[string]bool
	steps      []string
}

var runWord = regexp.MustCompile(`w\d+w|\{[^}]*\}`)

func (d *draftRun) word() string {
	d.words++
	return fmt.Sprintf("w%dw", d.words)
}

func (d *draftRun) note(format string, args ...any) {
	d.steps = append(d.steps, fmt.Sprintf(format, args...))
}

func (d *draftRun) does() {
	f, w := d.f, d.windows[d.r.Intn(len(d.windows))]
	what := d.r.Intn(22)
	types := what < 3 || what > 5 && what < 10
	if types || d.r.Intn(4) == 0 {
		// What is typed in an editor is the editor's.
		d.closesEditor()
	}
	if f.asks && types {
		// What is typed on a question goes to the question.
		return
	}
	switch what {
	case 0, 1, 2:
		// The blank before it: a reading drops a final line break, and two words would be one.
		text := " " + d.word() + []string{" ", "\n"}[d.r.Intn(2)]
		d.note("types %q", text)
		if strings.HasSuffix(text, "\n") {
			text = pasteStart + text + pasteEnd
		}
		f.types(text)
	case 3, 4, 5:
		d.edits(w)
	case 6:
		name := fmt.Sprintf("t%d", d.words)
		d.words++
		d.note("pastes the image %s in the terminal", name)
		f.pastes(name)
	case 7:
		d.note("takes the last word out in the terminal")
		d.readsAll()
		before, n := f.holds(), len(runWord.FindAllString(f.holds(), -1))
		for range 8 {
			f.types(keyBackspace)
			d.readsAll()
			if words := runWord.FindAllString(f.holds(), -1); len(words) < n && !strings.HasSuffix(strings.TrimRight(f.holds(), "0123456789"), "w") {
				break
			}
		}
		d.tookOut(before, f.holds())
	case 8:
		d.note("Enter in the terminal")
		s := f.u.drafts.state("b1")
		// A word that stands in another order on the two sides may be one the developer wrote again: it stays.
		_, rest := splitText(s.Draft, s.Prompt)
		for _, word := range d.wordsOf(rest) {
			d.maybe[word] = d.maybe[word] || slices.Contains(d.wordsOf(s.Prompt), word)
		}
		if s.Next != nil {
			// Nothing said whether the prompt had taken that text: Enter may have sent it, or what was there before. What both hold is
			// no doubt.
			next, before := d.wordsOf(*s.Next), d.wordsOf(s.Prompt)
			for _, word := range append(slices.Clone(next), before...) {
				if !slices.Contains(next, word) || !slices.Contains(before, word) {
					d.maybe[word] = true
				}
			}
		}
		f.types("\r")
	case 9:
		d.note("Ctrl+C in the terminal")
		d.readsAll()
		d.tookOut(f.holds(), "")
		f.types("\x03")
	case 10, 11:
		d.note("shows the terminal")
		w.syncs(DraftToPrompt)
	case 12, 13:
		d.note("shows the conversation")
		w.syncs(DraftToField)
	case 14:
		d.note("the window syncs")
		w.syncs("")
	case 15, 16:
		d.sends(w)
	case 17:
		switch {
		case f.run.State == molten.AgentStateWorking || f.run.State == molten.AgentStateWaiting:
			d.note("the agent rests")
			f.rests()
		case d.r.Intn(2) == 0:
			d.note("the agent works")
			f.works()
		default:
			d.note("the agent asks")
			d.readsAll()
			f.waits()
		}
	case 18:
		f.helperStops = []string{"", "", "moltenpromptcall", "moltenprompttext", "moltenpromptwritten"}[d.r.Intn(5)]
		f.takes = []time.Duration{40 * time.Millisecond, 40 * time.Millisecond, 400 * time.Millisecond, 5 * time.Second}[d.r.Intn(4)]
		d.note("the helper stops at %q, a key takes %s", f.helperStops, f.takes)
	case 19:
		d.note("the answer to the window is lost")
		w.lost = true
		w.syncs("")
	case 20:
		if f.u.env.DraftDir != "" {
			d.note("the app restarts")
			d.syncAll()
			f.restartApp()
			d.openWindows()
		}
	case 21:
		d.readsAll()
		if f.asks || f.run.State == molten.AgentStateWorking {
			// It presses Ctrl+C at the prompt only: in a turn, that key stops it.
			return
		}
		d.note("MoltenTerm empties the prompt for a command: %s", d.look())
		// What the draft had not read yet goes with it, as the developer who asked for the command was told.
		draft := d.wordsOf(f.u.drafts.state("b1").Draft)
		for _, word := range runWord.FindAllString(f.holds(), -1) {
			d.out[word] = d.out[word] || !slices.Contains(draft, word)
		}
		f.clears()
	}
	if d.r.Intn(3) > 0 {
		try := d.r.Intn(2)
		if d.r.Intn(2) == 0 {
			f.quiet()
		}
		done := f.step(try)
		d.note("  a try of the worker (%d): %v, %s", try, done, d.look())
	}
}

// closesEditor: a key that the agent read too late may have opened the developer's own editor (prompteditor.go).
func (d *draftRun) closesEditor() {
	if d.f.open != 0 {
		d.note("closes the editor")
		d.f.closeEditor()
	}
}

func (d *draftRun) readsAll() {
	for len(d.f.unread) > 0 || d.f.open != 0 {
		d.closesEditor()
		d.f.readAll()
	}
}

// tookOut: the developer pressed a key that turned before into after.
func (d *draftRun) tookOut(before string, after string) {
	kept := runWord.FindAllString(after, -1)
	for _, word := range runWord.FindAllString(before, -1) {
		if !slices.Contains(kept, word) {
			d.out[word] = true
		}
	}
}

// edits puts a word or an image somewhere in the field, or takes one out.
func (d *draftRun) edits(w *draftWindow) {
	text := shown(w.field)
	words := runWord.FindAllStringIndex(text, -1)
	if len(words) > 0 && d.r.Intn(4) == 0 {
		at := words[d.r.Intn(len(words))]
		word := text[at[0]:at[1]]
		d.note("%s takes out %s", w.client, word)
		d.out[d.real(word)] = true
		d.out[word] = true
		w.field = d.keeps(w.field, text[:at[0]]+text[at[1]:])
	} else {
		at := len(text)
		if len(words) > 0 && d.r.Intn(2) == 0 {
			at = words[d.r.Intn(len(words))][0]
		}
		word := d.word()
		if d.r.Intn(4) == 0 {
			word = "{" + fmt.Sprintf("c%d", d.words) + "}"
		}
		d.note("%s writes %s", w.client, word)
		w.field = d.keeps(w.field, text[:at]+[]string{" ", "\n"}[d.r.Intn(2)]+word+" "+text[at:])
	}
	if d.r.Intn(3) > 0 {
		d.note("  %q had %q in common with the draft %q", shown(w.field), shown(w.agreed), d.f.draft())
		w.syncs("")
		d.note("  then %s", d.look())
	}
}

// keeps is a text of the field after a change, its images as they were.
func (d *draftRun) keeps(was draftText, text string) draftText {
	now := drafted(text)
	for i := range now.Images {
		name := "{" + now.Images[i].Id + "}"
		for _, image := range was.Images {
			if "{"+image.key()+"}" == name || image.key() == now.Images[i].key() {
				now.Images[i] = image
			}
		}
	}
	return now
}

// real is what an image of the field shows, for one that the prompt holds under a number.
func (d *draftRun) real(word string) string {
	var n int
	if _, err := fmt.Sscanf(word, "{#%d}", &n); err == nil {
		return "{" + d.f.live[n] + "}"
	}
	return word
}

func (d *draftRun) wordsOf(text draftText) []string {
	words := runWord.FindAllString(shown(draftText{Text: text.Text, Images: namedImages(text.Images)}), -1)
	for i := range words {
		words[i] = d.real(words[i])
	}
	return words
}

func (d *draftRun) sends(w *draftWindow) {
	f := d.f
	message, sent := shown(w.field), len(f.sent)
	var meant []string
	for _, word := range runWord.FindAllString(message, -1) {
		meant = append(meant, d.real(word))
	}
	enters := 0
	for _, chunk := range f.unread {
		if chunk.data == "\r" {
			enters++
		}
	}
	res := w.sends()
	d.note("%s sends %q: %s %s", w.client, message, res.Result, res.Reason)
	// The agent may take the Enter after the answer.
	f.readAll()
	if res.Result != InputSent {
		return
	}
	// An Enter typed in the terminal before may still have waited for the agent.
	if len(f.sent) < sent+1 || len(f.sent) > sent+1+enters {
		d.fails("a message that was sent made %d messages", len(f.sent)-sent)
	}
	if got := runWord.FindAllString(f.sent[len(f.sent)-1], -1); !slices.Equal(got, meant) {
		d.fails("sent %q for %q", got, meant)
	}
}

func (d *draftRun) fails(format string, args ...any) {
	d.f.t.Helper()
	d.f.t.Fatalf(format+"\n%s", append(args, strings.Join(d.steps, "\n"))...)
}

func (d *draftRun) look() string {
	s := d.f.u.drafts.state("b1")
	look := fmt.Sprintf("the prompt holds %q, the draft %q", d.f.holds(), d.f.draft())
	if s.Next != nil || d.f.holds() != shown(s.Prompt) {
		look += fmt.Sprintf(" (the prompt was seen with %q", d.wordsOf(s.Prompt))
		if s.Next != nil {
			look += fmt.Sprintf(", and was to take %q", d.wordsOf(*s.Next))
		}
		look += ")"
	}
	return look
}

func (d *draftRun) openWindows() {
	d.windows = nil
	for range 2 {
		w := d.f.window(fmt.Sprintf("window%d", d.r.Int63()))
		w.syncs("")
		d.windows = append(d.windows, w)
	}
}

func (d *draftRun) syncAll() {
	for _, w := range d.windows {
		w.syncs("")
	}
}

// ends brings everything to rest, then looks for each word.
func (d *draftRun) ends() {
	f := d.f
	d.note("the end: %s, sent %q", d.look(), f.sent)
	f.helperStops, f.takes = "", 40*time.Millisecond
	d.readsAll()
	f.u.env.Sleep(time.Minute)
	f.rests()
	d.syncAll()
	// A key of a late helper is waited for until the agent shows that it reads its keys.
	f.types("\x1b")
	f.quiet()
	f.watch.output("b1", []byte("> "))
	f.quiet()
	last := []string{DraftToField, DraftToPrompt}[d.r.Intn(2)]
	for _, dir := range []string{last, DraftToField, DraftToPrompt} {
		d.windows[0].syncs(dir)
		if !f.settles() {
			d.fails("the draft does not get to the %s: %s", dir, d.look())
		}
		d.note("the %s: %s", dir, d.look())
	}
	d.syncAll()
	draft := f.u.drafts.state("b1").Draft
	named := draftText{Text: draft.Text, Images: namedImages(draft.Images)}
	held := runWord.FindAllString(shown(named), -1)
	for i := range held {
		held[i] = d.real(held[i])
	}
	prompt := runWord.FindAllString(f.holds(), -1)
	if live := slices.DeleteFunc(slices.Clone(held), func(w string) bool { return strings.HasPrefix(w, "{gone#") }); !slices.Equal(live, prompt) {
		d.fails("the draft has %q and the prompt %q", live, prompt)
	}
	for _, w := range d.windows {
		if !w.field.same(d.windows[0].field) || len(runWord.FindAllString(w.shows(), -1)) != len(held) {
			d.fails("%s shows %q, the draft is %q", w.client, w.shows(), held)
		}
	}
	var left []string
	for _, message := range f.sent {
		if strings.Contains(message, "[Image #") {
			d.fails("a mark was sent for an image: %q", message)
		}
		left = append(left, runWord.FindAllString(message, -1)...)
	}
	count := func(list []string, word string) (n int) {
		for _, w := range list {
			if w == word {
				n++
			}
		}
		return n
	}
	for n := 1; n <= d.words; n++ {
		for _, word := range []string{fmt.Sprintf("w%dw", n), fmt.Sprintf("{c%d}", n)} {
			sent, kept := count(left, word), count(held, word)
			wrote := slices.ContainsFunc(d.steps, func(s string) bool {
				return strings.Contains(s, "writes "+word) || strings.Contains(s, "types \" "+word)
			})
			switch {
			case !wrote:
			case kept > 1 || (sent > 1 && !d.maybe[word]):
				d.fails("%s was sent %d times and is in the draft %d times", word, sent, kept)
			case sent == 1 && kept == 1 && !d.maybe[word]:
				d.fails("%s was sent, and is in the draft too", word)
			case sent+kept == 0 && !d.out[word]:
				d.fails("%s is lost", word)
			}
		}
	}
}

// The invariant of #3197: every word the developer wrote, and did not take out, left once or is in the draft. Nothing else left.
func TestDraftRandom(t *testing.T) {
	log.SetOutput(io.Discard)
	defer log.SetOutput(os.Stderr)
	runs := 1500
	if testing.Short() {
		runs = 300
	}
	dir := t.TempDir()
	for seed := range runs {
		// Only the runs with a restart of the app need the files.
		kept := ""
		if seed%4 == 0 {
			kept = filepath.Join(dir, fmt.Sprint(seed))
		}
		f := makeDraftTerm(t, kept)
		d := &draftRun{f: f, r: rand.New(rand.NewSource(int64(seed))), out: map[string]bool{}, maybe: map[string]bool{}}
		d.note("run %d", seed)
		d.openWindows()
		for range 5 + d.r.Intn(30) {
			d.does()
		}
		d.ends()
	}
}
