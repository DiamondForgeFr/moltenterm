// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
)

// What the launcher gives an agent at its start is numbered (agentlaunch.Generation, #3240): an agent that got an older number
// is offered a restart. testdata/agentgiven/<agent>.<number>.txt is what each number means, all of it: the arguments, the
// generated files, the environment.

const updateGivenVar = "MOLTENTERM_UPDATE_AGENTGIVEN"

func givenPath(agent string, generation int) string {
	return filepath.Join("testdata", "agentgiven", fmt.Sprintf("%s.%d.txt", agent, generation))
}

// launcherGives is everything a plain run of the agent gets, in an account with no settings of its own: the paths and the
// process of this test stand under fixed names.
func launcherGives(t *testing.T, agent string) (string, molten.AgentIntegrationReport) {
	t.Helper()
	// The test may run in an agent of MoltenTerm's, whose environment holds what the launcher gives already.
	for _, kv := range os.Environ() {
		if name, value, _ := strings.Cut(kv, "="); strings.HasPrefix(name, "MOLTENTERM_") || strings.HasPrefix(name, "SF_") || name == "VISUAL" {
			t.Setenv(name, value)
			os.Unsetenv(name)
		}
	}
	env, data := launchEnv(t)
	root := filepath.Dir(data)
	t.Setenv("CODEX_HOME", filepath.Join(root, "home", ".codex"))
	env["CODEX_HOME"] = filepath.Join(root, "home", ".codex")
	interactive := moltenLaunchInteractive
	t.Cleanup(func() { moltenLaunchInteractive = interactive })
	moltenLaunchInteractive = func() bool { return true }
	bin := filepath.Join(data, "bin")
	real := filepath.Join(root, "versions", molten.ClaudeDialogBesideHookVersion)
	for _, path := range []string{filepath.Join(bin, "wsh"), filepath.Join(bin, agenteditor.ProgramName), real} {
		os.MkdirAll(filepath.Dir(path), 0755)
		if err := os.WriteFile(path, []byte("#!/bin/sh\n"), 0755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("wsh", filepath.Join(bin, "molten")); err != nil {
		t.Fatal(err)
	}
	if agenteditor.HelperPath(bin) == "" {
		t.Skip("the temporary folder's path has a blank")
	}
	getenv := func(name string) string { return env[name] }
	report, args, procEnv := planMoltenAgentLaunch(agentlaunch.FindAdapter(agent), real, []string{"hi"}, getenv, time.Now())
	if report.StepAside != "" {
		t.Fatalf("%s: nothing was given: %s", agent, report.StepAside)
	}
	var b strings.Builder
	for _, arg := range args {
		fmt.Fprintf(&b, "arg %s\n", arg)
	}
	had := os.Environ()
	var added []string
	for _, kv := range procEnv {
		if !slices.Contains(had, kv) {
			added = append(added, kv)
		}
	}
	slices.Sort(added)
	for _, kv := range added {
		fmt.Fprintf(&b, "env %s\n", kv)
	}
	for _, path := range []string{report.Settings, report.McpConfig} {
		if path == "" {
			continue
		}
		content, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var doc any
		if err := json.Unmarshal(content, &doc); err != nil {
			t.Fatal(err)
		}
		pretty, _ := json.MarshalIndent(doc, "", "  ")
		fmt.Fprintf(&b, "file %s\n%s\n", path, pretty)
	}
	names := []string{real, "<agent>", filepath.Base(report.Settings), "<settings>", filepath.Base(report.McpConfig), "<mcpconfig>"}
	if resolved, err := filepath.EvalSymlinks(root); err == nil && resolved != root {
		names = append(names, resolved, "<root>")
	}
	names = append(names, root, "<root>", "AGENTPID="+strconv.Itoa(os.Getpid()), "AGENTPID=<pid>")
	for i := 0; i < len(names); i += 2 {
		if names[i] != "." {
			out := strings.ReplaceAll(b.String(), names[i], names[i+1])
			b.Reset()
			b.WriteString(out)
		}
	}
	return b.String(), report
}

// Each agent a launcher starts has a number, and the launcher gives what this number stands for, no more and no less. To change
// what it gives, raise the agent's number in agentlaunch.generations, run this test with MOLTENTERM_UPDATE_AGENTGIVEN=1, and
// commit the file it writes: the agents that run already are then offered a restart.
func TestTheLauncherGivesWhatItsGenerationSays(t *testing.T) {
	write := os.Getenv(updateGivenVar) != ""
	if runtime.GOOS == "windows" {
		t.Skip("no prompt is read on Windows, and the paths differ")
	}
	for _, agent := range agentlaunch.LauncherNames() {
		t.Run(agent, func(t *testing.T) {
			generation := agentlaunch.Generation(agent)
			if generation < 1 {
				t.Fatalf("the launcher starts %s and agentlaunch.generations has no number for it", agent)
			}
			golden, err := filepath.Abs(givenPath(agent, generation))
			if err != nil {
				t.Fatal(err)
			}
			got, report := launcherGives(t, agent)
			if report.Generation != generation || agentlaunch.StartedByEarlier(report) {
				t.Errorf("the run is reported as generation %d, want %d", report.Generation, generation)
			}
			want, err := os.ReadFile(golden)
			if os.IsNotExist(err) && write {
				if err := os.WriteFile(golden, []byte(got), 0644); err != nil {
					t.Fatal(err)
				}
				return
			}
			if err != nil {
				t.Fatalf("what generation %d of %s gives is not written down: run this test with %s=1 (%v)", generation, agent, updateGivenVar, err)
			}
			if got != string(want) {
				t.Errorf("the launcher no longer gives %s what generation %d says. The agents that run already miss the change: raise its number in "+
					"agentlaunch.generations, then run this test with %s=1.\n--- generation %d\n%s\n--- now\n%s", agent, generation, updateGivenVar, generation, want, got)
			}
		})
	}
}

// A run that gets nothing added has no number.
func TestALaunchThatGivesNothingHasNoGeneration(t *testing.T) {
	env, _ := launchEnv(t)
	getenv := func(name string) string { return env[name] }
	report, _, _ := planMoltenAgentLaunchWith(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"hi"}, getenv, time.Now(), func() string { return "turned off" })
	if report.Generation != 0 || agentlaunch.StartedByEarlier(report) {
		t.Errorf("report %+v", report)
	}
}
