// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentconfig

import (
	"os"
	"path/filepath"
)

// readIntegration reads one of the shell integration scripts that put an account back.
func readIntegration(name string) (string, error) {
	data, err := os.ReadFile(filepath.Join("..", "..", "util", "shellutil", "shellintegration", name))
	return string(data), err
}
