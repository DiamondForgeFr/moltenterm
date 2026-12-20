// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"bytes"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentdocs"
	"github.com/wavetermdev/waveterm/pkg/molten/agentparts"
)

func testAgentEnv(t *testing.T) AgentEnv {
	return AgentEnv{Home: t.TempDir(), DataDir: t.TempDir(), Getenv: func(string) string { return "" }}
}

func TestAgentProfilesFollowTheCatalog(t *testing.T) {
	want := "claude-code,codex,gemini-cli,qwen-code,kimi,antigravity,copilot,cursor,grok,vibe,generic"
	ids := []string{}
	for _, p := range AgentProfiles {
		ids = append(ids, p.Id)
	}
	if strings.Join(ids, ",") != want {
		t.Fatalf("agents %v, want the SaaSFoundryAI catalog %s", ids, want)
	}
	if _, err := FindAgent("nope"); err == nil || !strings.Contains(err.Error(), "supported: claude-code") {
		t.Fatalf("unknown agent error: %v", err)
	}
}

func TestAgentPaths(t *testing.T) {
	env := AgentEnv{Home: "/h", DataDir: "/d", Getenv: func(name string) string {
		return map[string]string{"KIMI_CODE_HOME": "/k", "COPILOT_HOME": "/c", "VIBE_HOME": "/v"}[name]
	}}
	cases := map[string]string{
		"claude-code": "/h/.claude/skills/mt-morph/SKILL.md",
		"codex":       "/h/.agents/skills/mt-morph/SKILL.md",
		"gemini-cli":  "/h/.gemini/commands/mt-morph.toml",
		"qwen-code":   "/h/.qwen/commands/mt-morph.md",
		"kimi":        "/k/skills/mt-morph/SKILL.md",
		"antigravity": "/h/.gemini/config/skills/mt-morph/SKILL.md",
		"copilot":     "/c/skills/mt-morph/SKILL.md",
		"cursor":      "/h/.cursor/skills/mt-morph/SKILL.md",
		"grok":        "/h/.grok/skills/mt-morph/SKILL.md",
		"vibe":        "/v/skills/mt-morph/SKILL.md",
		"generic":     "/d/molten/agents/mt-morph.md",
	}
	for id, want := range cases {
		p, _ := FindAgent(id)
		if got := filepath.ToSlash(p.Path(env)); got != want {
			t.Errorf("%s path %q, want %q", id, got, want)
		}
	}
}

func TestAgentRenderings(t *testing.T) {
	argForms := map[string]string{
		"claude-code": "$ARGUMENTS",
		"codex":       "after `$mt-morph`",
		"gemini-cli":  "{{args}}",
		"qwen-code":   "{{args}}",
		"kimi":        "$ARGUMENTS",
		"antigravity": "after `/mt-morph`",
		"copilot":     "after `/mt-morph`",
		"cursor":      "after `/mt-morph`",
		"grok":        "after `/mt-morph`",
		"vibe":        "after `/mt-morph`",
		"generic":     "pointed you to this file",
	}
	for _, p := range AgentProfiles {
		content, err := p.Render("1.2.3")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(content, agentRequestPlaceholder) || !strings.Contains(content, argForms[p.Id]) {
			t.Errorf("%s: the request must be in the agent's own form", p.Id)
		}
		if m := agentMarkerRegex.FindStringSubmatch(content); m == nil || m[1] != "mt-morph" || m[2] != "1.2.3" {
			t.Errorf("%s: missing version marker", p.Id)
		}
		if !strings.Contains(content, "molten docs") || !strings.Contains(content, "molten copy") || !strings.Contains(content, "Ask for trust when the user agrees to the plan") {
			t.Errorf("%s: the guide must be complete", p.Id)
		}
		switch p.Format {
		case "skill":
			if !strings.HasPrefix(content, "---\nname: mt-morph\ndescription: ") {
				t.Errorf("%s: skill frontmatter:\n%s", p.Id, content[:120])
			}
		case "custom command":
			if p.Id == "gemini-cli" {
				// No TOML parser in the module: check the shape the renderer promises.
				start := strings.Index(content, "prompt = \"\"\"\n")
				if !strings.Contains(content, "\ndescription = \"") || start < 0 || !strings.HasSuffix(content, "\"\"\"\n") {
					t.Fatalf("gemini command shape:\n%s", content)
				}
				prompt := content[start+len("prompt = \"\"\"\n") : len(content)-len("\"\"\"\n")]
				if strings.Contains(prompt, "\"\"\"") || !strings.Contains(prompt, "{{args}}") {
					t.Error("gemini prompt must hold {{args}} and no closing triple quote")
				}
			}
		}
	}
	claude, _ := FindAgent("claude-code")
	content, _ := claude.Render("1")
	if !strings.Contains(content, "disable-model-invocation: true") || !strings.Contains(content, "argument-hint:") {
		t.Error("the Claude Code skill is user-invoked only, with an argument hint")
	}
}

