// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenttoolkit

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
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

func resolved(t *testing.T, path string) string {
	t.Helper()
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	return real
}

func mkdir(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
}

// gitFixture makes a temporary home holding a real repository at work/app (one commit), a linked worktree of it at
// work/app-wt and a symlink alias of work at link.
func gitFixture(t *testing.T) (Env, string, string, string) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	home := t.TempDir()
	repo := filepath.Join(home, "work", "app")
	mkdir(t, repo)
	runGit(t, repo, "init", "-q")
	runGit(t, repo, "commit", "-q", "--allow-empty", "-m", "init")
	wt := filepath.Join(home, "work", "app-wt")
	runGit(t, repo, "worktree", "add", "-q", "-b", "wt", wt)
	link := filepath.Join(home, "link")
	if err := os.Symlink(filepath.Join(home, "work"), link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	return Env{Home: home, Getenv: func(string) string { return "" }}, repo, wt, filepath.Join(link, "app")
}

// writeLocalEntry stores ~/.claude.json with one projects entry under folder, exactly as given: a local server and
// the approval of the .mcp.json server "shared".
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

// #2892: Claude Code resolves the session's project (the repository's main checkout, or the folder outside git) to
// its real path and looks it up exactly in projects. A parent's entry, a symlink alias, a trailing slash, another case
// and a worktree's or subfolder's own entry are not loaded.
func TestReadClaudeLocalScopeIsTheProjectKey(t *testing.T) {
	env, repo, wt, linkRepo := gitFixture(t)
	for _, dir := range []string{repo, wt} {
		write(t, filepath.Join(dir, ".mcp.json"), `{"mcpServers": {"shared": {"command": "s"}}}`)
	}
	sub := filepath.Join(repo, "pkg", "web")
	mkdir(t, sub)
	realRepo := resolved(t, repo)
	sessions := []string{repo, sub, wt, linkRepo}

	writeLocalEntry(t, env, realRepo)
	for _, cwd := range sessions {
		if got := serverNames(ReadClaude(env, cwd)); got != localApproved {
			t.Fatalf("main checkout entry from %s: %s", cwd, got)
		}
	}

	notLoaded := map[string]string{
		"parent":         filepath.Dir(realRepo),
		"home":           resolved(t, env.Home),
		"symlink alias":  linkRepo,
		"trailing slash": realRepo + string(filepath.Separator),
		"case":           filepath.Join(filepath.Dir(realRepo), strings.ToUpper(filepath.Base(realRepo))),
		"worktree":       resolved(t, wt),
		"subfolder":      resolved(t, sub),
	}
	if repo != realRepo {
		notLoaded["unresolved path"] = repo
	}
	for what, entry := range notLoaded {
		writeLocalEntry(t, env, entry)
		for _, cwd := range sessions {
			if got := serverNames(ReadClaude(env, cwd)); got != localNotApplied {
				t.Fatalf("%s entry %s read from %s: %s", what, entry, cwd, got)
			}
		}
	}
}

func TestReadClaudeLocalScopeOutsideGit(t *testing.T) {
	env := Env{Home: t.TempDir(), Getenv: func(string) string { return "" }}
	plain := filepath.Join(env.Home, "notes")
	sub := filepath.Join(plain, "sub")
	mkdir(t, sub)
	write(t, filepath.Join(sub, ".mcp.json"), `{"mcpServers": {"shared": {"command": "s"}}}`)

	writeLocalEntry(t, env, resolved(t, sub))
	if got := serverNames(ReadClaude(env, sub)); got != localApproved {
		t.Fatalf("the folder's own entry: %s", got)
	}
	writeLocalEntry(t, env, resolved(t, plain))
	if got := serverNames(ReadClaude(env, sub)); got != localNotApplied {
		t.Fatalf("a parent's entry outside git: %s", got)
	}
	writeLocalEntry(t, env, resolved(t, env.Home))
	if got := serverNames(ReadClaude(env, env.Home)); got != "local:localdb:stdio::" {
		t.Fatalf("the home folder's own entry: %s", got)
	}
}

// A project-scoped plugin install applies in its projectPath only, matched like a projects entry.
func TestReadClaudePluginInstallIsTheProjectKey(t *testing.T) {
	env := Env{Home: t.TempDir(), Getenv: func(string) string { return "" }}
	work := filepath.Join(env.Home, "work")
	notes := filepath.Join(work, "notes")
	mkdir(t, notes)
	plugDir := filepath.Join(env.Home, ".claude", "plugins", "cache", "market", "design", "1.0.0")
	write(t, filepath.Join(plugDir, ".mcp.json"), `{"mcpServers": {"figma": {"type": "http", "url": "u"}}}`)
	installed, err := json.Marshal(map[string]any{"version": 2, "plugins": map[string]any{
		"design@market": []any{map[string]any{"scope": "project", "projectPath": resolved(t, work), "installPath": plugDir}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(env.Home, ".claude", "plugins", "installed_plugins.json"), string(installed))

	if tk := ReadClaude(env, work); len(tk.Plugins) != 1 || serverNames(tk) != "plugin:figma:http::design" {
		t.Fatalf("in its project: %+v", tk)
	}
	if tk := ReadClaude(env, notes); len(tk.Plugins) != 0 || len(tk.Servers) != 0 {
		t.Fatalf("a plugin installed for a parent folder applies: %+v", tk)
	}
}

// .mcp.json files are still read from the parents of the session's folder up to the repository's root: Claude Code
// reads them there.
func TestReadClaudeMcpJsonFromParentFolder(t *testing.T) {
	env, repo, _, _ := gitFixture(t)
	sub := filepath.Join(repo, "pkg", "web")
	write(t, filepath.Join(repo, ".mcp.json"), `{"mcpServers": {"rootsrv": {"command": "r"}}}`)
	write(t, filepath.Join(sub, ".mcp.json"), `{"mcpServers": {"subsrv": {"command": "s"}}}`)
	write(t, filepath.Join(repo, ".claude", "settings.json"), `{"enabledMcpjsonServers": ["rootsrv"]}`)
	want := "project:rootsrv:stdio::,project:subsrv:stdio:needsapproval:"
	if got := serverNames(ReadClaude(env, sub)); got != want {
		t.Fatalf("servers:\n got %s\nwant %s", got, want)
	}
}
