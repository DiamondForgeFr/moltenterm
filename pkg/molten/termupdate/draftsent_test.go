// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// refusedAtEnter: the agent asks something right before Enter, so the message stays in its prompt and in the draft.
func (f *draftTerm) refusedAtEnter(w *draftWindow, message string) {
	f.t.Helper()
	text := strings.TrimSpace(runWordless(message))
	f.u.env.RequestInFlight = func(string) bool { return strings.Contains(f.prompt, text) }
	if res := w.writes(message).sends(); res.Reason != InputReasonRequestPending || !res.Typed || w.shows() != message {
		f.t.Errorf("a request before Enter: %+v, the field shows %q", res, w.shows())
	}
	f.u.env.RequestInFlight = func(string) bool { return false }
}

// runWordless is the words that follow the images of a message.
func runWordless(message string) string { return message[strings.LastIndex(message, "}")+1:] }

// A message left in the prompt by a refusal, and sent from there by hand, is sent: the agent's transcript says so, and nothing
// writes it in the prompt again.
func TestDraftSentByHandAfterARefusal(t *testing.T) {
	for _, c := range []struct {
		name, message string
		does          func(f *draftTerm)
		left          string
		sent          string
	}{
		{"Enter", "do it", func(f *draftTerm) { f.types("\r") }, "", "do it"},
		{"with an image", "{a} do it", func(f *draftTerm) { f.types("\r") }, "", "{a} do it"},
		{"with a word behind it", "do it", func(f *draftTerm) { f.types(" now", "\r") }, "", "do it now"},
		{"with letters behind its last word", "do it", func(f *draftTerm) { f.types("em", "\r") }, "", "do item"},
		{"recorded a little later", "do it", func(f *draftTerm) { f.recordsIn = time.Second; f.types("\r") }, "", "do it"},
		// Nothing proves that the message left: it stays.
		{"taken out, and something else sent", "do it", func(f *draftTerm) { f.types("\x03", "do", "\r") }, "do it", "do"},
		{"taken out, and a longer one sent", "do it", func(f *draftTerm) { f.types("\x03", "do items", "\r") }, "do it", "do items"},
		{"a record that is another message's", "do it", func(f *draftTerm) { f.records = func(string) string { return "another" }; f.types("\r") }, "do it", "do it"},
		{"a transcript that is not written", "do it", func(f *draftTerm) { f.recordsIn = time.Hour; f.types("\r") }, "do it", "do it"},
	} {
		for _, dir := range []string{DraftToField, DraftToPrompt, ""} {
			f := makeDraftTerm(t, "")
			w := f.window("w1")
			f.refusedAtEnter(w, c.message)
			f.spawned = nil
			c.does(f)
			f.u.env.Sleep(100 * time.Millisecond)
			if dir == "" {
				// Nobody switches: the worker that the key started looks for the record.
				for _, does := range f.spawned {
					does()
				}
			} else {
				w.syncs(dir)
				f.settles()
			}
			if w.syncs(""); w.shows() != c.left {
				t.Errorf("%s, %q: the field shows %q, want %q", c.name, dir, w.shows(), c.left)
			}
			if got := sentTexts(f); got != c.sent {
				t.Errorf("%s, %q: sent %q, want %q", c.name, dir, got, c.sent)
			}
			if dir == DraftToPrompt && f.holds() != c.left {
				t.Errorf("%s: the prompt holds %q, want %q", c.name, f.holds(), c.left)
			}
		}
	}
}

// The send button, pressed right after Enter in the terminal: the message does not leave twice.
func TestDraftSentByHandThenFromTheField(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	f.refusedAtEnter(w, "do it")
	f.recordsIn = time.Second
	f.types("\r")
	if res := w.sends(); res.Reason != InputReasonDraftChanged || w.shows() != "" {
		t.Errorf("%+v, the field shows %q", res, w.shows())
	}
	expectDraft(t, f, "sent by hand", "", "", "do it")
}

