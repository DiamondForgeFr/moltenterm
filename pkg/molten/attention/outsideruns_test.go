// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"os"
	"path/filepath"
	"testing"
)

// #2771: the look for heavy commands outside the queue asks wavesrv for the branch of the folder a command runs in, and the
// ticket that branch names. Both are read from git's files, with no process.

func TestTheBranchAndTheTicketOfTheFolderACommandRunsIn(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".git", "HEAD"), []byte("ref: refs/heads/feature/2771-outside-runs\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(root, "pkg", "molten")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	branch := branchOfFolder(sub)
	if branch != "feature/2771-outside-runs" {
		t.Fatalf("the branch checked out in the repository the folder is in: %q", branch)
	}
	if got := ticketOfFolder(sub, branch); got != 2771 {
		t.Errorf("the ticket the branch names: %d", got)
	}
	if got := ticketOfFolder(sub, "develop"); got != 0 {
		t.Errorf("a branch that names no ticket: %d", got)
	}
}

func TestAFolderOutsideAnyRepositoryHasNoBranchAndNoTicket(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if got := branchOfFolder(dir); got != "" {
		t.Errorf("no repository, no branch: %q", got)
	}
	if got := ticketOfFolder(dir, "feature/2771-x"); got != 0 {
		t.Errorf("no repository, no project's naming to read it with: %d", got)
	}
}

func TestADetachedHeadHasNoBranch(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".git", "HEAD"), []byte("4f2c9a0b1d3e5f60718293a4b5c6d7e8f9012345\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := branchOfFolder(root); got != "" {
		t.Errorf("a detached HEAD names no branch: %q", got)
	}
}
