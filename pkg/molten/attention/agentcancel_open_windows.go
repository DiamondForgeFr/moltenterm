// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build windows

package attention

import "os"

// openNoBlock opens a file for reading. Opening a file there never waits for a writer.
func openNoBlock(path string) (*os.File, error) {
	return os.Open(path)
}
