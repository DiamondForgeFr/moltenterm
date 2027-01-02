// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"fmt"
	"log"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
)

// FR-CONV-010 (#3197): one draft, in the agent's prompt and in the message field. Each case is a sequence of what the developer
// does on either side; the prompt, the draft and what was sent are looked at after it.

// AC-1: what the conversation has goes to the prompt at the switch, and is not sent.
func TestDraftGoesToThePrompt(t *testing.T) {
	for _, c := range []struct {
		name, field string
		setup       func(f *draftTerm)
	}{
		{name: "one line", field: "look at this"},
		{name: "several lines", field: "one\n\n  two\nthree"},
		{name: "an image", field: "look at {a} here"},
		{name: "several images", field: "{a} and {b}\nthen {c}"},
		{name: "an image alone", field: "{a}"},
		{name: "what would be a command", field: "/compact"},
		{name: "a prompt whose state is not known", field: "look at this", setup: func(f *draftTerm) { f.restartApp() }},
		{name: "a prompt left in the shell mode", field: "look at this", setup: func(f *draftTerm) { f.types("!"); f.quiet() }},
		{name: "a prompt with a shell command", field: "!ls -l", setup: func(f *draftTerm) { f.types("!"); f.quiet() }},
	} {
		f := makeDraftTerm(t, "")
		if c.setup != nil {
			c.setup(f)
		}
		w := f.window("w1").writes(c.field)
		w.syncs(DraftToPrompt)
		if f.prompt != "" {
			t.Errorf("%s: the switch itself wrote in the prompt", c.name)
		}
		if !f.step(0) {
			t.Errorf("%s: the draft did not arrive", c.name)
		}
		expectDraft(t, f, c.name, c.field, c.field)
	}
}

// AC-2: the prompt's text shows in the conversation, and stays in the prompt.
func TestDraftTakesThePrompt(t *testing.T) {
	for _, c := range []struct {
		name string
		does func(f *draftTerm)
		want string
	}{
		{"one line", func(f *draftTerm) { f.types("look ", "at ", "this") }, "look at this"},
		{"several lines", func(f *draftTerm) { f.types(pasteStart + "one\n\ntwo" + pasteEnd) }, "one\n\ntwo"},
		{"an image", func(f *draftTerm) { f.types("look "); f.pastes("shot") }, "look {shot}"},
		{"a shell command", func(f *draftTerm) { f.types("!", "ls") }, "!ls"},
		{"nothing", func(f *draftTerm) {}, ""},
		{"a text taken out again", func(f *draftTerm) { f.types("a", "\x7f") }, ""},
		{"after a restart of the app", func(f *draftTerm) { f.types("typed before"); f.quiet(); f.restartApp() }, "typed before"},
	} {
		f := makeDraftTerm(t, "")
		c.does(f)
		f.quiet()
		w := f.window("w1")
		w.syncs(DraftToField)
		if !f.step(0) {
			t.Errorf("%s: the prompt was not read", c.name)
		}
		if view := w.syncs(""); view.Behind != "" {
			t.Errorf("%s: something is behind: %s", c.name, view.Behind)
		}
		if got := strings.ReplaceAll(w.shows(), "{#5}", "{shot}"); got != c.want || f.holds() != c.want || len(f.sent) != 0 {
			t.Errorf("%s: the field shows %q, the prompt holds %q, want %q; sent %q", c.name, got, f.holds(), c.want, f.sent)
		}
	}
}

