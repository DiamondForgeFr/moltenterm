// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"fmt"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The nudge (FR-MC-052 AC4): when something changed that the placements or the budget may want to follow, the CI/CD panel
// says so in one line, once per change, and opens nothing. A change is the repository's visibility becoming or leaving
// public, a machine of the project appearing or going, or a job that waited for a heavy-work place in most of its runs.
// What the nudge compares is what MoltenTerm already read (the cached visibility and runners, the runs on disk): reading
// it takes no call to GitHub and no timer.

const (
	NudgePublic      = "public"
	NudgePrivate     = "private"
	NudgeRunnerAdded = "runneradded"
	NudgeRunnerGone  = "runnergone"
	NudgeWaits       = "waits"

	SigVisibility = "visibility:"
	SigRunnerAdd  = "runner+:"
	SigRunnerGone = "runner-:"
	SigWaits      = "waits:"
)

// NudgeInputs are what a read of the nudge looks at.
type NudgeInputs struct {
	Now int64
	// Visibility is the cached visibility, empty when it is not known (it is never asked for here).
	Visibility   string
	Runners      []Runner
	RunnersKnown bool
	Runs         []Run
	Jobs         []Job
}

// Change is a change the nudge says. Warn: it is one a developer must act on (a machine that is gone).
type Change struct {
	Signature   string      `json:"signature"`
	Kind        string      `json:"kind"`
	Subject     string      `json:"subject,omitempty"`
	Message     string      `json:"message"`
	MessageText *uimsg.Text `json:"messagetext,omitempty"`
	Warn        bool        `json:"warn,omitempty"`
}

// NudgeResult is the answer of a read: the changes still to say, the baseline a first read sets, and the signatures a read
// forgets (a wait that stopped is a new change if it comes back).
type NudgeResult struct {
	Changes []Change
	// Baseline is the one to store when Init is true.
	Baseline Baseline
	Init     bool
	Forget   []string
}

func isPublic(visibility string) bool {
	return visibility == VisibilityPublic
}

func runnersPresent(runners []Runner) map[string]bool {
	rtn := map[string]bool{}
	for _, runner := range runners {
		rtn[runner.Label] = runner.Registered > 0
	}
	return rtn
}

// Nudges compares what is read now with the baseline. The first read has no baseline and sets one without saying anything:
// the developer is told of what changes, not of what was always so.
func Nudges(state State, in NudgeInputs) NudgeResult {
	var rtn NudgeResult
	base := state.Baseline
	now := runnersPresent(in.Runners)
	next := base
	if !next.Set {
		next.Set = true
	}
	if next.Visibility == "" && in.Visibility != "" {
		next.Visibility = in.Visibility
	}
	if !next.RunnersSet && in.RunnersKnown {
		next.RunnersSet, next.Runners = true, now
	}
	if !base.Set || next.Visibility != base.Visibility || next.RunnersSet != base.RunnersSet {
		rtn.Init, rtn.Baseline = true, next
	}
	rtn.Baseline = next
	if base.Set && base.Visibility != "" && in.Visibility != "" && isPublic(base.Visibility) != isPublic(in.Visibility) {
		rtn.Changes = append(rtn.Changes, visibilityChange(in.Visibility))
	}
	if base.Set && base.RunnersSet && in.RunnersKnown {
		labels := make([]string, 0, len(base.Runners)+len(now))
		for label := range base.Runners {
			labels = append(labels, label)
		}
		for label := range now {
			if _, ok := base.Runners[label]; !ok {
				labels = append(labels, label)
			}
		}
		slices.Sort(labels)
		for _, label := range labels {
			switch {
			case base.Runners[label] && !now[label]:
				rtn.Changes = append(rtn.Changes, Change{Signature: SigRunnerGone + label, Kind: NudgeRunnerGone, Subject: label, Warn: true,
					Message:     fmt.Sprintf("The runner %s is gone: the jobs placed on it run on this computer until you choose.", label),
					MessageText: uimsg.Make("resources.tune.nudge.runnerGone", "runner", label)})
			case !base.Runners[label] && now[label]:
				rtn.Changes = append(rtn.Changes, Change{Signature: SigRunnerAdd + label, Kind: NudgeRunnerAdded, Subject: label,
					Message:     fmt.Sprintf("A runner of the project was added: %s. Some jobs could run there.", label),
					MessageText: uimsg.Make("resources.tune.nudge.runnerAdded", "runner", label)})
			}
		}
	}
	waiting := map[string]bool{}
	for _, job := range in.Jobs {
		if job.NeedsComputer {
			continue
		}
		stats := statsOf(in.Runs, job.Name)
		if !stats.waitsMost() {
			continue
		}
		sig := SigWaits + job.Name
		waiting[sig] = true
		if _, seen := state.Seen[sig]; seen {
			continue
		}
		minutesWaited := itoa(minutes(stats.WaitMeanMs))
		rtn.Changes = append(rtn.Changes, Change{Signature: sig, Kind: NudgeWaits, Subject: job.Name,
			Message:     fmt.Sprintf("%s waited for a heavy-work slot in %d of its last %d runs (%s min on average).", jobName(job), stats.Waited, stats.Recorded, minutesWaited),
			MessageText: uimsg.Make("resources.tune.nudge.waits", "job", jobName(job), "waited", ntoa(stats.Waited), "runs", ntoa(stats.Recorded), "minutes", minutesWaited)})
	}
	for sig := range state.Seen {
		if strings.HasPrefix(sig, SigWaits) && !waiting[sig] {
			rtn.Forget = append(rtn.Forget, sig)
		}
	}
	slices.Sort(rtn.Forget)
	return rtn
}

func visibilityChange(visibility string) Change {
	if isPublic(visibility) {
		return Change{Signature: SigVisibility + visibility, Kind: NudgePublic,
			Message:     "The repository became public: GitHub runs its jobs at no cost. MoltenTerm can propose where each job runs and a new heavy-work budget.",
			MessageText: uimsg.Make("resources.tune.nudge.public")}
	}
	return Change{Signature: SigVisibility + visibility, Kind: NudgePrivate,
		Message:     "The repository is no longer public: GitHub bills the minutes of its remote runs. MoltenTerm can propose where each job runs and a new heavy-work budget.",
		MessageText: uimsg.Make("resources.tune.nudge.private")}
}

// Acknowledge records that the developer answered the nudges of sigs (by opening the tune or by "Not now"): a visibility or
// a machine change becomes the baseline, so it is not said again, and a wait is remembered until it stops.
func Acknowledge(state State, sigs []string, in NudgeInputs, now int64) State {
	if state.Seen == nil {
		state.Seen = map[string]int64{}
	}
	present := runnersPresent(in.Runners)
	for _, sig := range sigs {
		switch {
		case strings.HasPrefix(sig, SigWaits):
			state.Seen[sig] = now
		case strings.HasPrefix(sig, SigVisibility):
			if in.Visibility != "" {
				state.Baseline.Visibility = in.Visibility
			}
		case strings.HasPrefix(sig, SigRunnerAdd), strings.HasPrefix(sig, SigRunnerGone):
			label := strings.TrimPrefix(strings.TrimPrefix(sig, SigRunnerAdd), SigRunnerGone)
			if !in.RunnersKnown {
				continue
			}
			if state.Baseline.Runners == nil {
				state.Baseline.Runners = map[string]bool{}
			}
			state.Baseline.RunnersSet = true
			state.Baseline.Runners[label] = present[label]
		}
	}
	return state
}
