// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentdocs

import (
	"strings"
	"testing"
)

// #2701 item 1: in a project with no .saasfoundry.json and no branches in .molten/project.json, the trunk comes from git
// (#2556), never from a `develop` default. The guides send the agent to `molten project show` instead of naming one.
func TestTheGuidesTakeTheTrunkFromProjectShowNotFromADefault(t *testing.T) {
	t.Parallel()
	for _, file := range []string{"worktrees.md", "pipeline-format.md", PipelineGuideFile} {
		data, err := Files.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		flat := strings.Join(strings.Fields(string(data)), " ")
		for _, stale := range []string{"`develop` when neither declares it", "Without either, MoltenTerm uses `develop` and `main`"} {
			if strings.Contains(flat, stale) {
				t.Errorf("%s still says %q", file, stale)
			}
		}
		if !strings.Contains(flat, "`molten project show`") {
			t.Errorf("%s does not send the agent to `molten project show`", file)
		}
	}
	worktrees, _ := Files.ReadFile("worktrees.md")
	if !strings.Contains(strings.Join(strings.Fields(string(worktrees)), " "), "else git itself (origin's default branch, or a branch with a usual trunk name)") {
		t.Error("worktrees.md does not say a project that declares nothing has the trunk git gives")
	}
}
