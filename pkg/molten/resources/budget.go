// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import "math"

const (
	GiB = int64(1) << 30
	MiB = int64(1) << 20

	// What is kept for the developer's own apps (the gold app, the browser, the editor): a quarter of the cores and a
	// fifth of the memory, at least two cores and 4 GiB.
	MinReserveCores = 2
	MinReserveMem   = 4 * GiB
	// ReserveCoresShare and ReserveMemShare: the reserve is cores / 4 and memory / 5.
	ReserveCoresShare = 4
	ReserveMemShare   = 5

	// A heavy run gets at least CoresPerSlot cores, or it is not worth running beside another, and MemPerSlot of memory
	// (a vitest run with its workers, a Go test build cache).
	CoresPerSlot = 3
	MemPerSlot   = 3 * GiB
	MaxSlots     = 8
	// MinThreads is the narrowest a heavy run is made.
	MinThreads = 2

	// AgentsPerSlot: an agent in delivery spends about a third of its time in tests and builds, until this computer's own
	// agents say how much (Shares.AgentsPerSlot, #2773).
	AgentsPerSlot = 3
	// DefaultPerAgentMem is what an agent with its tools is reckoned at until MeasuredAgentsNeeded of them were measured.
	DefaultPerAgentMem = 3 * GiB / 2
	// MinPerAgentMem bounds a measure from below: a tree that has just started says nothing of what an agent takes.
	MinPerAgentMem       = 256 * MiB
	MeasuredAgentsNeeded = 2

	// What a system that tells too little gets: one heavy command at a time and three agents. Work never stops for good.
	SafeSlots  = 1
	SafeAgents = 3

	// CpuPressureLoaded is the processor pressure (percent of the last 10 s some task waited) from which the computer is
	// loaded, whatever its load average says.
	CpuPressureLoaded = 50.0

	// Where a share of the budget comes from: the formula's own default, the agents at work now, or what this computer
	// learned of its own agents.
	FromDefault  = "default"
	FromMeasured = "measured"
	FromLearned  = "learned"
)

// Settings are the developer's overrides. A zero is "work it out": a number wins over the formula, but never takes the
// slots below one. SettingsOf (settings.go) reads them from the settings of the resources block (#2773), a value out of its
// range being zero; Budget leaves out a reserve that would take the whole computer.
type Settings struct {
	ReserveCores int
	ReserveMem   int64
	Slots        int
	Agents       int
	// FreeIdleOff: the developer turned "free an idle slot by itself" off (#3063). Its zero is automatic, which is on.
	FreeIdleOff bool
}

// AgentSample is what the agents are at one look.
type AgentSample struct {
	// Working counts the agents at work and their live sub-agents.
	Working int
	// Measured is how many agents' process trees were measured, Mem the memory they take together (bytes), PerAgentMem
	// the median of one tree. A median is told only from MeasuredAgentsNeeded trees: below that it is 0.
	Measured    int
	Mem         int64
	PerAgentMem int64
	// Trees is what each measured tree takes, one number each: the learner's look at the agents' memory.
	Trees []int64
}

// HeavyWork is what the heavy-work places hold now (slots, #2767, and the sweep for runs outside the queue, #2771). It is
// empty until they exist.
type HeavyWork struct {
	Holders []HeavyRun
	Queued  []HeavyRun
	Outside []HeavyRun
	// Freed are the commands whose place was given back while they run (#3063): the view lists them among Outside, once.
	Freed []HeavyRun
	// Small and SmallQueued are the small test runs that go beside the places, and the ones that wait to (#3178).
	Small       []HeavyRun
	SmallQueued []HeavyRun
	// OutsideUnavailable: the look for heavy commands outside the queue could not read the process table (a system that
	// gives none), so Outside is empty for lack of looking, not for lack of such commands.
	OutsideUnavailable bool
	// Cores are the cores the held places and the small runs use: the machine's busy processors minus them are the work of others.
	Cores float64
}

// Inputs is everything a budget is worked out from, taken at one look.
type Inputs struct {
	At       int64
	Machine  Machine
	Agents   AgentSample
	Heavy    HeavyWork
	Settings Settings
	// Shares are what this computer learned of its own agents (#2773): the zero value is nothing learned.
	Shares Shares
	// Disk is the free space of the volume the data lives on, when it could be read.
	Disk Disk
}

