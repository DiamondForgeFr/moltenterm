// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"cmp"
	"slices"
	"sort"
)

// What this computer learns from its own use (#2773, FR-SHELL-161). The budget is a formula with fixed shares: an agent
// takes 1.5 GiB, and spends a third of its time in tests and builds. Both are guesses until this computer's own agents
// have been looked at, so the budget reads them from here once there is enough to say. Everything here is kept in one small
// file of the data folder (learnstore.go) and never leaves the computer.
//
// This file is the arithmetic, pure on the samples it is given: every timestamp is a parameter, nothing reads the clock, the
// machine or a file.

const (
	// LearnedFileName is the file, in the molten folder of the data folder.
	LearnedFileName = "resources.json"
	// LearnedVersion is what the file's layout is called: a file of another version reads as empty.
	LearnedVersion = 1
	// MaxLearnedBytes bounds what is read: the file written is a few kilobytes, so a bigger one is not ours.
	MaxLearnedBytes = 64 << 10

	// The memory of an agent: the median of its process tree over the last MemLooksKept looks, taken at most every
	// MemLookEveryMs so that they cover a stretch of use and not one minute of polling, told once MemLooksNeeded were taken.
	MemLooksKept   = 20
	MemLooksNeeded = 3
	MemLookEveryMs = int64(5 * 60 * 1000)

	// The heavy-time share: the part of the agents' working time spent holding a place, over the last ShareDaysKept days of
	// use. A look stands for what happened until the next one, and for LookGapMs at most: the time between two looks that are
	// further apart says nothing. The share is told once the agents were seen at work for ShareMinWorkedMs, and is held
	// between MinHeavyShare and MaxHeavyShare, which makes 2 to 5 agents for a place.
	ShareDaysKept    = 7
	ShareMaxAgeDays  = 30
	LookGapMs        = int64(30 * 1000)
	ShareMinWorkedMs = int64(30 * 60 * 1000)
	MinHeavyShare    = 0.2
	MaxHeavyShare    = 0.5
	MinAgentsPerSlot = 2
	MaxAgentsPerSlot = 5

	// The width that helps: the median time of a heavy command by kind at its width, from the last RunsKept runs of each
	// width, told once WidthMinRuns of two widths are known. A run under MinRunMs says nothing of a width. A wider place helps
	// when its median is under WiderHelpsBelow of the narrower's.
	RunsKept        = 9
	RunGroupsKept   = 24
	WidthMinRuns    = 3
	MinRunMs        = int64(2000)
	WiderHelpsBelow = 0.9
	MaxKindLength   = 32
	MaxRunThreads   = 1024

	DayMs = int64(24 * 60 * 60 * 1000)
)

// MemLook is one look at what an agent's process tree takes: the median of the trees measured at that look.
type MemLook struct {
	At  int64 `json:"at"`
	Mem int64 `json:"mem"`
}

// DayWork is the time of one UTC day (Day counts the days since 1970) in agent-milliseconds: what the agents worked, and the
// part of it that a heavy-work place was held.
type DayWork struct {
	Day    int64 `json:"day"`
	Worked int64 `json:"worked"`
	Held   int64 `json:"held"`
}

// RunTimes are the last run times, in milliseconds, of a kind of heavy command at a width.
type RunTimes struct {
	Kind    string  `json:"kind"`
	Threads int     `json:"threads"`
	Ms      []int64 `json:"ms"`
}

// Learned is what the file holds. Its lists are bounded, in the file and in memory, so the file stays a few kilobytes
// however long MoltenTerm has run.
type Learned struct {
	Version int `json:"version"`
	// Since is when the first look was taken.
	Since int64      `json:"since,omitempty"`
	Mem   []MemLook  `json:"mem,omitempty"`
	Days  []DayWork  `json:"days,omitempty"`
	Runs  []RunTimes `json:"runs,omitempty"`
}

// Look is one look at the agents and the places, as the learner gets it.
type Look struct {
	At int64
	// Working counts the agents at work (their sub-agents included), Held the places an agent holds.
	Working int
	Held    int
	// Trees are what each agent's process tree takes, in bytes, as far as they could be measured.
	Trees []int64
}

// HeavyDone is a heavy command that ended and gave its place back: what it was, how wide it ran and for how long.
type HeavyDone struct {
	Kind    string
	Threads int
	Ms      int64
}

// WidthNote compares the same kind of heavy command at two widths: Helps tells whether the wider one was clearly faster.
type WidthNote struct {
	Kind     string `json:"kind"`
	Narrow   int    `json:"narrow"`
	Wide     int    `json:"wide"`
	NarrowMs int64  `json:"narrowms"`
	WideMs   int64  `json:"widems"`
	Helps    bool   `json:"helps"`
}

