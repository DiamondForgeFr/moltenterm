// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package attention

import (
	"path/filepath"
	"syscall"
	"testing"
)

// A FIFO in a rollout's place is never read: opening it would block the settle ticker until a writer came (#3104).
func TestRolloutReadsSkipAFifo(t *testing.T) {
	t.Parallel()
	fifo := filepath.Join(t.TempDir(), "rollout-x.jsonl")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	if c := readRollout(fifo, 0); c.ok || len(c.events) != 0 {
		t.Fatalf("a FIFO is no rollout: %+v", c)
	}
}
