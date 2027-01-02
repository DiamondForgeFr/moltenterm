// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// makeOutTerm is a Claude Code that keeps the messages of a turn in its queue, as the real one does.
func makeOutTerm(t *testing.T, dir string) *draftTerm {
	f := makeDraftTerm(t, dir)
	f.queues = true
	return f
}

// puts sends what the field holds to the outbox, as the window does.
func (w *draftWindow) puts(id string, text string) DraftView {
	w.f.t.Helper()
	w.writes(text)
	return w.asks(DraftRequest{Edit: w.edit(), Send: &OutboxSend{Id: id, Agent: "claude"}})
}

func (w *draftWindow) asks(req DraftRequest) DraftView {
	w.f.t.Helper()
	req.BlockId = "b1"
	view, err := w.f.u.ConversationDraft(req)
	if err != nil {
		w.f.t.Fatalf("the request was refused: %v", err)
	}
	w.takes(view)
	return view
}

// runsBox is the worker of the outbox until it waits for something else than time, or for more than some minutes.
func (f *draftTerm) runsBox(steps int) {
	for range steps {
		done, wait := f.u.outStep("b1", 0)
		if done || wait == 0 {
			return
		}
		if wait > 0 {
			f.u.env.Sleep(wait)
		}
	}
}

// box is what the windows show of the outbox.
func (f *draftTerm) box() string {
	var out []string
	for _, i := range f.u.drafts.view("b1").Outbox {
		what := i.Phase
		if i.Reason != "" {
			what += "(" + i.Reason + ")"
		}
		if i.Cancelling {
			what += " cancelling"
		}
		out = append(out, shown(draftText{Text: i.Text, Images: namedImages(i.Images)})+": "+what)
	}
	return strings.Join(out, " | ")
}

func expectBox(t *testing.T, f *draftTerm, what string, box string, draft string, sent ...string) {
	t.Helper()
	if got := f.box(); got != box {
		t.Errorf("%s: the outbox is %q, want %q", what, got, box)
	}
	if got := f.draft(); got != draft {
		t.Errorf("%s: the draft is %q, want %q", what, got, draft)
	}
	if !slices.Equal(f.sent, sent) {
		t.Errorf("%s: sent %q, want %q", what, f.sent, sent)
	}
	if len(f.answered) > 0 {
		t.Errorf("%s: a question got the keys %q", what, f.answered)
	}
}

func TestOutboxGoesInItsOrder(t *testing.T) {
	f := makeOutTerm(t, "")
	w := f.window("w1")
	w.puts("1", "one")
	if w.shows() != "" {
		t.Errorf("the field still shows %q", w.shows())
	}
	w.puts("2", "two")
	w.puts("3", "three")
	expectBox(t, f, "sent from the field", "one: waiting | two: waiting | three: waiting", "")
	f.runsBox(8)
	// The agent works on the first, and has the second in its queue: the third waits in MoltenTerm.
	expectBox(t, f, "in the first turn", "two: entered(held) | three: waiting", "", "one")
	if len(f.queue) != 1 {
		t.Errorf("the agent holds %d messages", len(f.queue))
	}
	// It reads the second between two steps.
	f.takesQueued()
	f.runsBox(8)
	expectBox(t, f, "the second one read", "three: entered(held)", "", "one", "two")
	f.ends()
	f.runsBox(8)
	expectBox(t, f, "the turn's end", "", "", "one", "two", "three")
}

// Whatever the agent does, the message leaves the field, and it goes once it can.
func TestOutboxWaitsAndGoes(t *testing.T) {
	for _, c := range []struct {
		name           string
		before, after  func(f *draftTerm)
		text           string
		reason, leaves string
	}{
		{"a question on the screen", (*draftTerm).waits, (*draftTerm).rests, "go on", InputReasonWaiting, "go on"},
		{"a permission request", func(f *draftTerm) { f.u.env.RequestInFlight = func(string) bool { return true } },
			func(f *draftTerm) { f.u.env.RequestInFlight = func(string) bool { return false } }, "go on", InputReasonRequestPending, "go on"},
		{"a command in a turn", (*draftTerm).works, (*draftTerm).rests, "/context", InputReasonWorking, "/context"},
		{"no agent", (*draftTerm).endAgent, (*draftTerm).startAgent, "go on", InputReasonNoAgent, "go on"},
		{"somebody types", func(f *draftTerm) { f.types("x") }, (*draftTerm).quiet, "go on", InputReasonTyping, "go on"},
		{"an editor of theirs", func(f *draftTerm) { f.types(keyEditor); f.u.env.Sleep(5 * time.Second) }, func(f *draftTerm) { f.closeEditor(); f.quiet() }, "go on", InputReasonEditorOpen, "go on"},
	} {
		f := makeOutTerm(t, "")
		c.before(f)
		f.window("w1").puts("1", c.text)
		f.runsBox(1)
		expectBox(t, f, c.name+", before", c.text+": waiting("+c.reason+")", f.draft())
		c.after(f)
		f.runsBox(20)
		expectBox(t, f, c.name+", after", "", f.draft(), c.leaves)
	}
}

