// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
)

const laidField = "look at {a} here"

// laidImage is a terminal where MoltenTerm laid the image of a message that is being written.
func laidImage(t *testing.T) (*draftTerm, *draftWindow) {
	t.Helper()
	f := makeDraftTerm(t, t.TempDir())
	w := f.window("w1")
	w.writes(laidField).syncs("")
	if !f.settles() || f.holds() != "{a}" {
		t.Fatalf("the image is not laid: %q", f.holds())
	}
	f.quiet()
	w.syncs("")
	return f, w
}

// laysItAgain: what the command or the line started brings the image back, and the field lost nothing.
func (f *draftTerm) laysItAgain(w *draftWindow) {
	f.t.Helper()
	if strings.TrimSpace(f.draft()) != laidField || f.holds() != "" {
		f.t.Errorf("once it left, the prompt holds %q, the draft is %q", f.holds(), f.draft())
	}
	f.rests()
	f.quiet()
	if f.u.drafts.state("b1").Dir != draftToImages || !f.settles() || f.holds() != "{a}" {
		f.t.Errorf("the image is not laid again: %q", f.holds())
	}
	if w.syncs(""); strings.TrimSpace(w.shows()) != laidField {
		f.t.Errorf("the field shows %q", w.shows())
	}
}

// A command of the bar with an image in the field asks nothing, leaves alone, and the image comes back.
func TestDraftCommandWithALaidImage(t *testing.T) {
	for action, sent := range map[string]string{
		agentcontinuity.ActionCompact:      "/compact",
		agentcontinuity.ActionClear:        "/clear",
		agentcontinuity.ActionContext:      "/context all",
		agentcontinuity.ActionModel:        "/model",
		agentcontinuity.ActionStatus:       "/status",
		agentcontinuity.ActionMcpReconnect: "/mcp reconnect molten-browser",
		agentcontinuity.ActionEffort:       "/effort high",
	} {
		for _, confirmed := range []bool{false, true} {
			f, w := laidImage(t)
			f.u.env.EffortLevels = func(string, string) []string { return []string{"low", "high"} }
			if info := f.u.AgentInputInfo("b1"); info.Draft {
				t.Errorf("%s: the panel says that a message is there", action)
			}
			res := f.u.AgentInput(context.Background(), AgentInputRequest{BlockId: "b1", Agent: "claude", Action: action, Effort: "high", ConfirmedDraft: confirmed})
			f.readAll()
			if res.Result != InputSent || !slices.Equal(f.sent, []string{sent}) {
				t.Errorf("%s (%v): %s %s, sent %q", action, confirmed, res.Result, res.Reason, f.sent)
			}
			if action != agentcontinuity.ActionModel && action != agentcontinuity.ActionStatus {
				// These two open a menu, which the image waits for.
				f.laysItAgain(w)
			}
		}
	}
}

// Words typed in the terminal keep the question, and are all that the answer clears.
func TestDraftCommandWithWordsBehindALaidImage(t *testing.T) {
	f, w := laidImage(t)
	f.types(" typed")
	f.quiet()
	if res := f.commands(false); res.Reason != InputReasonDraft || f.holds() != "{a} typed" {
		t.Errorf("not asked: %s %s, the prompt holds %q", res.Result, res.Reason, f.holds())
	}
	if res := f.commands(true); res.Result != InputSent || !slices.Equal(f.sent, []string{"/context all"}) {
		t.Errorf("confirmed: %s %s, sent %q", res.Result, res.Reason, f.sent)
	}
	f.laysItAgain(w)

	// The message itself is in the terminal: the answer clears it whole, as it says.
	f = makeDraftTerm(t, "")
	w = f.window("w1")
	w.writes(laidField).syncs(DraftToPrompt)
	f.settles()
	f.quiet()
	if res := f.commands(false); res.Reason != InputReasonDraft {
		t.Errorf("a message shown in the terminal is not asked about: %s %s", res.Result, res.Reason)
	}
	f.commands(true)
	expectDraft(t, f, "the message cleared", "", "", "/context all")
}

// A line of another agent is sent alone, and never stays behind the image.
func TestDraftHandOffWithALaidImage(t *testing.T) {
	f, w := laidImage(t)
	setRunningUpdater(f.u)
	defer setRunningUpdater(nil)
	if !AgentTakesLine("b1") {
		t.Errorf("the agent is said to take no line")
	}
	if res := f.handsOff("please read brief 12"); !res.Submitted || len(f.sent) != 1 || !strings.HasSuffix(f.sent[0], "please read brief 12") || strings.Contains(f.sent[0], "{a}") {
		t.Errorf("%s %s, sent %q", res.Result, res.Reason, f.sent)
	}
	f.laysItAgain(w)

	// Words typed there: the line stays behind them, as it did.
	f.types(" typed")
	f.quiet()
	if AgentTakesLine("b1") {
		t.Errorf("the agent is said to take a line behind somebody's words")
	}
	if res := f.handsOff("and brief 13"); res.Result != InputSent || res.Submitted || len(f.sent) != 1 {
		t.Errorf("behind words: %s submitted=%v, sent %q", res.Result, res.Submitted, f.sent)
	}
}