func TestAgentInstallStatusRemove(t *testing.T) {
	env := testAgentEnv(t)
	for _, p := range AgentProfiles {
		if status := p.Status(env); status.Installed || status.Foreign {
			t.Fatalf("%s: nothing installed yet: %+v", p.Id, status)
		}
		path, err := p.Install(env, "0.14.5")
		if err != nil {
			t.Fatalf("%s install: %v", p.Id, err)
		}
		if status := p.Status(env); !status.Installed || status.Version != "0.14.5" || status.Path != path {
			t.Fatalf("%s status after install: %+v", p.Id, status)
		}
		if _, err := p.Install(env, "0.15.0"); err != nil {
			t.Fatalf("%s reinstall over its own file: %v", p.Id, err)
		}
		if p.Status(env).Version != "0.15.0" {
			t.Fatalf("%s: reinstall must update the version", p.Id)
		}
		_, removed, err := p.Remove(env)
		if err != nil || !removed {
			t.Fatalf("%s remove: %v %v", p.Id, removed, err)
		}
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("%s: file still there", p.Id)
		}
		if p.Format == "skill" {
			if _, err := os.Stat(filepath.Dir(path)); !os.IsNotExist(err) {
				t.Fatalf("%s: the empty skill folder must go too", p.Id)
			}
		}
	}
	generic, _ := FindAgent("generic")
	if status := generic.Status(env); !strings.Contains(status.Invocation, status.Path) {
		t.Fatalf("the generic invocation names the file: %+v", status)
	}
}

func TestAgentLeavesForeignFilesAlone(t *testing.T) {
	env := testAgentEnv(t)
	p, _ := FindAgent("claude-code")
	path := p.Path(env)
	os.MkdirAll(filepath.Dir(path), 0755)
	os.WriteFile(path, []byte("my own skill"), 0644)
	if status := p.Status(env); !status.Foreign || status.Installed {
		t.Fatalf("a foreign file is reported: %+v", status)
	}
	if _, err := p.Install(env, "1"); err == nil {
		t.Fatal("install must not overwrite a foreign file")
	}
	if _, _, err := p.Remove(env); err == nil {
		t.Fatal("remove must not delete a foreign file")
	}
	if data, _ := os.ReadFile(path); string(data) != "my own skill" {
		t.Fatal("the foreign file changed")
	}
}

func TestWriteDocsAndExampleMatchesBuiltin(t *testing.T) {
	dir := t.TempDir()
	if err := WriteDocs(dir); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"mod-format.md", "mt-morph.md", "agent-states.md", "agent-integrations.md", "worktrees.md", "examples/copy-box/mod.json", "examples/copy-box/main.js"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("missing %s: %v", name, err)
		}
	}
	guide, _ := os.ReadFile(filepath.Join(dir, "mt-morph.md"))
	if bytes.Contains(guide, []byte(agentRequestPlaceholder)) {
		t.Error("the written guide must not keep the placeholder")
	}
	for _, name := range []string{"mod.json", "main.js"} {
		embedded, _ := os.ReadFile(filepath.Join(dir, "examples", "copy-box", name))
		builtin, err := os.ReadFile(filepath.Join("..", "..", "frontend", "molten", "builtin", "copy-box", name))
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(embedded, builtin) {
			t.Errorf("pkg/molten/agentdocs/examples/copy-box/%s differs from frontend/molten/builtin/copy-box/%s: copy it again", name, name)
		}
	}
}