// AC-2: back and forth, the same draft, with what each side does to it. An image keeps being one.
func TestDraftThroughTheSwitches(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	to := func(dir string) {
		t.Helper()
		w.syncs(dir)
		f.quiet()
		if !f.step(0) {
			t.Fatalf("the draft did not go to the %s", dir)
		}
		w.syncs("")
	}
	w.writes("look at {a} please")
	to(DraftToPrompt)
	expectDraft(t, f, "to the prompt", "look at {a} please", "look at {a} please")
	f.types(" and ")
	f.pastes("shot")
	to(DraftToField)
	expectDraft(t, f, "to the field", "look at {a} please and {shot}", "look at {a} please and {#6}")
	w.field = makeDraftText(strings.Replace(w.field.Text, "please", "now", 1), w.field.Images)
	to(DraftToPrompt)
	expectDraft(t, f, "a word changed", "look at {a} now and {shot}", "look at {a} now and {#6}")
	f.types("\x7f", "\x7f", "\x7f", "\x7f", "\x7f", "\x7f")
	to(DraftToField)
	expectDraft(t, f, "the last words taken out in the terminal", "look at {a} now", "look at {a} now")
	w.writes("")
	to(DraftToPrompt)
	expectDraft(t, f, "all of it taken out in the field", "", "")
	w.writes("{a} again")
	to(DraftToPrompt)
	expectDraft(t, f, "an image that comes back is pasted again", "{a} again", "{a} again")
}

// AC-3: a text on each side, and none is lost, doubled or sent.
func TestDraftJoinsTheTwoSides(t *testing.T) {
	for _, dir := range []string{DraftToField, DraftToPrompt} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		f.types("typed in the terminal")
		f.quiet()
		w.writes("written in the field {a}")
		w.syncs(dir)
		f.settles()
		w.syncs("")
		want := "typed in the terminal\nwritten in the field {a}"
		if dir == DraftToPrompt {
			want = "written in the field {a}\ntyped in the terminal"
		}
		if got := w.shows(); got != want || len(f.sent) != 0 {
			t.Errorf("to the %s: %q, want %q; sent %q", dir, got, want, f.sent)
		}
		w.syncs(DraftToPrompt)
		f.settles()
		expectDraft(t, f, "and then in the prompt", want, want)
	}
}

// AC-6: the agent works, or something holds the screen: the switch does not wait, and the draft follows once it can.
func TestDraftWaitsForThePrompt(t *testing.T) {
	// A Claude Code that works takes the key.
	f := makeDraftTerm(t, "")
	f.works()
	f.window("w1").writes("for later").syncs(DraftToPrompt)
	if !f.step(0) {
		t.Errorf("while the agent works, the draft did not go to its prompt")
	}
	expectDraft(t, f, "while the agent works", "for later", "for later")

	for name, holds := range map[string]func(f *draftTerm) (frees func()){
		"a question": func(f *draftTerm) func() { f.waits(); return f.rests },
		"a menu that MoltenTerm does not know of": func(f *draftTerm) func() {
			f.asks = true
			return func() {
				f.types("\x1b")
				f.quiet()
				f.asks = false
				f.watch.output("b1", []byte("> "))
			}
		},
		"no agent yet": func(f *draftTerm) func() { f.endAgent(); return f.startAgent },
	} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		frees := holds(f)
		w.writes("keep this {a}").syncs(DraftToPrompt)
		for try := range 3 {
			if f.step(try) || f.prompt != "" {
				t.Errorf("%s: the draft went somewhere", name)
			}
			f.quiet()
		}
		if got := w.syncs(""); got.Text == "" {
			t.Errorf("%s: the field lost the draft meanwhile", name)
		}
		frees()
		if !f.settles() {
			t.Errorf("%s: the draft did not follow", name)
		}
		expectDraft(t, f, name, "keep this {a}", "keep this {a}")
	}

	// To the field, the other way.
	f = makeDraftTerm(t, "")
	w := f.window("w1")
	f.types("typed before the question")
	f.quiet()
	f.waits()
	w.syncs(DraftToField)
	if f.step(0) {
		t.Errorf("the prompt was read behind a question")
	}
	if view := w.syncs(""); view.Behind != DraftBehindWaiting || view.Text != "" {
		t.Errorf("the field says %q of a prompt behind a question", view.Behind)
	}
	f.rests()
	f.settles()
	if view := w.syncs(""); view.Behind != "" || w.shows() != "typed before the question" {
		t.Errorf("once the prompt is back, the field shows %q (%s)", w.shows(), view.Behind)
	}
}

