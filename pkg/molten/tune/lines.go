// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"fmt"
	"strings"
)

// NothingLine is what `molten resources tune` says when there is nothing to propose.
func NothingLine(r Result) string {
	return fmt.Sprintf("Nothing to tune: the placements and the budget fit the last %d runs.", r.Read.Runs)
}

// UnreadableLine is what it says when the runs could not be read.
const UnreadableLine = "The runs could not be read (the CI's records are unreadable): nothing is proposed."

// TooFewLine is what it says when the project has fewer runs than a proposal needs.
func TooFewLine(r Result) string {
	return fmt.Sprintf("Nothing to tune yet: %d of the %d finished runs a proposal needs are recorded.", r.Read.Runs, MinRuns)
}

// ReadLine is the first line: what the engine read. It is the same facts the block's summary line gives.
func ReadLine(r Result) string {
	read := r.Read
	parts := []string{}
	switch read.Visibility {
	case "":
		parts = append(parts, "repository visibility not known")
	default:
		parts = append(parts, "repository "+read.Visibility)
	}
	switch {
	case !read.RunnersKnown:
		parts = append(parts, "runners not read")
	case len(read.Runners) == 0:
		parts = append(parts, "no runner")
	default:
		names := make([]string, 0, len(read.Runners))
		for _, runner := range read.Runners {
			names = append(names, runner.Label+", "+runner.State)
		}
		unit := "runner"
		if len(read.Runners) > 1 {
			unit = "runners"
		}
		parts = append(parts, fmt.Sprintf("%d %s (%s)", len(read.Runners), unit, strings.Join(names, "; ")))
	}
	slots := "slots"
	if read.Slots == 1 {
		slots = "slot"
	}
	parts = append(parts, fmt.Sprintf("%d heavy-work %s", read.Slots, slots), fmt.Sprintf("%d cores and %s GB kept for you", read.KeptCores, gigabytes(read.KeptMem)), fmt.Sprintf("%d agents at most", read.Agents))
	return fmt.Sprintf("Read over the last %d runs (%d days): %s.", read.Runs, read.Days, strings.Join(parts, ", "))
}

// Lines is what `molten resources tune` prints: one numbered row for each proposal, in the order the windows show them,
// with its reason, its gain and its cost. It applies nothing and asks nothing.
func Lines(r Result) []string {
	lines := []string{ReadLine(r), ""}
	switch {
	case r.Unreadable:
		return append(lines[:1], UnreadableLine)
	case r.Nothing && r.Read.Runs < MinRuns:
		return append(lines, TooFewLine(r))
	case r.Nothing:
		return append(lines, NothingLine(r))
	}
	for i, p := range r.Proposals {
		title := p.Title
		if p.Band == BandSystem {
			title += " (opens the settings)"
		}
		lines = append(lines, fmt.Sprintf("%-2d %-10s %s", i+1, p.Band, title), "   why: "+p.Why, "   gain: "+p.Gain)
		if p.Cost != "" {
			lines = append(lines, "   cost: "+p.Cost)
		}
	}
	lines = append(lines, "", "Nothing is applied from here. The developer applies a proposal in MoltenTerm's CI/CD panel or the Resources block.")
	return lines
}
