// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build windows

package agentlaunch

import "errors"

// The test that reads a FIFO config returns before it asks for one on Windows, which has none.
func makeFifo(string) error {
	return errors.New("no FIFO on this system")
}