// A hand-over that had to wait never comes in the middle of what somebody types in the terminal.
func TestDraftThatIsLateWaitsForTheTypist(t *testing.T) {
	f := makeDraftTerm(t, "")
	f.waits()
	f.window("w1").writes("from the field").syncs(DraftToPrompt)
	f.step(0)
	f.rests()
	f.types("typing")
	f.u.env.Sleep(lateQuiet - 500*time.Millisecond)
	if f.step(1) || f.holds() != "typing" {
		t.Errorf("the draft came while somebody typed: %q", f.holds())
	}
	f.settles()
	expectDraft(t, f, "later", "from the field\ntyping", "from the field\ntyping")
}

// An image needs the agent at rest; the words do not wait for it.
func TestDraftImagesWaitForTheAgentsRest(t *testing.T) {
	f := makeDraftTerm(t, "")
	f.works()
	w := f.window("w1")
	w.writes("look at {a} here").syncs(DraftToPrompt)
	if f.step(0) {
		t.Errorf("the image was given up on")
	}
	expectDraft(t, f, "while the agent works", "look at here", "look at {a} here")
	if view := w.syncs(""); view.Behind != DraftBehindUnsent {
		t.Errorf("nothing says that the image is still to come (%q)", view.Behind)
	}
	f.rests()
	f.settles()
	expectDraft(t, f, "at rest", "look at {a} here", "look at {a} here")
	if view := w.syncs(""); view.Behind != "" {
		t.Errorf("the image is there, and %q is said", view.Behind)
	}

	// Enter pressed between the two: the text leaves, and the image stays in the field.
	f = makeDraftTerm(t, "")
	f.works()
	w = f.window("w1")
	w.writes("look at {a} here").syncs(DraftToPrompt)
	f.step(0)
	f.types("\r")
	f.readAll()
	if w.syncs(""); strings.TrimSpace(w.shows()) != "{a}" || !slices.Equal(f.sent, []string{"look at here"}) {
		t.Errorf("after Enter the field shows %q, sent %q", w.shows(), f.sent)
	}
}

// An image whose copy is gone stays in the field, which says that something did not follow.
func TestDraftWithAnImageThatIsGone(t *testing.T) {
	f := makeDraftTerm(t, "")
	f.gone["a"] = true
	w := f.window("w1")
	w.writes("look at {a} here").syncs(DraftToPrompt)
	if !f.step(0) {
		t.Errorf("the draft still tries to go")
	}
	if view := w.syncs(""); view.Behind != DraftBehindUnsent || w.shows() != "look at {a} here" || f.holds() != "look at here" {
		t.Errorf("%s: the field shows %q, the prompt %q", view.Behind, w.shows(), f.holds())
	}
}

// AC-6: the agent ends, and another one starts: its prompt is empty, and nobody took the draft out.
func TestDraftAndAnotherAgent(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	w.writes("look at {a}").syncs(DraftToPrompt)
	f.step(0)
	f.types(" and ")
	f.pastes("shot")
	w.syncs(DraftToField)
	f.quiet()
	f.step(0)
	f.startAgent()
	w.syncs(DraftToPrompt)
	f.settles()
	if got := f.holds(); got != "look at {a} and " {
		t.Errorf("the new agent's prompt holds %q", got)
	}
	// The image that only the old prompt had is nowhere any more: the field keeps its place and says so.
	if view := w.syncs(""); w.shows() != "look at {a} and {gone#6}" || !view.Images[1].Gone {
		t.Errorf("the field shows %q", w.shows())
	}
}

// AC-6: the app restarts at any time of a hand-over.
func TestDraftAndARestartOfTheApp(t *testing.T) {
	dir := t.TempDir()
	f := makeDraftTerm(t, dir)
	w := f.window("w1")
	w.writes("keep {a}").syncs("")
	f.restartApp()
	w = f.window("w2")
	if w.syncs(DraftToPrompt); w.shows() != "keep {a}" {
		t.Errorf("after a restart, the field shows %q", w.shows())
	}
	f.settles()
	expectDraft(t, f, "after a restart", "keep {a}", "keep {a}")
	f.types(" that")
	f.quiet()
	f.restartApp()
	w = f.window("w3")
	w.syncs(DraftToField)
	f.settles()
	expectDraft(t, f, "typed, then restarted", "keep {a} that", "keep {a} that")

	// A switch that waited goes on by itself.
	f.waits()
	w.syncs("")
	w.writes("keep {a} that and this").syncs(DraftToPrompt)
	f.step(0)
	f.restartApp()
	if f.u.drafts.state("b1").Dir != DraftToPrompt {
		t.Fatalf("the switch was forgotten")
	}
	f.rests()
	f.settles()
	expectDraft(t, f, "restarted behind a question", "keep {a} that and this", "keep {a} that and this")
}