// The app stops right after it pressed Enter: the transcript says that the message left.
func TestDraftSentRightBeforeACrash(t *testing.T) {
	f := makeDraftTerm(t, t.TempDir())
	w := f.window("w1")
	w.writes("do it").syncs("")
	file := filepath.Join(f.u.env.DraftDir, "b1.json")
	var kept []byte
	f.stops = func() {
		if slices.ContainsFunc(f.unread, func(c draftChunk) bool { return c.data == "\r" }) {
			kept, _ = os.ReadFile(file)
			panic("the app stops")
		}
	}
	func() {
		defer func() { recover() }()
		w.sends()
	}()
	f.stops = nil
	// What it did on its way out is undone: a crash writes nothing.
	if err := os.WriteFile(file, kept, 0600); err != nil || len(kept) == 0 {
		t.Fatalf("the draft was not kept: %v", err)
	}
	f.restartApp()
	w = f.window("w2")
	w.syncs(DraftToPrompt)
	f.settles()
	if w.syncs(""); w.shows() != "" {
		t.Errorf("after the crash, the field shows %q", w.shows())
	}
	expectDraft(t, f, "a crash", "", "", "do it")
}

// An older message with the same words, that the agent takes from its queue, proves nothing.
func TestDraftDoubtAndAnOlderRecord(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	w.writes("go on").sends()
	f.rests()
	f.quiet()
	f.refusedAtEnter(w, "go on")
	if f.u.provesSent("b1"); f.draft() != "go on" {
		t.Errorf("the draft is %q", f.draft())
	}
}

// What the agent recorded is compared with what was written, and a difference is logged without a word of it.
func TestDraftRecordedOtherwise(t *testing.T) {
	for _, c := range []struct {
		name, message string
		records       func(string) string
		want          string
	}{
		{"the same", "secret\n\n  text", nil, ""},
		{"the same with an image", "{a} secret text", nil, ""},
		{"blanks at the ends", "secret", func(s string) string { return s + "\n" }, ""},
		{"a word less", "secret text", func(string) string { return "secret" }, "messages=1 chars=11 recorded=6 images=0 marks=0 samewords=false"},
		{"blanks inside", "secret  text", func(string) string { return "secret text" }, "chars=12 recorded=11 images=0 marks=0 samewords=true"},
		{"an image twice", "{a} secret", func(s string) string { return s + " [Image #5]" }, "images=1 marks=2 samewords=true"},
	} {
		f := makeDraftTerm(t, "")
		logged := ""
		f.u.env.Logf = func(format string, args ...any) { logged += fmt.Sprintf(format, args...) }
		f.records, f.spawned = c.records, nil
		if res := f.window("w1").writes(c.message).sends(); res.Result != InputSent {
			t.Fatalf("%s: %+v", c.name, res)
		}
		for _, does := range f.spawned {
			does()
		}
		if (c.want == "") != (logged == "") || !strings.Contains(logged, c.want) || strings.Contains(logged, "secret") {
			t.Errorf("%s: logged %q, want %q", c.name, logged, c.want)
		}
	}
}

