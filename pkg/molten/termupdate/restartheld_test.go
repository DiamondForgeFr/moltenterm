// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// The careful restart (#3041) of a Codex, on what #3104 knows of it: the real states and the real reader of its transcript,
// over the same synthetic session file.

func (h *heldTerm) rest() string {
	sessions := filepath.Join(filepath.Dir(h.path), "..", "..", "..")
	return companion.TranscriptLookOf(companion.MakeCodexAdapter([]string{sessions}), h.path).Rest
}

// restartCarefully is the restart of the companion's Context block, once the developer agreed to what it asks.
func (h *heldTerm) restartCarefully() Outcome {
	h.f.session = companion.ResumeSession{Path: h.path, LinkedBy: companion.LinkHook, Sure: true}
	h.u.env.LoadJob = currentShellEnv(h.f.fakeTerm).LoadJob
	h.u.env.ConversationRest = func(string) string { return h.rest() }
	req := AgentRestartRequest{BlockId: "b1", Agent: molten.AgentIdCodex, Careful: true}
	out := h.u.RestartAgent(context.Background(), req)
	if out.Status == StatusNeedConfirm {
		req.Accepted = out.Losses
		out = h.u.RestartAgent(context.Background(), req)
	}
	return out
}

func TestACarefulRestartReadsWhatCodexIsDoing(t *testing.T) {
	const working, waiting, unsettled = "termupdate.restart.agentworking", "termupdate.restart.agentwaiting", "termupdate.restart.unsettled"
	for _, tc := range []struct {
		name  string
		setup func(h *heldTerm)
		// rest: what the transcript says alone; a turn that has just begun is unanswered.
		rest string
		code string
	}{
		{"its turn is open while the pane shows rest", func(h *heldTerm) { h.wronglyAtRest() }, companion.RestUnanswered, working},
		{"its plan waits for an answer, its turn over", func(h *heldTerm) {
			h.write("task_started", "turn-1")
			h.write("item_completed", "turn-1")
			h.write("task_complete", "turn-1")
		}, companion.RestAtRest, waiting},
		{"a sub-agent asks for a permission, no turn open", func(h *heldTerm) {
			h.write("task_started", "turn-1")
			h.write("task_complete", "turn-1")
			h.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, WaitFor: "sub-1"})
		}, companion.RestAtRest, waiting},
		{"it asks for a permission", func(h *heldTerm) {
			h.write("task_started", "turn-1")
			h.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, TurnId: "turn-1"})
		}, companion.RestUnanswered, waiting},
		// Its hooks reported and told nothing of the turn; without the proof that the file is its own, the states know no more.
		{"only its transcript shows the turn open", func(h *heldTerm) {
			h.write("task_started", "turn-1")
			h.f.run.HookedAt = h.run.HookedAt
			h.u.env.InputHeld = func(string) string { return "" }
		}, companion.RestUnanswered, unsettled},
	} {
		h := makeHeldTerm(t)
		tc.setup(h)
		if got := h.rest(); got != tc.rest {
			t.Errorf("%s: the transcript alone says %q, want %q", tc.name, got, tc.rest)
		}
		out := h.restartCarefully()
		if out.Status != StatusAgentBusy || out.MessageText == nil || out.MessageText.Code != tc.code {
			t.Errorf("%s: %+v", tc.name, out)
		}
		if len(h.f.input) != 0 || len(h.f.replaced) != 0 || h.gone {
			t.Errorf("%s: typed %q, replaced %v", tc.name, h.f.input, h.f.replaced)
		}
	}
	h := makeHeldTerm(t)
	h.write("task_started", "turn-1")
	h.write("task_complete", "turn-1")
	if out := h.restartCarefully(); out.Status != StatusRestarted || strings.Join(h.toShell, "|") != "codex resume "+heldThread+"\r" {
		t.Errorf("its turn is over: %+v, typed %q, to the shell %q", out, h.f.input, h.toShell)
	}
}

// Codex's hooks are trusted one by one, so a report of theirs never stands for the transcript as Claude Code's does.
func TestACarefulRestartOfCodexNeedsItsTranscriptAtRest(t *testing.T) {
	for rest, goesOn := range map[string]bool{
		companion.RestAtRest: true, companion.RestNone: true,
		companion.RestTurn: false, companion.RestUnanswered: false, companion.RestUnknown: false,
	} {
		f, env := carefulCodexTerm()
		env.ConversationRest = func(string) string { return rest }
		out := MakeUpdater(env).RestartAgent(context.Background(), AgentRestartRequest{BlockId: "b1", Agent: molten.AgentIdCodex, Careful: true})
		if goesOn {
			if out.Status != StatusRestarted {
				t.Errorf("%s: %+v, typed %q", rest, out, f.input)
			}
			continue
		}
		if out.Status != StatusAgentBusy || out.MessageText == nil || out.MessageText.Code != "termupdate.restart.unsettled" || len(f.input) != 0 {
			t.Errorf("%s: %+v, typed %q", rest, out, f.input)
		}
	}
}