// restartAtRest is a restart while the agent rests and tells nothing any more: its process alone says that it runs, and only some
// time after the start (known).
func (f *draftTerm) restartAtRest() (known func()) {
	rested, integration := f.run, f.u.env.Integration
	f.run = molten.AgentRunInfo{}
	f.u.env.Integration = func(blockId string) (molten.AgentIntegrationReport, bool) {
		report, ok := integration(blockId)
		return report, ok && f.run.Running
	}
	f.restartApp()
	return func() {
		f.run = molten.AgentRunInfo{Agent: rested.Agent, Running: true, State: molten.AgentStateIdle,
			Started: rested.PidStartMs, StartKnown: true, Pid: rested.Pid, PidStartMs: rested.PidStartMs}
	}
}

// arrival lets the worker go on as it does in the app, and tells how long after the switch the prompt showed the text, and the
// worker was done, on the terminal's own clock.
func (f *draftTerm) arrival(text string) (textAt time.Duration, doneAt time.Duration) {
	start := f.fakeTerm.now
	textAt = time.Hour
	f.ticks = func() {
		if strings.HasPrefix(f.holds(), text) {
			textAt = min(textAt, f.fakeTerm.now.Sub(start))
		}
	}
	defer func() { f.ticks = nil }()
	for try := range 12 {
		done, _, wait := f.u.handStep("b1", try)
		if done {
			return textAt, f.fakeTerm.now.Sub(start)
		}
		f.u.env.Sleep(wait)
	}
	return textAt, time.Hour
}

// The app restarts while the agent rests, and no event of the agent comes: the switch brings the text and its image as it does
// before a restart. Images that were in the prompt and never sent took numbers that no message tells of.
func TestDraftAfterARestartWithAnAgentAtRest(t *testing.T) {
	f := makeDraftTerm(t, t.TempDir())
	w := f.window("w1")
	to := func(dir string) {
		t.Helper()
		w.syncs(dir)
		if !f.settles() {
			t.Fatalf("the draft did not go to the %s", dir)
		}
		w.syncs("")
	}
	old := strings.Repeat("an older line\n", 40) + "word"
	for _, image := range []string{" {a}", " {b}", " {c}", " {d}", " {e}", ""} {
		w.writes(old + image)
		to(DraftToPrompt)
		to(DraftToField)
	}
	w.writes("the new text {f}").syncs("")

	known := f.restartAtRest()
	w = f.window("w2")
	w.syncs(DraftToField)
	if f.step(0) {
		t.Errorf("the hand-over ended before the agent's run was known")
	}
	if view := w.syncs(""); view.Behind == DraftBehindUnread {
		t.Errorf("the window says that the prompt cannot be read in this session")
	}
	known()
	if !f.settles() {
		t.Fatalf("the prompt was not read after the restart")
	}
	w.syncs(DraftToPrompt)
	if textAt, doneAt := f.arrival("the new text"); textAt > 2*time.Second || doneAt > 3*time.Second {
		t.Errorf("the text came after %v and the draft after %v; the prompt holds %q", textAt, doneAt, f.holds())
	}
	expectDraft(t, f, "after the restart", "the new text {f}", "the new text {f}")
	if view := w.syncs(DraftToField); view.Behind != "" || w.shows() != "the new text {f}" {
		t.Errorf("the field shows %q, behind %q", w.shows(), view.Behind)
	}
}

// The number of an image cannot be told from an older one for a while: the text does not wait for it.
func TestDraftTextDoesNotWaitForItsImage(t *testing.T) {
	f := makeDraftTerm(t, t.TempDir())
	w := f.window("w1")
	w.writes("an older text").syncs(DraftToPrompt)
	f.settles()
	w.writes("the new text {a}").syncs(DraftToPrompt)
	f.highest += 20
	if textAt, doneAt := f.arrival("the new text"); textAt > 2*time.Second || doneAt < placeholderWait {
		t.Errorf("the text came after %v and the draft after %v", textAt, doneAt)
	}
	expectDraft(t, f, "with a number that is not the next one", "the new text {a}", "the new text {a}")
}

