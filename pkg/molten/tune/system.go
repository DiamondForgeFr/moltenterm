// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"fmt"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// This computer's settings (FR-MC-052 AC6): two settings of the system that slow heavy work down, which MoltenTerm cannot
// change and never does. A row opens the right pane of the system's settings on the developer's click, and says what the
// change gains and what it costs in protection. It is proposed only on the system that has the setting, and only when the
// system's own scanner was among the heaviest processes in most of the runs that took a look at the process table.
// MoltenTerm cannot read either setting, so an answer (the developer did it, or does not want it) ends the proposal for good.

func systemProposals(in Inputs) []Proposal {
	system := in.Budget.Machine.System
	l := loadOf(in.Runs)
	if l.Scanned < MinRuns {
		return nil
	}
	var rtn []Proposal
	if HasPane(system, PaneDevTools) && mostOf(l.Malware, l.Scanned) {
		p := Proposal{Id: IdDevTools, Band: BandSystem, Kind: KindDevTools, Pane: PaneDevTools}
		p.Title, p.TitleText = "List MoltenTerm and your terminal as developer tools", uimsg.Make("resources.tune.title.devTools")
		p.Why = fmt.Sprintf("the system's malware check was among the 10 heaviest processes in %d of the last %d heavy runs.", l.Malware, l.Scanned)
		p.WhyText = uimsg.Make("resources.tune.why.devTools", "found", ntoa(l.Malware), "runs", ntoa(l.Scanned))
		p.Gain = "the check stops scanning each program a test run starts; the gain is not measured, only how often the check ran."
		p.GainText = uimsg.Make("resources.tune.gain.devTools")
		p.Cost = "programs started by MoltenTerm and by your terminal are no longer checked by the system for malware: a harmful program they start would not be caught."
		p.CostText = uimsg.Make("resources.tune.cost.devTools")
		p.GainMs = int64(percent(l.Malware, l.Scanned))
		rtn = append(rtn, p)
	}
	if HasPane(system, PaneIndexing) && len(in.Folders) > 0 && mostOf(l.Indexing, l.Scanned) {
		list := strings.Join(in.Folders, ", ")
		p := Proposal{Id: IdIndexing, Band: BandSystem, Kind: KindIndexing, Pane: PaneIndexing, Folders: in.Folders}
		p.Title, p.TitleText = fmt.Sprintf("Keep %s out of search indexing", list), uimsg.Make("resources.tune.title.indexing", "folders", list)
		p.Why = fmt.Sprintf("the system's search indexing was among the 10 heaviest processes in %d of the last %d heavy runs, and %s holds %d copies of the project.", l.Indexing, l.Scanned, list, in.Copies)
		p.WhyText = uimsg.Make("resources.tune.why.indexing", "found", ntoa(l.Indexing), "runs", ntoa(l.Scanned), "folders", list, "copies", ntoa(in.Copies))
		p.Gain = "the indexer stops reading each file an agent writes in its worktrees; the gain is not measured, only how often the indexer ran."
		p.GainText = uimsg.Make("resources.tune.gain.indexing")
		p.Cost = "the files of those folders are no longer found by the system's search."
		p.CostText = uimsg.Make("resources.tune.cost.indexing")
		p.GainMs = int64(percent(l.Indexing, l.Scanned))
		rtn = append(rtn, p)
	}
	return rtn
}