// When nobody can tell what the prompt holds, the line is refused with the reason its callers try again on.
func TestDraftHandOffThatCannotBeSure(t *testing.T) {
	for name, holds := range map[string]func(f *draftTerm){
		"the prompt does not answer": func(f *draftTerm) { f.helperStops = "moltenpromptcall" },
		"somebody starts to type":    func(f *draftTerm) { f.types(" ") },
	} {
		f, _ := laidImage(t)
		holds(f)
		if name == "somebody starts to type" {
			f.ticks = func() {
				if strings.HasSuffix(f.prompt, "]") || strings.HasSuffix(f.prompt, " ") {
					f.types("\x1b")
				}
			}
		}
		res := f.handsOff("please read brief 12")
		if res.Reason != InputReasonBusy || strings.Contains(f.prompt, "brief") || len(f.sent) != 0 {
			t.Errorf("%s: %s %s, the prompt holds %q, sent %q", name, res.Result, res.Reason, f.holds(), f.sent)
		}
		if f.ticks = nil; f.draft() != laidField {
			t.Errorf("%s: the draft is %q", name, f.draft())
		}
	}
}

// A command or a line that comes while an image is being laid waits for the worker, as a message does.
func TestDraftCommandWhileAnImageIsLaid(t *testing.T) {
	for name, does := range map[string]func(f *draftTerm) AgentInputResult{
		"a command":  func(f *draftTerm) AgentInputResult { return f.commands(false) },
		"a hand-off": func(f *draftTerm) AgentInputResult { return f.handsOff("please read brief 12") },
	} {
		f, _ := laidImage(t)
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
		if res := does(f); res.Result != InputSent || len(f.sent) != 1 {
			t.Errorf("%s: %s %s, sent %q", name, res.Result, res.Reason, f.sent)
		}
	}
}

// The worker gives the terminal back between two images, and a message goes around those that are there.
func TestDraftWorkerStopsBetweenImages(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	w.writes("see {a} {b} {c} {d}").syncs("")
	waits := false
	f.ticks = func() {
		if !waits && pastesOf(f) == 1 {
			waits = true
			f.u.drafts.awaits("b1", 1)
		}
	}
	f.step(0)
	if f.holds() != "{a}" || pastesOf(f) != 1 {
		t.Errorf("while a message waits, the prompt holds %q", f.holds())
	}
	f.u.drafts.awaits("b1", -1)
	if res := w.sends(); res.Result != InputSent {
		t.Fatalf("%s %s", res.Result, res.Reason)
	}
	f.readAll()
	if !slices.Equal(f.sent, []string{"see {a} {b} {c} {d}"}) || pastesOf(f) != 4 {
		t.Errorf("sent %q after %d pastes", f.sent, pastesOf(f))
	}
}

// A careful restart asks about a text, never about an image the draft keeps; the next agent gets it.
func TestDraftRestartWithALaidImage(t *testing.T) {
	f, _ := laidImage(t)
	if losses := f.u.leftLosses("b1", "Claude Code", nil); len(losses) != 0 {
		t.Errorf("the restart warns of %+v", losses)
	}
	f.types(" typed")
	f.quiet()
	if losses := f.u.leftLosses("b1", "Claude Code", nil); len(losses) != 1 {
		t.Errorf("the restart says nothing of what was typed")
	}

	f, w := laidImage(t)
	f.endAgent()
	f.startAgent()
	f.u.agentChanged("b1")
	f.settles()
	if w.syncs(""); f.holds() != "{a}" || w.shows() != laidField {
		t.Errorf("the next agent's prompt holds %q, the field shows %q", f.holds(), w.shows())
	}
}

// A message sent once more (leaveAgain of shared-draft.ts) leaves alone, and what the field holds since stays there.
func TestDraftSentAgainBesideTheField(t *testing.T) {
	for _, message := range []string{"do it", "do {b} it", "look at it here"} {
		f, w := laidImage(t)
		if res := f.window("again").writes(message).sends(); res.Result != InputSent {
			t.Fatalf("%s: %s %s", message, res.Result, res.Reason)
		}
		f.readAll()
		if w.syncs(""); !slices.Equal(f.sent, []string{message}) || strings.TrimSpace(w.shows()) != laidField {
			t.Errorf("%s: sent %q, the field shows %q", message, f.sent, w.shows())
		}
	}
}

// The agent's state changes again and again while it answers no key: no try is added.
func TestDraftAgentChangedStartsOneWorker(t *testing.T) {
	f, _ := laidImage(t)
	f.endAgent()
	f.startAgent()
	f.spawned = nil
	for range 4 {
		f.works()
		f.u.agentChanged("b1")
		f.rests()
		f.u.agentChanged("b1")
	}
	if len(f.spawned) != 1 {
		t.Errorf("%d workers", len(f.spawned))
	}
	if f.run.State != molten.AgentStateIdle {
		t.Errorf("the agent is %s", f.run.State)
	}
}
