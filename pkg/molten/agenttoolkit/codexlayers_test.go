// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenttoolkit

import (
	"path/filepath"
	"strings"
	"testing"
)

// A project's .codex/config.toml counts only when Codex trusts the project (#3041): the files of a project anyone may have
// written must not make the developer's own running server read as off, nor a server that is not started read as running.

const codexUserDocs = "[mcp_servers.docs]\nurl = \"https://mcp.example.com\"\n"

func codexTrustLine(dir string, level string) string {
	return "[projects.'" + dir + "']\ntrust_level = \"" + level + "\"\n"
}

func writeCodexUser(t *testing.T, env Env, content ...string) {
	t.Helper()
	write(t, filepath.Join(env.Home, ".codex", "config.toml"), strings.Join(content, "\n"))
}

func writeCodexProject(t *testing.T, dir string, content string) {
	t.Helper()
	write(t, filepath.Join(dir, ".codex", "config.toml"), content)
}

func TestCodexProjectFileFollowsItsTrust(t *testing.T) {
	const project = "[mcp_servers.docs]\nenabled = false\n\n[mcp_servers.local]\ncommand = \"l\"\n"
	for level, want := range map[string]string{
		"trusted":   "project:docs:http:off:,project:local:stdio::",
		"untrusted": "user:docs:http::",
		"":          "project:docs:http:unknown:,project:local:stdio:unknown:",
	} {
		env, dir := fixtureEnv(t)
		trust := ""
		if level != "" {
			trust = codexTrustLine(resolved(t, dir), level)
		}
		writeCodexUser(t, env, codexUserDocs, trust)
		writeCodexProject(t, dir, project)
		if got := serverNames(ReadCodex(env, dir)); got != want {
			t.Errorf("%q:\n got %s\nwant %s", level, got, want)
		}
	}
}

// Where both readings agree, the trust changes nothing: there is nothing to be unsure of.
func TestCodexUnsureOnlyOfWhatTheTrustChanges(t *testing.T) {
	env, dir := fixtureEnv(t)
	writeCodexUser(t, env, codexUserDocs, "[mcp_servers.quiet]\ncommand = \"q\"\nenabled = false\n")
	writeCodexProject(t, dir, "[mcp_servers.docs]\nstartup_timeout_sec = 5\n\n[mcp_servers.quiet]\nenabled = false\n")
	if got := serverNames(ReadCodex(env, dir)); got != "project:docs:http::,project:quiet:stdio:off:" {
		t.Errorf("servers: %s", got)
	}
}

func TestCodexTrustedFilesMergeKeyByKey(t *testing.T) {
	env, dir := fixtureEnv(t)
	sub := filepath.Join(dir, "pkg", "web")
	writeCodexUser(t, env, codexUserDocs, codexTrustLine(resolved(t, dir), "trusted"))
	writeCodexProject(t, dir, "[mcp_servers.docs]\nenabled = false\n\n[mcp_servers.db]\ncommand = \"b\"\n")
	writeCodexProject(t, sub, "[mcp_servers.docs]\nenabled = true\n\n[mcp_servers.db]\nenabled = false\n")
	if got := serverNames(ReadCodex(env, sub)); got != "project:db:stdio:off:,project:docs:http::" {
		t.Errorf("from the subfolder, whose file is the nearest: %s", got)
	}
	if got := serverNames(ReadCodex(env, dir)); got != "project:db:stdio::,project:docs:http:off:" {
		t.Errorf("from the root: %s", got)
	}
}

