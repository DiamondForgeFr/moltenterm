// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"path/filepath"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/gitwatch"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
)

// Heavy commands that run outside the queue (#2771, FR-SHELL-161). pkg/molten/resources finds them in the process table; this
// is where it learns what only wavesrv knows: the agents at work (the roots it looks under, with their first names and
// terminals), the branch of a folder and the ticket it names, and the workspace of a terminal.

func init() {
	resources.Default.UseOutside(resources.OutsideConfig{
		Agents:    func() []resources.AgentRun { return resourceRuns(AgentRuns()) },
		Branch:    branchOfFolder,
		Ticket:    ticketOfFolder,
		Workspace: workspaceOfBlock,
	})
}

// branchOfFolder is the branch checked out in the folder cwd is in, read from git's files with no process: "" when it is no
// repository or HEAD names no branch.
func branchOfFolder(cwd string) string {
	root := molten.FindGitRoot(cwd)
	if root == "" {
		return ""
	}
	dirs, err := gitwatch.ReadDirs(root)
	if err != nil {
		return ""
	}
	return gitwatch.HeadBranch(dirs.GitDir)
}

// ticketOfFolder is the ticket the branch names in the project of the folder, 0 when it names none.
func ticketOfFolder(cwd string, branch string) int {
	root := molten.FindGitRoot(cwd)
	if root == "" {
		return 0
	}
	return ticketref.OfBranch(filepath.Clean(root), branch)
}
