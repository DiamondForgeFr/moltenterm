// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

func TestTheCliPrintsNumberedProposalsAndAppliesNothing(t *testing.T) {
	t.Parallel()
	runs := runsOf(20, func(int) Run {
		return Run{Jobs: []JobRun{jobRun("gotest", 10, 10)}, Load: &Load{Pressure: resources.PressureNormal, Scanned: true, Slowed: []string{ScanMalware}}}
	})
	in := inputsOf(runs, localJob("gotest"))
	in.Runners = []Runner{{Label: "vps-atelier", State: RunnerOnline, Registered: 1}}
	text := strings.Join(Lines(Compute(in)), "\n")
	for _, want := range []string{
		"Read over the last 20 runs (20 days): repository public, 1 runner (vps-atelier, online), 2 heavy-work slots, 3 cores and 6.0 GB kept for you, 6 agents at most.",
		"1  placement  Move gotest to GitHub",
		"   why: the repository is public",
		"   gain: about 20 min less per run on this computer.",
		"2  budget     Raise the heavy-work slots to 3",
		"3  system     List MoltenTerm and your terminal as developer tools (opens the settings)",
		"   cost: programs started by MoltenTerm",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("%q is missing from:\n%s", want, text)
		}
	}
	for _, never := range []string{"[y/N]", "Apply 1?"} {
		if strings.Contains(text, never) {
			t.Fatalf("the CLI only prints, yet it says %q:\n%s", never, text)
		}
	}
}

func TestTheCliSaysWhenThereIsNothingToTuneOrTooFewRuns(t *testing.T) {
	t.Parallel()
	enough := Compute(inputsOf(jobRuns(20, "lint", 1, 0)))
	last := Lines(enough)[len(Lines(enough))-1]
	if last != "Nothing to tune: the placements and the budget fit the last 20 runs." {
		t.Fatalf("last line = %q", last)
	}
	few := Lines(Compute(inputsOf(jobRuns(2, "lint", 1, 0))))
	if got := few[len(few)-1]; !strings.HasPrefix(got, "Nothing to tune yet: 2 of the 5") {
		t.Fatalf("last line = %q", got)
	}
	unreadable := enough
	unreadable.Unreadable = true
	lines := Lines(unreadable)
	if lines[len(lines)-1] != UnreadableLine || len(lines) != 2 {
		t.Fatalf("lines = %v", lines)
	}
}