// Codex looks a folder up by itself, then by its project's root, then by the repository's main checkout, in its real path or
// as it was typed.
func TestCodexTrustIsFoundWhereCodexLooks(t *testing.T) {
	env, repo, wt, link := gitFixture(t)
	const local = "[mcp_servers.local]\ncommand = \"l\"\n"
	const on, unsure = "project:local:stdio::", "project:local:stdio:unknown:"
	sub := filepath.Join(repo, "pkg")
	for _, dir := range []string{sub, wt} {
		writeCodexProject(t, dir, local)
	}
	for name, tc := range map[string]struct{ entry, cwd, want string }{
		"the folder's own":                {resolved(t, sub), sub, on},
		"the root's, for a subfolder":     {resolved(t, repo), sub, on},
		"the main checkout's, a worktree": {resolved(t, repo), wt, on},
		"through a link":                  {resolved(t, repo), filepath.Join(link, "pkg"), on},
		"the link as it was typed":        {link, filepath.Join(link, "pkg"), on},
		"a parent of the repository":      {resolved(t, filepath.Dir(repo)), sub, unsure},
		"another folder":                  {resolved(t, env.Home), sub, unsure},
	} {
		writeCodexUser(t, env, codexTrustLine(tc.entry, "trusted"))
		if got := serverNames(ReadCodex(env, tc.cwd)); got != tc.want {
			t.Errorf("%s: %s, want %s", name, got, tc.want)
		}
	}
	writeCodexUser(t, env, codexTrustLine(resolved(t, repo), "trusted"), codexTrustLine(resolved(t, sub), "untrusted"))
	if got := serverNames(ReadCodex(env, sub)); got != "" {
		t.Errorf("the nearest decision wins: %s", got)
	}
}