// #909: the worktree guide's example starts the branch from the remote working branch, fetched just before, never
// from the local one (merged pull requests leave it behind).
func TestWorktreeGuideBranchesFromTheFreshRemote(t *testing.T) {
	dir := t.TempDir()
	if err := WriteDocs(dir); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "worktrees.md"))
	if err != nil {
		t.Fatal(err)
	}
	guide := string(data)
	fetch := strings.Index(guide, "git fetch origin\n")
	add := strings.Index(guide, "git worktree add ../myproject-feature-42 -b feature/42-thing origin/<working branch>\n")
	if fetch < 0 || add < 0 || fetch > add {
		t.Errorf("the example must fetch, then branch from origin/<working branch>:\n%s", guide)
	}
	for _, line := range strings.Split(guide, "\n") {
		if strings.HasPrefix(line, "git worktree add") && !strings.Contains(line, " origin/") {
			t.Errorf("a worktree example branches from the local HEAD: %s", line)
		}
	}
	for _, part := range []string{"molten project show", "workflow.workingBranch"} {
		if !strings.Contains(guide, part) {
			t.Errorf("the guide must say where the working branch is read: %q missing", part)
		}
	}
}

func TestPipelineGuideForEveryAgent(t *testing.T) {
	env := AgentEnv{Home: "/h", DataDir: "/d", Getenv: func(string) string { return "" }}
	guide, err := FindGuide(PipelineGuideName)
	if err != nil {
		t.Fatal(err)
	}
	paths := map[string]string{
		"claude-code": "/h/.claude/skills/mt-pipeline/SKILL.md",
		"codex":       "/h/.agents/skills/mt-pipeline/SKILL.md",
		"gemini-cli":  "/h/.gemini/commands/mt-pipeline.toml",
		"qwen-code":   "/h/.qwen/commands/mt-pipeline.md",
		"kimi":        "/h/.kimi-code/skills/mt-pipeline/SKILL.md",
		"antigravity": "/h/.gemini/config/skills/mt-pipeline/SKILL.md",
		"copilot":     "/h/.copilot/skills/mt-pipeline/SKILL.md",
		"cursor":      "/h/.cursor/skills/mt-pipeline/SKILL.md",
		"grok":        "/h/.grok/skills/mt-pipeline/SKILL.md",
		"vibe":        "/h/.vibe/skills/mt-pipeline/SKILL.md",
		"generic":     "/d/molten/agents/mt-pipeline.md",
	}
	for _, p := range AgentProfiles {
		if got := filepath.ToSlash(p.GuidePath(env, guide)); got != paths[p.Id] {
			t.Errorf("%s pipeline path %q, want %q", p.Id, got, paths[p.Id])
		}
		content, err := p.RenderGuide(guide, "2.0.0")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(content, agentRequestPlaceholder) || !strings.Contains(content, "molten project validate") {
			t.Errorf("%s: the pipeline guide must be complete and in the agent's form", p.Id)
		}
		if m := agentMarkerRegex.FindStringSubmatch(content); m == nil || m[1] != "mt-pipeline" || m[2] != "2.0.0" {
			t.Errorf("%s: missing pipeline marker", p.Id)
		}
		if p.Format == "skill" && !strings.HasPrefix(content, "---\nname: mt-pipeline\n") {
			t.Errorf("%s: skill name must be the guide's", p.Id)
		}
		status := p.GuideStatus(env, guide)
		if p.Id != "generic" && !strings.Contains(status.Invocation, "mt-pipeline") {
			t.Errorf("%s invocation %q", p.Id, status.Invocation)
		}
	}
}