// The images the prompt held before a restart have numbers that no message and no output tells of: the next ones follow them.
func TestDraftWithImagesFromBeforeARestart(t *testing.T) {
	f := makeDraftTerm(t, t.TempDir())
	for _, name := range []string{"t1", "t2", "t3", "t4", "t5"} {
		f.pastes(name)
	}
	f.quiet()
	f.window("w1").syncs(DraftToField)
	f.settles()
	f.restartApp()
	w := f.window("w2")
	w.syncs("")
	w.writes(w.shows() + " and {a} {b}")
	w.syncs(DraftToPrompt)
	f.settles()
	if got, want := f.holds(), "{t1}{t2}{t3}{t4}{t5} and {a} {b}"; got != want {
		t.Errorf("the prompt holds %q, want %q", got, want)
	}
	w.syncs(DraftToField)
	f.settles()
	if got, want := f.draft(), "{#5}{#6}{#7}{#8}{#9} and {a} {b}"; got != want {
		t.Errorf("the draft is %q, want %q", got, want)
	}
}

// The agent took an image, and MoltenTerm did not see its number: the image is the one it pasted, and is there once.
func TestDraftWithAnImageWhoseNumberWasNotSeen(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	f.types("look at ")
	f.quiet()
	w.syncs(DraftToField)
	f.settles()
	w.syncs("")
	f.highest += 20
	w.writes("look at {a} {b}").syncs(DraftToPrompt)
	f.settles()
	if got, want := f.holds(), "look at {a} {b}"; got != want {
		t.Errorf("the prompt holds %q, want %q", got, want)
	}
	w.syncs(DraftToField)
	f.settles()
	if got, want := f.draft(), "look at {a} {b}"; got != want {
		t.Errorf("the draft is %q, want %q", got, want)
	}
}

// The same, where the prompt holds an image of its own: the new number is not the one of that image, and nothing is pasted twice.
func TestDraftWithAnUnseenNumberBesideAnImageOfThePrompt(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	f.pastes("shot")
	f.types("look at ")
	f.quiet()
	w.syncs(DraftToField)
	f.settles()
	w.syncs("")
	f.highest += 20
	w.writes(w.shows() + "{a}").syncs(DraftToPrompt)
	f.settles()
	if got, want := f.holds(), "{shot}look at {a}"; got != want {
		t.Errorf("the prompt holds %q, want %q", got, want)
	}
	w.syncs(DraftToField)
	f.settles()
	if got, want := f.draft(), "{#5}look at {a}"; got != want {
		t.Errorf("the draft is %q, want %q", got, want)
	}
}

// /clear and Enter in the terminal: what left the prompt leaves the draft at once, and nothing else does.
func TestDraftLosesWhatTheTerminalSent(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	w.writes("go").syncs(DraftToPrompt)
	f.step(0)
	w.writes("go\nand this is for later").syncs("")
	f.types("\r")
	if w.syncs(""); w.shows() != "and this is for later" {
		t.Errorf("the field shows %q right after Enter", w.shows())
	}
	f.quiet()
	expectDraft(t, f, "sent from the terminal", "", "and this is for later", "go")

	f = makeDraftTerm(t, "")
	w = f.window("w1")
	w.writes("go").syncs(DraftToPrompt)
	f.step(0)
	f.types("\x03", "/clear", "\r")
	f.quiet()
	f.rests()
	w.syncs(DraftToField)
	f.step(0)
	expectDraft(t, f, "emptied, and a command", "", "", "/clear")
}

