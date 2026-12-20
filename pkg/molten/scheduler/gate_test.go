// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import "testing"

func TestTheGateKeepsAgentsWhileFinishingWorkWaitsForAPlace(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0), project(projB, 0))
	cases := []struct {
		name   string
		prio   Priorities
		slots  []Task
		launch Task
		held   bool
		by     string
	}{
		{name: "finishing work of the same priority", prio: prio, slots: []Task{slotTask("ci", projA, 1, finishing())}, launch: agentT("l", projA, 2, 1), held: true, by: "ci"},
		{name: "finishing work of a better priority", prio: prio, slots: []Task{slotTask("ci", projA, 1, finishing())}, launch: agentT("l", projB, 2, 1), held: true, by: "ci"},
		{name: "finishing work of a lower priority", prio: prio, slots: []Task{slotTask("ci", projB, 1, finishing())}, launch: agentT("l", projA, 2, 1)},
		{name: "work that does not finish anything", prio: prio, slots: []Task{slotTask("ci", projA, 1)}, launch: agentT("l", projA, 2, 1)},
		{name: "finishing work that waits for another ticket", prio: prio, slots: []Task{slotTask("ci", projA, 1, finishing(), held())}, launch: agentT("l", projA, 2, 1)},
		{name: "the first of several finishing runs", prio: prio, slots: []Task{slotTask("low", projB, 1, finishing()), slotTask("good", projA, 2, finishing())}, launch: agentT("l", projB, 3, 1), held: true, by: "low"},
		{name: "no priority is set", prio: Priorities{}, slots: []Task{slotTask("ci", projA, 1, finishing())}, launch: agentT("l", projA, 2, 1)},
		{name: "the rest holds against the rest", prio: prio, slots: []Task{slotTask("ci", projC, 1, finishing())}, launch: agentT("l", projC, 2, 1), held: true, by: "ci"},
		{name: "a heavy run is never held by the gate", prio: prio, slots: []Task{slotTask("ci", projA, 1, finishing())}, launch: slotTask("other", projB, 2)},
		{name: "nothing waits for a place", prio: prio, launch: agentT("l", projA, 2, 1)},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			held, by := HoldsAgents(tc.prio, tc.slots, tc.launch)
			if held != tc.held || by.Id != tc.by {
				t.Fatalf("held = %v by %q, want %v by %q", held, by.Id, tc.held, tc.by)
			}
		})
	}
}
