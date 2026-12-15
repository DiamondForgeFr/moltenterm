// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenttoolkit

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func runGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	base := []string{"-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main"}
	out, err := exec.Command("git", append(base, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

// gitFixture makes a temporary home holding a real repository at work/app (one commit) and a linked worktree of it at
// work/app-wt.
func gitFixture(t *testing.T) (Env, string, string) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	home := t.TempDir()
	repo := filepath.Join(home, "work", "app")
	if err := os.MkdirAll(repo, 0755); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "init", "-q")
	runGit(t, repo, "commit", "-q", "--allow-empty", "-m", "init")
	wt := filepath.Join(home, "work", "app-wt")
	runGit(t, repo, "worktree", "add", "-q", "-b", "wt", wt)
	return Env{Home: home, Getenv: func(string) string { return "" }}, repo, wt
}

// writeLocalEntry stores ~/.claude.json with one projects entry under folder: a local server and the approval of the
// .mcp.json server "shared".
func writeLocalEntry(t *testing.T, env Env, folder string) {
	t.Helper()
	data, err := json.Marshal(map[string]any{"projects": map[string]any{folder: map[string]any{
		"mcpServers":            map[string]any{"localdb": map[string]any{"command": "db"}},
		"enabledMcpjsonServers": []string{"shared"},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(env.Home, ".claude.json"), string(data))
}

const (
	localApproved   = "project:shared:stdio::,local:localdb:stdio::"
	localNotApplied = "project:shared:stdio:needsapproval:"
)

// #2892: Claude Code keys its local scope by the repository's main checkout, or the folder itself outside git. A
// parent folder's projects entry is not loaded, so its approvals and local servers are not the session's.
func TestReadClaudeLocalScopeIsTheProjectKey(t *testing.T) {
	env, repo, wt := gitFixture(t)
	write(t, filepath.Join(repo, ".mcp.json"), `{"mcpServers": {"shared": {"command": "s"}}}`)
	write(t, filepath.Join(wt, ".mcp.json"), `{"mcpServers": {"shared": {"command": "s"}}}`)
	sub := filepath.Join(repo, "pkg", "web")
	if err := os.MkdirAll(sub, 0755); err != nil {
		t.Fatal(err)
	}

	for _, parent := range []string{filepath.Join(env.Home, "work"), filepath.Dir(env.Home)} {
		writeLocalEntry(t, env, parent)
		for _, cwd := range []string{repo, sub, wt} {
			if got := serverNames(ReadClaude(env, cwd)); got != localNotApplied {
				t.Fatalf("parent entry %s read from %s: %s", parent, cwd, got)
			}
		}
	}

	writeLocalEntry(t, env, repo)
	for _, cwd := range []string{repo, sub, wt} {
		if got := serverNames(ReadClaude(env, cwd)); got != localApproved {
			t.Fatalf("main checkout entry from %s: %s", cwd, got)
		}
	}

	writeLocalEntry(t, env, wt)
	if got := serverNames(ReadClaude(env, wt)); got != localNotApplied {
		t.Fatalf("a worktree's own entry is not the one Claude Code loads: %s", got)
	}
	writeLocalEntry(t, env, sub)
	if got := serverNames(ReadClaude(env, sub)); got != localNotApplied {
		t.Fatalf("a subfolder's own entry is not the one Claude Code loads: %s", got)
	}

	resolved, err := filepath.EvalSymlinks(repo)
	if err != nil {
		t.Fatal(err)
	}
	writeLocalEntry(t, env, resolved+string(filepath.Separator))
	if got := serverNames(ReadClaude(env, wt)); got != localApproved {
		t.Fatalf("main checkout entry written as its resolved path: %s", got)
	}
}

func TestReadClaudeLocalScopeOutsideGit(t *testing.T) {
	env := Env{Home: t.TempDir(), Getenv: func(string) string { return "" }}
	plain := filepath.Join(env.Home, "notes")
	sub := filepath.Join(plain, "sub")
	if err := os.MkdirAll(sub, 0755); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(sub, ".mcp.json"), `{"mcpServers": {"shared": {"command": "s"}}}`)

	writeLocalEntry(t, env, sub)
	if got := serverNames(ReadClaude(env, sub)); got != localApproved {
		t.Fatalf("the folder's own entry: %s", got)
	}
	writeLocalEntry(t, env, plain)
	if got := serverNames(ReadClaude(env, sub)); got != localNotApplied {
		t.Fatalf("a parent's entry outside git: %s", got)
	}
}

// .mcp.json files are still read from the parents of the session's folder up to the repository's root: Claude Code
// reads them there.
func TestReadClaudeMcpJsonFromParentFolder(t *testing.T) {
	env, repo, _ := gitFixture(t)
	sub := filepath.Join(repo, "pkg", "web")
	write(t, filepath.Join(repo, ".mcp.json"), `{"mcpServers": {"rootsrv": {"command": "r"}}}`)
	write(t, filepath.Join(sub, ".mcp.json"), `{"mcpServers": {"subsrv": {"command": "s"}}}`)
	write(t, filepath.Join(repo, ".claude", "settings.json"), `{"enabledMcpjsonServers": ["rootsrv"]}`)
	want := "project:rootsrv:stdio::,project:subsrv:stdio:needsapproval:"
	if got := serverNames(ReadClaude(env, sub)); got != want {
		t.Fatalf("servers:\n got %s\nwant %s", got, want)
	}
}
