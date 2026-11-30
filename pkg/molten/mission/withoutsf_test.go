// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #2701: MoltenTerm works without SaaSFoundry. Each fix is checked on a project with no .saasfoundry.json, and on one
// that has it, which keeps its behaviour.

func writeSfManifest(t *testing.T, dir string, manifest string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, molten.ProjectSaaSFoundryFile), []byte(manifest), 0644); err != nil {
		t.Fatal(err)
	}
}

// Item 3: a missing test report blocks only a project whose workflow asks for one.
func TestAMissingReportIsOptionalWithoutSaaSFoundry(t *testing.T) {
	t.Parallel()
	read := func() map[int]ReviewReport {
		return map[int]ReviewReport{
			1: {State: ReviewReportMissing},
			2: {State: ReviewReportPresent, Url: "https://x/c", Where: "pr"},
			3: {State: ReviewReportUnknown},
		}
	}
	bare := t.TempDir()
	got := reportsOfTheWorkflow(bare, read())
	if got[1].State != ReviewReportOptional || got[2].State != ReviewReportPresent || got[2].Url != "https://x/c" || got[3].State != ReviewReportUnknown {
		t.Fatalf("without SaaSFoundry: %+v", got)
	}

	sf := t.TempDir()
	writeSfManifest(t, sf, `{"workflow": {"workingBranch": "develop"}}`)
	got = reportsOfTheWorkflow(sf, read())
	if got[1].State != ReviewReportMissing || got[2].State != ReviewReportPresent || got[3].State != ReviewReportUnknown {
		t.Fatalf("with SaaSFoundry the report stays required: %+v", got)
	}
	if reportsOfTheWorkflow(bare, nil) != nil {
		t.Fatal("no reports stay none")
	}
}

// Item 4: a project that declares no RC naming still has rc-{version} branches (`molten release` cuts them): a branch
// started on one does not show its commits as its own. A SaaSFoundry project's declared naming still wins.
func TestTheLineMapKnowsRcBranchesWithoutADeclaredPattern(t *testing.T) {
	t.Parallel()
	branchesOf := func(dir string) map[string]Branch {
		snap, err := CollectGit(context.Background(), plainRunner, dir, false)
		if err != nil {
			t.Fatal(err)
		}
		names := map[string]Branch{}
		for _, b := range snap.Branches {
			names[b.Name] = b
		}
		return names
	}

	bare := makeMergeRepo(t)
	gitRun(t, bare, "checkout", "-q", "-b", "rc-1.0.0")
	commit(t, bare, "v.txt", "chore(release): bump to 1.0.0")
	gitRun(t, bare, "branch", "fix/11-from-rc")
	gitRun(t, bare, "checkout", "-q", "develop")
	names := branchesOf(bare)
	if b := names["fix/11-from-rc"]; len(b.Commits) != 0 {
		t.Errorf("without SaaSFoundry, a branch holding only the rc branch's commits: %+v", b)
	}
	if b := names["rc-1.0.0"]; len(b.Commits) != 1 {
		t.Errorf("the rc branch keeps its own commit: %+v", b)
	}

	sf := makeMergeRepo(t)
	writeSfManifest(t, sf, `{"workflow":{"workingBranch":"develop","branchNaming":{"release":"release/{version}"}}}`)
	gitRun(t, sf, "checkout", "-q", "-b", "release/1.0.0")
	commit(t, sf, "v.txt", "chore(release): bump to 1.0.0")
	gitRun(t, sf, "branch", "fix/12-from-release")
	gitRun(t, sf, "checkout", "-q", "develop")
	names = branchesOf(sf)
	if b := names["fix/12-from-release"]; len(b.Commits) != 0 {
		t.Errorf("with SaaSFoundry, the declared naming: %+v", b)
	}
}

// Item 8: the release's drift check fetches the trunk git gives when nothing declares one, so a pipeline changed on
// origin since the last fetch is seen.
func TestTheDriftCheckFetchesTheTrunkGitGives(t *testing.T) {
	t.Parallel()
	for _, withSf := range []bool{false, true} {
		r, dir := makeReleaseFixture(t, checkedManualPipeline)
		if withSf {
			writeSfManifest(t, dir, `{"workflow": {"workingBranch": "develop"}}`)
		}
		root := t.TempDir()
		remote := filepath.Join(root, "remote.git")
		gitIn(t, root, "init", "-q", "--bare", "-b", "develop", remote)
		gitIn(t, dir, "remote", "add", "origin", remote)
		gitIn(t, dir, "push", "-q", "origin", "develop")
		if drift := r.pipelineDrift(dir); drift != nil {
			t.Fatalf("sf %v: the same pipeline as origin's trunk: %+v", withSf, drift)
		}

		other := filepath.Join(root, "other")
		gitIn(t, root, "clone", "-q", remote, other)
		changed := strings.Replace(checkedManualPipeline, `"title":"Tag"`, `"title":"Tag it"`, 1)
		os.WriteFile(filepath.Join(other, ".molten", "project.json"), []byte(changed), 0644)
		gitIn(t, other, "commit", "-q", "-am", "pipeline")
		gitIn(t, other, "push", "-q", "origin", "develop")

		drift := r.pipelineDrift(dir)
		if drift == nil || drift.Uncommitted || drift.Base != "origin/develop" {
			t.Fatalf("sf %v: origin's trunk moved on since the last fetch: %+v", withSf, drift)
		}
	}
}
