// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

func pastesOf(f *draftTerm) int { return strings.Count(typedKeys(f.inputTerm), draftImageDir) }

// refusalsOf is what the field says of its images, by their names.
func refusalsOf(view DraftView) map[string]string {
	rtn := map[string]string{}
	for _, image := range view.Images {
		if image.Refused != "" {
			rtn[nameOfId(image.Id)] = image.Refused
		}
	}
	return rtn
}

// AC-5: an image is laid when it is added, and its words stay in the field. The message goes around it, and the image is pasted
// once.
func TestDraftImageLaidWhenAdded(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	w.writes("look at {a} here").syncs("")
	if len(f.spawned) != 1 || !f.step(0) {
		t.Fatalf("no worker lays the image (%d)", len(f.spawned))
	}
	expectDraft(t, f, "added", "{a}", "look at {a} here")
	if view := w.syncs(""); view.Behind != "" || len(refusalsOf(view)) != 0 {
		t.Errorf("the field says %q, %v", view.Behind, refusalsOf(view))
	}

	// Words typed in the field ask for nothing.
	w.writes("look at {a} here now").syncs("")
	if dir := f.u.drafts.state("b1").Dir; dir != "" {
		t.Errorf("words alone start the worker (%s)", dir)
	}

	w.writes("look at {a} here now {b}").syncs("")
	f.settles()
	expectDraft(t, f, "a second one", "{a}{b}", "look at {a} here now {b}")
	if res := w.sends(); res.Result != InputSent {
		t.Fatalf("the message: %s %s", res.Result, res.Reason)
	}
	f.readAll()
	expectDraft(t, f, "sent", "", "", "look at {a} here now {b}")
	if n := pastesOf(f); n != 2 {
		t.Errorf("2 images were pasted %d times", n)
	}
}

// An image taken out of the field leaves the prompt, and what a person wrote there stays.
func TestDraftImageTakenOut(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	f.types("typed")
	f.quiet()
	w.syncs(DraftToField)
	f.settles()
	w.writes(w.shows() + " {a} {b}").syncs("")
	f.settles()
	if got := f.holds(); got != "typed{a} {b}" {
		t.Fatalf("the prompt holds %q", got)
	}
	w.writes("typed {b}").syncs("")
	f.settles()
	if got := f.holds(); got != "typed {b}" {
		t.Errorf("with one image out, the prompt holds %q", got)
	}
}

// The agent does not take an image: the field says so of that image, the other ones are laid, and the writer tries it again.
func TestDraftImageRefusedWhenAdded(t *testing.T) {
	f := makeDraftTerm(t, t.TempDir())
	f.refuses = map[string]bool{"b": true}
	w := f.window("w1")
	w.writes("see {a} {b} {c}").syncs("")
	f.settles()
	view := w.syncs("")
	if got := refusalsOf(view); len(got) != 1 || got["b"] != InputReasonImageMissing {
		t.Fatalf("the field says %v of its images", got)
	}
	expectDraft(t, f, "refused", "{a} {c}", "see {a} {b} {c}")

	// It is asked no more until the writer asks.
	pasted := pastesOf(f)
	w.writes(w.shows() + "more").syncs("")
	for range 5 {
		f.step(0)
		f.quiet()
	}
	if n := pastesOf(f) - pasted; n != 0 {
		t.Errorf("the refused image was pasted %d times more", n)
	}

	// A restart keeps what is known of it.
	f.restartApp()
	w = f.window("w2")
	if got := refusalsOf(w.syncs("")); got["b"] == "" {
		t.Errorf("after a restart the field says nothing of the image")
	}

	// The message with that image is refused, with the image's own reason.
	if res := w.sends(); res.Result == InputSent || res.Reason != InputReasonImageMissing {
		t.Errorf("the message: %s %s", res.Result, res.Reason)
	}
	f.quiet()

	f.refuses = nil
	view, err := f.u.ConversationDraft(DraftRequest{BlockId: "b1", Retry: wireId("b")})
	if err != nil || len(refusalsOf(view)) != 0 {
		t.Errorf("the image tried again still shows %v (%v)", refusalsOf(view), err)
	}
	if !f.settles() {
		t.Errorf("the image is not laid once the agent takes it")
	}
	if w.syncs(""); w.shows() != "see {a} {b} {c}more" {
		t.Errorf("the field shows %q", w.shows())
	}
	if res := w.sends(); res.Result != InputSent {
		t.Fatalf("then the message: %s %s", res.Result, res.Reason)
	}
	f.readAll()
	if !slices.Equal(f.sent, []string{"see {a} {b} {c}more"}) {
		t.Errorf("sent %q", f.sent)
	}
}

