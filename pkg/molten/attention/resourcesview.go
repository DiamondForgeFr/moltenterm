// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// ResourcesView is what this computer takes now (#2766, FR-SHELL-161): the machine as pkg/molten/resources reads it, and
// the agents at work as the states hold them. `molten resources`, the windows and the launches that wait for a place all
// read it here, so they agree.
func ResourcesView() resources.View {
	return resources.Current(resourceRuns(AgentRuns()))
}

// resourceRuns hands the runs of the agents whose process runs over to the budget. The states' own state is the main
// session's: a lead that ended its turn is not at work, but its live sub-agents are. The first name and the terminal name the
// heavy commands the agent runs outside the queue (#2771).
func resourceRuns(runs []molten.AgentRunInfo) []resources.AgentRun {
	rtn := make([]resources.AgentRun, 0, len(runs))
	for _, run := range runs {
		if !run.Running {
			continue
		}
		rtn = append(rtn, resources.AgentRun{
			Pid:        run.Pid,
			PidStartMs: run.PidStartMs,
			Working:    run.State == molten.AgentStateWorking,
			Subagents:  run.Subagents,
			Name:       run.FirstName,
			BlockId:    run.BlockId,
		})
	}
	return rtn
}