// The text that somebody wrote in the terminal comes to the field, and the message leaves without it.
func TestOutboxAndATextOfTheTerminal(t *testing.T) {
	f := makeOutTerm(t, "")
	f.types("mine")
	f.window("w1").puts("1", "go on")
	f.quiet()
	f.runsBox(8)
	expectBox(t, f, "a text there", "", "mine", "go on")
}

func TestOutboxTakesAnyMessage(t *testing.T) {
	long := strings.Repeat("a long line of words\n", 1200)
	for _, c := range []struct{ name, text, sent string }{
		{"a long one", long, strings.TrimSpace(long)},
		{"one that ends with a mention", "look at @main.go", "look at @main.go"},
	} {
		f := makeOutTerm(t, "")
		if view := f.window("w1").puts("1", c.text); view.Refused != nil {
			t.Fatalf("%s: refused, %s", c.name, view.Refused.Message)
		}
		f.runsBox(8)
		expectBox(t, f, c.name, "", "", c.sent)
	}
	for text, reason := range map[string]string{"!ls": InputReasonModeStart, "/context {a}": InputReasonImageCommand, " ": InputReasonUnknownAction} {
		f := makeOutTerm(t, "")
		w := f.window("w1")
		view := w.puts("1", text)
		if view.Refused == nil || view.Refused.Reason != reason || len(view.Outbox) > 0 {
			t.Errorf("%q: %+v", text, view)
		}
		if strings.TrimSpace(text) != "" && w.shows() != text {
			t.Errorf("%q left the field, which shows %q", text, w.shows())
		}
	}
}

// Until the agent read the message, it can be taken back, before what the field holds.
func TestOutboxCancel(t *testing.T) {
	for _, c := range []struct {
		name string
		text string
		// until: what the agent did with it.
		until func(f *draftTerm)
		box   string
		draft string
		sent  []string
		late  bool
	}{
		{"it waits", "{a} go on", (*draftTerm).waits, "", "{a} go on\nnext", nil, false},
		{"the agent's queue has it", "go on", func(f *draftTerm) { f.works(); f.runsBox(4) }, "", "go on\nnext", nil, false},
		{"the agent read it", "go on", func(f *draftTerm) { f.runsBox(4) }, "", "next", []string{"go on"}, true},
		{"the agent read it in its turn", "go on", func(f *draftTerm) { f.works(); f.runsBox(4); f.takesQueued() }, "", "next", []string{"go on"}, true},
		{"the agent reads it at that moment", "go on", func(f *draftTerm) {
			f.works()
			f.runsBox(4)
			f.stops = func() {
				if len(f.queue) > 0 && f.open == 0 {
					f.takesQueued()
				}
			}
		}, "", "next", []string{"go on"}, true},
	} {
		f := makeOutTerm(t, "")
		w := f.window("w1")
		if strings.HasPrefix(c.name, "it waits") {
			c.until(f)
		}
		w.puts("1", c.text)
		if !strings.HasPrefix(c.name, "it waits") {
			c.until(f)
		}
		w.writes("next").syncs("")
		view := w.asks(DraftRequest{Cancel: "1"})
		f.runsBox(8)
		f.stops = nil
		expectBox(t, f, c.name, c.box, c.draft, c.sent...)
		view = f.u.drafts.view("b1")
		late := slices.ContainsFunc(view.Read, func(r OutboxRead) bool { return r.Id == "1" && r.Late })
		if late != c.late {
			t.Errorf("%s: read %+v", c.name, view.Read)
		}
		if f.prompt != "" && c.late {
			t.Errorf("%s: the prompt holds the copy %q", c.name, f.prompt)
		}
		// What came back leaves once, when it is sent again.
		f.asks = false
		f.ends()
		f.quiet()
		w.syncs("")
		w.puts("2", w.shows())
		f.runsBox(20)
		if all := sentTexts(f); strings.Count(all, "go on") != 1 || strings.Count(all, "next") != 1 {
			t.Errorf("%s: sent %q in the end", c.name, f.sent)
		}
	}
}

