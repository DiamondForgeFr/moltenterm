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

// #2966: Claude Code reads .claude/settings.json of the session's folder only, and .claude/settings.local.json of the
// session's folder and of its project (the main checkout, or the folder outside git), the project's winning. A parent
// folder's settings, the repository's root seen from a subfolder (settings.json), an intermediate folder and a linked
// worktree's root seen from its subfolder are not read: their enableAllProjectMcpServers approves nothing. Probed with
// Claude Code 2.1.349 (`claude mcp get` in a temporary home, every folder trusted).
func TestReadClaudeSettingsFolders(t *testing.T) {
	env, repo, wt, _ := gitFixture(t)
	sub := filepath.Join(repo, "pkg", "web")
	wtSub := filepath.Join(wt, "pkg")
	mkdir(t, sub)
	mkdir(t, wtSub)
	for _, dir := range []string{repo, wt} {
		write(t, filepath.Join(dir, ".mcp.json"), `{"mcpServers": {"shared": {"command": "s"}}}`)
	}
	const approved = "project:shared:stdio::"
	const pending = "project:shared:stdio:needsapproval:"
	cases := []struct {
		name  string
		dir   string
		file  string
		cwd   string
		state string
	}{
		{"the folder's settings.json", repo, "settings.json", repo, approved},
		{"a subfolder's own settings.json", sub, "settings.json", sub, approved},
		{"a worktree's own settings.json", wt, "settings.json", wt, approved},
		{"a subfolder's own settings.local.json", sub, "settings.local.json", sub, approved},
		{"the main checkout's settings.local.json from a subfolder", repo, "settings.local.json", sub, approved},
		{"the main checkout's settings.local.json from a worktree", repo, "settings.local.json", wt, approved},
		{"the main checkout's settings.local.json from a worktree's subfolder", repo, "settings.local.json", wtSub, approved},
		{"the repository root's settings.json from a subfolder", repo, "settings.json", sub, pending},
		{"an intermediate folder's settings.json", filepath.Join(repo, "pkg"), "settings.json", sub, pending},
		{"an intermediate folder's settings.local.json", filepath.Join(repo, "pkg"), "settings.local.json", sub, pending},
		{"the main checkout's settings.json from a worktree", repo, "settings.json", wt, pending},
		{"the worktree root's settings.json from its subfolder", wt, "settings.json", wtSub, pending},
		{"the worktree root's settings.local.json from its subfolder", wt, "settings.local.json", wtSub, pending},
		{"a parent of the repository's settings.json", filepath.Dir(repo), "settings.json", repo, pending},
		{"a parent of the repository's settings.local.json", filepath.Dir(repo), "settings.local.json", repo, pending},
	}
	for _, c := range cases {
		path := filepath.Join(c.dir, ".claude", c.file)
		write(t, path, `{"enableAllProjectMcpServers": true}`)
		if got := serverNames(ReadClaude(env, c.cwd)); got != c.state {
			t.Errorf("%s: %s", c.name, got)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
	}

	// The project's settings.local.json wins over the session folder's.
	write(t, filepath.Join(sub, ".claude", "settings.local.json"), `{"enableAllProjectMcpServers": true}`)
	write(t, filepath.Join(repo, ".claude", "settings.local.json"), `{"enableAllProjectMcpServers": false}`)
	if got := serverNames(ReadClaude(env, sub)); got != pending {
		t.Errorf("the project's settings.local.json must win: %s", got)
	}
}

// serverState is the state of the project server named name, "missing" when the toolkit does not list it.
func serverState(tk Toolkit, name string) string {
	for _, s := range tk.Servers {
		if s.Scope == ScopeProject && s.Name == name {
			return s.State
		}
	}
	return "missing"
}

// Without a repository, the folder's own settings are read, a parent's are not. The test holds wherever the system's
// temporary folder lies, inside a repository or not: it reads only its own server, and marks it with a refusal, which
// wins over any approval the folders around it may give.
func TestReadClaudeSettingsOutsideGit(t *testing.T) {
	env := Env{Home: t.TempDir(), Getenv: func(string) string { return "" }}
	parent := filepath.Join(env.Home, "work", "notes")
	child := filepath.Join(parent, "child")
	mkdir(t, child)
	const srv = "shared-2966"
	write(t, filepath.Join(child, ".mcp.json"), `{"mcpServers": {"`+srv+`": {"command": "s"}}}`)
	refuse := `{"disabledMcpjsonServers": ["` + srv + `"]}`
	for _, file := range []string{"settings.json", "settings.local.json"} {
		path := filepath.Join(parent, ".claude", file)
		write(t, path, refuse)
		if got := serverState(ReadClaude(env, child), srv); got == StateOff || got == "missing" {
			t.Errorf("a parent's %s is read: %q", file, got)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		path = filepath.Join(child, ".claude", file)
		write(t, path, refuse)
		if got := serverState(ReadClaude(env, child), srv); got != StateOff {
			t.Errorf("the folder's own %s is not read: %q", file, got)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
	}
}

// .mcp.json files are read from the session's folder and every parent up to the file system's root, past the
// repository's root: Claude Code reads them there (2.1.349, #2966).
func TestReadClaudeMcpJsonFromParentFolder(t *testing.T) {
	env, repo, _, _ := gitFixture(t)
	sub := filepath.Join(repo, "pkg", "web")
	write(t, filepath.Join(repo, ".mcp.json"), `{"mcpServers": {"rootsrv": {"command": "r"}}}`)
	write(t, filepath.Join(sub, ".mcp.json"), `{"mcpServers": {"subsrv": {"command": "s"}}}`)
	write(t, filepath.Join(filepath.Dir(repo), ".mcp.json"), `{"mcpServers": {"outersrv": {"command": "o"}}}`)
	write(t, filepath.Join(env.Home, ".mcp.json"), `{"mcpServers": {"homesrv": {"command": "h"}}}`)
	write(t, filepath.Join(repo, ".claude", "settings.local.json"), `{"enabledMcpjsonServers": ["rootsrv"]}`)
	tk := ReadClaude(env, sub)
	want := map[string]string{"rootsrv": "", "subsrv": StateNeedsApproval, "outersrv": StateNeedsApproval, "homesrv": StateNeedsApproval}
	for name, state := range want {
		if got := serverState(tk, name); got != state {
			t.Errorf("%s: %q, want %q (%s)", name, got, state, serverNames(tk))
		}
	}
}

// Outside git, a session under the home folder loads ~/.mcp.json.
func TestReadClaudeMcpJsonInHomeOutsideGit(t *testing.T) {
	env := Env{Home: t.TempDir(), Getenv: func(string) string { return "" }}
	inner := filepath.Join(env.Home, "x", "inner")
	mkdir(t, inner)
	write(t, filepath.Join(env.Home, ".mcp.json"), `{"mcpServers": {"homesrv-2966": {"command": "h"}}}`)
	if got := serverState(ReadClaude(env, inner), "homesrv-2966"); got != StateNeedsApproval {
		t.Fatalf("~/.mcp.json: %q", got)
	}
}

// A session started through a link into a repository's subfolder (~/links/app -> repo/pkg/web) is that subfolder:
// Claude Code works from the resolved path, so the repository's project entry, its main checkout's settings.local.json,
// the subfolder's own settings.json and the repository root's .mcp.json all apply.
func TestReadClaudeSessionThroughLinkToSubfolder(t *testing.T) {
	env, repo, _, _ := gitFixture(t)
	sub := filepath.Join(repo, "pkg", "web")
	mkdir(t, sub)
	link := filepath.Join(env.Home, "links", "app")
	mkdir(t, filepath.Dir(link))
	if err := os.Symlink(sub, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	write(t, filepath.Join(repo, ".mcp.json"), `{"mcpServers": {"shared": {"command": "s"}, "viaroot": {"command": "r"}, "viasub": {"command": "w"}}}`)
	writeLocalEntry(t, env, resolved(t, repo))
	write(t, filepath.Join(repo, ".claude", "settings.local.json"), `{"enabledMcpjsonServers": ["viaroot"]}`)
	write(t, filepath.Join(sub, ".claude", "settings.json"), `{"enabledMcpjsonServers": ["viasub"]}`)
	want := "project:shared:stdio::,project:viaroot:stdio::,project:viasub:stdio::,local:localdb:stdio::"
	if got := serverNames(ReadClaude(env, link)); got != want {
		t.Fatalf("through the link:\n got %s\nwant %s", got, want)
	}
}

// Claude Code does not read settings.local.json of its configuration folder (2.1.349, #2966): its approvals do not
// apply; settings.json there does.
func TestReadClaudeIgnoresUserSettingsLocal(t *testing.T) {
	env, repo, _, _ := gitFixture(t)
	write(t, filepath.Join(repo, ".mcp.json"), `{"mcpServers": {"shared": {"command": "s"}}}`)
	userLocal := filepath.Join(env.Home, ".claude", "settings.local.json")
	write(t, userLocal, `{"enableAllProjectMcpServers": true}`)
	if got := serverState(ReadClaude(env, repo), "shared"); got != StateNeedsApproval {
		t.Fatalf("~/.claude/settings.local.json is read: %q", got)
	}
	if err := os.Remove(userLocal); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(env.Home, ".claude", "settings.json"), `{"enableAllProjectMcpServers": true}`)
	if got := serverState(ReadClaude(env, repo), "shared"); got != "" {
		t.Fatalf("~/.claude/settings.json is not read: %q", got)
	}
}
