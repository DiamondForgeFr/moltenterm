// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package attention

import (
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// A FIFO in a transcript's place is never opened: opening it would block the settle ticker until a writer came.
func TestCancelReadsSkipAFifo(t *testing.T) {
	t.Parallel()
	at := time.Unix(1_000_000, 0)
	fifo := filepath.Join(t.TempDir(), "s.jsonl")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	if found, _, _ := claudeInterruptedAfter(fifo, 0, at.UnixMilli()); found {
		t.Fatal("a FIFO is no transcript")
	}
	if !claudeTurnAfter(fifo, 0) {
		t.Fatal("what cannot be read counts as a turn")
	}
}
