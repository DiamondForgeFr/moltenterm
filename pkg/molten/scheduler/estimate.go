// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import "sort"

// Unknown is an estimate nobody can give: the interface shows nothing rather than a guess.
const Unknown = int64(-1)

// Places says when the places of each resource free, in milliseconds from now: 0 is free now, Unknown a place whose end is
// not known (a run no learned time covers).
type Places struct {
	Agents []int64
	Slots  []int64
}

// Estimate is when each waiting task is expected to start, in milliseconds from now, by task id. The tasks are taken in the
// order of their resource, each by the earliest place; the place frees again after the task's expected run time. A task
// that waits for another ticket (Held) or that finds only places of unknown end has no estimate. runMs is how long a task
// runs (0 when unknown): the learned run time of its kind, the median run of an agent.
func Estimate(order []Ranked, places Places, runMs func(Task) int64) map[string]int64 {
	rtn := map[string]int64{}
	for _, resource := range []string{ResourceSlot, ResourceAgents} {
		free := append([]int64{}, places.Slots...)
		if resource == ResourceAgents {
			free = append([]int64{}, places.Agents...)
		}
		sortFree(free)
		for _, r := range order {
			t := r.Task
			if (t.Resource == ResourceSlot) != (resource == ResourceSlot) {
				continue
			}
			if t.Held || len(free) == 0 || free[0] == Unknown {
				rtn[t.Id] = Unknown
				continue
			}
			start := free[0]
			rtn[t.Id] = start
			run := Unknown
			if ms := runMs(t); ms > 0 {
				run = start + ms
			}
			free[0] = run
			sortFree(free)
		}
	}
	return rtn
}

// sortFree puts the known frees first, soonest first, then those of unknown end.
func sortFree(free []int64) {
	sort.SliceStable(free, func(i, j int) bool {
		if free[i] == Unknown || free[j] == Unknown {
			return free[j] == Unknown && free[i] != Unknown
		}
		return free[i] < free[j]
	})
}

// Median is the middle of the values, 0 when there are none.
func Median(values []int64) int64 {
	if len(values) == 0 {
		return 0
	}
	sorted := append([]int64{}, values...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	return sorted[len(sorted)/2]
}
