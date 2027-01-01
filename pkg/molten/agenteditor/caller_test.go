// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenteditor_test

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
)

// The helper cannot import what recognises the agents (imports_test.go of agenthook): its copy says the same.
func TestTheHelperKnowsClaudeAsMoltenTermDoes(t *testing.T) {
	if want := molten.FindAgentKind(molten.AgentIdClaude).ProcessHints; !slices.Equal(agenteditor.ClaudeHints, want) {
		t.Errorf("the helper looks for %q, MoltenTerm for %q", agenteditor.ClaudeHints, want)
	}
}

// Only the program MoltenTerm installed, started under the helper's name, is the helper.
func TestRunsHelper(t *testing.T) {
	dir := t.TempDir()
	installed, other := filepath.Join(dir, agenteditor.ProgramName), filepath.Join(dir, "other", agenteditor.ProgramName)
	if err := os.Mkdir(filepath.Dir(other), 0700); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{installed, other} {
		if err := os.WriteFile(path, []byte("the same bytes"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(installed, link); err != nil {
		t.Skipf("no symbolic link here: %v", err)
	}
	for _, tc := range []struct {
		name string
		dir  string
		exe  string
		argv []string
		want bool
	}{
		{"the helper", dir, installed, []string{installed, "prompt.md"}, true},
		{"through its link", dir, link, []string{"/links/" + agenteditor.ProgramName}, true},
		{"the same program under another name", dir, installed, []string{"/bin/molten", "agent"}, false},
		{"another program under its name", dir, other, []string{installed}, false},
		{"a program that is gone", dir, filepath.Join(dir, "gone"), []string{installed}, false},
		{"a process that cannot be read", dir, "", nil, false},
		{"none is installed", filepath.Join(dir, "other", "none"), installed, []string{installed}, false},
	} {
		if got := agenteditor.RunsHelper(tc.dir, tc.exe, tc.argv); got != tc.want {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.want)
		}
	}
}
