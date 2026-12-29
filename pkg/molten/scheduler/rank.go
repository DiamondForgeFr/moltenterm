// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"sort"
)

// Why codes: what put a task where it is.
const (
	WhyDeveloper = "developer"
	WhyShare     = "share"
	WhyPin       = "pin"
	WhyFinishing = "finishing"
	WhyTurn      = "turn"
	WhyOrder     = "order"
)

// wholeStart is one start in the units the shares are counted in (a share is a percentage): a share is owed a start once
// what it earned over the last starts, less what it had, reaches it.
const wholeStart = int64(100)

// Rank orders every waiting task: the tasks of each resource in the order that resource starts them, then both lists in
// one, for a window to show. The two resources free separately, so each keeps its own order, shares and turns between
// projects; the one list takes the better head of the two at each step and never reorders either.
func Rank(tasks []Task, prio Priorities, mem Memory) []Ranked {
	var agents, slots []Task
	for _, t := range tasks {
		if t.Resource == ResourceSlot {
			slots = append(slots, t)
		} else {
			agents = append(agents, t)
		}
	}
	return Merge(RankResource(slots, prio, mem.Slots), RankResource(agents, prio, mem.Agents), prio)
}

// Merge makes the one list of the two resources' orders: the head that goes first by (developer, class, finishing) is
// taken, a heavy run before an agent when they tie, so work that finishes comes before more starts.
func Merge(slots []Ranked, agents []Ranked, prio Priorities) []Ranked {
	rtn := make([]Ranked, 0, len(slots)+len(agents))
	i, j := 0, 0
	for i < len(slots) || j < len(agents) {
		takeSlot := j >= len(agents) || (i < len(slots) && !headAfter(slots[i], agents[j]))
		if takeSlot {
			rtn = append(rtn, slots[i])
			i++
		} else {
			rtn = append(rtn, agents[j])
			j++
		}
	}
	for k := range rtn {
		rtn[k].Merged = k + 1
	}
	return rtn
}

// headAfter: a goes after b in the one list.
func headAfter(a Ranked, b Ranked) bool {
	if a.Task.Developer != b.Task.Developer {
		return b.Task.Developer
	}
	if a.Class != b.Class {
		return a.Class > b.Class
	}
	if a.Task.Finishing != b.Task.Finishing {
		return b.Task.Finishing
	}
	return false
}

// RankResource puts the tasks of one resource in the order they start, one start at a time: each pick is made as the
// shares and the turns between projects stand after the picks before it, so the list shows when a share lets another
// priority in. A held task keeps its place and counts for no start.
func RankResource(tasks []Task, prio Priorities, hist History) []Ranked {
	if len(tasks) == 0 {
		return []Ranked{}
	}
	var ranked []Ranked
	if prio.Empty() {
		ranked = rankLegacy(tasks, hist)
	} else {
		ranked = rankByPriorities(tasks, prio, hist)
	}
	for i := range ranked {
		ranked[i].Position = i + 1
		ranked[i].Merged = i + 1
	}
	return ranked
}

// rankLegacy is the order before priorities existed: the agent queue's round-robin between the projects inside each
// priority a launch was queued with, and the broker's first come first served for the heavy runs, the developer's own first.
// What the developer placed by hand goes first of what is not the developer's own run: a drag works with no priority set.
func rankLegacy(tasks []Task, hist History) []Ranked {
	var ordered []Task
	if tasks[0].Resource == ResourceSlot {
		ordered = append([]Task{}, tasks...)
		sort.SliceStable(ordered, func(i, j int) bool {
			if ordered[i].Developer != ordered[j].Developer {
				return ordered[i].Developer
			}
			return ordered[i].Arrival < ordered[j].Arrival
		})
	} else {
		byBias := map[int][]Task{}
		for _, t := range tasks {
			byBias[biasRank(t.Bias)] = append(byBias[biasRank(t.Bias)], t)
		}
		for bias := 0; bias <= 2; bias++ {
			ordered = append(ordered, roundRobin(byBias[bias], hist.LastStart)...)
		}
	}
	sort.SliceStable(ordered, func(i, j int) bool { return pinnedBefore(ordered[i], ordered[j]) })
	rtn := make([]Ranked, 0, len(ordered))
	for _, t := range ordered {
		why := WhyOrder
		switch {
		case t.Developer:
			why = WhyDeveloper
		case t.Pin > 0:
			why = WhyPin
		}
		rtn = append(rtn, Ranked{Task: t, Class: 0, By: ByRest, ClassLabel: "the rest", Why: why})
	}
	return rtn
}

