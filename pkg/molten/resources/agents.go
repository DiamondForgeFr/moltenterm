// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// AgentRun is what the agent states say of one agent terminal's run. The states live in pkg/molten/attention, which
// imports this package: it hands the runs over, so there is no cycle.
type AgentRun struct {
	// Pid and PidStartMs name the agent's process (0 when the process tree did not find it); the start time tells a reused
	// pid apart.
	Pid        int32
	PidStartMs int64
	// Working: the agent is at work now (not waiting for the developer, not done, not idle).
	Working bool
	// Subagents is how many sub-agents of the run are live.
	Subagents int
	// Name is the agent's first name and BlockId its terminal: they name the heavy commands it runs outside the queue (#2771).
	Name    string
	BlockId string
}

// Working counts the agents at work: each run that works, and every live sub-agent, whether or not their lead is at work
// (a lead that ended its turn waits for them, and they use the computer).
func Working(runs []AgentRun) int {
	count := 0
	for _, run := range runs {
		if run.Working {
			count++
		}
		count += max(run.Subagents, 0)
	}
	return count
}

// SampleAgents looks at the agents: how many work, and what the process trees of those whose process is known take.
func (r *Reader) SampleAgents(runs []AgentRun) AgentSample {
	return r.sampleAgents(runs, r.src.processes)
}

// sampleAgents is SampleAgents with the process table to read it from: a view reads the table once for everything it looks
// at (readOnce).
func (r *Reader) sampleAgents(runs []AgentRun, processes func() (*proctree.Table, error)) AgentSample {
	sample := AgentSample{Working: Working(runs)}
	trees := r.treeMemory(runs, processes)
	if len(trees) == 0 {
		return sample
	}
	sample.Measured = len(trees)
	sample.Trees = trees
	for _, bytes := range trees {
		sample.Mem += bytes
	}
	if len(trees) >= MeasuredAgentsNeeded {
		sample.PerAgentMem = median(trees)
	}
	return sample
}

// treeMemory is the resident memory of each agent's process tree, one number per agent that could be measured. A process
// is counted once even when one agent runs inside another's tree.
func (r *Reader) treeMemory(runs []AgentRun, processes func() (*proctree.Table, error)) []int64 {
	var located []AgentRun
	for _, run := range runs {
		if run.Pid > 0 {
			located = append(located, run)
		}
	}
	if len(located) == 0 || processes == nil || r.src.rss == nil {
		return nil
	}
	table, err := processes()
	if err != nil || table == nil {
		return nil
	}
	slices.SortFunc(located, func(a AgentRun, b AgentRun) int { return int(a.Pid) - int(b.Pid) })
	counted := map[int32]bool{}
	var trees []int64
	for _, run := range located {
		if !table.Same(run.Pid, run.PidStartMs) {
			continue
		}
		tree := []int32{run.Pid}
		for _, proc := range table.Descendants(run.Pid) {
			tree = append(tree, proc.Pid)
		}
		var bytes int64
		for _, pid := range tree {
			if counted[pid] {
				continue
			}
			counted[pid] = true
			if rss, ok := r.src.rss(pid); ok {
				bytes += rss
			}
		}
		if bytes > 0 {
			trees = append(trees, bytes)
		}
	}
	return trees
}

// median is the middle of the values, the mean of the two in the middle for an even count.
func median(values []int64) int64 {
	sorted := slices.Clone(values)
	slices.Sort(sorted)
	mid := len(sorted) / 2
	if len(sorted)%2 == 1 {
		return sorted[mid]
	}
	return (sorted[mid-1] + sorted[mid]) / 2
}