// Shares are the budget's shares as this computer has learned them. A share with nothing behind it is 0, and the budget keeps
// its default.
type Shares struct {
	// PerAgentMem is what an agent takes with its tools (the median over MemLooks looks, the oldest taken at MemSince).
	PerAgentMem int64
	MemLooks    int
	MemSince    int64
	// AgentsPerSlot is how many agents a place serves: 1 / HeavyShare, rounded, between MinAgentsPerSlot and MaxAgentsPerSlot.
	// ShareSince is the start of the oldest day behind it.
	AgentsPerSlot int
	HeavyShare    float64
	ShareSince    int64
	// Width is what the run times say of a wider place, kind by kind.
	Width []WidthNote
}

func dayOf(at int64) int64 {
	if at < 0 {
		return 0
	}
	return at / DayMs
}

// Shares are the shares this much learning gives at the moment now.
func (l Learned) Shares(now int64) Shares {
	var s Shares
	if len(l.Mem) >= MemLooksNeeded {
		values := make([]int64, len(l.Mem))
		for i, look := range l.Mem {
			values[i] = look.Mem
		}
		s.PerAgentMem, s.MemLooks, s.MemSince = median(values), len(values), l.Mem[0].At
	}
	var worked, held int64
	for _, day := range l.Days {
		if now-day.Day*DayMs > ShareMaxAgeDays*DayMs {
			continue
		}
		if s.ShareSince == 0 || day.Day*DayMs < s.ShareSince {
			s.ShareSince = day.Day * DayMs
		}
		worked += day.Worked
		held += day.Held
	}
	if worked >= ShareMinWorkedMs {
		share := min(max(float64(held)/float64(worked), MinHeavyShare), MaxHeavyShare)
		s.HeavyShare = share
		s.AgentsPerSlot = min(max(int(1/share+0.5), MinAgentsPerSlot), MaxAgentsPerSlot)
	} else {
		s.ShareSince = 0
	}
	s.Width = widthNotes(l.Runs)
	return s
}

// MedianRunMs is the median of the last runs of a kind of heavy command at every width, 0 when none was learned.
func (l Learned) MedianRunMs(kind string) int64 {
	var all []int64
	for _, group := range l.Runs {
		if group.Kind == kind {
			all = append(all, group.Ms...)
		}
	}
	if len(all) == 0 {
		return 0
	}
	return median(all)
}

// widthNotes compares, for each kind that was run at two widths often enough, the narrowest width's median to the widest's.
func widthNotes(runs []RunTimes) []WidthNote {
	byKind := map[string][]RunTimes{}
	for _, group := range runs {
		if len(group.Ms) >= WidthMinRuns {
			byKind[group.Kind] = append(byKind[group.Kind], group)
		}
	}
	var notes []WidthNote
	for kind, groups := range byKind {
		if len(groups) < 2 {
			continue
		}
		slices.SortFunc(groups, func(a RunTimes, b RunTimes) int { return a.Threads - b.Threads })
		narrow, wide := groups[0], groups[len(groups)-1]
		narrowMs, wideMs := median(narrow.Ms), median(wide.Ms)
		notes = append(notes, WidthNote{
			Kind: kind, Narrow: narrow.Threads, Wide: wide.Threads, NarrowMs: narrowMs, WideMs: wideMs,
			Helps: float64(wideMs) < float64(narrowMs)*WiderHelpsBelow,
		})
	}
	sort.Slice(notes, func(i int, j int) bool { return notes[i].Kind < notes[j].Kind })
	return notes
}

// Tally is what is learned, as it grows: the file's content and the last look, which the time between two looks is counted
// from. It is not safe for several goroutines at once (the Learner of learnstore.go holds a lock).
type Tally struct {
	data    Learned
	last    Look
	hasLast bool
}

// MakeTally starts from what the file held.
func MakeTally(l Learned) *Tally {
	return &Tally{data: l.bounded()}
}

// Learned is what has been learned so far, bounded, as a copy.
func (t *Tally) Learned() Learned {
	return t.data.bounded()
}

// Note takes one look and says whether it changed what is learned. The time since the last look is counted at what the last
// look saw, since that is what went on until this one.
func (t *Tally) Note(look Look) bool {
	look.Working, look.Held = max(look.Working, 0), max(look.Held, 0)
	changed := t.noteTime(look)
	if t.noteMem(look) {
		changed = true
	}
	t.last, t.hasLast = Look{At: look.At, Working: look.Working, Held: look.Held}, true
	if changed && t.data.Since == 0 {
		t.data.Since = look.At
	}
	return changed
}

