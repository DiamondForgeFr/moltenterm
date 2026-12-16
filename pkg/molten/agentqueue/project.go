// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ProgramRunner runs a program in a folder (mission.ExecRunner outside the tests).
type ProgramRunner func(ctx context.Context, dir string, name string, args ...string) ([]byte, error)

// ProjectRootWith is the main checkout of the repository a folder is in: a session that queues from its own worktree
// queues for the project, whose worktrees all share one queue.
func ProjectRootWith(run ProgramRunner) func(ctx context.Context, dir string) (string, error) {
	return func(ctx context.Context, dir string) (string, error) {
		if dir == "" || !filepath.IsAbs(dir) {
			return "", fmt.Errorf("the project's folder must be an absolute path")
		}
		if info, err := os.Stat(dir); err != nil || !info.IsDir() {
			return "", fmt.Errorf("the project's folder %s was not found", dir)
		}
		out, err := run(ctx, dir, "git", "rev-parse", "--path-format=absolute", "--git-common-dir")
		if err != nil {
			return "", fmt.Errorf("%s is not in a git repository", dir)
		}
		common := filepath.Clean(strings.TrimSpace(string(out)))
		if filepath.Base(common) != ".git" {
			return "", fmt.Errorf("%s is in a repository with no checkout of its own", dir)
		}
		return filepath.Dir(common), nil
	}
}
