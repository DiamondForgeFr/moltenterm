// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"fmt"
	"testing"
)

const minute = int64(60 * 1000)

func rankedSlots(tasks ...Task) []Ranked {
	return RankResource(tasks, Priorities{}, History{})
}

func TestEachPlaceFreesAfterTheRunItTook(t *testing.T) {
	t.Parallel()
	order := rankedSlots(slotTask("s1", projA, 1, arriving(1)), slotTask("s2", projA, 2, arriving(2)), slotTask("s3", projA, 3, arriving(3)))
	eta := Estimate(order, Places{Slots: []int64{0, 10 * minute}}, func(Task) int64 { return 5 * minute })
	want := map[string]int64{"s1": 0, "s2": 5 * minute, "s3": 10 * minute}
	for id, ms := range want {
		if eta[id] != ms {
			t.Errorf("%s starts in %d ms, want %d", id, eta[id], ms)
		}
	}
}

func TestTheTwoResourcesFreeSeparately(t *testing.T) {
	t.Parallel()
	order := Rank([]Task{slotTask("s1", projA, 1), agentT("a1", projA, 2, 1)}, Priorities{}, Memory{})
	eta := Estimate(order, Places{Slots: []int64{7 * minute}, Agents: []int64{0}}, func(Task) int64 { return minute })
	if eta["s1"] != 7*minute || eta["a1"] != 0 {
		t.Fatalf("estimates = %v", eta)
	}
}

func TestNobodyGuessesWhatNoLearnedTimeCovers(t *testing.T) {
	t.Parallel()
	order := rankedSlots(slotTask("s1", projA, 1, arriving(1)), slotTask("s2", projA, 2, arriving(2)))
	cases := []struct {
		name   string
		places Places
		runMs  int64
		want   map[string]int64
	}{
		{name: "no run time is known", places: Places{Slots: []int64{0}}, runMs: 0, want: map[string]int64{"s1": 0, "s2": Unknown}},
		{name: "the only place frees at an unknown time", places: Places{Slots: []int64{Unknown}}, runMs: minute, want: map[string]int64{"s1": Unknown, "s2": Unknown}},
		{name: "no place at all", places: Places{}, runMs: minute, want: map[string]int64{"s1": Unknown, "s2": Unknown}},
		{name: "a known place is taken before an unknown one", places: Places{Slots: []int64{Unknown, 3 * minute}}, runMs: minute, want: map[string]int64{"s1": 3 * minute, "s2": 4 * minute}},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			eta := Estimate(order, tc.places, func(Task) int64 { return tc.runMs })
			for id, ms := range tc.want {
				if eta[id] != ms {
					t.Errorf("%s: %d, want %d", id, eta[id], ms)
				}
			}
		})
	}
}

func TestATaskThatWaitsForAnotherTicketHasNoEstimateAndTakesNoPlace(t *testing.T) {
	t.Parallel()
	order := RankResource([]Task{agentT("follower", projA, 1, 1, held()), agentT("ready", projA, 2, 2)}, Priorities{}, History{})
	eta := Estimate(order, Places{Agents: []int64{0}}, func(Task) int64 { return minute })
	if eta["follower"] != Unknown || eta["ready"] != 0 {
		t.Fatalf("estimates = %v", eta)
	}
}

func TestMedianIsTheMiddleRunOrNothing(t *testing.T) {
	t.Parallel()
	cases := []struct {
		values []int64
		want   int64
	}{{nil, 0}, {[]int64{9}, 9}, {[]int64{9, 1, 5}, 5}, {[]int64{4, 8}, 8}}
	for _, tc := range cases {
		if got := Median(tc.values); got != tc.want {
			t.Errorf("median of %v = %d, want %d", tc.values, got, tc.want)
		}
	}
	values := []int64{3, 1, 2}
	Median(values)
	if fmt.Sprint(values) != "[3 1 2]" {
		t.Errorf("the median sorted its input: %v", values)
	}
}
