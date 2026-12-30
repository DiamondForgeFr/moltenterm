// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"strings"
	"testing"
)

// #2767 (FR-SHELL-161): every agent is told to run its full test suites, builds and browser tests through a heavy-work slot,
// from the same rule file that tells it to read the budget (agentheavywork_test.go).

var slotRuleWords = []string{
	"molten slot run -- <command>",
	"If it waits, it waits for the computer, not for you",
	"exits with the command's own exit code",
	"--no-wait",
	"exits 75",
	"molten slot status",
	"molten slot acquire",
	"molten slot release <id>",
	"MOLTEN_SLOT",
	"--wide",
	"run directly, with no shell",
	// #3178: a run on one or two files.
	"A small test run waits for no heavy-work slot",
	"names one or two test files exactly",
	"Two small runs go at once on the whole computer",
	"--queue",
	"slots.small",
}

func TestTheHeavyWorkRuleSendsHeavyCommandsThroughASlot(t *testing.T) {
	t.Parallel()
	rule, err := HeavyWorkRule()
	if err != nil {
		t.Fatal(err)
	}
	flat := strings.Join(strings.Fields(rule), " ")
	for _, want := range slotRuleWords {
		if !strings.Contains(flat, want) {
			t.Errorf("the rule lacks %q", want)
		}
	}
}

func TestEveryPipelineGuideSendsHeavyCommandsThroughASlot(t *testing.T) {
	t.Parallel()
	pipeline, err := FindGuide(PipelineGuideName)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range AgentProfiles {
		content, err := p.RenderGuide(pipeline, "1")
		if err != nil {
			t.Fatal(err)
		}
		flat := strings.Join(strings.Fields(content), " ")
		for _, want := range append(slotRuleWords, "molten resources --json") {
			if !strings.Contains(flat, want) {
				t.Errorf("%s: the mt-pipeline guide lacks %q", p.Id, want)
			}
		}
	}
}
