// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/gitwatch"
	"github.com/wavetermdev/waveterm/pkg/molten/spawns"
)

// Worktree per terminal (FR-SHELL-016, DS-SHELL-016): a terminal can be linked to the git worktree its task runs in.
// The link is the worktree's top folder in the block's meta; wavesrv tells each terminal which tree its folder is in
// (pkg/molten/mission/pane.go). MoltenTerm never creates a worktree: an agent or the user does, then links it.

const (
	// must match frontend/moltenterm-shell/worktree-model.ts
	WorktreeMetaKey          = "molten:worktree"
	WorktreeDismissedMetaKey = "molten:worktreedismissed"

	worktreeGitTimeout = 10 * time.Second
)

// IsWorktreeCheckout tells whether root holds a .git file, the mark of a linked worktree (or of a submodule, which
// git then tells apart).
func IsWorktreeCheckout(root string) bool {
	info, err := os.Stat(filepath.Join(root, ".git"))
	return err == nil && info.Mode().IsRegular()
}

// ParseGitDirs reads `git rev-parse --path-format=absolute --git-dir --git-common-dir`. The tree is a linked worktree
// when the two differ; a submodule has a .git file too, with both the same.
func ParseGitDirs(out string) (string, string, bool) {
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) < 2 {
		return "", "", false
	}
	gitDir := filepath.Clean(strings.TrimSpace(lines[0]))
	common := filepath.Clean(strings.TrimSpace(lines[1]))
	if gitDir == "" || common == "" || !filepath.IsAbs(gitDir) || !filepath.IsAbs(common) {
		return "", "", false
	}
	return gitDir, common, gitDir != common
}

// MainCheckoutOf is the folder of the repository a worktree belongs to: the parent of its common .git folder, or the
// common folder itself for a bare repository.
func MainCheckoutOf(common string) string {
	if filepath.Base(common) == ".git" {
		return filepath.Dir(common)
	}
	return common
}

// MainCheckoutOfTree is the main checkout of the linked worktree whose top folder is root (a review, merge-queue or
// setup tree under MoltenTerm's data folder included, #1123), "" for a main tree or when its git files cannot be read.
// Read from the .git and commondir files, without a process.
func MainCheckoutOfTree(root string) string {
	if root == "" || !IsWorktreeCheckout(root) {
		return ""
	}
	dirs, err := gitwatch.ReadDirs(root)
	if err != nil || !dirs.Linked() {
		return ""
	}
	return MainCheckoutOf(dirs.CommonDir)
}

// ClaudeProjectKey is the folder Claude Code keys a session's local scope by in ~/.claude.json (#2883, #2892): the
// main checkout of the git repository the folder lies in (a linked worktree counts as its repository's main checkout),
// else the folder itself. An entry under any other folder, a parent of it included, is not loaded: Claude Code 2.1.339
// was checked with `claude mcp get` from a subfolder, a worktree and a folder outside git.
func ClaudeProjectKey(cwd string) string {
	cwd = filepath.Clean(cwd)
	root := FindGitRoot(cwd)
	if root == "" {
		return cwd
	}
	if main := MainCheckoutOfTree(root); main != "" {
		return filepath.Clean(main)
	}
	return root
}

// ClaudeSessionDir is the folder Claude Code works from for a session started in cwd: cwd with its symlinks resolved
// (#2966). A session started through a link into a repository's subfolder is that subfolder, so the project key, the
// settings and the .mcp.json walk all start from it. cwd, cleaned, when it cannot be resolved.
func ClaudeSessionDir(cwd string) string {
	if real, err := filepath.EvalSymlinks(cwd); err == nil {
		return real
	}
	return filepath.Clean(cwd)
}

// ClaudeMcpJsonDirs lists the folders whose .mcp.json Claude Code loads for a session started in cwd, nearest first:
// the session folder (ClaudeSessionDir) and each of its parents up to the file system's root, past the repository's
// root and through the home folder (checked with Claude Code 2.1.339, #2883, and 2.1.349, #2966). nil for a relative
// or empty cwd.
func ClaudeMcpJsonDirs(cwd string) []string {
	if cwd == "" || !filepath.IsAbs(cwd) {
		return nil
	}
	var rtn []string
	for dir := ClaudeSessionDir(cwd); ; dir = filepath.Dir(dir) {
		rtn = append(rtn, dir)
		if dir == filepath.Dir(dir) {
			return rtn
		}
	}
}

type WorktreeInfo struct {
	Path   string `json:"path"`
	Main   string `json:"main"`
	Branch string `json:"branch,omitempty"`
}

// ResolveWorktree finds the linked worktree that holds dir (`molten worktree link`). The path kept is the one the
// user knows (git would answer with symlinks resolved, /private/tmp for /tmp on macOS).
func ResolveWorktree(dir string) (WorktreeInfo, error) {
	if !filepath.IsAbs(dir) {
		return WorktreeInfo{}, fmt.Errorf("%s is not an absolute path", dir)
	}
	root := FindGitRoot(filepath.Clean(dir))
	if root == "" {
		return WorktreeInfo{}, fmt.Errorf("%s is not in a git repository", dir)
	}
	if !IsWorktreeCheckout(root) {
		return WorktreeInfo{}, fmt.Errorf("%s is the main tree of its repository, not a linked worktree", root)
	}
	// The .git and commondir files say what rev-parse would: the sessions list resolves folders without a process
	// (FR-PERF-011); git answers when they cannot be read.
	if dirs, err := gitwatch.ReadDirs(root); err == nil {
		if !dirs.Linked() {
			return WorktreeInfo{}, fmt.Errorf("%s is not a linked worktree (a submodule?)", root)
		}
		return WorktreeInfo{Path: root, Main: MainCheckoutOf(dirs.CommonDir), Branch: gitwatch.HeadBranch(dirs.GitDir)}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), worktreeGitTimeout)
	defer cancel()
	out, err := runGit(ctx, root, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir")
	if err != nil {
		return WorktreeInfo{}, err
	}
	_, common, linked := ParseGitDirs(out)
	if !linked {
		return WorktreeInfo{}, fmt.Errorf("%s is not a linked worktree (a submodule?)", root)
	}
	info := WorktreeInfo{Path: root, Main: MainCheckoutOf(common)}
	info.Branch, _ = runGit(ctx, root, "symbolic-ref", "--short", "-q", "HEAD")
	return info, nil
}

func runGit(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := spawns.Command(ctx, "git", append([]string{"--no-optional-locks"}, args...)...)
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && len(exitErr.Stderr) > 0 {
			return "", fmt.Errorf("git %s: %s", args[0], strings.TrimSpace(string(exitErr.Stderr)))
		}
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// WorktreeMissing tells a link whose worktree is gone (removed outside MoltenTerm): no folder, or no .git file in it.
func WorktreeMissing(path string) bool {
	return !IsWorktreeCheckout(path)
}
