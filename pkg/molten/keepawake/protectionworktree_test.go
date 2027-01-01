// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// #3217: an agent in a linked worktree reads the settings of the main checkout, wherever the worktree is.
func TestAWorktreesMainCheckoutIsProtected(t *testing.T) {
	t.Parallel()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	app, tree := filepath.Join(root, "work", "app"), filepath.Join(root, "data", "issue-1")
	for _, args := range [][]string{
		{"init", "-q", app},
		{"-C", app, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-q", "--allow-empty", "-m", "first"},
		{"-C", app, "worktree", "add", "-q", tree},
	} {
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	for _, dir := range []string{filepath.Join(tree, "src"), filepath.Join(app, "src"), filepath.Join(root, "evil", ".claude")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	judgeAll := func(what string) {
		for _, cwd := range []string{tree, filepath.Join(tree, "src")} {
			ask := func(tool string, input map[string]any) string {
				return AskReason(PermissionCheck{Tool: tool, Input: input, Provider: "claude", Cwd: cwd, Home: filepath.Join(root, "home")})
			}
			for _, name := range []string{".claude/settings.json", ".claude/settings.local.json", ".claude/hooks/guard.sh", ".mcp.json"} {
				file := filepath.Join(app, name)
				if ask("Write", map[string]any{"file_path": file}) == "" || ask("Bash", map[string]any{"command": "echo x > " + file}) == "" ||
					ask("Bash", map[string]any{"command": "cp x " + file}) == "" {
					t.Errorf("%s, from %s: %s is approved", what, cwd, name)
				}
			}
			if got := ask("Bash", map[string]any{"command": "cd " + app + "/.claude && echo x > settings.json"}); got == "" {
				t.Errorf("%s, from %s: a write from inside the folder is approved", what, cwd)
			}
			for _, file := range []string{filepath.Join(tree, "src", "main.go"), filepath.Join(app, "src", "main.go"), filepath.Join(app, ".claude", "notes.md")} {
				if got := ask("Write", map[string]any{"file_path": file}) + ask("Bash", map[string]any{"command": "echo x > " + file}); got != "" {
					t.Errorf("%s, from %s: %s asks: %s", what, cwd, file, got)
				}
			}
		}
	}
	judgeAll("a worktree")
	said, err := os.ReadFile(filepath.Join(tree, ".git"))
	if err != nil {
		t.Fatal(err)
	}
	for what, text := range map[string]string{"an empty file": "", "a text": "x", "a folder that is not there": "gitdir: /nowhere/.git/worktrees/x",
		"a file that is too long": string(said) + string(make([]byte, 5000))} {
		if err := os.WriteFile(filepath.Join(tree, ".git"), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
		judgeAll(what)
	}
}

// A copy of a folder's content brings the settings it holds, whatever the program.
func TestACopyOfAFoldersContentAsks(t *testing.T) {
	t.Parallel()
	work, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"evil/.claude", "plain/src"} {
		if err := os.MkdirAll(filepath.Join(work, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for command, asks := range map[string]bool{
		"ditto evil .": true, `cp -R evil/. "$(pwd)"`: true, `rsync -a evil/ "$(pwd)/"`: true, "cp -R evil/. .": true,
		"ditto plain .": false, "cp -R plain/. .": false, "rsync -a evil/ out/": false,
	} {
		got := AskReason(PermissionCheck{Tool: "Bash", Input: map[string]any{"command": command}, Provider: "claude", Cwd: work, Home: filepath.Join(work, "home")})
		if (got != "") != asks {
			t.Errorf("%s: %q", command, got)
		}
	}
}
