// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package workfolder

import (
	"os"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/ghguard"
)

// The title lookup names gh as a program: no test of this package may reach GitHub.
func TestMain(m *testing.M) {
	os.Exit(ghguard.Main(m))
}
