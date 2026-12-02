// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// #2773: the reader gives the learner a look each time the budget is asked for, uses what it learned, reads the developer's
// settings and the free space of the data volume. A computer, a clock and a disk of the test's own; nothing is slept on.

// memoryLearner is a learner that keeps nothing in a file.
func memoryLearner(c *fakeComputer) *Learner {
	return MakeLearner(func() string { return "" }, c.sources().now)
}

func twoAgents() []AgentRun {
	return []AgentRun{{Pid: 100, Working: true}, {Pid: 200, Working: true}}
}

// An agent's memory is learned from the trees the views measured, and is used once fewer than two are measured now.
func TestWhatTheViewsMeasuredIsLearnedAndUsedLater(t *testing.T) {
	t.Parallel()
	c := agentsComputer(agentTable(nil), map[int32]int64{100: 3 * GiB, 101: 1 * GiB, 200: 2 * GiB})
	c.reader.UseLearner(memoryLearner(c))
	first := c.clock.UnixMilli()
	for i := 0; i < MemLooksNeeded; i++ {
		view := c.reader.View(twoAgents(), Settings{})
		if view.Agents.PerMemFrom != FromMeasured || view.Agents.PerMem != 3*GiB {
			t.Fatalf("two agents at work are measured now: %+v", view.Agents)
		}
		c.advance(time.Duration(MemLookEveryMs) * time.Millisecond)
	}
	// One agent only: no median now, so the budget reads what was learned (the mean of 4 and 2 GiB, three looks of it).
	view := c.reader.View([]AgentRun{{Pid: 200, Working: true}}, Settings{})
	if a := view.Agents; a.PerMemFrom != FromLearned || a.PerMem != 3*GiB || a.PerMemSince != first || a.Measured != 1 {
		t.Errorf("learned memory when fewer than two agents are measured: %+v", a)
	}
	// None at work: the same.
	if a := c.reader.View(nil, Settings{}).Agents; a.PerMemFrom != FromLearned || a.PerMem != 3*GiB {
		t.Errorf("learned memory with no agent at work: %+v", a)
	}
}

func TestTheHeavyTimeOfTheAgentsIsLearnedFromTheViews(t *testing.T) {
	t.Parallel()
	c, _ := developersComputer()
	c.reader.UseLearner(memoryLearner(c))
	c.reader.UseHeavy(func() HeavyWork {
		return HeavyWork{Holders: []HeavyRun{{Id: "s1", Agent: "Hilda", Kind: "gotest"}, {Id: "s2", Kind: "vitest"}}}
	})
	// The agents at work (4 with sub-agents), one place of an agent held and one that is nobody's: a quarter of their time.
	runs := []AgentRun{{Working: true, Subagents: 3}}
	start := c.clock.Truncate(24 * time.Hour).UnixMilli()
	first := c.reader.View(runs, Settings{})
	if first.Agents.PerSlotFrom != FromDefault || first.Agents.PerSlot != AgentsPerSlot {
		t.Fatalf("nothing learned yet: %+v", first.Agents)
	}
	for i := 0; i < 361; i++ {
		c.advance(10 * time.Second)
		c.reader.View(runs, Settings{})
	}
	view := c.reader.View(runs, Settings{})
	if a := view.Agents; a.PerSlotFrom != FromLearned || a.PerSlot != 4 || a.PerSlotSince != start {
		t.Errorf("a quarter of an hour of work in heavy runs makes 4 agents to a place: %+v (since %d, want %d)", a, a.PerSlotSince, start)
	}
	// The budget follows: 2 places of 4 agents.
	if view.Agents.Max != 8 {
		t.Errorf("2 places and 4 agents to each: %d", view.Agents.Max)
	}
}

// A system that tells too little keeps the defaults and learns nothing from what it half reads.
func TestAnotherSystemLearnsNothingAndKeepsTheDefaults(t *testing.T) {
	t.Parallel()
	c := &fakeComputer{platform: unknownPlatform{}, cores: 8, total: 16 * GiB, available: 9 * GiB, memOk: true, swapOk: true,
		table: agentTable(nil), rss: map[int32]int64{100: 3 * GiB, 200: 2 * GiB}, clock: time.Unix(1_800_000_000, 0)}
	c.reader = makeReader(c.sources())
	learner := memoryLearner(c)
	c.reader.UseLearner(learner)
	for i := 0; i < 2*MemLooksNeeded; i++ {
		c.advance(time.Duration(MemLookEveryMs) * time.Millisecond)
		view := c.reader.View(twoAgents(), Settings{})
		if a := view.Agents; a.PerMemFrom == FromLearned || a.PerSlotFrom == FromLearned {
			t.Fatalf("nothing is learned on a system that tells too little: %+v", a)
		}
	}
	if learner.tally != nil {
		t.Errorf("the learner was never asked, so nothing was noted: %+v", learner.tally.Learned())
	}
	if view := c.reader.View(twoAgents(), Settings{}); view.Slots.Max != SafeSlots || view.Agents.Max != SafeAgents {
		t.Errorf("the safe defaults: %+v %+v", view.Slots, view.Agents)
	}
}

