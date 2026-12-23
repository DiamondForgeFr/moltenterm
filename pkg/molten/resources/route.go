// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import "slices"

// Default is wavesrv's reader. Nothing is read until somebody asks.
var Default = MakeReader()

// View is the budget of this computer now, for the agents at work as the caller knows them (pkg/molten/attention reads
// the agent states, which this package cannot import). The process table is read once for everything the view looks at:
// the agents' trees and the heavy commands outside the queue. The look it takes of the agents is what the learner of the
// shares learns from (#2773), so each ask teaches it a little.
func (r *Reader) View(runs []AgentRun, settings Settings) View {
	machine := r.Machine()
	processes := readOnce(r.src.processes)
	agents := r.sampleAgents(runs, processes)
	outside := r.outsideRuns(runs, processes)
	heavy := r.heavyNow()
	if outside.has {
		heavy.Outside, heavy.OutsideUnavailable = outside.rows, outside.unavailable
	}
	heavy.Outside = append(slices.Clone(heavy.Outside), heavy.Freed...)
	now := r.src.now()
	return Budget(Inputs{
		At: now.UnixMilli(), Machine: machine, Agents: agents, Heavy: heavy, Settings: settings,
		Shares: r.learn(now, machine, agents, heavy), Disk: r.disk(),
	})
}

// Current is Default's View with the settings the developer set.
func Current(runs []AgentRun) View {
	return Default.View(runs, Default.SettingsNow())
}