func (t *Tally) noteTime(look Look) bool {
	if !t.hasLast || look.At <= t.last.At || t.last.Working == 0 {
		return false
	}
	gap := min(look.At-t.last.At, LookGapMs)
	// A place held while no agent is at work is not an agent's time: the share is of the agents' working time.
	held := min(t.last.Held, t.last.Working)
	day := dayOf(look.At)
	i := slices.IndexFunc(t.data.Days, func(d DayWork) bool { return d.Day == day })
	if i < 0 {
		t.data.Days = append(t.data.Days, DayWork{Day: day})
		i = len(t.data.Days) - 1
	}
	t.data.Days[i].Worked += gap * int64(t.last.Working)
	t.data.Days[i].Held += gap * int64(held)
	t.data = t.data.bounded()
	return true
}

func (t *Tally) noteMem(look Look) bool {
	var trees []int64
	for _, mem := range look.Trees {
		if mem > 0 {
			trees = append(trees, mem)
		}
	}
	if len(trees) == 0 {
		return false
	}
	if n := len(t.data.Mem); n > 0 {
		if since := look.At - t.data.Mem[n-1].At; since >= 0 && since < MemLookEveryMs {
			return false
		}
	}
	t.data.Mem = append(t.data.Mem, MemLook{At: look.At, Mem: median(trees)})
	t.data = t.data.bounded()
	return true
}

// NoteRun counts a heavy command that ended. A run that was too short, or ran at a width nobody gave it (a wide run), says
// nothing of a width.
func (t *Tally) NoteRun(done HeavyDone) bool {
	if done.Kind == "" || done.Threads <= 0 || done.Ms < MinRunMs {
		return false
	}
	kind := cutKind(done.Kind)
	threads := min(done.Threads, MaxRunThreads)
	var group RunTimes
	if i := slices.IndexFunc(t.data.Runs, func(r RunTimes) bool { return r.Kind == kind && r.Threads == threads }); i >= 0 {
		group = t.data.Runs[i]
		t.data.Runs = slices.Delete(t.data.Runs, i, i+1)
	} else {
		group = RunTimes{Kind: kind, Threads: threads}
	}
	group.Ms = append(slices.Clone(group.Ms), done.Ms)
	t.data.Runs = append(t.data.Runs, group)
	t.data = t.data.bounded()
	return true
}

func cutKind(kind string) string {
	if len(kind) <= MaxKindLength {
		return kind
	}
	return kind[:MaxKindLength]
}

// bounded is the same knowledge kept to its bounds: the lists are in order and no longer than they may be, and what makes no
// sense is dropped. The newest are kept. It is what the file is read as and written as.
func (l Learned) bounded() Learned {
	out := Learned{Version: LearnedVersion, Since: max(l.Since, 0)}
	for _, look := range l.Mem {
		if look.Mem > 0 && look.At >= 0 {
			out.Mem = append(out.Mem, look)
		}
	}
	if len(out.Mem) > MemLooksKept {
		out.Mem = slices.Clone(out.Mem[len(out.Mem)-MemLooksKept:])
	}
	days := map[int64]DayWork{}
	for _, day := range l.Days {
		if day.Day < 0 || day.Worked < 0 || day.Held < 0 {
			continue
		}
		sum := days[day.Day]
		sum.Day = day.Day
		sum.Worked += day.Worked
		sum.Held += day.Held
		days[day.Day] = sum
	}
	for _, day := range days {
		out.Days = append(out.Days, day)
	}
	slices.SortFunc(out.Days, func(a DayWork, b DayWork) int { return cmp.Compare(a.Day, b.Day) })
	if len(out.Days) > ShareDaysKept {
		out.Days = slices.Clone(out.Days[len(out.Days)-ShareDaysKept:])
	}
	for _, group := range l.Runs {
		kind := cutKind(group.Kind)
		if kind == "" || group.Threads <= 0 || group.Threads > MaxRunThreads {
			continue
		}
		var ms []int64
		for _, one := range group.Ms {
			if one >= MinRunMs {
				ms = append(ms, one)
			}
		}
		if len(ms) > RunsKept {
			ms = ms[len(ms)-RunsKept:]
		}
		if len(ms) > 0 {
			out.Runs = append(out.Runs, RunTimes{Kind: kind, Threads: group.Threads, Ms: slices.Clone(ms)})
		}
	}
	if len(out.Runs) > RunGroupsKept {
		out.Runs = slices.Clone(out.Runs[len(out.Runs)-RunGroupsKept:])
	}
	return out
}
