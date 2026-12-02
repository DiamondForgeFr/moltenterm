// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"slices"
	"testing"
)

// #2770: the notice is one per crossing. The sequence is driven by explicit counts: no clock, no sleep.

func TestOverWatchFiresOnceOnCrossingAndAgainAfterComingBack(t *testing.T) {
	t.Parallel()
	var w OverWatch
	// 6 is the most the computer takes: the counts walk under, up, over for a while, back under and over once more.
	counts := []int{0, 3, 6, 7, 8, 9, 7, 6, 4, 6, 7, 7, 3}
	want := []string{
		CrossNone, CrossNone, CrossNone, CrossUp, CrossNone, CrossNone, CrossNone, CrossDown, CrossNone, CrossNone, CrossUp, CrossNone, CrossDown,
	}
	var got []string
	for _, working := range counts {
		got = append(got, w.Observe(working, 6))
	}
	if !slices.Equal(got, want) {
		t.Fatalf("crossings = %q, want %q", got, want)
	}
}

func TestOverWatchDoesNotFireAtTheBudgetItself(t *testing.T) {
	t.Parallel()
	var w OverWatch
	for _, working := range []int{1, 2, 3, 3, 3} {
		if got := w.Observe(working, 3); got != CrossNone {
			t.Fatalf("%d working of 3: crossing %q, want none", working, got)
		}
	}
}

func TestOverWatchFollowsAMaximumThatMoves(t *testing.T) {
	t.Parallel()
	var w OverWatch
	// The computer takes fewer agents once memory is short: the same 5 agents are over the new maximum, and back under when
	// it grows again.
	steps := []struct {
		working, most int
		want          string
	}{{5, 6, CrossNone}, {5, 4, CrossUp}, {5, 4, CrossNone}, {5, 6, CrossDown}}
	for _, s := range steps {
		if got := w.Observe(s.working, s.most); got != s.want {
			t.Fatalf("%d working of %d: crossing %q, want %q", s.working, s.most, got, s.want)
		}
	}
}

func TestOverWatchLooksAtABudget(t *testing.T) {
	t.Parallel()
	var w OverWatch
	budget := func(working int) View {
		return Budget(Inputs{Machine: machineOf(10, 64), Agents: AgentSample{Working: working}})
	}
	if got := w.Look(budget(6)); got != CrossNone {
		t.Fatalf("6 of 6: crossing %q, want none", got)
	}
	if got := w.Look(budget(7)); got != CrossUp {
		t.Fatalf("7 of 6: crossing %q, want up", got)
	}
	if got := w.Look(budget(2)); got != CrossDown {
		t.Fatalf("2 of 6: crossing %q, want down", got)
	}
}