// MoltenTerm emptied the prompt for a command of its panel: nobody took the draft's words out, and the prompt gets them back.
func TestDraftAfterMoltenTermClearedThePrompt(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	w.writes("not sent yet").syncs(DraftToPrompt)
	f.step(0)
	f.clears()
	f.quiet()
	expectDraft(t, f, "cleared", "", "not sent yet")
	w.syncs(DraftToField)
	f.step(0)
	expectDraft(t, f, "then read", "", "not sent yet")
	w.syncs(DraftToPrompt)
	f.step(0)
	expectDraft(t, f, "then shown in the terminal", "not sent yet", "not sent yet")

	// What is sent in the terminal after that is another text.
	f.clears()
	f.types("go", "\r")
	f.quiet()
	f.rests()
	w.syncs(DraftToField)
	f.step(0)
	expectDraft(t, f, "then something else was sent there", "", "not sent yet", "go")
}

// An Enter that chose a file of a list took nothing out of the prompt: the next look finds the text again.
func TestDraftAfterAnEnterThatSentNothing(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	w.writes("look at @rea").syncs(DraftToPrompt)
	f.step(0)
	f.quiet()
	f.watch.input("b1", []byte("\r"))
	f.prompt = "look at @readme.md "
	if w.syncs(""); w.shows() != "" {
		t.Errorf("the field shows %q after an Enter", w.shows())
	}
	w.syncs(DraftToField)
	f.quiet()
	f.step(0)
	expectDraft(t, f, "the file chosen", "look at @readme.md ", "look at @readme.md ")
}

// AC-7: a prompt that cannot be read: each side keeps its text, and the view is told.
func TestDraftOfAPromptThatCannotBeRead(t *testing.T) {
	f := makeDraftTerm(t, "")
	f.run.Pid = 0
	f.u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	f.u.env.SettingsSetEditor = func(molten.AgentIntegrationReport, string) bool { return true }
	f.types("typed in the terminal")
	f.quiet()
	w := f.window("w1")
	w.writes("written in the field").syncs(DraftToField)
	if !f.step(0) {
		t.Errorf("the worker goes on for a prompt that is never read")
	}
	if view := w.syncs(""); view.Behind != DraftBehindUnread || w.shows() != "written in the field" {
		t.Errorf("the field shows %q (%s)", w.shows(), view.Behind)
	}
	w.syncs(DraftToPrompt)
	f.step(0)
	if view := w.syncs(""); view.Behind != DraftBehindUnsent || w.shows() != "written in the field" || f.holds() != "typed in the terminal" {
		t.Errorf("the field shows %q (%s), the prompt %q", w.shows(), view.Behind, f.holds())
	}
	if strings.Contains(typedKeys(f.inputTerm), keyEditor) {
		t.Errorf("a key was pressed in the prompt of an agent without the helper")
	}
}

func editorKeys(f *draftTerm) int { return strings.Count(typedKeys(f.inputTerm), keyEditor) }

// Texts that the draft does not hold to the letter: the prompt is rewritten in one go all the same, and refuses no message.
func TestDraftOfAPromptThatIsNotRebuilt(t *testing.T) {
	pasted := func(text string) func(f *draftTerm) {
		return func(f *draftTerm) { f.types(pasteStart + text + pasteEnd) }
	}
	for _, c := range []struct {
		name  string
		types func(f *draftTerm)
		shows string
		with  string
	}{
		{"an image named twice", func(f *draftTerm) { f.pastes("shot"); pasted(" and [Image #5]")(f) }, "{#5} and {#5}", "{shot} and {shot}more"},
		{"an object character", pasted("hello \uFFFC world"), "hello  world", "hello  worldmore"},
		{"a control character", pasted("a\x01b"), "ab", "abmore"},
		{"a mark that is no image's", pasted("see [Image #05] there"), "see [Image #05] there", "see [Image #05] theremore"},
	} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		c.types(f)
		f.quiet()
		held := f.prompt
		w.syncs(DraftToField)
		f.settles()
		if w.syncs(""); w.shows() != c.shows {
			t.Errorf("%s: the field shows %q, want %q", c.name, w.shows(), c.shows)
		}
		pressed := editorKeys(f)
		w.syncs(DraftToPrompt)
		if !f.step(0) || f.prompt != held || editorKeys(f) != pressed {
			t.Errorf("%s: with nothing to change, the prompt holds %q after %d keys", c.name, f.prompt, editorKeys(f)-pressed)
		}
		w.writes(w.shows() + "more").syncs(DraftToPrompt)
		if !f.step(0) || f.holds() != c.with || editorKeys(f) != pressed+1 {
			t.Errorf("%s: the prompt holds %q after %d keys, want %q", c.name, f.holds(), editorKeys(f)-pressed, c.with)
		}
		if res := w.sends(); res.Result != InputSent {
			t.Errorf("%s: %+v", c.name, res)
		}
		expectDraft(t, f, c.name, "", "", c.with)

		f = makeDraftTerm(t, "")
		c.types(f)
		f.quiet()
		w = f.window("w1")
		if res := w.writes("do it").sends(); res.Reason == InputReasonPromptImage {
			w.writes("do it").sends()
		}
		if !slices.Equal(f.sent, []string{"do it"}) {
			t.Errorf("%s: sent %q beside it", c.name, f.sent)
		}
	}
}

