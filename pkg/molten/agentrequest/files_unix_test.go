// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package agentrequest

import (
	"path/filepath"
	"syscall"
	"testing"
)

// A pipe in place of the outcome line never holds the read.
func TestAPipeIsNoOutcome(t *testing.T) {
	t.Parallel()
	wantNoOutcome(t, func(b *bench, dir string) {
		b.must(syscall.Mkfifo(filepath.Join(dir, "outcome.txt"), 0600))
	})
}