func TestAgentInstallsEveryGuide(t *testing.T) {
	env := testAgentEnv(t)
	claude, _ := FindAgent("claude-code")
	if _, err := claude.Install(env, "1.0.0"); err != nil {
		t.Fatal(err)
	}
	status := claude.Status(env)
	if len(status.Guides) != 4 || status.Guides[1].Name != PipelineGuideName || status.Guides[2].Name != BugGuideName || status.Guides[3].Name != BrowserGuideName {
		t.Fatalf("every guide installed: %+v", status.Guides)
	}
	for _, g := range status.Guides {
		if !g.Installed {
			t.Fatalf("%s not installed", g.Name)
		}
	}
	bug, _ := FindGuide(BugGuideName)
	if s := claude.GuideStatus(env, bug); !strings.Contains(s.Invocation, "/mt-bug") {
		t.Fatalf("bug guide invocation: %+v", s)
	}
	// A morph file must not be mistaken for the pipeline guide.
	pipeline, _ := FindGuide(PipelineGuideName)
	featureContent, _ := claude.Render("1.0.0")
	os.WriteFile(claude.GuidePath(env, pipeline), []byte(featureContent), 0644)
	if s := claude.GuideStatus(env, pipeline); !s.Foreign {
		t.Fatalf("another guide's file at the pipeline path is foreign: %+v", s)
	}
	os.Remove(claude.GuidePath(env, pipeline))
	claude.Install(env, "1.0.0")
	_, removed, err := claude.Remove(env)
	if err != nil || !removed {
		t.Fatalf("remove: %v %v", removed, err)
	}
	for _, g := range claude.Status(env).Guides {
		if g.Installed {
			t.Fatalf("%s still installed", g.Name)
		}
	}
}

func TestPipelineFormatExampleIsValid(t *testing.T) {
	doc, err := agentdocs.Files.ReadFile("pipeline-format.md")
	if err != nil {
		t.Fatal(err)
	}
	text := string(doc)
	start := strings.Index(text, "```json\n")
	end := strings.Index(text[start+8:], "```")
	if start < 0 || end < 0 {
		t.Fatal("no JSON example in pipeline-format.md")
	}
	dir := t.TempDir()
	writeProjectFile(t, dir, ".molten/project.json", text[start+8:start+8+end])
	for _, script := range []string{"scripts/build-local.sh", "scripts/release.sh", "scripts/promote.mjs", "scripts/verify.mjs", "scripts/sync-back.sh", "scripts/deploy.sh"} {
		writeProjectFile(t, dir, script, "")
	}
	writeProjectFile(t, dir, "package.json", `{"name": "notulia", "version": "1.2.0"}`)
	writeProjectFile(t, dir, "src-tauri/Cargo.toml", "[package]\nname = \"notulia\"\nversion = \"1.2.0\"\n\n[dependencies]\nserde = { version = \"1\" }\n")
	report := ValidatePipeline(dir)
	if !report.Valid || len(report.Warnings) != 0 {
		t.Fatalf("the documented example must validate cleanly: %v %v", report.Errors, report.Warnings)
	}
}

