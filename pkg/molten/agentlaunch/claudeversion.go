// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"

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

// Options of a run that answers and quits, or that another program drives through its input and output. Claude Code draws no
// dialog in such a run and waits for its hook before it goes on (measured on 2.1.358 with -p): a request held for hours
// would hang the script. --output-format and the like only work in one.
var claudeUnattendedFlags = map[string]bool{
	"--print": true, "--output-format": true, "--input-format": true, "--sdk-url": true, "--permission-prompt-tool": true,
	"--init-only": true, "--maintenance": true,
}

// claudeAsksNobody tells whether the arguments start such a run. A value that looks like one of these options counts as
// the option: the run then keeps the short budget every run had.
func claudeAsksNobody(args []string) bool {
	for _, arg := range args {
		if arg == "--" {
			return false
		}
		name, _, _ := strings.Cut(arg, "=")
		if claudeUnattendedFlags[name] || hasShortPrint(arg) {
			return true
		}
	}
	return false
}

// hasShortPrint: -p, alone or after -c, the one other short option that takes no value (`-cp`).
func hasShortPrint(arg string) bool {
	if len(arg) < 2 || arg[0] != '-' || arg[1] == '-' {
		return false
	}
	return strings.HasPrefix(strings.TrimLeft(arg[1:], "c"), "p")
}

// heldHookBudget gives the run's own PermissionRequest hook the long budget, and says so in the plan, when the dialog
// stays in the terminal while the hook waits: the developer always has a prompt, so the request can wait for them with no
// window showing the terminal (#3203). Brokk's own session keeps the budget of its layer, and a run that asks nobody the
// one it always had.
func heldHookBudget(ctx LaunchContext, hooks []plannedHook, plan *LaunchPlan) {
	if !plan.HoldsApprovals || isOwnSession(ctx) || !ctx.Interactive || claudeAsksNobody(ctx.Args) || !drawsDialogBesideHook(ctx.RealPath) {
		return
	}
	for i := range hooks {
		if hooks[i].event == molten.ClaudePermissionHookEvent {
			hooks[i].timeout = molten.ClaudeHeldPermissionHookTimeout
			plan.ApprovalBudget = hooks[i].timeout
		}
	}
}
