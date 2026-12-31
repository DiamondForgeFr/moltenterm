// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"encoding/json"
	"os"
	"path/filepath"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

const (
	claudePackageName = "@anthropic-ai/claude-code"
	// How far above the program its npm package may be (bin/claude.exe, cli.js).
	claudePackageDepth = 4
)

// claudeVersionOf reads the version of the Claude Code a launcher is about to run from where its program is, without
// running it: a launch must not wait for it. The native installer names the program's file after the version
// (…/versions/2.1.358), a Homebrew cask its folder (…/Caskroom/claude-code/2.1.358/claude), and npm keeps a package.json
// above it. False when none of them says.
func claudeVersionOf(realPath string) (versions.Version, bool) {
	if realPath == "" {
		return versions.Version{}, false
	}
	path, err := filepath.EvalSymlinks(realPath)
	if err != nil {
		return versions.Version{}, false
	}
	dir := filepath.Dir(path)
	if filepath.Base(dir) == "versions" {
		return parseClaudeVersion(filepath.Base(path))
	}
	if filepath.Base(filepath.Dir(filepath.Dir(dir))) == "Caskroom" {
		return parseClaudeVersion(filepath.Base(dir))
	}
	for i := 0; i < claudePackageDepth && dir != filepath.Dir(dir); i++ {
		data, err := os.ReadFile(filepath.Join(dir, "package.json"))
		if err != nil {
			dir = filepath.Dir(dir)
			continue
		}
		var pkg struct {
			Name    string `json:"name"`
			Version string `json:"version"`
		}
		if json.Unmarshal(data, &pkg) != nil || pkg.Name != claudePackageName {
			return versions.Version{}, false
		}
		return parseClaudeVersion(pkg.Version)
	}
	return versions.Version{}, false
}

func parseClaudeVersion(s string) (versions.Version, bool) {
	v, err := versions.ParseBase(s)
	return v, err == nil
}

// drawsDialogBesideHook tells whether that Claude Code is known to draw its permission dialog while its hook waits.
func drawsDialogBesideHook(realPath string) bool {
	v, ok := claudeVersionOf(realPath)
	if !ok {
		return false
	}
	tried, err := versions.ParseBase(molten.ClaudeDialogBesideHookVersion)
	return err == nil && versions.Compare(v, tried) >= 0
}

// heldHookBudget gives the run's own PermissionRequest hook the long budget, and says so in the plan, when the dialog
// stays in the terminal while the hook waits: the developer always has a prompt, so the request can wait for them with no
// window showing the terminal (#3203). Brokk's own session keeps the budget of its layer.
func heldHookBudget(ctx LaunchContext, hooks []plannedHook, plan *LaunchPlan) {
	if !plan.HoldsApprovals || isOwnSession(ctx) || !drawsDialogBesideHook(ctx.RealPath) {
		return
	}
	for i := range hooks {
		if hooks[i].event == molten.ClaudePermissionHookEvent {
			hooks[i].timeout = molten.ClaudeHeldPermissionHookTimeout
			plan.ApprovalBudget = hooks[i].timeout
		}
	}
}