// An earlier version's guide (molten-feature, morph, molten-pipeline, molten-bug), as molten wrote it: the old marker
// and frontmatter (FR-MORPH-009, #2796).
func writeRetiredGuide(t *testing.T, p AgentProfile, env AgentEnv, retired AgentGuide, version string) string {
	t.Helper()
	path := p.GuidePath(env, retired)
	content := p.render(AgentGuide{Name: retired.Name, Description: "old"}, "old guide", agentMarker(retired.Name, version, p.Id))
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestInstallReplacesTheRetiredGuides(t *testing.T) {
	for _, retired := range RetiredGuides {
		for _, p := range AgentProfiles {
			env := testAgentEnv(t)
			oldPath := writeRetiredGuide(t, p, env, retired, "0.14.5")
			if got := p.InstalledRetiredGuides(env); len(got) != 1 || got[0] != retired.Name {
				t.Fatalf("%s: the old guide %s is recognised: %v", p.Id, retired.Name, got)
			}
			if !p.NeedsInstall(env, "0.14.5") {
				t.Fatalf("%s: %s alone must trigger an install", p.Id, retired.Name)
			}
			if _, err := p.Install(env, "0.16.0"); err != nil {
				t.Fatalf("%s install: %v", p.Id, err)
			}
			if _, err := os.Stat(oldPath); !os.IsNotExist(err) {
				t.Fatalf("%s: %s must be gone", p.Id, retired.Name)
			}
			if p.Format == "skill" {
				if _, err := os.Stat(filepath.Dir(oldPath)); !os.IsNotExist(err) {
					t.Fatalf("%s: the empty %s skill folder must go too", p.Id, retired.Name)
				}
			}
			for _, guide := range p.Status(env).Guides {
				if !guide.Installed || guide.Version != "0.16.0" {
					t.Fatalf("%s: %s installed: %+v", p.Id, guide.Name, guide)
				}
			}
			if got := p.InstalledRetiredGuides(env); len(got) != 0 {
				t.Fatalf("%s: nothing retired left: %v", p.Id, got)
			}
		}
	}
}

// #2796: a user who has every guide under its old name gets the three `mt-` ones and nothing else in the agent's
// folder.
func TestInstallLeavesOnlyTheMtGuidesAfterAnUpgrade(t *testing.T) {
	for _, p := range AgentProfiles {
		env := testAgentEnv(t)
		var oldPaths []string
		for _, retired := range RetiredGuides {
			oldPaths = append(oldPaths, writeRetiredGuide(t, p, env, retired, "0.14.5"))
		}
		if _, err := p.Install(env, "1.0.0"); err != nil {
			t.Fatalf("%s install: %v", p.Id, err)
		}
		for _, path := range oldPaths {
			if _, err := os.Stat(path); !os.IsNotExist(err) {
				t.Fatalf("%s: %s must be gone", p.Id, path)
			}
		}
		root := filepath.Dir(p.GuidePath(env, AgentGuides[0]))
		if p.Format == "skill" {
			root = filepath.Dir(root)
		}
		entries, err := os.ReadDir(root)
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, entry := range entries {
			names = append(names, strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name())))
		}
		if strings.Join(names, ",") != "mt-browser,mt-bug,mt-morph,mt-pipeline" {
			t.Errorf("%s: %s holds %v, want the four mt- guides", p.Id, root, names)
		}
	}
}

func TestInstallLeavesAHandWrittenRetiredGuide(t *testing.T) {
	for _, retired := range RetiredGuides {
		for _, p := range AgentProfiles {
			env := testAgentEnv(t)
			path := p.GuidePath(env, retired)
			os.MkdirAll(filepath.Dir(path), 0755)
			own := "my own " + retired.Name
			os.WriteFile(path, []byte(own), 0644)
			sibling := filepath.Join(filepath.Dir(path), "notes.md")
			os.WriteFile(sibling, []byte("mine too"), 0644)
			if got := p.InstalledRetiredGuides(env); len(got) != 0 {
				t.Fatalf("%s: a hand-written %s is not molten's: %v", p.Id, retired.Name, got)
			}
			if _, err := p.Install(env, "1"); err != nil {
				t.Fatalf("%s: install must succeed beside a hand-written %s: %v", p.Id, retired.Name, err)
			}
			if _, _, err := p.Remove(env); err != nil {
				t.Fatalf("%s remove: %v", p.Id, err)
			}
			if data, _ := os.ReadFile(path); string(data) != own {
				t.Fatalf("%s: the hand-written %s changed", p.Id, retired.Name)
			}
			if _, err := os.Stat(sibling); err != nil {
				t.Fatalf("%s: a file beside the hand-written %s went: %v", p.Id, retired.Name, err)
			}
		}
	}
}