// Up takes all that the queue holds: a message of somebody else there keeps MoltenTerm from pressing it.
func TestOutboxCancelBesideAnotherMessage(t *testing.T) {
	f := makeOutTerm(t, "")
	w := f.window("w1")
	w.puts("1", "one")
	f.works()
	f.runsBox(4)
	f.types("theirs", "\r")
	f.quiet()
	w.asks(DraftRequest{Cancel: "1"})
	f.runsBox(3)
	expectBox(t, f, "beside another", "one: entered("+InputReasonShared+")", "")
	if len(f.queue) != 2 {
		t.Errorf("the queue holds %+v", f.queue)
	}
}

// The agent's queue puts the message back in the prompt. After a stop of MoltenTerm's it goes again by itself, once. After any key of a
// person it is theirs: they may have meant to change it, or not to send it.
func TestOutboxGivenBack(t *testing.T) {
	for _, c := range []struct {
		name  string
		after func(f *draftTerm)
		draft string
		sent  []string
	}{
		{"a stop of MoltenTerm's", func(f *draftTerm) { f.goesUp(); f.rests() }, "", []string{"go on"}},
		{"a stop of MoltenTerm's, beside another message", func(f *draftTerm) {
			f.queue[0].raw = "theirs\n" + f.queue[0].raw
			f.goesUp()
			f.rests()
		}, "go on\ntheirs\n", nil},
		{"Escape", func(f *draftTerm) { f.types("\x1b"); f.goesUp(); f.rests() }, "go on", nil},
		{"Up, and nothing else", func(f *draftTerm) { f.types(keyUp); f.readAll() }, "go on", nil},
		{"Up, and the turn ends", func(f *draftTerm) { f.types(keyUp); f.readAll(); f.ends() }, "go on", nil},
		{"Up, some words more, and the turn ends", func(f *draftTerm) {
			f.types(keyUp)
			f.readAll()
			f.types(" ", "l", "a", "t", "e", "r")
			f.ends()
		}, "go on later", nil},
		{"Up, and some words less", func(f *draftTerm) { f.types(keyUp); f.readAll(); f.types("\x7f", "\x7f", "\x7f") }, "go", nil},
		{"Up, and the app starts again", func(f *draftTerm) { f.types(keyUp); f.readAll(); f.restartApp() }, "go on", nil},
		{"Up, a correction, and their Enter", func(f *draftTerm) {
			f.types(keyUp)
			f.readAll()
			f.types("!", "\r")
			f.readAll()
			f.takesQueued()
		}, "", []string{"go on!"}},
	} {
		f := makeOutTerm(t, t.TempDir())
		f.works()
		w := f.window("w1")
		w.syncs(DraftToField)
		f.settles()
		w.puts("1", "go on")
		f.runsBox(4)
		expectBox(t, f, c.name+", in the queue", "go on: entered(held)", "")
		c.after(f)
		f.runsBox(20)
		f.quiet()
		f.runsBox(20)
		f.step(0)
		expectBox(t, f, c.name, "", c.draft, c.sent...)
		if len(f.queue) > 0 {
			t.Errorf("%s: the agent's queue holds %+v", c.name, f.queue)
		}
	}
}

func TestOutboxOfARunThatIsGone(t *testing.T) {
	f := makeOutTerm(t, "")
	f.waits()
	w := f.window("w1")
	w.puts("1", "one")
	w.puts("2", "two")
	f.runsBox(2)
	f.endAgent()
	f.startAgent()
	f.runsBox(4)
	expectBox(t, f, "another run", "one: asking(otherrun) | two: waiting", "")
	w.asks(DraftRequest{Resend: "1"})
	f.runsBox(8)
	expectBox(t, f, "the first sent", "two: asking(otherrun)", "", "one")
	w.asks(DraftRequest{Cancel: "2"})
	expectBox(t, f, "the second back", "", "two", "one")
}

// With nothing that tells what became of a message, MoltenTerm asks, and never sends it twice by itself.
func TestOutboxUnproven(t *testing.T) {
	f := makeOutTerm(t, "")
	f.recordsIn = time.Hour
	w := f.window("w1")
	w.puts("1", "one")
	// The turn of a hook nobody hears.
	f.stops = func() {
		if len(f.sent) > 0 {
			f.rests()
		}
	}
	f.runsBox(60)
	expectBox(t, f, "no record", "one: asking(unproven)", "", "one")
	// The record comes late.
	f.recordsIn = 0
	f.transcript[0].known = time.Time{}
	f.runsBox(3)
	expectBox(t, f, "a late record", "", "", "one")
}

