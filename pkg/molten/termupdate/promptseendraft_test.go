// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"slices"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
)

// Where the window's word that the prompt is back (#3221) meets the draft and the images laid in the prompt (#3197).

// opensMenu is the model button of the bar, over an image that was laid: the image is lifted, and the menu takes the keys.
func (f *draftTerm) opensMenu() {
	f.t.Helper()
	if res := f.asksFor(agentcontinuity.ActionModel, false); res.Result != InputSent || f.holds() != "" {
		f.t.Fatalf("/model: %s %s, the prompt holds %q", res.Result, res.Reason, f.holds())
	}
	f.rests()
	f.quiet()
	f.asks = true
	f.watch.output("b1", []byte(menuFooter))
}

// leavesMenu: keys of a person's, the last one of which closes the menu, whose end the agent's output does not tell.
func (f *draftTerm) leavesMenu(menuKeys ...string) {
	f.types(menuKeys...)
	f.readAll()
	f.asks = false
	f.watch.output("b1", []byte(cutFooters["default"]))
}

// The worker of an image waits for the menu without a key, and lays the image once the window said that the prompt is back. No
// state of the agent tells it. However the menu was left, the message then leaves once, with its image.
func TestALaidImageWaitsForTheWindowsWord(t *testing.T) {
	for name, menuKeys := range map[string][]string{
		"Enter":   {"\x1b[B", "\r"},
		"Escape":  {"\x1b"},
		"a digit": {"2"},
		"s":       {"\x1b[B", "s"},
	} {
		f, w := laidImage(t)
		f.opensMenu()
		before := len(typedKeys(f.inputTerm))
		for try := range 3 {
			if f.step(try) {
				t.Fatalf("%s: the image is given up while the menu is open", name)
			}
			f.quiet()
		}
		f.leavesMenu(menuKeys...)
		f.quiet()
		if f.step(3) || len(typedKeys(f.inputTerm)) != before {
			t.Fatalf("%s: a key was pressed before anything said that the menu is closed", name)
		}
		if _, _, wait := f.u.handStep("b1", 4); wait <= 0 {
			t.Fatalf("%s: the worker waits for a state of the agent, which a menu does not change", name)
		}
		if answer := seenPrompt(f.watch, nil); answer.Open {
			t.Fatalf("%s: the word did not end the menu: %+v", name, answer)
		}
		if !f.settles() || f.holds() != "{a}" {
			t.Fatalf("%s: then the prompt holds %q", name, f.holds())
		}
		w.syncs("")
		if res := w.sends(); res.Result != InputSent {
			t.Fatalf("%s: the message: %s %s", name, res.Result, res.Reason)
		}
		f.readAll()
		if !slices.Equal(f.sent, []string{"/model", laidField}) || f.draft() != "" {
			t.Errorf("%s: sent %q, the draft is %q", name, f.sent, f.draft())
		}
	}
}

// A message sent right after the word goes with its image, whether the worker laid it again or not.
func TestAMessageAfterTheWordTakesItsImage(t *testing.T) {
	f, w := laidImage(t)
	f.opensMenu()
	f.step(0)
	if res := w.sends(); res.Reason != InputReasonMenuOpen || f.draft() != laidField {
		t.Fatalf("behind the menu: %s %s, the draft is %q", res.Result, res.Reason, f.draft())
	}
	f.leavesMenu("\x1b[B", "\r")
	f.quiet()
	if answer := seenPrompt(f.watch, nil); answer.Open {
		t.Fatalf("the word did not end the menu: %+v", answer)
	}
	if res := w.sends(); res.Result != InputSent {
		t.Fatalf("the message: %s %s", res.Result, res.Reason)
	}
	f.readAll()
	if !slices.Equal(f.sent, []string{"/model", laidField}) || f.draft() != "" {
		t.Errorf("sent %q, the draft is %q", f.sent, f.draft())
	}
}

// The agent's hook ended the menu, whose keys still count as a person's text. MoltenTerm then put an image in the prompt: what it
// knows of the prompt is its own, and a window that read the screen before that has nothing more to say of it.
func TestALaidImageIsNeverReadAsTheKeysOfAMenu(t *testing.T) {
	f := makeDraftTerm(t, "")
	f.types("/config", "\r")
	f.readAll()
	f.rests()
	f.asks = true
	f.watch.output("b1", []byte(menuFooter))
	f.types("2", "\x1b")
	f.readAll()
	f.asks = false
	f.rests()
	f.quiet()
	mark := f.watch.promptSeen(PromptSeen{BlockId: "b1"}).Mark
	if mark == "" {
		t.Fatalf("the keys of the menu are not in doubt, and this test proves nothing")
	}
	f.watch.promptBecame("b1", imageLabel(5), f.fakeTerm.now.UnixMilli())
	f.watch.promptSeen(PromptSeen{BlockId: "b1", Mark: mark, Empty: true})
	if in := f.watch.state("b1"); !in.Foreign || !in.Draft {
		t.Errorf("a prompt that holds an image counts as empty: %+v", in)
	}
	if answer := seenPrompt(f.watch, nil); answer.Open || !f.watch.state("b1").Foreign {
		t.Errorf("a later word is still asked for: %+v", answer)
	}
}
