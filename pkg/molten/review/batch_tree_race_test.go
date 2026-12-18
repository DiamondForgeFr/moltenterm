// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
)

// #3000: a `git worktree prune` running in the project while the queue adds its worktree deletes the half-made
// .git/worktrees/batch-merge entry (no gitdir file yet), and the add dies writing its lock. The queue adds it again.

type treeAddLog struct {
	lock   sync.Mutex
	adds   int
	fetch  []string
	breaks int
}

func (l *treeAddLog) git(ctx context.Context, dir string, args ...string) ([]byte, error) {
	if slices.Contains(args, "fetch") {
		l.record(func() { l.fetch = slices.Clone(args) })
	}
	if len(args) > 1 && args[0] == "worktree" && args[1] == "add" {
		broken := false
		l.record(func() {
			l.adds++
			if l.breaks > 0 {
				l.breaks--
				broken = true
			}
		})
		if broken {
			name := filepath.Base(args[len(args)-2])
			return nil, errors.New("git worktree add: exit status 128: fatal: could not open '.git/worktrees/" + name +
				"1/locked' for writing: No such file or directory")
		}
	}
	return batchTestGit(ctx, dir, args...)
}

func (l *treeAddLog) record(fn func()) {
	l.lock.Lock()
	defer l.lock.Unlock()
	fn()
}

func newRaceFixture(t *testing.T, breaks int) (*treeFixture, *treeAddLog) {
	f := newTreeFixture(t)
	log := &treeAddLog{breaks: breaks}
	f.runner.env.Agents.env.Git = log.git
	return f, log
}

func TestMakeTreeAddsAgainWhenAPruneTookItsEntry(t *testing.T) {
	t.Parallel()
	f, log := newRaceFixture(t, 1)
	tree, err := f.runner.makeTree(f.run())
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(tree) != batchTreeName || !pathExists(tree) || log.adds != 2 {
		t.Fatalf("tree %s (exists %v), %d adds: the queue adds batch-merge again", tree, pathExists(tree), log.adds)
	}
	if trees := f.trees(); !slices.Equal(trees, []string{batchTreeName}) {
		t.Fatalf("worktrees %v", trees)
	}
	if !slices.Contains(log.fetch, "maintenance.auto=false") {
		t.Fatalf("the fetch before the add starts git's auto maintenance, which prunes: %v", log.fetch)
	}
}

func TestMakeTreeGivesUpAfterItsAttempts(t *testing.T) {
	t.Parallel()
	f, log := newRaceFixture(t, batchTreeAddAttempts)
	if _, err := f.runner.makeTree(f.run()); err == nil || !strings.Contains(err.Error(), "could not be created") {
		t.Fatalf("err %v", err)
	}
	if log.adds != batchTreeAddAttempts {
		t.Fatalf("%d adds, want %d", log.adds, batchTreeAddAttempts)
	}
}

func TestMakeTreeDoesNotRetryAnotherFailure(t *testing.T) {
	t.Parallel()
	f, log := newRaceFixture(t, 0)
	run := f.run()
	run.Base = "no-such-base"
	if _, err := f.runner.makeTree(run); err == nil {
		t.Fatalf("a missing base made a tree")
	}
	if log.adds != 1 {
		t.Fatalf("%d adds for a failure that is not a prune's", log.adds)
	}
}

func TestPrunedWhileAdded(t *testing.T) {
	t.Parallel()
	tree := filepath.Join("data", "molten", "worktrees", "project-1", batchTreeName)
	for msg, want := range map[string]bool{
		"fatal: could not open '.git/worktrees/batch-merge/locked' for writing: No such file or directory":     true,
		"fatal: could not open '/p/.git/worktrees/batch-merge2/gitdir' for writing: No such file or directory": true,
		"fatal: could not open '.git/worktrees/batch-merge-2/locked' for writing":                              false,
		"fatal: invalid reference: refs/remotes/origin/develop":                                                false,
	} {
		if got := prunedWhileAdded(errors.New(msg), tree); got != want {
			t.Errorf("%q: %v, want %v", msg, got, want)
		}
	}
}
