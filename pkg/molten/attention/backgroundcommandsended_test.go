// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #2902: a command whose end the transcript never told (no turn end read it) kept the lead "working in the background"
// for a day. Its end on evidence (the companion, EndBackgroundCommands) gives the pane its own state back.
func TestBackgroundCommandEndedOnEvidenceReleasesThePane(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	tr := makeTranscript(t)
	h.out("b1", cmdMark("claude"))
	reported := h.clock.UnixMilli()
	h.hookNotify(t, "b1", hookMainPrompt, bgHookTool(tr, "bq2902aa", "Wait for the CI"), bgHookStop(tr))
	wantBackground(t, h, "b1", "agentState.backgroundCommandNamed")

	h.clock = h.clock.Add(24 * time.Hour)
	held := h.states.backgroundCommands("b1")
	if len(held) != 1 || held[0].Id != "bq2902aa" || held[0].Since != reported {
		t.Fatalf("the command and since when it is held: %+v, want bq2902aa since %d", held, reported)
	}

	h.states.endBackgroundCommands("b1", []string{"bq2902aa", "bq2902unknown"})
	if got := h.states.backgroundCommands("b1"); len(got) != 0 {
		t.Fatalf("ended: %+v", got)
	}
	info := h.info("b1")
	if info.State != molten.AgentStateDone || info.Background {
		t.Fatalf("the pane shows its own state, its turn's end, not work: %+v", info)
	}
}

func TestBackgroundCommandsOfAnUnknownPane(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	if got := h.states.backgroundCommands("nobody"); got != nil {
		t.Fatalf("none: %+v", got)
	}
	h.states.endBackgroundCommands("nobody", []string{"bq2902aa"})
}

// #3041: a careful restart asks before it stops a service and is refused for a command, so the list says which is which.
func TestBackgroundCommandsTellTheServices(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	tr := makeTranscript(t)
	h.out("b1", cmdMark("claude"))
	h.hookNotify(t, "b1", hookMainPrompt, bgHookTool(tr, "b1command", "Wait for the CI"),
		bgHookToolCommand(tr, "b2service", "Dev server", devServerCommand))
	got := h.states.backgroundCommands("b1")
	if len(got) != 2 || got[0].Id != "b1command" || got[0].Service || got[1].Id != "b2service" || !got[1].Service {
		t.Fatalf("got %+v, want a command, then a service", got)
	}
}
