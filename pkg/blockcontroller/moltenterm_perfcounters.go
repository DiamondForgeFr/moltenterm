// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package blockcontroller

import (
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
	"github.com/wavetermdev/waveterm/pkg/molten/perfcounters"
)

// The performance harness reads wavesrv's own counts through one route (#2856). It starts with Mission Control like the
// parts above: wavesrv's main is built from its main file alone, so the wiring lives in a package it imports. A part that
// keeps counts of its own hands them over with perfcounters.UseProvider from here, where the packages it counts can all
// be imported.
func init() {
	mission.UseStarter(perfcounters.StartRoute)
}