// pinnedBefore: the developer's own runs, then what was placed by hand in the order of its places, then the others, whose
// order a stable sort keeps.
func pinnedBefore(a Task, b Task) bool {
	if a.Developer != b.Developer {
		return a.Developer
	}
	if (a.Pin > 0) != (b.Pin > 0) {
		return a.Pin > 0
	}
	return a.Pin > 0 && a.Pin < b.Pin
}

// AnyPin tells whether the developer placed one of the tasks by hand.
func AnyPin(tasks []Task) bool {
	for _, t := range tasks {
		if t.Pin > 0 {
			return true
		}
	}
	return false
}

func biasRank(bias int) int {
	switch {
	case bias < 0:
		return 0
	case bias > 0:
		return 2
	}
	return 1
}

// roundRobin shares tasks between the projects in turns: the project that has waited longest since its last start goes
// first, each turn takes one task of every project, in arrival order.
func roundRobin(tasks []Task, lastStart map[string]int64) []Task {
	if len(tasks) == 0 {
		return nil
	}
	projects := map[string][]Task{}
	for _, t := range tasks {
		projects[t.Dir] = append(projects[t.Dir], t)
	}
	dirs := make([]string, 0, len(projects))
	for dir, list := range projects {
		sort.SliceStable(list, func(i, j int) bool { return list[i].Arrival < list[j].Arrival })
		dirs = append(dirs, dir)
	}
	sort.Slice(dirs, func(i, j int) bool {
		a, b := dirs[i], dirs[j]
		if lastStart[a] != lastStart[b] {
			return lastStart[a] < lastStart[b]
		}
		if projects[a][0].Arrival != projects[b][0].Arrival {
			return projects[a][0].Arrival < projects[b][0].Arrival
		}
		return a < b
	})
	rtn := make([]Task, 0, len(tasks))
	for turn := 0; len(rtn) < len(tasks); turn++ {
		for _, dir := range dirs {
			if turn < len(projects[dir]) {
				rtn = append(rtn, projects[dir][turn])
			}
		}
	}
	return rtn
}

func rankByPriorities(tasks []Task, prio Priorities, hist History) []Ranked {
	remaining := append([]Task{}, tasks...)
	h := hist.Clone()
	clock := int64(0)
	for _, at := range h.LastStart {
		clock = max(clock, at)
	}
	rtn := make([]Ranked, 0, len(tasks))
	for len(remaining) > 0 {
		at, why := pickNext(remaining, prio, h)
		t := remaining[at]
		m := prio.Match(t)
		rtn = append(rtn, Ranked{Task: t, Class: m.Class, By: m.By, ClassLabel: prio.ClassLabel(m.Class), Why: why})
		remaining = append(remaining[:at], remaining[at+1:]...)
		if !t.Held {
			clock++
			h.Note(StartOf(t), clock)
		}
	}
	return rtn
}

// pickNext is the index of the task that starts next among remaining, and why.
func pickNext(remaining []Task, prio Priorities, h History) (int, string) {
	if at := firstDeveloper(remaining); at >= 0 {
		return at, WhyDeveloper
	}
	classes := make([]int, len(remaining))
	waiting := map[int]bool{}
	ready := map[int]bool{}
	for i, t := range remaining {
		c := prio.Match(t).Class
		classes[i] = c
		waiting[c] = true
		if !t.Held {
			ready[c] = true
		}
	}
	class, shared := chooseClass(waiting, ready, prio, h)
	var members []int
	for i := range remaining {
		if classes[i] == class {
			members = append(members, i)
		}
	}
	at, why := bestInClass(remaining, members, h)
	if shared {
		why = WhyShare
	}
	return at, why
}

func firstDeveloper(tasks []Task) int {
	at := -1
	for i, t := range tasks {
		if t.Developer && (at < 0 || t.Arrival < tasks[at].Arrival) {
			at = i
		}
	}
	return at
}