func TestWithNoLearnerNothingIsLearned(t *testing.T) {
	t.Parallel()
	c := agentsComputer(agentTable(nil), map[int32]int64{100: 3 * GiB, 200: 2 * GiB})
	for i := 0; i < 2*MemLooksNeeded; i++ {
		c.advance(time.Duration(MemLookEveryMs) * time.Millisecond)
		if a := c.reader.View(twoAgents(), Settings{}).Agents; a.PerMemFrom != FromMeasured {
			t.Fatalf("the agents measured now, nothing else: %+v", a)
		}
	}
	if c.reader.Learner() != nil {
		t.Error("no learner was given")
	}
}

func TestTheSettingsAreReadWhenTheBudgetIsAskedFor(t *testing.T) {
	t.Parallel()
	c, _ := developersComputer()
	if got := c.reader.SettingsNow(); got != (Settings{}) {
		t.Errorf("until wavesrv says, everything is automatic: %+v", got)
	}
	var lock sync.Mutex
	set := Settings{Slots: 4}
	c.reader.UseSettings(func() Settings {
		lock.Lock()
		defer lock.Unlock()
		return set
	})
	if got := c.reader.SettingsNow(); got != (Settings{Slots: 4}) {
		t.Errorf("the settings in force: %+v", got)
	}
	// The places read them too, which is where the slots are decided.
	if limits := c.reader.limitsOf(0)(0); limits.Max != 4 {
		t.Errorf("the places follow the setting: %+v", limits)
	}
	lock.Lock()
	set = Settings{Slots: 1}
	lock.Unlock()
	if limits := c.reader.limitsOf(0)(0); limits.Max != 1 {
		t.Errorf("a setting changed is read at the next look: %+v", limits)
	}
	if view := c.reader.View(nil, c.reader.SettingsNow()); view.Slots.Max != 1 || !view.Settings.Slots.Set || view.Settings.Slots.Auto != 2 {
		t.Errorf("the view carries what automatic would give: %+v", view.Settings.Slots)
	}
}

func volumeComputer(volume func(path string) (Volume, bool)) *fakeComputer {
	c := &fakeComputer{platform: &fakePlatform{supports: true, pressure: PressureNormal}, cores: 10, total: 64 * GiB, available: 30 * GiB, memOk: true, clock: time.Unix(1_800_000_000, 0)}
	src := c.sources()
	src.volume = volume
	c.reader = makeReader(src)
	return c
}

func TestTheFreeSpaceOfTheDataVolumeIsRead(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	var lock sync.Mutex
	var asked []string
	c := volumeComputer(func(path string) (Volume, bool) {
		lock.Lock()
		defer lock.Unlock()
		asked = append(asked, path)
		return Volume{Free: 3 * GiB, Total: 500 * GiB}, true
	})
	// Before wavesrv says where the data is, the disk is not read.
	if view := c.reader.View(nil, Settings{}); view.Disk.Data != nil || view.Disk.Low {
		t.Errorf("no data folder, no disk: %+v", view.Disk)
	}
	c.reader.UseDataDir(func() string { return dir })
	view := c.reader.View(nil, Settings{})
	if view.Disk.Data == nil || view.Disk.Data.Free != 3*GiB || view.Disk.Data.Total != 500*GiB || !view.Disk.Low {
		t.Errorf("3 GiB free of 500 is short: %+v", view.Disk)
	}
	lock.Lock()
	defer lock.Unlock()
	if len(asked) != 1 || asked[0] != dir {
		t.Errorf("the volume of the data folder was read: %v, want [%s]", asked, dir)
	}
}

func TestAVolumeThatCannotBeReadIsNotGuessed(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	c := volumeComputer(func(string) (Volume, bool) { return Volume{}, false })
	c.reader.UseDataDir(func() string { return dir })
	if view := c.reader.View(nil, Settings{}); view.Disk.Data != nil || view.Disk.Low {
		t.Errorf("unreadable is absent, never low: %+v", view.Disk)
	}
	c = volumeComputer(func(string) (Volume, bool) { return Volume{Free: GiB, Total: GiB}, true })
	c.reader.UseDataDir(func() string { return "" })
	if view := c.reader.View(nil, Settings{}); view.Disk.Data != nil {
		t.Errorf("a data folder that is not known yet is not read: %+v", view.Disk)
	}
}

// The data folder is where the shares are kept, in the molten folder of it: a later run of MoltenTerm starts from them.
func TestWhatWasLearnedIsKeptInTheDataFolderAndReadBackByTheNextRun(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	c := agentsComputer(agentTable(nil), map[int32]int64{100: 3 * GiB, 101: 1 * GiB, 200: 2 * GiB})
	c.reader.UseDataDir(func() string { return dir })
	for i := 0; i < MemLooksNeeded; i++ {
		c.reader.View(twoAgents(), Settings{})
		c.advance(time.Duration(MemLookEveryMs) * time.Millisecond)
	}
	c.reader.Learner().Flush()
	path := filepath.Join(dir, "molten", LearnedFileName)
	if got := ReadLearned(path); len(got.Mem) != MemLooksNeeded {
		t.Fatalf("the looks were kept in %s: %+v", path, got)
	}

	next := agentsComputer(agentTable(nil), map[int32]int64{})
	next.reader.UseDataDir(func() string { return dir })
	view := next.reader.View(nil, Settings{})
	if a := view.Agents; a.PerMemFrom != FromLearned || a.PerMem != 3*GiB || a.PerMemSince != c.clock.Add(-time.Duration(MemLooksNeeded)*time.Duration(MemLookEveryMs)*time.Millisecond).UnixMilli() {
		t.Errorf("the next run starts from what the last one learned: %+v", a)
	}
}
