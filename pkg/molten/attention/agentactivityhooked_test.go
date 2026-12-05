// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #2871: Claude Code starts a turn of its own when a background job or a background sub-agent ends (its
// <task-notification>), and no UserPromptSubmit announces it. Its Stop said done, the developer looked at the pane
// (done → idle), and the hooks say nothing more until the first tool of the new turn ends: the whole thinking, and
// every tool call still running, read idle in the sidebar and its header. The spinner it draws all along is the
// evidence of that turn.
func TestHookedTurnWithoutPromptShowsWorking(t *testing.T) {
	h := makeAgentHarness()
	h.out("b1", cmdMark("claude"))
	h.hookRun(t, "b1", hookMainPrompt, hookMainTool, hookMainStop)
	if got := h.state("b1"); got != molten.AgentStateDone {
		t.Fatalf("the turn ended: got %q", got)
	}
	if !h.states.seen("b1", h.version("b1")) || h.state("b1") != molten.AgentStateIdle {
		t.Fatalf("the developer looked at the pane: got %q", h.state("b1"))
	}

	h.clock = h.clock.Add(time.Minute)
	h.stream("b1", 100*time.Millisecond, activityHookedSustain+time.Second)
	info := h.info("b1")
	if info.State != molten.AgentStateWorking || info.Background {
		t.Fatalf("a turn the hooks did not announce, its spinner drawn for seconds, is the agent at work: %+v", info)
	}
	// A long tool call: the spinner's elapsed time keeps it at work.
	h.stream("b1", time.Second, 2*time.Minute)
	h.states.settleActivity()
	if got := h.state("b1"); got != molten.AgentStateWorking {
		t.Fatalf("output still coming keeps it at work, got %q", got)
	}
	// The hooks take over at the tool's end, and say when the turn ends.
	h.hookRun(t, "b1", hookMainTool)
	h.settle(time.Minute)
	if got := h.state("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a hook's working is not ended by quiet output, got %q", got)
	}
	h.hookRun(t, "b1", hookMainStop)
	if got := h.state("b1"); got != molten.AgentStateDone {
		t.Fatalf("the Stop ends it, got %q", got)
	}
}

// #2871, #2783: an agent that really stopped still turns idle. The working the output gave ends once the output stays
// quiet, and a done the developer has not seen is not turned to working by a short redraw (Claude Code's own spinner
// while its other Stop hooks run).
func TestHookedActivityEndsAndNeedsASustainedRun(t *testing.T) {
	h := makeAgentHarness()
	h.out("b1", cmdMark("claude"))
	h.hookRun(t, "b1", hookMainPrompt, hookMainStop)
	h.stream("b1", 100*time.Millisecond, activityHookedSustain-time.Second)
	if got := h.state("b1"); got != molten.AgentStateDone {
		t.Fatalf("a short run after the Stop keeps done, got %q", got)
	}

	h.clock = h.clock.Add(time.Minute)
	h.stream("b1", 100*time.Millisecond, activityHookedSustain+time.Second)
	if got := h.state("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a turn started without a prompt, before the developer looked, got %q", got)
	}
	h.settle(activityQuiet)
	if got := h.state("b1"); got != molten.AgentStateIdle {
		t.Fatalf("an interrupted turn, quiet since, is idle, got %q", got)
	}
	h.settle(time.Hour)
	if got := h.state("b1"); got != molten.AgentStateIdle {
		t.Fatalf("an agent at its prompt stays idle, got %q", got)
	}
}

// #1092: while its sub-agents work, the lead's own turn ended: the pane shows that work in the background and its
// prompt still takes a handoff. Output (a footer drawn for them) does not make the lead itself at work.
func TestHookedActivityLeavesALeadWithSubagentsFree(t *testing.T) {
	h := makeAgentHarness()
	h.out("b1", cmdMark("claude"))
	h.hookRun(t, "b1", hookMainPrompt, hookMainStop, hookSubStart, hookSubTool)
	h.stream("b1", 100*time.Millisecond, activityHookedSustain+5*time.Second)
	run, _ := h.states.runOf("b1")
	if run.State != molten.AgentStateDone {
		t.Fatalf("the lead's own state stays the hooks': %+v", run)
	}
	if info := h.info("b1"); info.State != molten.AgentStateWorking || !info.Background {
		t.Fatalf("published as its sub-agents' work: %+v", info)
	}
}
