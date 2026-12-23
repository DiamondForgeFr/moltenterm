// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #3066: the Queue view words the room of agents and a run's wait by the codes the launch queue uses (loaded, memory,
// agentlimit), and the budget says "machinebusy" with its cause: the scheduler turns one into the other.
func TestTheRoomOfAgentsIsWordedByTheCodesOfTheLaunchQueue(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		agents resources.Agents
		want   string
	}{
		{"room for an agent", resources.Agents{Max: 6, Available: 4}, ""},
		{"the agents fill their places", resources.Agents{Max: 6, Reason: resources.ReasonAgentLimit}, agentqueue.WhyAgentLimit},
		{"a critical memory pressure", resources.Agents{Max: 6, Reason: resources.ReasonMachineBusy, Cause: resources.CauseMemory}, agentqueue.WhyMemory},
		{"an extreme load", resources.Agents{Max: 6, Reason: resources.ReasonMachineBusy, Cause: resources.CauseLoad}, agentqueue.WhyLoaded},
	} {
		if got := roomAgentsWhy(tc.agents); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestARunWaitsForTheLoadElseForTheMemory(t *testing.T) {
	t.Parallel()
	if got := slotWaitWhy(resources.Machine{Loaded: true, Pressure: resources.PressureWarn}); got != agentqueue.WhyLoaded {
		t.Errorf("a loaded computer: %q", got)
	}
	for _, pressure := range []string{resources.PressureWarn, resources.PressureCritical} {
		if got := slotWaitWhy(resources.Machine{Pressure: pressure}); got != agentqueue.WhyMemory {
			t.Errorf("a memory at %s: %q", pressure, got)
		}
	}
}
