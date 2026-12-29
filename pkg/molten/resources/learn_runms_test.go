// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import "testing"

// #2986 (FR-MC-055): the queue's expected start needs how long a kind of heavy command takes on this computer.

func TestHowLongAKindOfRunTakesIsTheMedianOfItsLastRunsAtEveryWidth(t *testing.T) {
	t.Parallel()
	tally := MakeTally(Learned{})
	for _, done := range []HeavyDone{
		{Kind: "gotest", Threads: 3, Ms: 60 * second},
		{Kind: "gotest", Threads: 3, Ms: 80 * second},
		{Kind: "gotest", Threads: 6, Ms: 40 * second},
		{Kind: "vitest", Threads: 3, Ms: 20 * second},
	} {
		tally.NoteRun(done)
	}
	learned := tally.Learned()
	if got := learned.MedianRunMs("gotest"); got != 60*second {
		t.Errorf("gotest = %d ms, want the median of its three runs", got)
	}
	if got := learned.MedianRunMs("vitest"); got != 20*second {
		t.Errorf("vitest = %d ms", got)
	}
	if got := learned.MedianRunMs("build"); got != 0 {
		t.Errorf("a kind nobody ran says nothing: %d", got)
	}
	if got := (Learned{}).MedianRunMs("gotest"); got != 0 {
		t.Errorf("nothing learned says nothing: %d", got)
	}
}

func TestTheLearnerAnswersHowLongARunTakesFromWhatItLearned(t *testing.T) {
	t.Parallel()
	l, _ := learnerOf("")
	if got := l.RunMs("gotest"); got != 0 {
		t.Fatalf("a new computer knows nothing: %d", got)
	}
	l.NoteRun(HeavyDone{Kind: "gotest", Threads: 3, Ms: 30 * second})
	if got := l.RunMs("gotest"); got != 30*second {
		t.Errorf("RunMs = %d, want 30 s", got)
	}
}
