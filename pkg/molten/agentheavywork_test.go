// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentdocs"
)

// #2766 (FR-SHELL-161): an agent that delegates reads what this computer takes before it starts a background agent, and the
// guides it is given say so, from one rule file.

var heavyWorkWords = []string{
	"molten resources --json",
	"agents.available",
	"agents.reason",
	"machinebusy",
	"agentlimit",
	"slots.ceiling",
	"slots.open",
	"slots.threads",
	"GOMAXPROCS",
	"VITEST_MAX_WORKERS",
	"machine.known",
	// #2983: what the tune proposes, and that an agent only reads it.
	"molten resources tune",
	"You never apply a proposal",
}

func TestTheHeavyWorkRuleTellsToReadTheResourcesFirst(t *testing.T) {
	t.Parallel()
	rule, err := HeavyWorkRule()
	if err != nil || rule == "" {
		t.Fatalf("the rule: %q %v", rule, err)
	}
	flat := strings.Join(strings.Fields(rule), " ")
	for _, want := range append(heavyWorkWords, "Before you start a background agent", "it is a reading and not a verdict") {
		if !strings.Contains(flat, want) {
			t.Errorf("the rule lacks %q", want)
		}
	}
	for _, name := range []string{"macOS", "Mac ", "Linux", "Windows", "Finder"} {
		if strings.Contains(flat, name) {
			t.Errorf("the rule names a system: %q", name)
		}
	}
}

// The mt-pipeline guide of every agent holds the rule, expanded, through the local CI rule that holds it.
func TestEveryPipelineGuideHoldsTheHeavyWorkRule(t *testing.T) {
	t.Parallel()
	rule, err := HeavyWorkRule()
	if err != nil {
		t.Fatal(err)
	}
	ci, err := LocalCiRule()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(ci, rule) || strings.Contains(ci, heavyWorkRulePlaceholder) {
		t.Errorf("the local CI rule carries the heavy-work rule, expanded:\n%s", ci)
	}
	pipeline, err := FindGuide(PipelineGuideName)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range AgentProfiles {
		content, err := p.RenderGuide(pipeline, "1")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(content, heavyWorkRulePlaceholder) || !strings.Contains(content, rule) {
			t.Errorf("%s: the mt-pipeline guide must hold the heavy-work rule, expanded", p.Id)
		}
		for _, want := range heavyWorkWords {
			if !strings.Contains(content, want) {
				t.Errorf("%s: the mt-pipeline guide lacks %q", p.Id, want)
			}
		}
	}
}

func TestAGuideThatNamesThePlaceholderGetsTheRule(t *testing.T) {
	t.Parallel()
	rule, err := HeavyWorkRule()
	if err != nil {
		t.Fatal(err)
	}
	expanded, err := expandGuideIncludes("Before you start work:\n\n" + heavyWorkRulePlaceholder + "\n")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(expanded, heavyWorkRulePlaceholder) || !strings.Contains(expanded, rule) {
		t.Errorf("the placeholder is the rule:\n%s", expanded)
	}
}

func TestMoltenDocsWritesTheHeavyWorkRule(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := WriteDocs(dir); err != nil {
		t.Fatal(err)
	}
	rule, err := os.ReadFile(filepath.Join(dir, agentdocs.HeavyWorkRuleFile))
	if err != nil || !strings.Contains(string(rule), "molten resources --json") {
		t.Fatalf("molten docs writes the rule: %v", err)
	}
	pipeline, err := os.ReadFile(filepath.Join(dir, agentdocs.PipelineGuideFile))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(pipeline), heavyWorkRulePlaceholder) || !strings.Contains(string(pipeline), "agents.available") {
		t.Error("molten docs writes the mt-pipeline guide with the rule expanded")
	}
}
