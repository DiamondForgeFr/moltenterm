// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// #2732: the branches tools keep (pr-assets, and those .molten/project.json lists in branches.tools) are no work in
// flight. The collector leaves them out, so the line map, the branch rows and their counts never show them; Clean
// branches still reads them on its own (branches_resources_test.go).
func TestCollectGitLeavesToolBranchesOut(t *testing.T) {
	t.Parallel()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	dir := t.TempDir()
	gitRun(t, dir, "init", "-q", "-b", "develop")
	commit(t, dir, "a.txt", "feat(#1): first")
	gitRun(t, dir, "checkout", "-q", "-b", "feature/3-thing")
	commit(t, dir, "b.txt", "feat(#3): thing")
	gitRun(t, dir, "checkout", "-q", "--orphan", prAssetsBranch)
	gitRun(t, dir, "rm", "-rfq", ".")
	commit(t, dir, "shot-3.png", "chore: screenshots of #3")
	commit(t, dir, "shot-4.png", "chore: screenshots of #4")
	gitRun(t, dir, "checkout", "-q", "-b", "gh-pages", "develop")
	commit(t, dir, "index.html", "docs: site")
	gitRun(t, dir, "checkout", "-q", "develop")
	if err := os.MkdirAll(filepath.Join(dir, ".molten"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".molten", "project.json"), []byte(`{"branches":{"tools":["gh-pages"]}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	snap, err := CollectGit(context.Background(), plainRunner, dir, false)
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, b := range snap.Branches {
		names[b.Name] = true
	}
	if !names["develop"] || !names["feature/3-thing"] {
		t.Fatalf("the trunk and the work branch are read: %v", names)
	}
	for name := range toolBranches(dir) {
		if names[name] {
			t.Fatalf("%s is a branch tools keep, not work: %v", name, names)
		}
	}
}