// shape is the budget's numbers for one set of settings: Budget works it out several times, once with the settings in force
// and again without each of them, to tell what automatic would give.
type shape struct {
	reserveCores int
	reserveMem   int64
	heavyCores   int
	slots        int
	threads      int
	perMem       int64
	perMemFrom   string
	perSlot      int
	perSlotFrom  string
	agentsMax    int
}

func shapeOf(in Inputs, s Settings) shape {
	m := in.Machine
	cores := max(m.Cores, 1)
	sh := shape{
		reserveCores: max(MinReserveCores, ceilDiv(cores, ReserveCoresShare)),
		reserveMem:   max(MinReserveMem, m.MemTotal/ReserveMemShare),
	}
	if s.ReserveCores > 0 {
		sh.reserveCores = s.ReserveCores
	}
	if s.ReserveMem > 0 {
		sh.reserveMem = s.ReserveMem
	}
	sh.heavyCores = max(0, cores-sh.reserveCores)

	sh.slots = SafeSlots
	if m.Known {
		byCpu := sh.heavyCores / CoresPerSlot
		byMem := int(min(int64(MaxSlots), max(0, m.MemTotal-sh.reserveMem)/MemPerSlot))
		sh.slots = min(max(min(byCpu, byMem), 1), MaxSlots)
	}
	if s.Slots > 0 {
		sh.slots = s.Slots
	}
	sh.threads = max(MinThreads, sh.heavyCores/sh.slots)

	// An agent's memory: what the agents at work take now when two were measured, else what this computer learned of them,
	// else the default.
	sh.perMem, sh.perMemFrom = DefaultPerAgentMem, FromDefault
	switch {
	case in.Agents.Measured >= MeasuredAgentsNeeded && in.Agents.PerAgentMem > 0:
		sh.perMem, sh.perMemFrom = max(MinPerAgentMem, in.Agents.PerAgentMem), FromMeasured
	case in.Shares.PerAgentMem > 0:
		sh.perMem, sh.perMemFrom = max(MinPerAgentMem, in.Shares.PerAgentMem), FromLearned
	}
	sh.perSlot, sh.perSlotFrom = AgentsPerSlot, FromDefault
	if n := in.Shares.AgentsPerSlot; n >= MinAgentsPerSlot && n <= MaxAgentsPerSlot {
		sh.perSlot, sh.perSlotFrom = n, FromLearned
	}
	sh.agentsMax = SafeAgents
	if m.Known {
		byMem := max(0, m.MemTotal-sh.reserveMem-int64(sh.slots)*MemPerSlot) / sh.perMem
		sh.agentsMax = int(min(int64(sh.slots*sh.perSlot), max(byMem, 1)))
	}
	if s.Agents > 0 {
		sh.agentsMax = s.Agents
	}
	return sh
}