// Two windows show the same outbox, and the same send asked twice is one message.
func TestOutboxOfTwoWindows(t *testing.T) {
	f := makeOutTerm(t, "")
	f.waits()
	a, b := f.window("w1"), f.window("w2")
	a.writes("one").syncs("")
	b.syncs("")
	a.puts("1", "one")
	if view := b.puts("2", "one"); view.Refused == nil || view.Refused.Reason != InputReasonDraftChanged {
		t.Errorf("the same draft left twice: %+v", view)
	}
	edit := a.edit()
	send := DraftRequest{BlockId: "b1", Edit: edit, Send: &OutboxSend{Id: "3"}}
	edit.Now = DraftText{Text: "three"}
	for range 2 {
		if view, err := f.u.ConversationDraft(send); err != nil || view.Refused != nil {
			t.Fatalf("%+v, %v", view, err)
		}
	}
	a.asks(DraftRequest{})
	if got := b.asks(DraftRequest{}); len(got.Outbox) != 2 {
		t.Errorf("the other window shows %+v", got.Outbox)
	}
	expectBox(t, f, "both", "one: waiting | three: waiting", "")
}

// Claude Code's list of background agents has the keyboard, where Enter opens one: no key goes there. Where its footer was not
// seen, the editor's key is the one that is pressed, and with no answer to it no other one is.
func TestOutboxAndTheListOfAgents(t *testing.T) {
	data, err := os.ReadFile("../../../frontend/moltenterm-shell/agent-screen/agent-list-screens.json")
	if err != nil {
		t.Fatal(err)
	}
	var screens map[string]any
	if err := json.Unmarshal(data, &screens); err != nil {
		t.Fatal(err)
	}
	lists := 0
	for name, rows := range screens {
		rows, _ := rows.([]any)
		screen := ""
		for _, row := range rows {
			screen += fmt.Sprint(row) + "\r\n"
		}
		isList := strings.HasPrefix(name, "keyboard in the list")
		if isList {
			lists++
		}
		f := makeOutTerm(t, "")
		f.types("\x1b[B")
		f.quiet()
		f.watch.output("b1", []byte(screen))
		if got := f.watch.promptKeys("b1").inAgentList(); got != isList {
			t.Errorf("%s: in the list %v", name, got)
		}
		if !isList {
			continue
		}
		f.asks = true
		f.window("w1").puts("1", "one")
		f.runsBox(6)
		expectBox(t, f, name, "one: waiting("+InputReasonAgentList+")", "")
		// They leave the list.
		f.types("\x1b")
		f.readAll()
		f.asks, f.answered = false, nil
		f.quiet()
		f.runsBox(20)
		expectBox(t, f, name+", and back", "", "", "one")
	}
	if lists == 0 {
		t.Error("no recorded screen has the keyboard in the list")
	}

	f := makeOutTerm(t, "")
	f.types("\x1b[B")
	f.quiet()
	f.asks = true
	f.window("w1").puts("1", "one")
	f.runsBox(3)
	if got := f.box(); got != "one: waiting("+InputReasonPromptBusy+")" {
		t.Errorf("the outbox is %q", got)
	}
	if !slices.Equal(f.answered, []string{keyEditor}) {
		t.Errorf("the list got the keys %q", f.answered)
	}
	f.types("\x1b")
	f.readAll()
	f.asks, f.answered = false, nil
	f.watch.output("b1", []byte("the prompt is drawn again"))
	f.runsBox(40)
	expectBox(t, f, "back in the prompt", "", "", "one")
}

// The words of the footer in a text of the agent are no list.
func TestAgentListInAText(t *testing.T) {
	f := makeOutTerm(t, "")
	f.types("a")
	f.watch.output("b1", []byte("the footer says enter to view · x to stop"))
	if f.watch.promptKeys("b1").inAgentList() {
		t.Error("a text was taken for the list")
	}
}

