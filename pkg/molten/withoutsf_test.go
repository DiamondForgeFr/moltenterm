// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// #2701: MoltenTerm works without SaaSFoundry. Each fix is checked on a project with no .saasfoundry.json, and on one
// that has it, which keeps its behaviour.

func makeBareProject(t *testing.T, branch string) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	dir := t.TempDir()
	gitIn(t, dir, "init", "-q", "-b", branch)
	os.WriteFile(filepath.Join(dir, "a.txt"), []byte("a"), 0644)
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "a")
	return dir
}

func TestUsesSaaSFoundryReadsTheManifest(t *testing.T) {
	dir := t.TempDir()
	if UsesSaaSFoundry(dir) || UsesSaaSFoundry("") {
		t.Fatal("a folder without .saasfoundry.json does not use SaaSFoundry")
	}
	os.Mkdir(filepath.Join(dir, ProjectSaaSFoundryFile), 0755)
	if UsesSaaSFoundry(dir) {
		t.Fatal("a folder named .saasfoundry.json is no manifest")
	}
	sf := t.TempDir()
	os.WriteFile(filepath.Join(sf, ProjectSaaSFoundryFile), []byte(`{}`), 0644)
	if !UsesSaaSFoundry(sf) {
		t.Fatal("a project with .saasfoundry.json uses SaaSFoundry")
	}
}

// Item 2: `molten project show` prints the branches git gives on a bare git repository.
func TestReadProjectGivesTheBranchesOfABareGitRepository(t *testing.T) {
	dir := makeBareProject(t, "main")
	info := ReadProject(dir)
	if info.Harness != "" || info.HasPipeline {
		t.Fatalf("the fixture declares nothing: %+v", info)
	}
	if info.Branches == nil || info.Branches.Trunk != "main" || info.Branches.TrunkFrom != BranchFromRepository ||
		info.Branches.Release != "main" {
		t.Fatalf("branches of a bare git repository: %+v", info.Branches)
	}

	gitIn(t, dir, "branch", "develop")
	if b := ReadProject(dir).Branches; b == nil || b.Trunk != "develop" || b.Release != "main" {
		t.Fatalf("a git-flow repository: %+v", b)
	}

	withSf := makeBareProject(t, "main")
	os.WriteFile(filepath.Join(withSf, ProjectSaaSFoundryFile), []byte(`{"workflow": {"workingBranch": "trunk"}}`), 0644)
	if b := ReadProject(withSf).Branches; b == nil || b.Trunk != "trunk" || b.TrunkFrom != BranchFromSfWorkingBranch {
		t.Fatalf("a SaaSFoundry project keeps its declared trunk: %+v", b)
	}
}

// Item 7: the identity rule each agent's pipeline guide carries applies to SaaSFoundryAI projects alone.
func TestTheSfIdentityRuleIsForSaaSFoundryProjectsOnly(t *testing.T) {
	guide, err := FindGuide(PipelineGuideName)
	if err != nil {
		t.Fatal(err)
	}
	for _, profile := range AgentProfiles {
		text, err := profile.RenderGuide(guide, "1.0.0")
		if err != nil {
			t.Fatal(err)
		}
		flat := strings.Join(strings.Fields(text), " ")
		rule := strings.Index(flat, "Your SaaSFoundryAI identity")
		if rule < 0 {
			t.Fatalf("%s: the guide lost the rule", profile.Id)
		}
		gate := strings.Index(flat, "This applies only to a project set up with SaaSFoundryAI, one with a `.saasfoundry.json` at its root; in any other project, skip it")
		ask := strings.Index(flat, "When such a project's instructions ask for your coding-agent identity")
		if gate < rule || ask < gate {
			t.Errorf("%s: the rule does not say it is for SaaSFoundryAI projects only, first:\n%s", profile.Id, flat[rule:])
		}
	}
}
