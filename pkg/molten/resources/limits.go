// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"fmt"
	"strings"
)

// The limits of the computer's own state (#3066, FR-SHELL-161). They exist so that MoltenTerm does not crash its computer,
// never to slow work down: an agent mostly waits for its model, and what overloaded a computer once was the full test suites
// at once, which have their own queue (the heavy-work places). So an agent is refused for the state of the computer only
// when there is a real risk, and a second heavy run is held back sooner, since two suites that fight for the processors
// finish no sooner. Every reading is one of the machine's: a value the system does not give is no reason to refuse, and a
// system that tells too little keeps the safe default.

const (
	// MemFloorShare and MinMemFloor: the memory that must stay available is a tenth of the memory, at least 2 GiB. Under it
	// the computer is about to swap its working set out.
	MemFloorShare = 10
	MinMemFloor   = 2 * GiB

	// ExtremeLoadPerCore is the load average over 5 minutes per core from which no agent starts: a load that high and that
	// lasting is not a burst.
	ExtremeLoadPerCore = 10.0

	// CauseMemory and CauseLoad say which limit refuses an agent (Agents.Cause).
	CauseMemory = "memory"
	CauseLoad   = "load"
)

// MemoryFloor is the memory that must stay available for an agent to start, for a computer with memTotal bytes.
func MemoryFloor(memTotal int64) int64 {
	return max(MinMemFloor, memTotal/MemFloorShare)
}

// MemoryShort: the memory available is under the floor. A memory the system did not give is never short.
func MemoryShort(m Machine) bool {
	return m.MemAvailable != nil && *m.MemAvailable < MemoryFloor(m.MemTotal)
}

// LoadExtreme: the load average over 5 minutes is ExtremeLoadPerCore per core or more. A load the system did not give is
// never extreme.
func LoadExtreme(m Machine) bool {
	return m.Load5 != nil && *m.Load5/float64(max(m.Cores, 1)) >= ExtremeLoadPerCore
}

// AgentCause says which limit of the computer's state refuses an agent now, "" when none does: a critical memory pressure or
// the memory available under the floor (CauseMemory), else a load of ExtremeLoadPerCore per core (CauseLoad). A `warn`
// pressure or a loaded computer alone refuse nothing. A system that tells too little (Known is false) refuses nothing for its
// state: its readings are not good enough to size a budget from, and the safe default of agents holds.
func AgentCause(m Machine) string {
	if !m.Known {
		return ""
	}
	if m.Pressure == PressureCritical || MemoryShort(m) {
		return CauseMemory
	}
	if LoadExtreme(m) {
		return CauseLoad
	}
	return ""
}

// HeavyRoomForAnother: the memory available covers one more heavy run (MemPerSlot) above the floor.
func HeavyRoomForAnother(m Machine) bool {
	return m.MemAvailable != nil && *m.MemAvailable >= MemoryFloor(m.MemTotal)+MemPerSlot
}

// HeavyOpen says whether a heavy run may start beside another (the second place and the next ones; the first always starts).
// A loaded computer closes it, and so does a critical memory pressure; a `warn` pressure closes it only when the memory
// available does not cover one more run above the floor (an unknown memory covers nothing).
func HeavyOpen(m Machine) bool {
	if m.Loaded || m.Pressure == PressureCritical {
		return false
	}
	return m.Pressure != PressureWarn || HeavyRoomForAnother(m)
}

// agentCauseWords says in a clause which limit refuses an agent, with the figures that reach it.
func agentCauseWords(m Machine) string {
	var causes []string
	if m.Pressure == PressureCritical {
		causes = append(causes, "its memory pressure is critical")
	}
	if MemoryShort(m) {
		causes = append(causes, fmt.Sprintf("only %s of memory is available, under the %s it keeps free", gib(*m.MemAvailable), gib(MemoryFloor(m.MemTotal))))
	}
	if LoadExtreme(m) {
		causes = append(causes, fmt.Sprintf("its load over 5 minutes is %.1f per core, at %.0f or more", *m.Load5/float64(max(m.Cores, 1)), ExtremeLoadPerCore))
	}
	return joinWords(causes, "this computer is under too much strain")
}

// heavyCauseWords says in a clause why a second heavy run waits: the load, a critical memory pressure, or a warning of the
// memory with no room for one more run.
func heavyCauseWords(m Machine) string {
	var causes []string
	if m.Loaded {
		if m.PerCore != nil {
			causes = append(causes, fmt.Sprintf("this computer is loaded (%.1f per core)", *m.PerCore))
		} else {
			causes = append(causes, "this computer is loaded")
		}
	}
	switch {
	case m.Pressure == PressureCritical:
		causes = append(causes, "its memory pressure is critical")
	case m.Pressure == PressureWarn && !HeavyRoomForAnother(m):
		if m.MemAvailable != nil {
			causes = append(causes, fmt.Sprintf("its memory is under pressure (warn) and %s is available, short of the %s that one more run needs above the floor",
				gib(*m.MemAvailable), gib(MemoryFloor(m.MemTotal)+MemPerSlot)))
		} else {
			causes = append(causes, "its memory is under pressure (warn) and the memory available is unknown")
		}
	}
	return joinWords(causes, "this computer is busy")
}

func joinWords(parts []string, none string) string {
	if len(parts) == 0 {
		return none
	}
	return strings.Join(parts, " and ")
}