// The app stops before and after each write of its file and each key, whatever the agent was doing: every message arrives once,
// in its order, or the conversation shows it and asks.
func TestOutboxAndTheStopsOfTheApp(t *testing.T) {
	type scene struct {
		name  string
		first func(f *draftTerm)
		// cancels: the first message is taken back once the agent has it.
		cancels bool
		texts   []string
	}
	for _, s := range []scene{
		{"at rest", func(*draftTerm) {}, false, []string{"one", "two", "three"}},
		{"in a turn", (*draftTerm).works, false, []string{"one", "two", "three"}},
		{"with images", func(*draftTerm) {}, false, []string{"{a} one", "two {b} or three", "four"}},
		{"images in a turn", (*draftTerm).works, false, []string{"{a} one", "two {b} or three", "four"}},
		{"an image taken back in a turn", (*draftTerm).works, true, []string{"{a} one", "two"}},
		{"a text in the prompt", func(f *draftTerm) { f.types("mine"); f.quiet() }, false, []string{"one", "two"}},
		{"taken back in a turn", (*draftTerm).works, true, []string{"one", "two"}},
		{"an agent that reads late", func(f *draftTerm) { f.takes = 3 * time.Second }, false, []string{"one", "two"}},
		{"an agent that reads late, in a turn", func(f *draftTerm) { f.works(); f.takes = 3 * time.Second }, true, []string{"one", "two"}},
		{"a record that comes late", func(f *draftTerm) { f.recordsIn = 4 * time.Second }, false, []string{"one", "two"}},
		{"a record that comes late, in a turn", func(f *draftTerm) { f.works(); f.recordsIn = 4 * time.Second }, true, []string{"one", "two"}},
		{"a long message", func(*draftTerm) {}, false, []string{strings.Repeat("words ", 3000) + "end", "two"}},
	} {
		for at := 1; ; at++ {
			f := makeOutTerm(t, t.TempDir())
			s.first(f)
			w := f.window("w1")
			for i, text := range s.texts {
				w.puts(strconv.Itoa(i+1), text)
			}
			stopped := f.stopsAt(at, func() {
				f.runsBox(3)
				if s.cancels {
					w.asks(DraftRequest{Cancel: "1"})
				}
				for range len(s.texts) + 2 {
					f.runsBox(8)
					f.ends()
				}
			})
			if !stopped {
				if at < 10 {
					t.Errorf("%s: only %d places where the app may stop", s.name, at)
				}
				break
			}
			what := fmt.Sprintf("%s, stop %d", s.name, at)
			f.restartApp()
			if view := f.u.drafts.view("b1"); s.cancels && len(view.Outbox) > 0 && view.Outbox[0].Id == "1" {
				f.window("w2").asks(DraftRequest{Cancel: "1"})
			}
			for range 2*len(s.texts) + 4 {
				f.runsBox(40)
				f.readAll()
				f.ends()
				f.quiet()
			}
			f.checksAll(t, what, s.texts)
		}
	}
}

// checksAll: each text was sent once, or is in the draft or the outbox, and those that were sent are in their order.
func (f *draftTerm) checksAll(t *testing.T, what string, texts []string) {
	t.Helper()
	last, left := -1, f.draft()+"\n"+f.box()
	for _, text := range texts {
		n := 0
		for i, sent := range f.sent {
			if sent == text {
				n++
				if i < last {
					t.Errorf("%s: sent %q, out of order", what, f.sent)
				}
				last = i
			}
		}
		inLeft := strings.Count(left, text)
		if n+inLeft != 1 {
			t.Errorf("%s: %q was sent %d times, and is there %d times: sent %q, left %q, prompt %q", what, text, n, inLeft, f.sent, left, f.prompt)
		}
	}
	for _, sent := range f.sent {
		if !slices.Contains(texts, sent) && sent != "mine" {
			t.Errorf("%s: sent %q, which nobody wrote", what, sent)
		}
	}
	if len(f.answered) > 0 {
		t.Errorf("%s: a question got %q", what, f.answered)
	}
}

// stopsAt runs does, and stops the app at the at-th of its keys and writes: a crash writes nothing on its way out. false: it
// ended before.
func (f *draftTerm) stopsAt(at int, does func()) (stopped bool) {
	file := filepath.Join(f.u.env.DraftDir, "b1.json")
	var kept []byte
	n := 0
	mayStop := func() {
		if stopped {
			return
		}
		if n++; n == at {
			kept, _ = os.ReadFile(file)
			stopped = true
			panic("the app stops")
		}
	}
	changed := f.u.env.DraftChanged
	f.stops = mayStop
	f.u.drafts.changed = func(c DraftChange) { changed(c); mayStop() }
	func() {
		defer func() {
			if r := recover(); r != nil && !stopped {
				panic(r)
			}
		}()
		does()
	}()
	f.stops, f.u.drafts.changed = nil, changed
	if !stopped {
		return false
	}
	if kept == nil {
		os.Remove(file)
	} else if err := os.WriteFile(file, kept, 0600); err != nil {
		f.t.Fatal(err)
	}
	return true
}

