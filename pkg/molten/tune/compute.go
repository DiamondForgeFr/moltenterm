// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

const dayMs = int64(24 * 60 * 60 * 1000)

// Compute works the proposals out of what was read. It is pure: the same inputs give the same answer, it reads no file and
// no clock, and it changes nothing. A proposal the developer answered stays away while the figures it was proposed on stand
// (the figures a system proposal has are none, so its answer holds for good); the answers of the last day are listed with
// what Undo does.
func Compute(in Inputs) Result {
	runs := in.Runs
	if len(runs) > WindowRuns {
		runs = runs[:WindowRuns]
	}
	in.Runs = runs
	rtn := Result{Dir: in.Dir, At: in.Now, Read: readOf(in), Proposals: []Proposal{}, Settled: []Settled{}}
	var all []Proposal
	all = append(all, placeProposals(in)...)
	all = append(all, budgetProposals(in)...)
	all = append(all, systemProposals(in)...)
	for _, p := range all {
		if answered(in.Marks, p) {
			continue
		}
		rtn.Proposals = append(rtn.Proposals, p)
	}
	slices.SortStableFunc(rtn.Proposals, func(a Proposal, b Proposal) int {
		if x, y := slices.Index(Bands, a.Band), slices.Index(Bands, b.Band); x != y {
			return x - y
		}
		switch {
		case a.GainMs > b.GainMs:
			return -1
		case a.GainMs < b.GainMs:
			return 1
		}
		return 0
	})
	rtn.Settled = settledOf(in)
	rtn.Nothing = len(rtn.Proposals) == 0
	return rtn
}

// answered: the developer answered this proposal on the figures it has now.
func answered(marks map[string]Mark, p Proposal) bool {
	mark, ok := marks[p.Id]
	if !ok {
		return false
	}
	return mark.Figures == p.Figures
}

func readOf(in Inputs) Read {
	view := in.Budget
	rtn := Read{Runs: len(in.Runs), Visibility: in.Visibility, Runners: []RunnerRead{}, RunnersKnown: in.RunnersKnown,
		Slots: view.Slots.Max, Agents: view.Agents.Max, KeptCores: view.Reserve.Cores, KeptMem: view.Reserve.Mem,
		AgentMem: view.Agents.PerMem, AgentMemFrom: view.Agents.PerMemFrom}
	for _, runner := range in.Runners {
		rtn.Runners = append(rtn.Runners, RunnerRead{Label: runner.Label, State: runner.State})
	}
	if len(in.Runs) > 0 {
		oldest := in.Runs[len(in.Runs)-1].At
		rtn.Days = int(max((in.Now-oldest)/dayMs, 0)) + 1
	}
	return rtn
}

// settledOf lists the answers of the last day, newest first.
func settledOf(in Inputs) []Settled {
	rtn := []Settled{}
	for id, mark := range in.Marks {
		if in.Now-mark.At > SettledKeepMs {
			continue
		}
		switch mark.State {
		case StateApplied, StateDismissed, StateDone:
		default:
			continue
		}
		undo := mark.State != StateApplied || mark.Undoable
		rtn = append(rtn, Settled{Id: id, Band: mark.Band, Kind: mark.Kind, State: mark.State, At: mark.At, Title: mark.Title, TitleText: mark.TitleText,
			Note: mark.Note, NoteText: mark.NoteText, Job: mark.Job, To: mark.To, Setting: mark.Setting, Pane: mark.Pane, Undo: undo})
	}
	slices.SortFunc(rtn, func(a Settled, b Settled) int {
		switch {
		case a.At > b.At:
			return -1
		case a.At < b.At:
			return 1
		}
		if a.Id < b.Id {
			return -1
		}
		return 1
	})
	return rtn
}

// Find is the proposal of a result by id.
func (r Result) Find(id string) (Proposal, bool) {
	for _, p := range r.Proposals {
		if p.Id == id {
			return p, true
		}
	}
	return Proposal{}, false
}

// MarkOf is what the developer's answer to p is kept as: the proposal's own words and figures, so that the answer can be
// listed and taken back without working anything out again. note says what the answer did (applied only).
func MarkOf(p Proposal, state string, now int64, note string, noteText *uimsg.Text) Mark {
	return Mark{State: state, Figures: p.Figures, At: now, Band: p.Band, Kind: p.Kind, Job: p.Job, To: p.To, Setting: p.Setting, Pane: p.Pane,
		Title: p.Title, TitleText: p.TitleText, Note: note, NoteText: noteText}
}