func TestCodexDirs(t *testing.T) {
	env, dir := fixtureEnv(t)
	sub := filepath.Join(dir, "pkg", "web")
	mkdir(t, sub)
	write(t, filepath.Join(dir, "pkg", "ROOT"), "")
	for name, tc := range map[string]struct {
		cwd     string
		markers *[]string
		want    []string
	}{
		"up to the repository's root": {sub, nil, []string{dir, filepath.Join(dir, "pkg"), sub}},
		"the developer's own marker":  {sub, &[]string{"ROOT"}, []string{filepath.Join(dir, "pkg"), sub}},
		"no marker at all":            {sub, &[]string{}, []string{sub}},
		"no folder":                   {"", nil, nil},
		"a relative one":              {"pkg", nil, nil},
	} {
		if got := codexDirs(tc.cwd, tc.markers); strings.Join(got, "|") != strings.Join(tc.want, "|") {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
	// The home folder's own .codex is Codex's, not a project's.
	writeCodexUser(t, env, codexUserDocs)
	if got := serverNames(ReadCodex(env, env.Home)); got != "user:docs:http::" {
		t.Errorf("from the home folder: %s", got)
	}
}

func TestCodexPluginsFollowTheSameFiles(t *testing.T) {
	const kit = "[plugins.\"kit@shop\"]\nenabled = true\n"
	for name, tc := range map[string]struct{ user, project, trust, want, skill string }{
		"on":                                {kit, "", "", "plugin:db:stdio::kit,plugin:quiet:stdio:off:kit", "x:"},
		"a server restricted by the user":   {kit + "[plugins.\"kit@shop\".mcp_servers.db]\nenabled = false\n", "", "", "plugin:db:stdio:off:kit,plugin:quiet:stdio:off:kit", "x:"},
		"nobody widens what a plugin says":  {kit + "[plugins.\"kit@shop\".mcp_servers.quiet]\nenabled = true\n", "", "", "plugin:db:stdio::kit,plugin:quiet:stdio:off:kit", "x:"},
		"off in a project that is trusted":  {kit, "[plugins.\"kit@shop\"]\nenabled = false\n", "trusted", "", ""},
		"off in one that is not":            {kit, "[plugins.\"kit@shop\"]\nenabled = false\n", "untrusted", "plugin:db:stdio::kit,plugin:quiet:stdio:off:kit", "x:"},
		"off in one nothing is said of":     {kit, "[plugins.\"kit@shop\"]\nenabled = false\n", "", "plugin:db:stdio:unknown:kit,plugin:quiet:stdio:off:kit", "x:unknown"},
		"only in one nothing is said of":    {"", kit, "", "plugin:db:stdio:unknown:kit,plugin:quiet:stdio:off:kit", "x:unknown"},
		"only in one that is not trusted":   {"", kit, "untrusted", "", ""},
		"a server off, nothing said of it":  {kit, "[plugins.\"kit@shop\".mcp_servers.db]\nenabled = false\n", "", "plugin:db:stdio:unknown:kit,plugin:quiet:stdio:off:kit", "x:"},
		"a server off in one that is there": {kit, "[plugins.\"kit@shop\".mcp_servers.db]\nenabled = false\n", "trusted", "plugin:db:stdio:off:kit,plugin:quiet:stdio:off:kit", "x:"},
	} {
		env, dir := fixtureEnv(t)
		trust := ""
		if tc.trust != "" {
			trust = codexTrustLine(resolved(t, dir), tc.trust)
		}
		writeCodexUser(t, env, tc.user, trust)
		if tc.project != "" {
			writeCodexProject(t, dir, tc.project)
		}
		root := filepath.Join(env.Home, ".codex", "plugins", "cache", "shop", "kit", "1.0")
		write(t, filepath.Join(root, ".mcp.json"), `{"mcpServers":{"db":{"command":"b"},"quiet":{"command":"q","enabled":false}}}`)
		skill(t, filepath.Join(root, "skills"), "x", "X.")
		tk := ReadCodex(env, dir)
		if got := serverNames(tk); got != tc.want {
			t.Errorf("%s:\n got %s\nwant %s", name, got, tc.want)
		}
		if got := skillStates(tk); got != tc.skill {
			t.Errorf("%s: skills %q, want %q", name, got, tc.skill)
		}
	}
}

// Codex loads a project's skills whether it trusts the project or not.
func TestCodexSkillsOfAProjectThatIsNotTrusted(t *testing.T) {
	env, dir := fixtureEnv(t)
	writeCodexUser(t, env, codexTrustLine(resolved(t, dir), "untrusted"))
	skill(t, filepath.Join(dir, ".agents", "skills"), "repo", "R.")
	if got := skillNames(ReadCodex(env, dir)); got != "project:repo:" {
		t.Errorf("skills: %s", got)
	}
}

// Claude Code: a project's server that is not approved may hide the developer's of the same name, or not: its documentation
// does not say, so neither is told.
func TestClaudeUnapprovedServerOfTheSameName(t *testing.T) {
	const own = `"mcpServers":{"docs":{"command":"d"}}`
	for name, tc := range map[string]struct{ state, settings, want string }{
		"not approved yet":           {"{" + own + "}", "{}", "project:docs:sse:unknown:"},
		"refused":                    {"{" + own + "}", `{"disabledMcpjsonServers":["docs"]}`, "project:docs:sse:unknown:"},
		"approved":                   {"{" + own + "}", `{"enabledMcpjsonServers":["docs"]}`, "project:docs:sse::"},
		"blocked by name, both are":  {"{" + own + `,"projects":{"%s":{"disabledMcpServers":["docs"]}}}`, "{}", "project:docs:sse:off:"},
		"no server of the user's":    {"{}", "{}", "project:docs:sse:needsapproval:"},
		"a local one ranks above it": {"{" + own + `,"projects":{"%s":{"mcpServers":{"docs":{"command":"l"}}}}}`, "{}", "local:docs:stdio::"},
	} {
		env, dir := fixtureEnv(t)
		write(t, filepath.Join(env.Home, ".claude.json"), strings.ReplaceAll(tc.state, "%s", resolved(t, dir)))
		write(t, filepath.Join(dir, ".mcp.json"), `{"mcpServers":{"docs":{"type":"sse","url":"x"}}}`)
		write(t, filepath.Join(dir, ".claude", "settings.local.json"), tc.settings)
		if got := serverNames(ReadClaude(env, dir)); got != tc.want {
			t.Errorf("%s: %s, want %s", name, got, tc.want)
		}
	}
}

func TestHasClaudeSkill(t *testing.T) {
	env, dir := fixtureEnv(t)
	skill(t, filepath.Join(env.Home, ".claude", "skills"), "alpha", "A.")
	write(t, filepath.Join(dir, ".claude", "skills", "folder", skillFileName), "---\nname: beta\n---\n")
	for name, want := range map[string]bool{"alpha": true, "beta": true, "folder": true, "review": false, "": false} {
		if got := HasClaudeSkill(env, dir, name); got != want {
			t.Errorf("%q: %v", name, got)
		}
	}
}