// chooseClass takes the class that starts next. A class that has a share, work ready and fewer starts than its part of the
// last starts is owed one once the shortfall makes a whole start: the one owed most goes first. A share that has earned
// less than a whole start waits, so that a history that begins from nothing (a first start, a restart that forgot nothing
// it could recall) never puts a small share ahead of what the developer put first. Otherwise the classes without a share go
// in strict order (the rest among them), and a class with a share that is not owed only when nothing else waits.
func chooseClass(waiting map[int]bool, ready map[int]bool, prio Priorities, h History) (int, bool) {
	counted := h.Starts
	owedClass, owed := -1, int64(0)
	for class := range ready {
		share := prio.classShare(class)
		if share == 0 {
			continue
		}
		have := int64(0)
		for _, s := range counted {
			if prio.Match(Task{Dir: s.Dir, Ticket: s.Ticket, Milestone: s.Milestone}).Class == class {
				have++
			}
		}
		due := int64(share)*int64(len(counted)+1) - 100*have
		if due < wholeStart {
			continue
		}
		if due > owed || (due == owed && class < owedClass) {
			owedClass, owed = class, due
		}
	}
	if owedClass >= 0 {
		return owedClass, true
	}
	classes := make([]int, 0, len(waiting))
	for class := range waiting {
		classes = append(classes, class)
	}
	sort.Ints(classes)
	for _, class := range classes {
		if prio.classShare(class) == 0 {
			return class, false
		}
	}
	return classes[0], false
}

// bestInClass picks among members (indexes into tasks, all of one class): what the developer placed by hand first, then
// the launches queued high before low, then the work that finishes, then the project that has waited longest since its
// last start, then arrival.
func bestInClass(tasks []Task, members []int, h History) (int, string) {
	pinned := -1
	for _, i := range members {
		if tasks[i].Pin > 0 && (pinned < 0 || tasks[i].Pin < tasks[pinned].Pin ||
			(tasks[i].Pin == tasks[pinned].Pin && tasks[i].Arrival < tasks[pinned].Arrival)) {
			pinned = i
		}
	}
	if pinned >= 0 {
		return pinned, WhyPin
	}
	best := biasRank(tasks[members[0]].Bias)
	for _, i := range members {
		best = min(best, biasRank(tasks[i].Bias))
	}
	var pool []int
	for _, i := range members {
		if biasRank(tasks[i].Bias) == best {
			pool = append(pool, i)
		}
	}
	why := WhyOrder
	finishing := false
	for _, i := range pool {
		finishing = finishing || tasks[i].Finishing
	}
	if finishing {
		var kept []int
		for _, i := range pool {
			if tasks[i].Finishing {
				kept = append(kept, i)
			}
		}
		if len(kept) < len(pool) {
			why = WhyFinishing
		}
		pool = kept
	}
	at := pool[0]
	dirs := map[string]bool{}
	for _, i := range pool {
		dirs[tasks[i].Dir] = true
		if turnBefore(tasks, i, at, h) {
			at = i
		}
	}
	if len(dirs) > 1 && why == WhyOrder {
		why = WhyTurn
	}
	return at, why
}

// turnBefore: task a goes before task b by the project's turn: its project last started longer ago, else it asked first.
func turnBefore(tasks []Task, a int, b int, h History) bool {
	ta, tb := tasks[a], tasks[b]
	if ta.Dir != tb.Dir {
		if h.LastStart[ta.Dir] != h.LastStart[tb.Dir] {
			return h.LastStart[ta.Dir] < h.LastStart[tb.Dir]
		}
		first := func(dir string) int64 {
			at := int64(-1)
			for _, t := range tasks {
				if t.Dir == dir && (at < 0 || t.Arrival < at) {
					at = t.Arrival
				}
			}
			return at
		}
		fa, fb := first(ta.Dir), first(tb.Dir)
		if fa != fb {
			return fa < fb
		}
		return ta.Dir < tb.Dir
	}
	return ta.Arrival < tb.Arrival
}

// FirstReady is the first task of an order that nothing holds and that is not skipped; -1 when there is none.
func FirstReady(order []Ranked, skip func(Task) bool) int {
	for i, r := range order {
		if r.Task.Held || (skip != nil && skip(r.Task)) {
			continue
		}
		return i
	}
	return -1
}
