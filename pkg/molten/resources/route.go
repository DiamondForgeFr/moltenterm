// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

// Default is wavesrv's reader. Nothing is read until somebody asks.
var Default = MakeReader()

// View is the budget of this computer now, for the agents at work as the caller knows them (pkg/molten/attention reads
// the agent states, which this package cannot import).
func (r *Reader) View(runs []AgentRun, settings Settings) View {
	machine := r.Machine()
	agents := r.SampleAgents(runs)
	return Budget(Inputs{At: r.src.now().UnixMilli(), Machine: machine, Agents: agents, Heavy: r.heavyNow(), Settings: settings})
}

// Current is Default's View with the settings the developer has not changed.
func Current(runs []AgentRun) View {
	return Default.View(runs, Settings{})
}
