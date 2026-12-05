// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/perfcounters"
)

// Other tests may publish at the same time: a publication is at least one more, never fewer.
func TestPublishSnapshotIsCountedForThePerformanceHarness(t *testing.T) {
	t.Parallel()
	before := perfcounters.Snapshot().Counts[perfcounters.MissionPublishes]
	publishSnapshot(Snapshot{Dir: t.TempDir()})
	if got := perfcounters.Snapshot().Counts[perfcounters.MissionPublishes]; got < before+1 {
		t.Fatalf("publications counted: %d before, %d after one", before, got)
	}
}