// A question that opens behind any key of a message gets none of the next ones, and the message goes once it is answered.
func TestOutboxAndAQuestionBehindEachKey(t *testing.T) {
	for _, text := range []string{"go on", "{a} look", "one\ntwo", "in a turn {a}"} {
		for at := 1; ; at++ {
			f := makeOutTerm(t, "")
			w := f.window("w1")
			w.puts("1", text)
			w.puts("2", "then this")
			if strings.HasPrefix(text, "in a turn") {
				f.works()
			}
			calls, opened := 0, false
			// Called before and after each key.
			f.stops = func() { calls++ }
			f.ticks = func() {
				// It opens as soon as the agent read the key: nothing can hold back one that is on its way.
				if !opened && calls >= 2*at && len(f.unread) == 0 && f.open == 0 {
					f.waits()
					opened = true
				}
			}
			for range 6 {
				f.runsBox(8)
			}
			f.stops, f.ticks = nil, nil
			what := fmt.Sprintf("%q, a question behind key %d", text, at)
			if !opened {
				if at < 3 {
					t.Errorf("%s: no such key", what)
				}
				break
			}
			if len(f.answered) > 0 {
				t.Errorf("%s: it got %q", what, f.answered)
			}
			for range 6 {
				f.rests()
				f.runsBox(20)
				f.readAll()
				f.ends()
				f.quiet()
			}
			f.checksAll(t, what, []string{text, "then this"})
			if len(f.sent) != 2 {
				t.Errorf("%s: sent %q, the outbox is %q", what, f.sent, f.box())
			}
		}
	}
}

// Every reason of this package for which nothing is typed is in the table, with what ends the wait or what the writer may do, and
// has its words in both languages.
func TestEveryReasonHasItsWayOut(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	reasons := map[string]string{}
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(token.NewFileSet(), name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			spec, ok := n.(*ast.ValueSpec)
			if !ok {
				return true
			}
			for i, id := range spec.Names {
				if !strings.HasPrefix(id.Name, "InputReason") || i >= len(spec.Values) {
					continue
				}
				if lit, ok := spec.Values[i].(*ast.BasicLit); ok {
					reasons[id.Name], _ = strconv.Unquote(lit.Value)
				}
			}
			return true
		})
	}
	if len(reasons) < 40 {
		t.Fatalf("only %d reasons were found", len(reasons))
	}
	words := map[string]map[string]any{}
	for _, language := range []string{"en", "fr"} {
		data, err := os.ReadFile("../../../frontend/moltenterm-shell/i18n/locales/" + language + ".json")
		if err != nil {
			t.Fatal(err)
		}
		var all struct {
			Conversation struct {
				Outbox struct {
					Reason map[string]any `json:"reason"`
				} `json:"outbox"`
			} `json:"conversation"`
		}
		if err := json.Unmarshal(data, &all); err != nil {
			t.Fatal(err)
		}
		words[language] = all.Conversation.Outbox.Reason
	}
	for name, reason := range reasons {
		why, ok := outReasons[reason]
		switch {
		case !ok:
			t.Errorf("%s is not in the table of reasons", name)
			continue
		case why.Way == OutAsks && why.Ends != "", why.Way != OutAsks && why.Ends == "", why.Way != OutAsks && why.Act != "":
			t.Errorf("%s: %+v says both or neither of what ends the wait and what the writer may do", name, why)
		}
		for language, said := range words {
			if text, _ := said[reason].(string); text == "" {
				t.Errorf("%s has no words in %s (conversation.outbox.reason.%s)", name, language, reason)
			}
		}
	}
	if why := outReasonOf("a new one"); why.Way != OutAsks || why.Act == "" {
		t.Errorf("a reason nobody decided about: %+v", why)
	}
}

// The message goes to no agent but the one it was written for.
func TestOutboxOfAnotherAgent(t *testing.T) {
	f := makeOutTerm(t, "")
	f.waits()
	f.window("w1").puts("1", "one")
	if m, _ := f.u.drafts.firstOut("b1"); m.Agent != molten.AgentIdClaude || m.Process == (draftAgent{}) {
		t.Errorf("kept for %+v", m)
	}
}
