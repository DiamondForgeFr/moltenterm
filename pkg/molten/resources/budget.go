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

	// AgentsPerSlot: an agent in delivery spends about a third of its time in tests and builds.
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
)

// Settings are the developer's overrides. A zero is "work it out": a number wins over the formula, but never takes the
// slots below one. They come from the settings of the resources block (#2772); until then every call passes Settings{}.
type Settings struct {
	ReserveCores int
	ReserveMem   int64
	Slots        int
	Agents       int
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
}

// HeavyWork is what the heavy-work places hold now (slots, #2767, and the sweep for runs outside the queue, #2771). It is
// empty until they exist.
type HeavyWork struct {
	Holders []HeavyRun
	Queued  []HeavyRun
	Outside []HeavyRun
	// OutsideUnavailable: the look for heavy commands outside the queue could not read the process table (a system that
	// gives none), so Outside is empty for lack of looking, not for lack of such commands.
	OutsideUnavailable bool
	// Cores are the cores the held places use: the machine's busy processors minus them are the work of others.
	Cores float64
}

// Inputs is everything a budget is worked out from, taken at one look.
type Inputs struct {
	At       int64
	Machine  Machine
	Agents   AgentSample
	Heavy    HeavyWork
	Settings Settings
}

// Budget works the budget out of one look. It is pure: the same inputs give the same view, on every system, and it
// reads neither the clock nor the machine.
func Budget(in Inputs) View {
	m := in.Machine
	s := in.Settings
	cores := max(m.Cores, 1)
	reserveCores := max(MinReserveCores, ceilDiv(cores, ReserveCoresShare))
	if s.ReserveCores > 0 {
		reserveCores = s.ReserveCores
	}
	reserveMem := max(MinReserveMem, m.MemTotal/ReserveMemShare)
	if s.ReserveMem > 0 {
		reserveMem = s.ReserveMem
	}
	heavyCores := max(0, cores-reserveCores)

	slots := SafeSlots
	if m.Known {
		byCpu := heavyCores / CoresPerSlot
		byMem := int(min(int64(MaxSlots), max(0, m.MemTotal-reserveMem)/MemPerSlot))
		slots = min(max(min(byCpu, byMem), 1), MaxSlots)
	}
	if s.Slots > 0 {
		slots = s.Slots
	}
	threads := max(MinThreads, heavyCores/slots)

	open := !m.Loaded && m.Pressure != PressureWarn && m.Pressure != PressureCritical
	reason := ""
	if !open {
		reason = ReasonMachineBusy
	}
	ceiling := slots
	// A heavy command outside the queue (#2771) is a heavy run that holds no place: it takes the width of one place at
	// least, or the cores it is measured to use when that is more, from the places that may start.
	runsOutside, measuredOutside := outsideCores(in.Heavy.Outside, threads)
	over := 0.0
	if m.Known && m.CpuBusy != nil {
		// The reserve already stands for the developer's own work: outside work only takes cores from the heavy runs once
		// it needs more than the reserve. The commands outside the queue are told apart from it: they are in the busy
		// processors already, and count once.
		outside := math.Max(0, *m.CpuBusy*float64(cores)-in.Heavy.Cores-measuredOutside)
		over = math.Max(0, outside-float64(reserveCores))
	}
	if over > 0 || runsOutside > 0 {
		fit := int(math.Floor((float64(heavyCores) - over - runsOutside) / float64(threads)))
		ceiling = min(max(fit, 1), slots)
	}

	perMem := DefaultPerAgentMem
	if in.Agents.Measured >= MeasuredAgentsNeeded && in.Agents.PerAgentMem > 0 {
		perMem = max(MinPerAgentMem, in.Agents.PerAgentMem)
	}
	agentsMax := SafeAgents
	if m.Known {
		byMem := max(0, m.MemTotal-reserveMem-int64(slots)*MemPerSlot) / perMem
		agentsMax = int(min(int64(slots*AgentsPerSlot), max(byMem, 1)))
	}
	if s.Agents > 0 {
		agentsMax = s.Agents
	}
	working := max(0, in.Agents.Working)
	available := max(0, agentsMax-working)
	agentReason := ""
	switch {
	case !open:
		available, agentReason = 0, ReasonMachineBusy
	case available == 0:
		agentReason = ReasonAgentLimit
	}

	agents := Agents{
		Working: working, Max: agentsMax, Available: available, Reason: agentReason,
		PerSlot: AgentsPerSlot, PerMem: perMem, Measured: in.Agents.Measured,
	}
	if in.Agents.Measured > 0 {
		mem := in.Agents.Mem
		agents.Mem = &mem
	}
	view := View{
		At:      in.At,
		Machine: m,
		Reserve: Reserve{Cores: reserveCores, Mem: reserveMem},
		Slots: Slots{
			Max: slots, Ceiling: ceiling, InUse: len(in.Heavy.Holders), Threads: threads, Open: open, Reason: reason,
			Holders: rows(in.Heavy.Holders), Queued: rows(in.Heavy.Queued), Outside: rows(in.Heavy.Outside),
			OutsideUnavailable: in.Heavy.OutsideUnavailable,
		},
		Agents: agents,
	}
	view.Advice = Advice(view)
	return view
}

// outsideCores is what the heavy commands outside the queue take of the cores the places could have: each counts as wide as
// a place (threads) at least, a measured wider one as wide as it is; and the cores those commands are measured to use, to
// leave out of the other work of the computer.
func outsideCores(runs []HeavyRun, threads int) (counted float64, measured float64) {
	for _, run := range runs {
		counted += math.Max(run.Cores, float64(threads))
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