// Budget works the budget out of one look. It is pure: the same inputs give the same view, on every system, and it
// reads neither the clock nor the machine.
func Budget(in Inputs) View {
	m := in.Machine
	s := in.Settings.fitting(m)
	sh := shapeOf(in, s)
	cores := max(m.Cores, 1)

	open := HeavyOpen(m)
	reason := ""
	if !open {
		reason = ReasonMachineBusy
	}
	ceiling := sh.slots
	// A heavy command outside the queue (#2771) is a heavy run that holds no place: it takes the width of one place at
	// least, or the cores it is measured to use when that is more, from the places that may start.
	runsOutside, measuredOutside := outsideCores(in.Heavy.Outside, sh.threads)
	over := 0.0
	if m.Known && m.CpuBusy != nil {
		// The reserve already stands for the developer's own work: outside work only takes cores from the heavy runs once
		// it needs more than the reserve. The commands outside the queue are told apart from it: they are in the busy
		// processors already, and count once.
		outside := math.Max(0, *m.CpuBusy*float64(cores)-in.Heavy.Cores-measuredOutside)
		over = math.Max(0, outside-float64(sh.reserveCores))
	}
	if over > 0 || runsOutside > 0 {
		fit := int(math.Floor((float64(sh.heavyCores) - over - runsOutside) / float64(sh.threads)))
		ceiling = min(max(fit, 1), sh.slots)
	}

	working := max(0, in.Agents.Working)
	available := max(0, sh.agentsMax-working)
	agentReason := ""
	agentCause := AgentCause(m)
	switch {
	case agentCause != "":
		available, agentReason = 0, ReasonMachineBusy
	case available == 0:
		agentReason = ReasonAgentLimit
	}

	agents := Agents{
		Working: working, Max: sh.agentsMax, Available: available, Reason: agentReason, Cause: agentCause,
		PerSlot: sh.perSlot, PerMem: sh.perMem, Measured: in.Agents.Measured,
		PerMemFrom: sh.perMemFrom, PerSlotFrom: sh.perSlotFrom,
	}
	if sh.perMemFrom == FromLearned {
		agents.PerMemSince = in.Shares.MemSince
	}
	if sh.perSlotFrom == FromLearned {
		agents.PerSlotSince = in.Shares.ShareSince
	}
	if in.Agents.Measured > 0 {
		mem := in.Agents.Mem
		agents.Mem = &mem
	}

	// What automatic gives, one setting at a time: a reserve from the computer alone, the places from the reserve in force,
	// the agents from the places in force.
	autoReserve := shapeOf(in, Settings{})
	autoSlots := shapeOf(in, Settings{ReserveCores: s.ReserveCores, ReserveMem: s.ReserveMem})
	autoAgents := shapeOf(in, Settings{ReserveCores: s.ReserveCores, ReserveMem: s.ReserveMem, Slots: s.Slots})

	view := View{
		At:      in.At,
		Machine: m,
		Reserve: Reserve{Cores: sh.reserveCores, Mem: sh.reserveMem},
		Slots: Slots{
			Max: sh.slots, Ceiling: ceiling, InUse: len(in.Heavy.Holders), Threads: sh.threads, Open: open, Reason: reason,
			Holders: rows(in.Heavy.Holders), Queued: rows(in.Heavy.Queued), Outside: rows(in.Heavy.Outside),
			OutsideUnavailable: in.Heavy.OutsideUnavailable,
			Small:              SmallRuns{Max: MaxSmallRuns, Running: rows(in.Heavy.Small), Queued: rows(in.Heavy.SmallQueued)},
			Width:              append([]WidthNote{}, in.Shares.Width...),
		},
		Agents: agents,
		Settings: SettingsView{
			ReserveCores: Setting{Set: s.ReserveCores > 0, Value: int64(sh.reserveCores), Auto: int64(autoReserve.reserveCores)},
			ReserveMem:   Setting{Set: s.ReserveMem > 0, Value: sh.reserveMem, Auto: autoReserve.reserveMem},
			Slots:        Setting{Set: s.Slots > 0, Value: int64(sh.slots), Auto: int64(autoSlots.slots)},
			Agents:       Setting{Set: s.Agents > 0, Value: int64(sh.agentsMax), Auto: int64(autoAgents.agentsMax)},
			FreeIdle:     Switch{Set: s.FreeIdleOff, Value: !s.FreeIdleOff, Auto: true},
		},
		Disk: in.Disk.judged(),
	}
	view.Advice = Advice(view)
	return view
}

// outsideCores is what the heavy commands outside the queue take of the cores the places could have: each counts as wide as
// a place (threads) at least, a measured wider one as wide as it is; and the cores those commands are measured to use, to
// leave out of the other work of the computer. A command whose place was freed (#3063) counts for the cores it is measured
// to use only: it was idle when its place went to another run, which would otherwise find the width of that place still taken.
func outsideCores(runs []HeavyRun, threads int) (counted float64, measured float64) {
	for _, run := range runs {
		if run.Freed {
			counted += math.Max(run.Cores, 0)
		} else {
			counted += math.Max(run.Cores, float64(threads))
		}
		measured += math.Max(run.Cores, 0)
	}
	return counted, measured
}

func ceilDiv(a int, b int) int {
	return (a + b - 1) / b
}

// rows copies a list, and turns a missing one into an empty one: the JSON of a list is never null.
func rows(list []HeavyRun) []HeavyRun {
	return append([]HeavyRun{}, list...)
}
