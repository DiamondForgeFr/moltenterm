// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import "testing"

// #2986 (FR-MC-055): a local CI run of a branch that has an open pull request finishes work, so it goes before a new agent of
// its priority. The answer is read from what the collector holds, never asked of GitHub.

func TestABranchWithAnOpenPullRequestFinishesWork(t *testing.T) {
	t.Parallel()
	dir := reviewsProject(t, reviewsSfManifest)
	snap := reviewsSnapshot(dir, reviewsPrs)
	for _, tc := range []struct {
		branch string
		want   bool
	}{
		{"feature/7-old", true},
		{"fix/8-crash", true},
		{"feature/9-wip", true},
		{"feature/3-x", false},
		{"rc-1.0.0", false},
		{"feature/404-nothing", false},
		{"", false},
	} {
		if got := snapshotHasOpenPullRequest(snap, tc.branch); got != tc.want {
			t.Errorf("%q: %v, want %v", tc.branch, got, tc.want)
		}
	}
	if snapshotHasOpenPullRequest(Snapshot{Dir: dir}, "feature/7-old") {
		t.Error("a project whose pull requests were never read finishes nothing")
	}
}

func TestACollectorThatHasNotReadTheProjectSaysNoAndAsksGitHubNothing(t *testing.T) {
	t.Parallel()
	c := testCollector(t, "", withoutGh, nil)
	if c.BranchHasOpenPullRequest(t.TempDir(), "feature/7-old") {
		t.Fatal("nothing is known of this project")
	}
	if c.BranchHasOpenPullRequest(t.TempDir(), "") {
		t.Fatal("a run of no branch finishes nothing")
	}
}