// An image whose copy is gone, or whose number nothing could tell, says why at once, and nothing is pasted.
func TestDraftImageThatCannotBePasted(t *testing.T) {
	for reason, breaks := range map[string]func(f *draftTerm){
		InputReasonImageGone: func(f *draftTerm) { f.gone["a"] = true },
		InputReasonImageBase: func(f *draftTerm) { f.u.env.Placeholders.Base = nil },
	} {
		f := makeDraftTerm(t, "")
		breaks(f)
		w := f.window("w1")
		w.writes("see {a}").syncs("")
		f.settles()
		if got := refusalsOf(w.syncs(""))["a"]; got != reason || pastesOf(f) != 0 {
			t.Errorf("the field says %q, want %q; %d pastes", got, reason, pastesOf(f))
		}
	}
}

// While the agent works or asks, or somebody types in the terminal, no key is pressed: the image waits, and is laid after.
func TestDraftImageWaitsToBeLaid(t *testing.T) {
	for name, holds := range map[string]func(f *draftTerm) (frees func()){
		"at work":    func(f *draftTerm) func() { f.works(); return f.rests },
		"a question": func(f *draftTerm) func() { f.waits(); return f.rests },
		"a request": func(f *draftTerm) func() {
			f.u.env.RequestInFlight = func(string) bool { return true }
			return func() { f.u.env.RequestInFlight = func(string) bool { return false } }
		},
		"somebody types": func(f *draftTerm) func() { f.types("typing"); return f.quiet },
	} {
		f := makeDraftTerm(t, "")
		w := f.window("w1")
		frees := holds(f)
		before := len(typedKeys(f.inputTerm))
		w.writes("see {a}").syncs("")
		if f.step(0) || len(typedKeys(f.inputTerm)) != before {
			t.Errorf("%s: a key was pressed", name)
		}
		if got := refusalsOf(w.syncs("")); len(got) != 0 {
			t.Errorf("%s: the field says %v", name, got)
		}
		frees()
		f.settles()
		if got := f.holds(); !strings.HasSuffix(got, "{a}") {
			t.Errorf("%s: then the prompt holds %q", name, got)
		}
	}
}

// A shell command that waits in the prompt takes no image, and an empty shell mode is left.
func TestDraftImageAndTheShellMode(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	f.types("!", "ls")
	f.quiet()
	w.writes("see {a}").syncs("")
	if f.step(0) || f.holds() != "!ls" || pastesOf(f) != 0 {
		t.Errorf("the image went in a command: %q", f.holds())
	}
	f.types("\x03")
	f.readAll()
	f.quiet()
	f.settles()
	if f.holds() != "{a}" {
		t.Errorf("then the prompt holds %q", f.holds())
	}
}

// A message sent while an image is being laid waits for the worker, which gives the terminal back.
func TestDraftMessageSentWhileAnImageIsLaid(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	w.writes("see {a} {b}").syncs("")
	if !f.u.begin("b1") {
		t.Fatalf("the terminal is busy")
	}
	f.u.drafts.takesTurn("b1", true)
	f.ticks = func() {
		if f.u.drafts.isAwaited("b1") {
			f.ticks = nil
			f.u.drafts.takesTurn("b1", false)
			f.u.end("b1")
		}
	}
	if res := w.sends(); res.Result != InputSent {
		t.Fatalf("the message: %s %s", res.Result, res.Reason)
	}
	f.readAll()
	if !slices.Equal(f.sent, []string{"see {a} {b}"}) {
		t.Errorf("sent %q", f.sent)
	}

	// The worker stops between two images for it, and asks nothing of the prompt.
	f.rests()
	w.writes("and {c} {d}").syncs("")
	f.u.drafts.awaits("b1", 1)
	if f.step(0) || f.holds() != "" {
		t.Errorf("the worker goes on while a message waits: %q", f.holds())
	}
	f.u.drafts.awaits("b1", -1)
	if !f.settles() || f.holds() != "{c} {d}" {
		t.Errorf("then the prompt holds %q", f.holds())
	}
	if state := f.run.State; state != molten.AgentStateIdle {
		t.Errorf("the agent is %s", state)
	}
}
