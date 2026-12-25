// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package attention

import (
	"os"
	"syscall"
)

// openNoBlock opens a file for reading without waiting for a writer: a FIFO opens at once, and openTranscript then
// refuses it as no regular file.
func openNoBlock(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
}
