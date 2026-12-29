// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import "sort"

// MilestoneDue is an open milestone of a project with its due date (unix ms), 0 when it has none.
type MilestoneDue struct {
	Dir   string `json:"dir"`
	Title string `json:"title"`
	DueOn int64  `json:"dueon,omitempty"`
}

// Draft is Brokk's first proposal of priorities, for the developer to edit: what the list already names, then the
// milestones with a due date that hold waiting work, soonest first, then the projects that hold waiting work and that no
// entry names yet, the busiest first. It adds no share. A milestone without a due date is no signal of urgency: it stays
// in its project.
func Draft(tasks []Task, milestones []MilestoneDue, current Priorities) Priorities {
	rtn := current.Clone()
	rtn.Version = FileVersion
	named := map[string]bool{}
	for _, e := range rtn.Entries {
		named[e.key()] = true
	}
	waiting := map[string]int{}
	inMilestone := map[string]bool{}
	for _, t := range tasks {
		if t.Dir == "" {
			continue
		}
		waiting[t.Dir]++
		if t.Milestone != "" {
			inMilestone[t.Dir+"\x00"+t.Milestone] = true
		}
	}
	var due []MilestoneDue
	for _, m := range milestones {
		if m.DueOn > 0 && inMilestone[m.Dir+"\x00"+m.Title] {
			due = append(due, m)
		}
	}
	sort.SliceStable(due, func(i, j int) bool {
		if due[i].DueOn != due[j].DueOn {
			return due[i].DueOn < due[j].DueOn
		}
		if due[i].Dir != due[j].Dir {
			return due[i].Dir < due[j].Dir
		}
		return due[i].Title < due[j].Title
	})
	add := func(e Entry) {
		if len(rtn.Entries) >= MaxEntries || named[e.key()] {
			return
		}
		named[e.key()] = true
		rtn.Entries = append(rtn.Entries, e)
	}
	for _, m := range due {
		add(Entry{Kind: KindMilestone, Dir: m.Dir, Milestone: m.Title})
	}
	dirs := make([]string, 0, len(waiting))
	for dir := range waiting {
		if !rtn.KnowsProject(dir) {
			dirs = append(dirs, dir)
		}
	}
	sort.Slice(dirs, func(i, j int) bool {
		if waiting[dirs[i]] != waiting[dirs[j]] {
			return waiting[dirs[i]] > waiting[dirs[j]]
		}
		return dirs[i] < dirs[j]
	})
	for _, dir := range dirs {
		add(Entry{Kind: KindProject, Dir: dir})
	}
	return rtn
}
