// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

// Default is wavesrv's reader. Nothing is read until somebody asks.
var Default = MakeReader()

// View is the budget of this computer now, for the agents at work as the caller knows them (pkg/molten/attention reads
// the agent states, which this package cannot import). The process table is read once for everything the view looks at:
// the agents' trees and the heavy commands outside the queue.
func (r *Reader) View(runs []AgentRun, settings Settings) View {
	machine := r.Machine()
	processes := readOnce(r.src.processes)
	agents := r.sampleAgents(runs, processes)
	outside := r.outsideRuns(runs, processes)
	heavy := r.heavyNow()
	if outside.has {
		heavy.Outside, heavy.OutsideUnavailable = outside.rows, outside.unavailable
	}
	return Budget(Inputs{At: r.src.now().UnixMilli(), Machine: machine, Agents: agents, Heavy: heavy, Settings: settings})
}

// Current is Default's View with the settings the developer has not changed.
func Current(runs []AgentRun) View {
	return Default.View(runs, Settings{})
}
