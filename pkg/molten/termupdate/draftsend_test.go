// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"math/rand"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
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

// The keys said that a person's text was in the prompt, for sure, and the prompt was empty: it is read, so the message simply
// goes, and the next one is not held either.
func TestDraftSendToAnEmptyPromptSaidToBeForeign(t *testing.T) {
	for name, before := range map[string]func(f *draftTerm){
		"the agent rests": func(*draftTerm) {},
		"the agent works": func(f *draftTerm) { f.works() },
		"read before, by a switch of the display": func(f *draftTerm) {
			w := f.window("w2")
			w.syncs(DraftToField)
			f.step(0)
		},
	} {
		for _, message := range []string{"do it", "do it, look at {a}"} {
			f := makeDraftTerm(t, "")
			if before(f); f.run.State == molten.AgentStateWorking && strings.Contains(message, "{") {
				// An image waits for the agent's rest, whatever the prompt holds.
				continue
			}
			f.watch.input("b1", []byte("h"))
			f.quiet()
			if in := f.watch.state("b1"); !in.Foreign || !in.Known || f.prompt != "" {
				t.Fatalf("%s: the watch says %+v, the prompt holds %q", name, in, f.prompt)
			}
			w := f.window("w1")
			if res := w.writes(message).sends(); res.Result != InputSent || res.Brought || w.shows() != "" {
				t.Errorf("%s: %+v, the field shows %q", name, res, w.shows())
			}
			f.rests()
			f.quiet()
			keys := editorKeys(f)
			if res := w.writes("and then").sends(); res.Result != InputSent || editorKeys(f) != keys {
				t.Errorf("%s: the next one: %+v, the prompt read %d times", name, res, editorKeys(f)-keys)
			}
			expectDraft(t, f, name, "", "", message, "and then")
		}
	}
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

// A person pastes an image in the terminal, or types there, while a message with images goes in: no image is lost, and none is
// there twice.
func TestDraftSendAndAnImagePastedMeanwhile(t *testing.T) {
	types := func(f *draftTerm) { f.types("me") }
	pastes := func(f *draftTerm) { f.clipboard = "late"; f.types("\x16") }
	for _, c := range []struct {
		name    string
		held    bool
		message string
		at      func(f *draftTerm) bool
		does    func(f *draftTerm)
		left    string
		prompt  string
	}{
		// The prompt holds an image of the message, which is laid there.
		{"an image before the message is laid", true, "do it, look at {#5}", func(f *draftTerm) bool { return true }, pastes, "do it, look at {#5}\n{#6}", "look {shot}{late}"},
		// The path of the message's image is in the terminal, and the agent did not read it yet.
		{"a word while the image goes in", false, "{a} do it", func(f *draftTerm) bool { return len(f.unread) > 0 }, types, "{a}me\n do it", "{a}me"},
		{"an image while the image goes in", false, "{a} do it", func(f *draftTerm) bool { return len(f.unread) > 0 }, pastes, "{a}{#6}\n do it", "{a}{late}"},
		{"an image while the second one goes in", false, "{a} {b} do it", func(f *draftTerm) bool { return f.prompt == "[Image #5] " && len(f.unread) > 0 }, pastes, "{a} {b}{#7}\n do it", "{a} {b}{late}"},
	} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		if c.held {
			f.types("look ")
			f.pastes("shot")
			f.quiet()
			w.syncs(DraftToField)
			f.settles()
			w.syncs("")
		}
		done := false
		during := func() {
			if !done && f.u.drafts.state("b1").Out != nil && c.at(f) {
				done = true
				c.does(f)
			}
		}
		takes := f.takes
		if !c.held {
			// The agent reads the path only some time after the person's keys were heard.
			f.takes = 400 * time.Millisecond
		}
		f.ticks, f.stops = during, during
		res := w.writes(c.message).sends()
		f.ticks, f.stops, f.takes = nil, nil, takes
		if !done || res.Result == InputSent {
			t.Errorf("%s: %+v (%v)", c.name, res, done)
		}
		f.quiet()
		w.syncs(DraftToField)
		f.settles()
		w.syncs("")
		if w.shows() != c.left || f.holds() != c.prompt {
			t.Errorf("%s: the field shows %q, want %q; the prompt holds %q, want %q", c.name, w.shows(), c.left, f.holds(), c.prompt)
		}
		if res := w.sends(); res.Result != InputSent {
			t.Errorf("%s: then %+v", c.name, res)
		}
		if f.quiet(); len(f.sent) != 1 || strings.Count(f.sent[0], "{late}") != strings.Count(c.prompt, "{late}") || strings.Count(f.sent[0], "{a}") != strings.Count(c.message, "{a}") {
			t.Errorf("%s: sent %q", c.name, f.sent)
		}
	}
}