// A prompt that never settles, or cannot be read: the worker presses a few keys, says that the draft did not go, and presses no
// more until something changes.
func TestDraftWorkerStopsPressing(t *testing.T) {
	changes := func(f *draftTerm) {
		n := 0
		f.stops = func() {
			if f.open == 0 {
				n++
				f.prompt = fmt.Sprint("always something else ", n)
			}
		}
	}
	stops := func(f *draftTerm) { f.helperStops = agenteditor.CallCommand }
	for _, c := range []struct {
		name   string
		shows  string
		breaks func(f *draftTerm)
		ends   func(f *draftTerm)
		behind string
	}{
		{"a prompt that changes", DraftToPrompt, changes, func(f *draftTerm) { f.stops = nil; f.types(" x") }, DraftBehindUnsent},
		{"a helper that stops", DraftToPrompt, stops, func(f *draftTerm) { f.helperStops = ""; f.works(); f.rests() }, DraftBehindUnsent},
		{"a helper that stops before a look", DraftToField, stops, func(f *draftTerm) { f.helperStops = ""; f.types(" x") }, DraftBehindUnread},
	} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		f.types("typed")
		f.quiet()
		c.breaks(f)
		w.writes("written").syncs(c.shows)
		tries := func() {
			for range 20 {
				if f.step(1) {
					t.Errorf("%s: the draft arrived", c.name)
				}
				f.quiet()
			}
		}
		tries()
		pressed := editorKeys(f)
		if pressed == 0 || pressed > handTries*layRounds {
			t.Errorf("%s: %d keys", c.name, pressed)
		}
		if view := w.syncs(""); view.Behind != c.behind {
			t.Errorf("%s: %q is behind, want %q", c.name, view.Behind, c.behind)
		}
		tries()
		if more := editorKeys(f) - pressed; more != 0 {
			t.Errorf("%s: %d more keys", c.name, more)
		}
		c.ends(f)
		f.quiet()
		if !f.settles() {
			t.Errorf("%s: the draft does not arrive once it can", c.name)
		}
		if view := w.syncs(""); view.Behind != "" || !strings.Contains(w.shows(), "written") {
			t.Errorf("%s: then the field shows %q (%s)", c.name, w.shows(), view.Behind)
		}
	}
}

// Each turn of an agent that answers no key gives a few more tries, and no more than 6 in all.
func TestDraftWorkerOfAnAgentThatNeverAnswers(t *testing.T) {
	for _, dir := range []string{DraftToPrompt, DraftToField} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		f.types("typed")
		f.quiet()
		f.helperStops = agenteditor.CallCommand
		w.writes("written").syncs(dir)
		for range 30 {
			f.works()
			for range 3 {
				f.step(1)
				f.u.env.Sleep(time.Minute)
			}
			f.rests()
			for range 3 {
				f.step(1)
				f.u.env.Sleep(time.Minute)
			}
		}
		if pressed := editorKeys(f); pressed > 6 {
			t.Errorf("%s: %d keys in 30 turns, want %d at most", dir, pressed, 6)
		}
		if view := w.syncs(""); view.Behind == "" {
			t.Errorf("%s: nothing says that the draft stays behind", dir)
		}
		// A new switch is a new request of the developer.
		f.helperStops = ""
		w.syncs(map[string]string{DraftToPrompt: DraftToField, DraftToField: DraftToPrompt}[dir])
		if !f.settles() {
			t.Errorf("%s: the next switch does not arrive", dir)
		}
	}
}

