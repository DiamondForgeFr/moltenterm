// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

// Gate is the only coupling between the two queues. Work that finishes (a local CI of a pull request about to be
// reviewed, an agent's own tests) goes before a new agent, and the two resources free separately, so ordering is not
// enough: the agents' room is kept while a finishing heavy run of an equal or higher priority waits for a place. The gate
// holds a start and never stops anything: what runs goes on, and it ends once the places free.
//
// With no priorities set it is off, so the order is what it was before them.

// HoldsAgents says whether launch must wait because a finishing heavy run of its class or a better one waits for a place;
// by is that run.
func HoldsAgents(prio Priorities, slotsWaiting []Task, launch Task) (held bool, by Task) {
	if prio.Empty() || launch.Resource == ResourceSlot {
		return false, Task{}
	}
	class := prio.Match(launch).Class
	for _, s := range slotsWaiting {
		if s.Resource != ResourceSlot || !s.Finishing || s.Held {
			continue
		}
		if prio.Match(s).Class <= class {
			return true, s
		}
	}
	return false, Task{}
}