func TestRemoveDeletesTheRetiredGuides(t *testing.T) {
	for _, retired := range RetiredGuides {
		env := testAgentEnv(t)
		p, _ := FindAgent("codex")
		oldPath := writeRetiredGuide(t, p, env, retired, "0.14.5")
		_, removed, err := p.Remove(env)
		if err != nil || !removed {
			t.Fatalf("remove %s: %v %v", retired.Name, removed, err)
		}
		if _, err := os.Stat(oldPath); !os.IsNotExist(err) {
			t.Fatalf("%s must be gone", retired.Name)
		}
	}
}

// A retired guide's file is never taken for a current guide's, nor the other way round: the marker names its guide,
// and `morph` is inside `mt-morph`.
func TestRetiredGuideIsNotMistakenForACurrentOne(t *testing.T) {
	p, _ := FindAgent("claude-code")
	for _, retired := range RetiredGuides {
		for _, current := range AgentGuides {
			env := testAgentEnv(t)
			content := p.render(AgentGuide{Name: retired.Name}, "old guide", agentMarker(retired.Name, "0.14.5", p.Id))
			os.MkdirAll(filepath.Dir(p.GuidePath(env, current)), 0755)
			os.WriteFile(p.GuidePath(env, current), []byte(content), 0644)
			if s := p.GuideStatus(env, current); !s.Foreign || s.Installed {
				t.Errorf("a %s file at the %s path is foreign: %+v", retired.Name, current.Name, s)
			}

			content, err := p.RenderGuide(current, "1.0.0")
			if err != nil {
				t.Fatal(err)
			}
			os.MkdirAll(filepath.Dir(p.GuidePath(env, retired)), 0755)
			os.WriteFile(p.GuidePath(env, retired), []byte(content), 0644)
			if got := p.InstalledRetiredGuides(env); len(got) != 0 {
				t.Errorf("a %s file at the %s path is not a retired guide: %v", current.Name, retired.Name, got)
			}
		}
	}
}

func TestRetiredGuidesNameTheirReplacement(t *testing.T) {
	want := map[string]string{
		"molten-feature":  AgentGuideName,
		"morph":           AgentGuideName,
		"molten-pipeline": PipelineGuideName,
		"molten-bug":      BugGuideName,
	}
	if len(RetiredGuides) != len(want) {
		t.Fatalf("retired guides %v, want %d", RetiredGuides, len(want))
	}
	for _, retired := range RetiredGuides {
		if got := RetiredGuideReplacement(retired.Name); got != want[retired.Name] || got == "" {
			t.Errorf("%s is replaced by %q, want %q", retired.Name, got, want[retired.Name])
		}
		if _, err := FindGuide(retired.Name); err == nil {
			t.Errorf("%s is retired and current at once", retired.Name)
		}
	}
	if got := RetiredGuideReplacement("mt-morph"); got != "" {
		t.Errorf("a current guide replaced by %q", got)
	}
}

func TestFilterAgentBlocks(t *testing.T) {
	body := "a\n<!-- only:claude-code -->\nclaude\n<!-- /only -->\n<!-- not:claude-code -->\nothers\n<!-- /not -->\nz\n"
	if got := FilterAgentBlocks(body, "claude-code"); got != "a\nclaude\nz\n" {
		t.Fatalf("claude-code: %q", got)
	}
	if got := FilterAgentBlocks(body, "codex"); got != "a\nothers\nz\n" {
		t.Fatalf("codex: %q", got)
	}
}

