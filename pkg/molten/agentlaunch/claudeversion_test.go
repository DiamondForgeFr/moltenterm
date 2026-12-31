// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3203: the version of the Claude Code about to run is read from where its program is; the long hold is only for one that
// was tried, or a newer one.

func (f fakeTree) program(t *testing.T, parts ...string) string {
	t.Helper()
	path := filepath.Join(append([]string{f.home}, parts...)...)
	f.write(t, path, "#!/bin/sh\n")
	return path
}

func (f fakeTree) npmProgram(t *testing.T, name string, version string) string {
	t.Helper()
	dir := filepath.Join(f.home, "npm-"+version, "node_modules", "@anthropic-ai", "claude-code")
	f.write(t, filepath.Join(dir, "package.json"), `{"name":"`+name+`","version":"`+version+`"}`)
	path := filepath.Join(dir, "bin", "claude.exe")
	f.write(t, path, "#!/bin/sh\n")
	return path
}

func TestClaudeVersionFromItsPlace(t *testing.T) {
	t.Parallel()
	tree := makeFakeTree(t)
	cases := map[string]struct {
		path string
		want string
	}{
		"native":        {tree.program(t, ".local", "share", "claude", "versions", "2.1.358"), "2.1.358"},
		"homebrew":      {tree.program(t, "Caskroom", "claude-code", "2.2.0", "claude"), "2.2.0"},
		"npm":           {tree.npmProgram(t, claudePackageName, "2.1.300"), "2.1.300"},
		"other package": {tree.npmProgram(t, "something-else", "9.9.9"), ""},
		"a script":      {tree.program(t, "bin", "claude"), ""},
		"not a version": {tree.program(t, "other", "versions", "latest"), ""},
		"missing":       {filepath.Join(tree.home, "versions", "2.1.358"), ""},
		"none":          {"", ""},
	}
	for name, c := range cases {
		v, ok := claudeVersionOf(c.path)
		if ok != (c.want != "") || (ok && v.String() != c.want) {
			t.Errorf("%s: %v %v, want %q", name, v, ok, c.want)
		}
	}
	if runtime.GOOS == "windows" {
		return
	}
	link := filepath.Join(tree.home, "claude-link")
	if err := os.Symlink(cases["native"].path, link); err != nil {
		t.Fatal(err)
	}
	if v, ok := claudeVersionOf(link); !ok || v.String() != "2.1.358" {
		t.Errorf("through the installer's link: %v %v", v, ok)
	}
}

func TestOnlyATriedClaudeCodeGetsTheLongHold(t *testing.T) {
	t.Parallel()
	tree := makeFakeTree(t)
	place := func(version string) string {
		return tree.program(t, ".local", "share", "claude", "versions", version)
	}
	cases := map[string]struct {
		path string
		own  bool
		want int
	}{
		"the tried version": {place(molten.ClaudeDialogBesideHookVersion), false, molten.ClaudeHeldPermissionHookTimeout},
		"a newer one":       {place("2.2.0"), false, molten.ClaudeHeldPermissionHookTimeout},
		"an older one":      {place("2.1.357"), false, 0},
		"an unknown one":    {tree.program(t, "bin", "claude"), false, 0},
		"Brokk's session":   {place(molten.ClaudeDialogBesideHookVersion), true, 0},
	}
	for name, c := range cases {
		ctx := tree.ctx("hi")
		ctx.RealPath, ctx.Interactive = c.path, true
		short := molten.ClaudePermissionHookTimeout
		if c.own {
			short = molten.ClaudeOwnSessionPermissionHookTimeout
			ctx.Env.Getenv = func(name string) string {
				if name == molten.OwnSessionEnvVar {
					return "1"
				}
				return ""
			}
		}
		plan, gen, _ := planOf(t, ctx)
		want := c.want
		if want == 0 {
			want = short
		}
		if h := gen.Hooks[molten.ClaudePermissionHookEvent][0].Hooks[0]; h.Timeout != want || plan.ApprovalBudget != c.want {
			t.Errorf("%s: the hook has %d s, the plan says %d", name, h.Timeout, plan.ApprovalBudget)
		}
		if h := gen.Hooks["Stop"][0].Hooks[0]; h.Timeout == molten.ClaudeHeldPermissionHookTimeout {
			t.Errorf("%s: a state hook got the permission's budget", name)
		}
	}
	// The user's own hook keeps its own budget, so nothing is promised for it.
	tree.write(t, tree.userSettings(), `{"hooks":{"PermissionRequest":[{"hooks":[{"type":"command","command":"molten agent permission --agent claude","timeout":15}]}]}}`)
	ctx := tree.ctx("hi")
	ctx.RealPath, ctx.Interactive = place("2.2.0"), true
	if plan, _, _ := planOf(t, ctx); plan.ApprovalBudget != 0 {
		t.Errorf("the user's own hook: %d", plan.ApprovalBudget)
	}
}

// A run that draws no dialog waits for its hook: holding it for hours hangs the script that started it.
func TestARunThatAsksNobodyKeepsTheShortHold(t *testing.T) {
	t.Parallel()
	tree := makeFakeTree(t)
	path := tree.program(t, ".local", "share", "claude", "versions", molten.ClaudeDialogBesideHookVersion)
	budget := func(interactive bool, args ...string) int {
		t.Helper()
		ctx := tree.ctx(args...)
		ctx.RealPath, ctx.Interactive = path, interactive
		plan, gen, _ := planOf(t, ctx)
		timeout := gen.Hooks[molten.ClaudePermissionHookEvent][0].Hooks[0].Timeout
		if (plan.ApprovalBudget != 0) != (timeout == molten.ClaudeHeldPermissionHookTimeout) {
			t.Errorf("%q: the plan says %d, the hook has %d s", args, plan.ApprovalBudget, timeout)
		}
		return timeout
	}
	for _, args := range [][]string{
		{"-p", "hi"}, {"--print", "hi"}, {"hi", "-p"}, {"-cp", "hi"}, {"--model", "opus", "-p"}, {"--output-format", "json", "hi"},
		{"--output-format=stream-json"}, {"--input-format", "stream-json"}, {"--permission-prompt-tool", "mcp__x__y"}, {"--init-only"},
	} {
		if got := budget(true, args...); got != molten.ClaudePermissionHookTimeout {
			t.Errorf("%q gets %d s", args, got)
		}
	}
	for _, args := range [][]string{{}, {"hi"}, {"-c"}, {"-r", "abc"}, {"--permission-mode", "plan"}, {"--plugin-dir", "x"}, {"--", "-p"}} {
		if got := budget(true, args...); got != molten.ClaudeHeldPermissionHookTimeout {
			t.Errorf("%q gets %d s", args, got)
		}
	}
	if got := budget(false, "hi"); got != molten.ClaudePermissionHookTimeout {
		t.Errorf("a run without a terminal gets %d s", got)
	}
}
