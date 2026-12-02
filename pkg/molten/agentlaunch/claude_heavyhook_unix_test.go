// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package agentlaunch

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// #2772: Claude Code runs a hook's command through a shell. The command of each PreToolUse handler, comment included,
// runs the shared handler with the arguments of agent-states.md and nothing else, and ends 0 where it starts no handler.
func TestEveryPreToolUseHandlerRunsTheSharedHandlerAlone(t *testing.T) {
	t.Parallel()
	tree := makeFakeTree(t)
	_, gen, _ := planOf(t, tree.ctx())
	handlers := gen.Hooks["PreToolUse"]
	if len(handlers) < 2 {
		t.Fatalf("PreToolUse: %+v", handlers)
	}
	bin := t.TempDir()
	log := filepath.Join(t.TempDir(), "args")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> " + log + "\n"
	if err := os.WriteFile(filepath.Join(bin, "molten"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, group := range handlers {
		command := group.Hooks[0].Command
		for _, blockId := range []string{"", "block-1"} {
			cmd := exec.Command("/bin/sh", "-c", command)
			cmd.Env = []string{"PATH=" + bin + ":/usr/bin:/bin", "WAVETERM_BLOCKID=" + blockId}
			if out, err := cmd.CombinedOutput(); err != nil || len(out) != 0 {
				t.Fatalf("%q with block %q: %v %q", command, blockId, err, out)
			}
		}
	}
	data, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != len(handlers) {
		t.Fatalf("%d runs for %d handlers outside a terminal and inside one: %q", len(lines), len(handlers), lines)
	}
	for _, line := range lines {
		if line != "agent hook --agent claude" {
			t.Errorf("the handler ran with %q", line)
		}
	}
}