// FR-MORPH-010: only Claude Code's /mt-morph builds a Claude Code part; every other agent says plainly that it cannot
// change its own session (TC-MORPH-012).
func TestMorphGuideClaudeCodePart(t *testing.T) {
	for _, p := range AgentProfiles {
		content, err := p.Render("1")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(content, "<!-- only") || strings.Contains(content, "<!-- not") || strings.Contains(content, "<!-- /") {
			t.Errorf("%s: a block marker reached the rendering", p.Id)
		}
		if p.Id == "claude-code" {
			for _, want := range []string{"agents/claude-code", "plugin-authoring", "claude --continue", "--claude-code", "claude-code-parts.md"} {
				if !strings.Contains(content, want) {
					t.Errorf("claude-code: the guide lacks %q", want)
				}
			}
			if strings.Contains(content, "cannot change that for your agent") {
				t.Error("claude-code: the guide must not say the session cannot change")
			}
			continue
		}
		for _, absent := range []string{"Claude Code part", "agents.claude-code", "CLAUDE_CODE_PLUGIN_DIRS", "plugin-authoring"} {
			if strings.Contains(content, absent) {
				t.Errorf("%s: the guide holds %q", p.Id, absent)
			}
		}
		if !strings.Contains(content, "cannot change that for your agent") {
			t.Errorf("%s: the guide must say the agent's own session cannot change", p.Id)
		}
	}
	dir := t.TempDir()
	if err := WriteDocs(dir); err != nil {
		t.Fatal(err)
	}
	written, _ := os.ReadFile(filepath.Join(dir, "mt-morph.md"))
	source, _ := agentdocs.Files.ReadFile(agentdocs.GuideFile)
	expanded, _ := expandGuideIncludes(string(source))
	want := FilterAgentBlocks(strings.ReplaceAll(expanded, agentRequestPlaceholder, "(the user's request)"), GenericAgentId)
	if string(written) != want || strings.Contains(want, "plugin-authoring") {
		t.Error("molten docs writes the generic mt-morph.md, with no Claude Code block")
	}
}

// #720: every agent's /mt-morph names the planned capability an out-of-reach request waits for, and a text change
// targets the current interface language (audit #713, probe P1).
func TestMorphGuideNamesPlannedCapabilities(t *testing.T) {
	for _, p := range AgentProfiles {
		content, err := p.Render("1")
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range []string{"Out of reach for now", "#721", "#722", "#723", "#724", "#725", "#726"} {
			if !strings.Contains(content, want) {
				t.Errorf("%s: the guide lacks %q", p.Id, want)
			}
		}
	}
	format, _ := agentdocs.Files.ReadFile("mod-format.md")
	if strings.Contains(string(format), "#31") || !strings.Contains(string(format), "#726") {
		t.Error("mod-format.md must name the planned capabilities, not the closed #31")
	}
	pack, _ := agentdocs.Files.ReadFile("language-pack.md")
	if !strings.Contains(string(pack), "interface language:") {
		t.Error("language-pack.md must tell the agent to target the current interface language")
	}
}

// #383: an agent that has the guide runs the project's local CI through Mission Control, for every agent, from the
// one rule file.
func TestPipelineGuideSaysToRunTheLocalCiThroughMolten(t *testing.T) {
	rule, err := LocalCiRule()
	if err != nil || rule == "" {
		t.Fatalf("the rule: %q %v", rule, err)
	}
	for _, want := range []string{"molten ci run [branch] [--only <job,job>]", "molten ci status", "not by typing", "Fall back to the declared commands only when `molten` is not available"} {
		if !strings.Contains(rule, want) {
			t.Errorf("the rule lacks %q", want)
		}
	}
	pipeline, err := FindGuide(PipelineGuideName)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range AgentProfiles {
		content, err := p.RenderGuide(pipeline, "1")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(content, localCiRulePlaceholder) || !strings.Contains(content, rule) {
			t.Errorf("%s: the mt-pipeline guide must hold the rule, expanded", p.Id)
		}
	}
	dir := t.TempDir()
	if err := WriteDocs(dir); err != nil {
		t.Fatal(err)
	}
	written, _ := os.ReadFile(filepath.Join(dir, "mt-pipeline.md"))
	if strings.Contains(string(written), localCiRulePlaceholder) || !strings.Contains(string(written), rule) {
		t.Error("molten docs writes the mt-pipeline guide with the rule expanded")
	}
	format, _ := os.ReadFile(filepath.Join(dir, "pipeline-format.md"))
	if !strings.Contains(string(format), "molten ci run") {
		t.Error("pipeline-format.md must point to molten ci run")
	}
}

