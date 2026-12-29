// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package blockcontroller

import (
	"github.com/wavetermdev/waveterm/pkg/molten/linewatch"
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
)

// The fixes of a frozen milestone are carried between its release line and the trunk while MoltenTerm runs (FR-REL-008).
func init() {
	mission.UseStarter(linewatch.Start)
}