// The windows are told of other words than those that were written, for sure, and of nothing that may have another reason.
func TestDraftSentDiffers(t *testing.T) {
	less := func(string) string { return "secret" }
	for _, c := range []struct {
		name, message string
		records       func(string) string
		before        func(f *draftTerm)
		since         func(f *draftTerm, w *draftWindow)
		told          bool
	}{
		{name: "the same", message: "secret text"},
		{name: "a word less", message: "secret text", records: less, told: true},
		{name: "a word less beside an image", message: "{a} secret text", records: func(string) string { return "[Image #5] secret" }, told: true},
		{name: "other blanks", message: "secret\n\n  text", records: func(string) string { return " secret text\t" }},
		{name: "letters encoded otherwise", message: "caf\u00e9 secret", records: func(string) string { return "cafe\u0301 sec\u200bret" }},
		{name: "a long text shown by a mark", message: "secret text", records: func(string) string { return "[Pasted text #1 +40 lines]" }},
		{name: "a long text cut by a mark", message: "secret text", records: func(string) string { return "sec[...Truncated text #1 +40 lines...]ext" }},
		{name: "the agent worked", message: "secret text", records: less, before: (*draftTerm).works},
		{name: "somebody typed there since", message: "secret text", records: less, since: func(f *draftTerm, _ *draftWindow) { f.types("a") }},
		{name: "another message since", message: "secret text", records: less, since: func(f *draftTerm, w *draftWindow) { w.writes("more").sends() }},
		{name: "a hand-off since", message: "secret text", records: less, since: func(f *draftTerm, _ *draftWindow) { f.rests(); f.handsOff("read this") }},
		{name: "another agent since", message: "secret text", records: less, since: func(f *draftTerm, _ *draftWindow) { f.endAgent(); f.startAgent() }},
		{name: "recorded long after", message: "secret text", records: less, since: func(f *draftTerm, _ *draftWindow) { f.transcript[0].At += 20000 }},
		{name: "its own record comes second", message: "secret text", records: less, since: func(f *draftTerm, _ *draftWindow) {
			own := f.transcript[0]
			own.Text, own.At, own.known = "secret text", own.At+1, f.fakeTerm.now.Add(time.Second)
			f.transcript = append(f.transcript, own)
		}},
	} {
		f := makeDraftTerm(t, "")
		f.u.env.Logf = func(string, ...any) {}
		if c.before != nil {
			c.before(f)
		}
		w := f.window("w1")
		f.records, f.spawned = c.records, nil
		res := w.writes(c.message).sends()
		f.readAll()
		if res.Result != InputSent || len(f.spawned) == 0 {
			t.Fatalf("%s: %+v", c.name, res)
		}
		compares := f.spawned[len(f.spawned)-1]
		if c.since != nil {
			c.since(f, w)
		}
		f.told = nil
		compares()
		view := f.u.drafts.view("b1")
		if (view.Differs == res.SentAt) != c.told || (view.Differs != 0) != c.told {
			t.Errorf("%s: the windows are told of %d, sent at %d", c.name, view.Differs, res.SentAt)
		}
		if c.told && len(f.told) != 1 {
			t.Errorf("%s: %d events", c.name, len(f.told))
		}
	}
}

// The messages of several lines and the long ones of the trial, as Claude Code 2.1.358 records them, and as it did before: none is
// said to differ, and the record proves one that was sent by hand.
func TestDraftPastedMessages(t *testing.T) {
	trial := "R\u00e9ponds juste \u00ab ok \u00bb. \u00c9t\u00e9, c\u0153ur, \u00e7a \u2014 l'\u0153uf d\u2019hier \U0001f469\u200d\U0001f4bb \u2705\n\n  - une ligne  avec deux espaces\n\tune tabulation"
	long := strings.TrimSpace(strings.Repeat("a line of a long text\n", 300))
	quotes := "why is this there:\n<pasted_content id=\"1a\">\na line\n</pasted_content id=\"1a\">\nin my session?"
	for _, message := range []string{trial, long, quotes, "{a} " + trial, "see {a}one\ntwo {b} three\n\tfour"} {
		for _, untagged := range []bool{false, true} {
			name := fmt.Sprintf("%.20q untagged=%v", message, untagged)
			f := makeDraftTerm(t, "")
			f.untagged, f.u.env.Logf = untagged, func(line string, _ ...any) { t.Errorf("%s: logged as other words", name) }
			w := f.window("w1")
			f.spawned = nil
			if res := w.writes(message).sends(); res.Result != InputSent {
				t.Fatalf("%s: %s %s", name, res.Result, res.Reason)
			}
			f.readAll()
			for _, does := range f.spawned {
				does()
			}
			if view := f.u.drafts.view("b1"); view.Differs != 0 || len(f.transcript) != 1 {
				t.Errorf("%s: said to differ, %d records", name, len(f.transcript))
			}

			f = makeDraftTerm(t, "")
			f.untagged = untagged
			w = f.window("w1")
			f.refusedAtEnter(w, message)
			f.types("\r")
			f.readAll()
			f.u.env.Sleep(5 * time.Second)
			w.syncs("")
			if f.u.provesSent("b1"); strings.TrimSpace(f.draft()) != "" || len(f.sent) != 1 {
				t.Errorf("%s: sent by hand %d times, the draft is %.60q", name, len(f.sent), f.draft())
			}
		}
	}
}

// What is typed right behind the last word of a message that stayed makes that word longer, and does not add a second one.
func TestDraftWordGoneOnWithAfterARefusal(t *testing.T) {
	for _, dir := range []string{DraftToField, DraftToPrompt} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		f.refusedAtEnter(w, "do it")
		f.types("more")
		f.quiet()
		w.syncs(dir)
		if !f.settles() || strings.TrimSpace(f.draft()) != "do itmore" || strings.TrimSpace(f.holds()) != "do itmore" {
			t.Errorf("%s: the draft is %q, the prompt holds %q", dir, f.draft(), f.holds())
		}
	}
}

