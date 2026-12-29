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

// #2969 (FR-MAT-001 AC18): every agent, whatever its provider, is told to keep what the developer may want to see again
// in the project's work folder, whose path `molten work path` prints, from one rule file.

var workFolderWords = []string{
	"molten work path 2969",
	"molten work path          # no ticket",
	".molten/work/misc/<date>/",
	"never in a folder of your own session",
	"ignored by git",
	"never touched",
	"grouped by ticket",
	"quiet entry",
	"Not copied: type",
	"throwaway probe",
	"pr-assets",
	"Nothing is ever deleted automatically",
	"main checkout",
}

func TestTheWorkFolderRuleTellsAgentsWhereToKeepTheirWork(t *testing.T) {
	t.Parallel()
	rule, err := WorkFolderRule()
	if err != nil || rule == "" {
		t.Fatalf("the rule: %q %v", rule, err)
	}
	flat := strings.Join(strings.Fields(rule), " ")
	for _, want := range workFolderWords {
		if !strings.Contains(flat, strings.Join(strings.Fields(want), " ")) {
			t.Errorf("the rule lacks %q", want)
		}
	}
	for _, name := range []string{"macOS", "Mac ", "Linux", "Windows", "Finder"} {
		if strings.Contains(flat, name) {
			t.Errorf("the rule names a system: %q", name)
		}
	}
}

// The mt-pipeline guide of every agent kind holds the rule, expanded: Claude Code, Codex, Kimi and the generic file
// among them.
func TestEveryPipelineGuideHoldsTheWorkFolderRule(t *testing.T) {
	t.Parallel()
	rule, err := WorkFolderRule()
	if err != nil {
		t.Fatal(err)
	}
	pipeline, err := FindGuide(PipelineGuideName)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, p := range AgentProfiles {
		seen[p.Id] = true
		content, err := p.RenderGuide(pipeline, "1")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(content, workFolderRulePlaceholder) || !strings.Contains(content, rule) {
			t.Errorf("%s: the mt-pipeline guide must hold the work folder rule, expanded", p.Id)
		}
		if !strings.Contains(content, "molten work path") {
			t.Errorf("%s: the mt-pipeline guide does not name molten work path", p.Id)
		}
	}
	for _, id := range []string{"claude-code", "codex", "kimi", "generic"} {
		if !seen[id] {
			t.Errorf("no profile for %s: the guide of that agent kind is not checked", id)
		}
	}
}

func TestAGuideThatNamesTheWorkFolderPlaceholderGetsTheRule(t *testing.T) {
	t.Parallel()
	rule, err := WorkFolderRule()
	if err != nil {
		t.Fatal(err)
	}
	expanded, err := expandGuideIncludes("Before you start work:\n\n" + workFolderRulePlaceholder + "\n")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(expanded, workFolderRulePlaceholder) || !strings.Contains(expanded, rule) {
		t.Errorf("the placeholder is the rule:\n%s", expanded)
	}
}

func TestMoltenDocsWritesTheWorkFolderRuleAndTheMaterialsGuideNamesIt(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := WriteDocs(dir); err != nil {
		t.Fatal(err)
	}
	rule, err := os.ReadFile(filepath.Join(dir, agentdocs.WorkFolderRuleFile))
	if err != nil || !strings.Contains(string(rule), "molten work path") {
		t.Fatalf("molten docs writes the rule: %v", err)
	}
	pipeline, err := os.ReadFile(filepath.Join(dir, agentdocs.PipelineGuideFile))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(pipeline), workFolderRulePlaceholder) || !strings.Contains(string(pipeline), "molten work path 2969") {
		t.Error("molten docs writes the mt-pipeline guide with the rule expanded")
	}
	materials, err := os.ReadFile(filepath.Join(dir, "materials.md"))
	if err != nil || !strings.Contains(string(materials), "molten work path") || !strings.Contains(string(materials), "work-folder.md") {
		t.Errorf("the materials guide points to the work folder: %v", err)
	}
}

// The guide installed for each agent is written from the same source, so a rule in it reaches the file the agent reads.
func TestTheInstalledPipelineGuideOfEachAgentKindHoldsTheWorkFolderRule(t *testing.T) {
	t.Parallel()
	pipeline, err := FindGuide(PipelineGuideName)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"claude-code", "codex", "kimi", "generic"} {
		profile, err := FindAgent(id)
		if err != nil {
			t.Fatal(err)
		}
		home := t.TempDir()
		env := AgentEnv{Home: home, DataDir: filepath.Join(home, "data")}
		path := profile.GuidePath(env, pipeline)
		content, err := profile.RenderGuide(pipeline, "1")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(path)
		if err != nil || !strings.Contains(string(got), "molten work path") || !strings.Contains(string(got), "throwaway probe") {
			t.Errorf("%s: the guide at %s lacks the rule: %v", id, path, err)
		}
		if !strings.HasPrefix(path, home) {
			t.Errorf("%s: the guide went out of the temporary home: %s", id, path)
		}
	}
}