// A process whose run never becomes known: the worker looks a while, then says that the draft stays behind, and goes on once the
// run is there.
func TestDraftWorkerWithNoRun(t *testing.T) {
	for _, dir := range []string{DraftToPrompt, DraftToField} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		f.types("typed")
		f.quiet()
		run := f.run
		f.run.Running = false
		w.writes("written").syncs(dir)
		if f.step(0) {
			t.Errorf("%s: the draft arrived with no run", dir)
		}
		if view := w.syncs(""); dir == DraftToPrompt && view.Behind != "" {
			t.Errorf("%s: %q is behind at once", dir, view.Behind)
		}
		waits := time.Duration(0)
		for try := range 2 * handTriesNoRun {
			_, _, wait := f.u.handStep("b1", try+1)
			waits = wait
			f.u.env.Sleep(wait)
		}
		if view := w.syncs(""); view.Behind == "" || waits != 0 {
			t.Errorf("%s: %q is behind, and the worker looks again after %s", dir, view.Behind, waits)
		}
		if editorKeys(f) != 0 {
			t.Errorf("%s: a key was pressed", dir)
		}
		f.run = run
		f.quiet()
		if !f.settles() {
			t.Errorf("%s: the draft does not arrive once the run is known", dir)
		}
		if view := w.syncs(""); view.Behind != "" {
			t.Errorf("%s: %q is still behind", dir, view.Behind)
		}
	}
}

// The answer of a rewrite that never came: the prompt is read again before anything else, and the draft is there once.
func TestDraftAfterARewriteNobodyAnswered(t *testing.T) {
	for _, stops := range []string{agenteditor.WrittenCommand, agenteditor.TextCommand, agenteditor.CallCommand} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		f.helperStops = stops
		w.writes("only once").syncs(DraftToPrompt)
		f.step(0)
		f.helperStops = ""
		f.settles()
		expectDraft(t, f, "the helper stopped at "+stops, "only once", "only once")
	}
}

// AC-8: two windows on one terminal.
func TestDraftInTwoWindows(t *testing.T) {
	f := makeDraftTerm(t, "")
	one, two := f.window("w1"), f.window("w2")
	one.writes("written in one").syncs("")
	if two.syncs(""); two.shows() != "written in one" {
		t.Errorf("the other window shows %q", two.shows())
	}
	if len(f.told) != 1 || f.told[0].BlockId != "b1" {
		t.Errorf("the windows were told %v", f.told)
	}
	one.writes("written in one, and more").syncs("")
	two.writes("now written in one").syncs("")
	one.syncs("")
	if one.shows() != two.shows() || one.shows() != "now written in one, and more" {
		t.Errorf("the windows show %q and %q", one.shows(), two.shows())
	}
	// The answer that was lost: what the window sends again changes nothing twice.
	one.lost = true
	one.writes(one.shows() + " again").syncs("")
	one.syncs("")
	one.syncs("")
	if want := "now written in one, and more again"; one.shows() != want || f.draft() != want {
		t.Errorf("after a lost answer, the window shows %q and the draft is %q", one.shows(), f.draft())
	}
}

// The text of a draft is in no log, and what tells of a change has none.
func TestDraftIsNeverLogged(t *testing.T) {
	var out bytes.Buffer
	log.SetOutput(&out)
	defer log.SetOutput(os.Stderr)
	f := makeDraftTerm(t, t.TempDir())
	w := f.window("w1")
	f.types("secret typed")
	f.quiet()
	w.writes("secret written {a}").syncs(DraftToPrompt)
	f.settles()
	f.waits()
	w.syncs(DraftToField)
	f.step(0)
	w.sends()
	f.rests()
	f.restartApp()
	f.quiet()
	f.window("w2").syncs(DraftToField)
	f.settles()
	if strings.Contains(out.String(), "secret") {
		t.Errorf("a draft is in the log:\n%s", out.String())
	}
	if len(f.told) == 0 {
		t.Errorf("no window was told")
	}
}