func TestDraftDoubtLeft(t *testing.T) {
	for _, c := range []struct {
		name, message, recorded string
		entered                 int64
		want                    bool
	}{
		{"the same", "do it", "do it", 0, true},
		{"a final line break", "do it\n", "do it", 0, true},
		{"a line break inside", "do\nit", "do it", 0, false},
		{"images by their marks", "see {a} there", "[Image #7] see there", 0, true},
		{"more behind it, by Enter", "do it", "do it now", 5, true},
		{"more behind it, not by Enter", "do it", "do it now", 0, false},
		{"more behind it, before Enter", "do it", "do it now", 20, false},
	} {
		d := draftDoubt{Texts: []doubtText{{Text: drafted(c.message)}}, At: 1, Entered: c.entered}
		if _, _, got := d.left([]companion.SentMessage{{At: 10, Text: c.recorded}}, draftImageDir); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
	d := draftDoubt{Texts: []doubtText{{Text: drafted("do it now"), Rest: drafted("do it now")}}, At: 1, Entered: 5, Whole: true}
	if rest, _, ok := d.left([]companion.SentMessage{{At: 10, Text: "do it"}}, draftImageDir); !ok || strings.TrimSpace(rest.Text) != "do it" {
		t.Errorf("less its last word: %q, %v", rest.Text, ok)
	}
	// They took its end out and wrote another.
	if rest, _, ok := d.left([]companion.SentMessage{{At: 10, Text: "do it later please"}}, draftImageDir); !ok || strings.TrimSpace(rest.Text) != "do it" {
		t.Errorf("another end: %q, %v", rest.Text, ok)
	}
	if _, _, ok := d.left([]companion.SentMessage{{At: 10, Text: "do nothing of this"}}, draftImageDir); ok {
		t.Errorf("one word of three alike is taken for the message")
	}
	// Only an image whose number is in the record left.
	pair := drafted("see {a} and {b} there")
	pair.Images[0].N, pair.Images[1].N = 7, 8
	both := draftDoubt{Texts: []doubtText{{Text: pair, Rest: drafted("see {a} and {b} there")}}, At: 1}
	if rest, _, ok := both.left([]companion.SentMessage{{At: 10, Text: "see and [Image #8] there [Image #9]"}}, draftImageDir); !ok || shown(rest) != "see and {b} there" {
		t.Errorf("one image of two: %q, %v", shown(rest), ok)
	}
	if _, _, ok := d.left([]companion.SentMessage{{At: 10, Text: "no"}, {At: 11, Text: "do"}}, draftImageDir); ok {
		t.Errorf("a later message counts for the one Enter sent")
	}
}

// A message left by hand with the path of an image the agent did not take: its words left, the image did not, whatever number a
// person's own image has there.
func TestDraftProofWithARefusedImage(t *testing.T) {
	id := wireId("a")
	text := draftText{Text: "see " + imageMark + " there", Images: []DraftImage{{Id: id, N: 7}}}
	d := draftDoubt{Texts: []doubtText{{Text: text, Rest: text}}, At: 1}
	recorded := "see " + draftImageDir + id + ".png there [Image #7]"
	rest, _, ok := d.left([]companion.SentMessage{{At: 10, Text: recorded}}, draftImageDir)
	if !ok || len(rest.Images) != 0 || strings.Join(rest.words(), " ") != "see there" {
		t.Errorf("left: %q with %d images, %v", rest.Text, len(rest.Images), ok)
	}

	// Its path seen in the prompt takes back the number that was guessed for it.
	s := draftState{Doubt: &d}
	s.notTaken([]DraftImage{{Id: id}})
	rest, _, ok = s.Doubt.left([]companion.SentMessage{{At: 10, Text: "see there [Image #7]"}}, draftImageDir)
	if !ok || len(rest.Images) != 0 {
		t.Errorf("another image's number takes it out of the draft: %d images, %v", len(rest.Images), ok)
	}
	if d.Texts[0].Text.Images[0].N != 7 {
		t.Errorf("the doubt others hold was changed")
	}
}