// #989: every guide that runs molten tells the agent the escalation to ask for when its sandbox blocks the socket.
func TestGuidesHoldTheSandboxRule(t *testing.T) {
	rule, err := SandboxRule()
	if err != nil || !strings.Contains(rule, "wave.sock") || !strings.Contains(rule, "escalat") {
		t.Fatalf("the rule: %q %v", rule, err)
	}
	dir := t.TempDir()
	if err := WriteDocs(dir); err != nil {
		t.Fatal(err)
	}
	for _, g := range AgentGuides {
		for _, p := range AgentProfiles {
			content, err := p.RenderGuide(g, "1")
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(content, sandboxRulePlaceholder) || !strings.Contains(content, rule) {
				t.Errorf("%s %s: the guide must hold the sandbox rule, expanded", p.Id, g.Name)
			}
		}
		written, _ := os.ReadFile(filepath.Join(dir, g.File))
		if strings.Contains(string(written), sandboxRulePlaceholder) || !strings.Contains(string(written), rule) {
			t.Errorf("molten docs writes %s with the sandbox rule expanded", g.File)
		}
	}
}

// #789: the agent docs give the canonical heading the Reviews list finds a test report by.
func TestPipelineGuideGivesTheTestReportHeading(t *testing.T) {
	pipeline, err := FindGuide(PipelineGuideName)
	if err != nil {
		t.Fatal(err)
	}
	source, err := guideSource(pipeline)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(source, "first line is exactly `## Test report`") {
		t.Error("the mt-pipeline guide must give the canonical test report heading")
	}
}

func TestEmbeddedClaudeCodeExample(t *testing.T) {
	part := "examples/test-band/agents/claude-code"
	for _, name := range []string{"claude-code-parts.md", "examples/test-band/mod.json", "examples/test-band/main.js", part + "/.claude-plugin/plugin.json", part + "/hooks/hooks.json", part + "/hooks/register.tsx", part + "/types/index.d.ts"} {
		if _, err := agentdocs.Files.ReadFile(name); err != nil {
			t.Errorf("not embedded: %s", name)
		}
	}
	if _, err := fs.Stat(agentdocs.Files, part+"/.claude-plugin/types"); err == nil {
		t.Error("Claude Code's typings must not be embedded: delete the example's .claude-plugin/types/")
	}
	dir := t.TempDir()
	if err := WriteDocs(dir); err != nil {
		t.Fatal(err)
	}
	modsDir := filepath.Join(dir, "examples")
	partInfo, err := agentparts.ReadClaudeCodePart(modsDir, "test-band")
	if err != nil || partInfo == nil {
		t.Fatalf("the example declares its part: %+v %v", partInfo, err)
	}
	if _, err := agentparts.CheckPartFolder(modsDir, "test-band", partInfo); err != nil {
		t.Fatalf("the example part: %v", err)
	}
	if _, err := exec.LookPath("claude"); err != nil {
		t.Skip("claude is not on the PATH: claude plugin validate not run")
	}
	out, err := exec.Command("claude", "plugin", "validate", filepath.Join(dir, filepath.FromSlash(part))).CombinedOutput()
	if err != nil {
		t.Fatalf("claude plugin validate on the example: %v\n%s", err, out)
	}
}

func TestPruneDocsKeepsOnlyThisVersion(t *testing.T) {
	dataDir := t.TempDir()
	old := DocsDir(dataDir, "0.14.5")
	current := DocsDir(dataDir, "1.0.0-0")
	for _, dir := range []string{old, current, DocsDir(dataDir, "")} {
		if err := WriteDocs(dir); err != nil {
			t.Fatal(err)
		}
	}
	removed, err := PruneDocs(dataDir, current)
	if err != nil || len(removed) != 2 {
		t.Fatalf("removed %v, %v", removed, err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Errorf("%s is still there", old)
	}
	if _, err := os.Stat(current); err != nil {
		t.Errorf("%s is gone: %v", current, err)
	}
	if _, err := PruneDocs(dataDir, filepath.Join(dataDir, "elsewhere")); err == nil {
		t.Error("a folder outside molten/docs must be refused")
	}
}
