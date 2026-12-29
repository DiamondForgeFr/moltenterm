// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"sort"
)

// Orderer puts the waiting launches in the order they start. lastStart is when each project last had a launch started
// (unix ms, absent when never). The launches it gets are waiting ones only; it returns each of them once. A launch whose
// --after ticket is not merged keeps its place in the order: the runner skips it until it is ready.
type Orderer func(waiting []Launch, lastStart map[string]int64) []Launch

// Order is the start order of the queue while the developer has set no priority: the runner's Scheduler (#2986, FR-MC-055)
// orders the launches itself once one is set, and falls back on this function when none is.
var Order Orderer = RoundRobin

// RoundRobin orders by priority, then shares each priority between the projects in turns: the project that has waited
// longest since its last start goes first, and each turn takes one launch of every project, in arrival order. One
// project's fifty launches never starve another project's one.
func RoundRobin(waiting []Launch, lastStart map[string]int64) []Launch {
	byClass := map[int]map[string][]Launch{}
	for _, l := range waiting {
		rank := priorityRank(l.Priority)
		if byClass[rank] == nil {
			byClass[rank] = map[string][]Launch{}
		}
		byClass[rank][l.Dir] = append(byClass[rank][l.Dir], l)
	}
	rtn := make([]Launch, 0, len(waiting))
	for rank := 0; rank <= 2; rank++ {
		projects := byClass[rank]
		if len(projects) == 0 {
			continue
		}
		dirs := make([]string, 0, len(projects))
		for dir, launches := range projects {
			sort.SliceStable(launches, func(i, j int) bool { return launches[i].Seq < launches[j].Seq })
			dirs = append(dirs, dir)
		}
		sort.Slice(dirs, func(i, j int) bool {
			a, b := dirs[i], dirs[j]
			if lastStart[a] != lastStart[b] {
				return lastStart[a] < lastStart[b]
			}
			if projects[a][0].Seq != projects[b][0].Seq {
				return projects[a][0].Seq < projects[b][0].Seq
			}
			return a < b
		})
		for turn := 0; ; turn++ {
			took := false
			for _, dir := range dirs {
				if turn < len(projects[dir]) {
					rtn = append(rtn, projects[dir][turn])
					took = true
				}
			}
			if !took {
				break
			}
		}
	}
	return rtn
}
