// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/paralleltest"
)

// The tests of this package run in parallel: a test calls t.Parallel() first, unless it changes state that the others read
// (the environment, a package-level variable), and then it calls serialTest with the reason. Nothing here reads the clock
// or waits: a reader is given a clock and a wait of the test's own.
func serialTest(t *testing.T, why string) {
	t.Helper()
	paralleltest.Serial(t, why)
}

func TestEveryTestRunsInParallelOrSaysWhy(t *testing.T) {
	t.Parallel()
	paralleltest.EveryTestChoosesParallelism(t, nil, nil)
}
