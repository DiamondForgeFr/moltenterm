// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agenthook"
	"github.com/wavetermdev/waveterm/pkg/molten/agentplan"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2772: the PreToolUse hook of Claude Code and Codex puts `molten slot run --kind <kind> --subagent <id> -- ` before a
// heavy command. The hook is a program of its own (pkg/molten/agenthook) that cannot import this command, so this is where
// the two are read together.

// The flags are the command's own and shared, so the test does not run in parallel with the ones that read them.
func TestSlotRunReadsWhatTheHookWrites(t *testing.T) {
	defer func() { moltenSlotKind, moltenSlotSubagent, moltenSlotQueue = "", "", false }()
	for _, command := range []string{
		"npx vitest run $FILE", "go test ./... -count=1", "npx vitest run frontend/a.test.ts", "task build:server", "task perf:bundle", "npx playwright test --headed",
		"pnpm test:e2e", "npm run test:pre-push -- --run", "bun test",
	} {
		for _, agentId := range []string{"", "a4e95569a24e07cb3", "019e0a3c-7f2b-7a11-8e3d-1c2d3e4f5a6b"} {
			wrapped, kind, ok := agenthook.HeavyCommand(command, agentId)
			if !ok {
				t.Fatalf("%q is not wrapped", command)
			}
			words := strings.Fields(wrapped)
			if !slices.Equal(words[:3], []string{"molten", "slot", "run"}) {
				t.Fatalf("%q: %q", command, wrapped)
			}
			flags := moltenSlotRunCmd.Flags()
			moltenSlotKind, moltenSlotSubagent, moltenSlotQueue = "", "", false
			if err := flags.Parse(words[3:]); err != nil {
				t.Fatalf("%q: the slot command does not read the hook's flags: %v", wrapped, err)
			}
			if got, err := moltenSlotKindFlag(); err != nil || got != kind {
				t.Errorf("%q: kind %q, %v, want %q", wrapped, got, err, kind)
			}
			if want := strings.Contains(command, "$"); moltenSlotQueue != want {
				t.Errorf("%q: --queue read as %v, want %v", wrapped, moltenSlotQueue, want)
			}
			if moltenSlotSubagent != agentId {
				t.Errorf("%q: sub-agent %q, want %q", wrapped, moltenSlotSubagent, agentId)
			}
			if agentId != "" && !agentplan.ValidSubagentId(moltenSlotSubagent) {
				t.Errorf("%q: the id the hook wrote is refused by the command", moltenSlotSubagent)
			}
			if got := flags.Args(); !slices.Equal(got, strings.Fields(command)) {
				t.Errorf("%q: the command is %v", wrapped, got)
			}
		}
	}
}

func TestTheSubagentReachesTheIdentityOfTheRun(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(resources.SlotStatus{State: resources.SlotBusy, Stamp: "busy:0"})
	runSlot(l.deps, slotRunOptions{Argv: []string{"go", "test", "./..."}, Subagent: "a4e95569a24e07cb3", NoWait: true})
	if len(l.identified) != 1 || l.identified[0].Subagent != "a4e95569a24e07cb3" || l.identified[0].Kind != "gotest" {
		t.Errorf("%+v", l.identified)
	}
	l = makeSlotLab(resources.SlotStatus{State: resources.SlotBusy, Stamp: "busy:0"})
	runSlot(l.deps, slotRunOptions{Argv: []string{"go", "test"}, NoWait: true})
	if len(l.identified) != 1 || l.identified[0].Subagent != "" {
		t.Errorf("the lead's own run names no sub-agent: %+v", l.identified)
	}
}

// A sub-agent's id is checked before the command runs: it ends up in lists and words.
func TestSubagentIsRefusedWhenItIsNotAnId(t *testing.T) {
	defer func() { moltenSlotSubagent, WshExitCode = "", 0 }()
	moltenSlotSubagent = "a b;rm"
	if err := moltenSlotRunRun(moltenSlotRunCmd, []string{"go", "test"}); err != nil {
		t.Fatal(err)
	}
	if WshExitCode != moltenSlotExitUsage {
		t.Errorf("exit %d, want the usage code %d", WshExitCode, moltenSlotExitUsage)
	}
}
