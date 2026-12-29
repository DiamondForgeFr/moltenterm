// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The local CI and the builds take heavy-work places (#2768, FR-SHELL-161). A lane of the CI, and a build from its verify to
// its end, hold a place of the broker (pkg/molten/resources) while they run, as an agent's `molten slot run` does. An
// agent's run (`molten ci run` from a terminal) waits its turn in the queue. The developer's own run, started from a
// window, never waits silently behind the agents': it goes ahead of them, and when every place is taken the window asks
// once (SlotBusy) whether to wait at the head of the queue (SlotFirst) or to run anyway, one place over the ceiling
// (SlotAnyway).

const (
	// The developer's answer to a run that would wait.
	SlotFirst  = "first"
	SlotAnyway = "anyway"
)

// SlotBusy is the question a window asks the developer before a run that would wait for a place: who holds the places. It
// holds no sentence: the window words it, naming the holders.
type SlotBusy struct {
	Holders []resources.HeavyRun `json:"holders"`
	InUse   int                  `json:"inuse"`
	Ceiling int                  `json:"ceiling"`
	// Open is false while the computer is busy (loaded, a critical memory pressure, or a warning with no room for one more
	// run): no second place is granted before it calms down, even a free one.
	Open bool `json:"open"`
}

// slotAsk is what a start says about its place: who asks, whether the window asks before waiting, and the developer's
// answer once it was asked.
type slotAsk struct {
	developer bool
	// ask: the window asks before a run that would wait. A run started otherwise queues, ahead of the agents' when it is the
	// developer's.
	ask    bool
	answer string
	// nested is the place the caller already runs in (MOLTEN_SLOT), carried the place of a build the local CI is nested in.
	nested  string
	carried *resources.Held
}

// askBusy is the question of a run that would wait, nil when it asks none: the places are not weighed, the run is not the
// developer's, the window did not ask, the developer answered already, or the run is inside a place it holds.
func askBusy(places resources.Places, who slotAsk) *SlotBusy {
	if places == nil || !who.developer || !who.ask || who.answer != "" || who.nested != "" || who.carried != nil {
		return nil
	}
	st, free := places.Probe()
	if free {
		return nil
	}
	holders := st.Holders
	if holders == nil {
		holders = []resources.HeavyRun{}
	}
	return &SlotBusy{Holders: holders, InUse: st.InUse, Ceiling: st.Ceiling, Open: st.Open}
}

// holderWords names who holds the places for a sentence of the window: an agent and its ticket, else what the run is. The
// kinds' own words are the window's.
func holderWords(runs []resources.HeavyRun) string {
	var names []string
	for _, run := range runs {
		var parts []string
		if run.Agent != "" {
			parts = append(parts, run.Agent)
		}
		if run.Ticket > 0 {
			parts = append(parts, "#"+strconv.Itoa(run.Ticket))
		}
		if len(parts) == 0 {
			parts = append(parts, resources.RunWords(run))
		}
		names = append(names, strings.Join(parts, " "))
	}
	return strings.Join(names, ", ")
}

// slotWaiting says why a lane or a build waits, in English for the log and the terminal, and coded for the window.
func slotWaiting(st resources.SlotStatus) (string, *uimsg.Text) {
	line := resources.WaitLine(st)
	if !st.Open {
		return line, uimsg.Make("mission.slot.waitBusy")
	}
	return line, uimsg.Make("mission.slot.wait", "inuse", strconv.Itoa(st.InUse), "ceiling", strconv.Itoa(max(st.Ceiling, 1)), "holders", holderWords(st.Holders))
}