// The prompt is never what it was a moment ago: after a few keys the send says what to do, and the message is in the draft again.
func TestDraftSendToAPromptThatNeverSettles(t *testing.T) {
	for _, message := range []string{"do it", "{#5} do it"} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		f.pastes("shot")
		f.quiet()
		w.writes("do it").sends()
		n := 0
		f.stops = func() {
			if f.open == 0 {
				n++
				f.prompt = fmt.Sprint(imageLabel(5), " something else ", n)
			}
		}
		if message == "do it" {
			// Taken out of the field on purpose: nothing keeps the message from leaving but the prompt.
			w.writes("").syncs("")
		}
		pressed := editorKeys(f)
		res := w.writes(message).sends()
		if res.Result != InputRefused || res.Reason != InputReasonPromptStuck || res.Offer != OfferGoto {
			t.Errorf("%s: %+v", message, res)
		}
		if keys := editorKeys(f) - pressed; keys > 2*takeRounds+layRounds {
			t.Errorf("%s: %d keys", message, keys)
		}
		if !strings.Contains(w.shows(), "do it") || len(f.sent) != 0 {
			t.Errorf("%s: the field shows %q, sent %q", message, w.shows(), f.sent)
		}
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

// The agent reads its keys late, and a person pastes a text meanwhile: the answer of MoltenTerm's earlier key, from before that
// text, is not believed for the prompt of now. The message does not leave with their words.
func TestDraftSendWhileAnEarlierKeyWaits(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	f.takes = 5 * time.Second
	w.writes("do it").syncs(DraftToPrompt)
	typed := false
	f.ticks = func() {
		if !typed {
			typed = true
			f.types(pasteStart + "theirs\n" + pasteEnd)
		}
	}
	f.step(0)
	if res := w.sends(); res.Result == InputSent || w.shows() != "do it" {
		t.Errorf("%+v, the field shows %q", res, w.shows())
	}
	f.readAll()
	if f.open != 0 {
		// The late key may have been taken for the developer's own (lateKeys.theirs).
		f.closeEditor()
		f.readAll()
	}
	expectDraft(t, f, "a late key", "theirs\n", "do it")
}

// The app stopped right after it pasted an image, and a person's image is in the prompt: theirs is not taken for it, so that
// taking ours out of the field does not lose theirs.
func TestDraftWithAPersonsImageBeforeARestart(t *testing.T) {
	f := makeDraftTerm(t, t.TempDir())
	w := f.window("w1")
	w.writes("{a}").syncs("")
	f.u.drafts.update("b1", func(s *draftState) {
		s.agentIs(draftAgent{Pid: 200, StartMs: f.run.PidStartMs})
		s.Next, s.Pasted = &s.Draft, []DraftImage{{Id: wireId("a")}}
	})
	f.pastes("theirs")
	f.quiet()
	f.restartApp()
	w = f.window("w2")
	w.syncs(DraftToField)
	f.settles()
	w.syncs("")
	w.writes(strings.ReplaceAll(w.shows(), "{a}", "")).syncs(DraftToPrompt)
	f.settles()
	if got := strings.TrimSpace(f.holds()); got != "{theirs}" {
		t.Errorf("the prompt holds %q, the field shows %q", got, w.shows())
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

// draftRun is a developer who does anything, in any order, on both sides, also in the middle of what MoltenTerm does. Each word
// they write is written once in the run, so that what becomes of it is told from it alone.
type draftRun struct {
	f       *draftTerm
	r       *rand.Rand
	windows []*draftWindow
	words   int
	// wrote: the words and the images of the run. out: those the developer took out themselves. maybe: those of a send that a
	// crash cut, which may stay in the draft though they left.
	wrote, out, maybe map[string]bool
	// twice: an image was named more than once in the prompt, and its place in a message may be any of them.
	twice bool
	// unseen: the app stopped, or the agent read its keys seconds late. The number of an image pasted just then may never be known,
	// and the image is then shown twice: a known limit, where nothing is lost.
	unseen bool
	steps  []string
	// middles: one wait of MoltenTerm's in that many has something happen in it, 0 for none. inside: it happens now. busy: the
	// window whose message is on its way.
	middles int
	inside  bool
	busy    *draftWindow
	// cut is what the disk held when the app stopped.
	cut draftDisk
}

type draftDisk struct {
	file []byte
	meta waveobj.MetaMapType
}

var errAppStops = errors.New("the app stops")

var runWord = regexp.MustCompile(`w\d+w|\{[^}]*\}`)

// runGlued is the same as the draft has it: two words with no blank between them are one, behind the last one of a hand-off too.
var runGlued = regexp.MustCompile(`(?:this)?(?:w\d+w)+|\{[^}]*\}`)

func (d *draftRun) word() string {
	d.words++
	word := fmt.Sprintf("w%dw", d.words)
	d.wrote[word] = true
	return word
}

func (d *draftRun) image(kind string) string {
	d.words++
	name := fmt.Sprintf("%s%d", kind, d.words)
	d.wrote["{"+name+"}"] = true
	return name
}

func (d *draftRun) note(format string, args ...any) {
	if d.inside {
		format = "    IN THE MIDDLE " + format
	}
	d.steps = append(d.steps, fmt.Sprintf(format, args...))
}

// during runs what MoltenTerm does, while everyone goes on. false: the app stopped there, and runs again.
func (d *draftRun) during(w *draftWindow, does func()) (ended bool) {
	d.busy, d.f.ticks, d.f.stops = w, d.middle, d.mayStop
	defer func() {
		d.busy, d.f.ticks, d.f.stops = nil, nil, nil
		if stopped := recover(); stopped != nil {
			if stopped != errAppStops {
				panic(stopped)
			}
			d.comesBack()
		}
	}()
	does()
	return true
}

func (d *draftRun) draftFile() string { return filepath.Join(d.f.u.env.DraftDir, "b1.json") }

// mayStop: the app stops here. What it does on its way out is undone (comesBack): a crash writes nothing.
func (d *draftRun) mayStop() {
	if d.inside || d.middles == 0 || d.f.u.env.DraftDir == "" || d.r.Intn(6*d.middles) != 0 {
		return
	}
	d.cut = draftDisk{meta: d.f.meta}
	d.cut.file, _ = os.ReadFile(d.draftFile())
	panic(errAppStops)
}

func (d *draftRun) comesBack() {
	d.unseen = true
	d.note("    the app stops in the middle: %s", d.look())
	var err error
	if d.cut.file == nil {
		err = os.RemoveAll(d.draftFile())
	} else {
		err = os.WriteFile(d.draftFile(), d.cut.file, 0600)
	}
	if err != nil {
		d.fails("%v", err)
	}
	for _, w := range d.windows {
		// What the window had not sent yet went with it.
		for _, word := range d.wordsOf(wiredText(w.field)) {
			d.out[word] = d.out[word] || !slices.Contains(d.wordsOf(wiredText(w.agreed)), word)
		}
	}
	d.f.meta = d.cut.meta
	if slices.ContainsFunc(d.f.unread, func(c draftChunk) bool { return c.data == "\r" }) {
		// The agent takes the message long after the app that pressed Enter stopped: the next one finds no record of it, and keeps it.
		for _, word := range runWord.FindAllString(d.f.holds(), -1) {
			d.maybe[word] = true
		}
	}
	// A start takes longer than the agent needs to read a key: the helper it opens meanwhile finds no MoltenTerm, and changes nothing.
	d.f.unread = slices.DeleteFunc(d.f.unread, func(c draftChunk) bool { return c.data == keyEditor })
	d.f.restartApp()
	d.openWindows()
	d.note("    and runs again: %s", d.look())
}

func wiredText(d draftText) draftText { return draftText{Text: d.Text, Images: wireText(d).Images} }

// middle is what happens while MoltenTerm waits: a person types and pastes in the terminal, and the other window goes on. They
// press no Enter there, nor Ctrl+C: what these do then is a known doubt.
func (d *draftRun) middle() {
	d.mayStop()
	f := d.f
	if d.inside || d.middles == 0 || d.r.Intn(d.middles) != 0 || f.asks || f.open != 0 {
		return
	}
	d.inside = true
	defer func() { d.inside = false }()
	w := d.windows[d.r.Intn(len(d.windows))]
	if w == d.busy {
		w = d.windows[1-slices.Index(d.windows, w)]
	}
	switch d.r.Intn(8) {
	case 0:
		d.typesWords()
	case 1:
		d.pastesText()
	case 2:
		if !slices.ContainsFunc(f.unread, func(c draftChunk) bool { return c.data == "\x16" }) {
			f.clipboard = d.image("t")
			d.note("pastes the image %s in the terminal: %s", f.clipboard, d.look())
			f.types("\x16")
		}
	case 3:
		d.edits(w)
	case 4, 5:
		message := shown(w.field)
		res := w.sends()
		d.note("%s sends %q: %s %s", w.client, message, res.Result, res.Reason)
		if res.Result == InputSent {
			d.fails("two messages were typed at once")
		}
	case 6:
		dir := []string{DraftToPrompt, DraftToField}[d.r.Intn(2)]
		d.note("%s shows the %s", w.client, dir)
		w.syncs(dir)
	case 7:
		d.note("another try of the worker: %v", f.step(d.r.Intn(2)))
	}
}

func (d *draftRun) typesWords() {
	// The blank before it: a reading drops a final line break, and two words would be one.
	text := " " + d.word() + []string{" ", "\n"}[d.r.Intn(2)]
	if d.r.Intn(4) == 0 {
		// Right behind the last word, which it makes another one.
		text = text[1:]
	}
	d.note("types %q: %s", text, d.look())
	if strings.HasSuffix(text, "\n") {
		text = pasteStart + text + pasteEnd
	}
	d.f.types(text)
}

// pastesText: what a person copied from a page that had an object in it, or from the prompt itself.
func (d *draftRun) pastesText() {
	text := ""
	if live := slices.Sorted(maps.Keys(d.f.live)); len(live) > 0 && !d.inside && d.r.Intn(2) == 0 {
		d.twice = true
		text = " " + d.word() + " " + imageLabel(live[d.r.Intn(len(live))]) + " "
	} else {
		text = " " + d.word() + " " + imageMark + " " + d.word() + imageMark + " "
	}
	d.note("pastes %q: %s", text, d.look())
	d.f.types(pasteStart + text + pasteEnd)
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
	case 0, 1:
		d.typesWords()
	case 2:
		d.readsAll()
		d.pastesText()
	case 3, 4, 5:
		d.edits(w)
	case 6:
		name := d.image("t")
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
		if s := f.u.drafts.state("b1"); s.Next != nil && !s.Next.empty() && (s.Doubt == nil || !s.Doubt.Whole) {
			// Nobody knows whether the prompt had taken that text, nor what of it is left there.
			for _, word := range slices.Concat(d.wordsOf(*s.Next), d.wordsOf(s.Prompt)) {
				d.maybe[word] = true
			}
		}
	case 8:
		d.note("Enter in the terminal")
		s := f.u.drafts.state("b1")
		// A word that stands in another order on the two sides may be one the developer wrote again: it stays.
		_, rest := splitText(s.Draft, s.Prompt)
		for _, word := range d.wordsOf(rest) {
			d.maybe[word] = d.maybe[word] || slices.Contains(d.wordsOf(s.Prompt), word)
		}
		if s.Next != nil {
			// An image that was being taken out of the prompt: nobody knows whether it still was there, and the draft keeps it.
			for _, word := range d.wordsOf(s.Prompt) {
				if strings.HasPrefix(word, "{") && !slices.Contains(d.wordsOf(*s.Next), word) {
					d.maybe[word] = true
				}
			}
			// The image that left may be another one, when the number of this one was not seen.
			for _, image := range s.Next.withNumbers(slices.Concat(s.Pasted, s.Prompt.Images)).Images {
				if image.N == 0 || len(s.Next.words()) == 0 {
					d.maybe["{"+nameOfId(image.Id)+"}"] = true
				}
			}
		}
		f.recordsIn = []time.Duration{0, 0, 500 * time.Millisecond}[d.r.Intn(3)]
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
		for _, id := range slices.Sorted(maps.Keys(f.u.drafts.state("b1").Refused)) {
			if f.refuses[nameOfId(id)] = d.r.Intn(2) == 0; d.r.Intn(2) == 0 {
				d.note("the writer tries %s again", nameOfId(id))
				f.u.ConversationDraft(DraftRequest{BlockId: "b1", Retry: id})
			}
			break
		}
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
		d.unseen = d.unseen || f.takes > time.Second
		d.note("the helper stops at %q, a key takes %s", f.helperStops, f.takes)
	case 19:
		d.note("the answer to the window is lost")
		w.lost = true
		w.syncs("")
	case 20:
		if f.u.env.DraftDir != "" {
			d.note("the app restarts")
			d.unseen = true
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
		switch d.r.Intn(4) {
		case 0:
			d.clears()
		case 1:
			d.handsOff()
		default:
			d.commands(d.r.Intn(2) == 0)
		}
	}
	if d.r.Intn(3) > 0 {
		try, done := d.r.Intn(2), false
		if d.r.Intn(2) == 0 {
			f.quiet()
		}
		if d.during(nil, func() { done = f.step(try) }) {
			d.note("  a try of the worker (%d): %v, %s", try, done, d.look())
		}
	}
}

// clears: MoltenTerm empties the prompt by a key of its own.
func (d *draftRun) clears() {
	f := d.f
	d.note("MoltenTerm empties the prompt by itself: %s", d.look())
	// What the draft had not read yet goes with it.
	draft := d.wordsOf(f.u.drafts.state("b1").Draft)
	for _, word := range runWord.FindAllString(f.holds(), -1) {
		// An image that only the prompt had is gone with it.
		d.out[word] = d.out[word] || !slices.Contains(draft, word) || strings.HasPrefix(word, "{t")
	}
	f.clears()
}

// commands: a command of the bar. Confirmed, the developer agreed that the message of the prompt is cleared, which the images
// MoltenTerm laid by itself are no part of.
func (d *draftRun) commands(confirmed bool) {
	f := d.f
	typed, laid := f.u.holdsTyped("b1"), f.u.drafts.state("b1").laidAlone()
	before, sent := f.holds(), len(f.sent)
	d.note("a command of the bar (%v): %s", confirmed, d.look())
	// Nobody types while the developer answers the question.
	d.inside = true
	defer func() { d.inside = false }()
	var res AgentInputResult
	if !d.during(nil, func() { res = f.commands(confirmed) }) {
		return
	}
	d.note("  so: %s %s, %s", res.Result, res.Reason, d.look())
	// An image whose number nobody saw, as the app stopped while it was pasted, may be somebody's.
	if !typed && !d.unseen && res.Reason == InputReasonDraft {
		d.fails("a command asks to clear a message that nobody typed")
	}
	if res.Result != InputSent {
		return
	}
	if len(f.sent) != sent+1 || !strings.HasSuffix(f.sent[sent], "/context all") || runWord.MatchString(f.sent[sent]) {
		d.fails("the command left as %q", f.sent[sent:])
	}
	for _, word := range runWord.FindAllString(before, -1) {
		if !laid || !strings.HasPrefix(word, "{c") {
			d.out[word] = true
		}
	}
}

// handsOff: another agent's line, which goes alone unless somebody typed there.
func (d *draftRun) handsOff() {
	f := d.f
	typed, sent := f.u.holdsTyped("b1"), len(f.sent)
	d.note("a hand-off: %s", d.look())
	if !f.u.inputState("b1").Known {
		// After a start of the app, a prompt nobody heard is taken as empty (shareline.go): what is there may leave with the line.
		for _, word := range runWord.FindAllString(f.holds(), -1) {
			d.out[word], d.maybe[word] = true, true
		}
		typed = typed || f.holds() != ""
	}
	var res AgentInputResult
	if !d.during(nil, func() { res = f.u.typeLine(context.Background(), "b1", "please read this", true) }) {
		return
	}
	// The line is over: what the agent reads of it now is in the middle of nothing.
	d.inside = true
	f.readAll()
	d.inside = false
	d.note("  so: %s %s submitted=%v, %s", res.Result, res.Reason, res.Submitted, d.look())
	if d.middles > 0 || typed || res.Result != InputSent {
		return
	}
	if !res.Submitted || len(f.sent) != sent+1 || runWord.MatchString(f.sent[sent]) {
		d.fails("the hand-off did not leave alone: %q", f.sent[sent:])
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
	words := runGlued.FindAllStringIndex(text, -1)
	if len(words) > 0 && d.r.Intn(4) == 0 {
		at := words[d.r.Intn(len(words))]
		d.note("%s takes out %s", w.client, text[at[0]:at[1]])
		for _, word := range runWord.FindAllString(text[at[0]:at[1]], -1) {
			d.out[d.real(word)] = true
			d.out[word] = true
		}
		w.field = d.keeps(w.field, strings.TrimSuffix(text[:at[0]], " ")+" "+text[at[1]:])
	} else {
		at := len(text)
		if len(words) > 0 && d.r.Intn(2) == 0 {
			at = words[d.r.Intn(len(words))][0]
		}
		word := ""
		if d.r.Intn(4) == 0 {
			name := d.image("c")
			if word = "{" + name + "}"; d.r.Intn(6) == 0 {
				d.note("the agent does not take %s", name)
				d.f.refuses[name] = true
			}
		} else {
			word = d.word()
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
	var res ConversationResult
	d.note("%s sends %q: %s", w.client, message, d.look())
	// The agent asks something right before Enter, and the message stays in its prompt.
	asks := d.r.Intn(4) == 0
	if asks {
		f.u.env.RequestInFlight = func(string) bool {
			out := f.u.drafts.state("b1").Out
			return out != nil && len(out.words()) > 0 && strings.Contains(f.prompt, out.words()[0])
		}
		defer func() { f.u.env.RequestInFlight = func(string) bool { return false } }()
	}
	if !d.during(w, func() { res = w.sends() }) {
		return
	}
	d.note("  so: %s %s", res.Result, res.Reason)
	// The agent may take the Enter after the answer.
	f.readAll()
	if res.Result != InputSent {
		return
	}
	// An Enter typed in the terminal before may still have waited for the agent.
	if len(f.sent) < sent+1 || len(f.sent) > sent+1+enters {
		d.fails("a message that was sent made %d messages", len(f.sent)-sent)
	}
	got := runWord.FindAllString(f.sent[len(f.sent)-1], -1)
	if d.twice || d.unseen {
		slices.Sort(got)
		slices.Sort(meant)
	}
	if d.unseen {
		got, meant = onceEach(got), onceEach(meant)
	}
	if !slices.Equal(got, meant) {
		d.fails("sent %q for %q", got, meant)
	}
}

// onceEach keeps the first of each word.
func onceEach(words []string) (rtn []string) {
	for _, word := range words {
		if !slices.Contains(rtn, word) {
			rtn = append(rtn, word)
		}
	}
	return rtn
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
	if s.Doubt != nil {
		for _, text := range s.Doubt.Texts {
			look += fmt.Sprintf(", in doubt: %q", d.wordsOf(text.Text))
			for _, image := range text.Text.Images {
				look += fmt.Sprintf(" #%d", image.N)
			}
		}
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
	f.helperStops, f.takes, f.refuses = "", 40*time.Millisecond, nil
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
	live := slices.DeleteFunc(slices.Clone(held), func(w string) bool { return strings.HasPrefix(w, "{gone#") })
	if d.unseen {
		live, prompt = onceEach(live), onceEach(prompt)
	}
	if !slices.Equal(live, prompt) {
		d.fails("the draft has %q and the prompt %q", live, prompt)
	}
	for _, w := range d.windows {
		if !w.field.same(d.windows[0].field) || !slices.Equal(onceEach(d.wordsOf(wiredText(w.field))), onceEach(held)) {
			d.fails("%s shows %q, the draft is %q", w.client, w.shows(), held)
		}
	}
	var left []string
	for _, message := range f.sent {
		if strings.Contains(message, "[Image #") {
			d.fails("a mark was sent for an image: %q", message)
		}
		words := runWord.FindAllString(message, -1)
		if d.twice || d.unseen {
			// An image whose number was not seen may be pasted again beside itself.
			words = onceEach(words)
		}
		left = append(left, words...)
	}
	count := func(list []string, word string) (n int) {
		for _, w := range list {
			if w == word {
				n++
			}
		}
		return n
	}
	for _, word := range slices.Sorted(maps.Keys(d.wrote)) {
		sent, kept := count(left, word), count(held, word)
		if (d.unseen && strings.HasPrefix(word, "{c")) || (d.twice && strings.HasPrefix(word, "{")) {
			kept = min(kept, 1)
		}
		switch {
		case kept > 1 || (sent > 1 && !d.maybe[word]):
			d.fails("%s was sent %d times and is in the draft %d times", word, sent, kept)
		case sent == 1 && kept == 1 && !d.maybe[word]:
			d.fails("%s was sent, and is in the draft too", word)
		case sent+kept == 0 && !d.out[word]:
			d.fails("%s is lost", word)
		}
	}
}

// The invariant of #3197: every word the developer wrote, and did not take out, left once or is in the draft. Nothing else left.
func TestDraftRandom(t *testing.T) {
	log.SetOutput(io.Discard)
	defer log.SetOutput(os.Stderr)
	from, runs := 0, 1500
	if testing.Short() {
		runs = 300
	}
	// A longer look than each run of the tests takes: DRAFT_SEEDS=5000+20000.
	fmt.Sscanf(os.Getenv("DRAFT_SEEDS"), "%d+%d", &from, &runs)
	dir := t.TempDir()
	for seed := from; seed < from+runs; seed++ {
		runDraft(t, seed, dir)
		os.RemoveAll(filepath.Join(dir, fmt.Sprint(seed)))
	}
}

func runDraft(t *testing.T, seed int, dir string) {
	// Only the runs with a restart of the app need the files.
	kept := ""
	if seed%2 == 0 {
		kept = filepath.Join(dir, fmt.Sprint(seed))
	}
	f := makeDraftTerm(t, kept)
	d := &draftRun{f: f, r: rand.New(rand.NewSource(int64(seed))), wrote: map[string]bool{}, out: map[string]bool{}, maybe: map[string]bool{}}
	d.middles = []int{0, 15, 60}[seed%3]
	if seed%5 == 0 {
		// The transcript has the message otherwise than it was written: its images first, and no blank at its ends.
		f.records = func(text string) string {
			marks := strings.Join(promptImage.FindAllString(text, -1), "")
			return strings.TrimSpace(marks + " " + promptImage.ReplaceAllString(text, " "))
		}
	}
	f.untagged = seed%4 == 1
	d.note("run %d", seed)
	d.openWindows()
	for range 5 + d.r.Intn(30) {
		d.does()
	}
	d.ends()
}
