// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"fmt"
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Where the jobs of the local CI run (FR-MC-050's placements). A job moves only when its remote jobs run its commands (so
// its verdict still comes from a run of the same commands: no test is ever skipped), when it is not placed on this
// computer by the developer's own word, and when MinRuns of its runs say it is worth it. A job whose remote jobs run on a
// machine of the project's own is proposed there only while that machine is up and no fork's pull request can start a job
// on it: a proposal never weakens the guard of #2982.

func jobName(job Job) string {
	if job.Title != "" {
		return job.Title
	}
	return job.Name
}

func placeProposals(in Inputs) []Proposal {
	var rtn []Proposal
	for _, job := range in.Jobs {
		if job.NeedsComputer || job.RemoteJobs == 0 {
			continue
		}
		if p, ok := gonePlacement(in, job); ok {
			rtn = append(rtn, p)
			continue
		}
		if p, ok := movedPlacement(in, job); ok {
			rtn = append(rtn, p)
		}
	}
	slices.SortStableFunc(rtn, func(a Proposal, b Proposal) int {
		switch {
		case a.GainMs > b.GainMs:
			return -1
		case a.GainMs < b.GainMs:
			return 1
		}
		return 0
	})
	return rtn
}

// gonePlacement: the job is placed on a machine GitHub no longer lists, so every run takes it back here. It rests on no
// measure: the project's own files and GitHub's list say it.
func gonePlacement(in Inputs, job Job) (Proposal, bool) {
	if !in.RunnersKnown || job.Runner == "" || !job.Gone || job.Effective == PlaceLocal || job.Placement == PlaceLocal {
		return Proposal{}, false
	}
	if statsOf(in.Runs, job.Name).Runs < MinRuns {
		return Proposal{}, false
	}
	title := jobName(job)
	p := Proposal{Id: IdPlace + job.Name, Band: BandPlacement, Kind: KindPlace, Job: job.Name, From: job.Effective, To: PlaceLocal, Runner: job.Runner}
	p.Title, p.TitleText = fmt.Sprintf("Place %s on this computer", job.Name), uimsg.Make("resources.tune.title.placeLocal", "job", title)
	p.Why, p.WhyText = fmt.Sprintf("the runner %s is gone: %s is placed on it and runs here each time.", job.Runner, job.Name),
		uimsg.Make("resources.tune.why.runnerGone", "job", title, "runner", job.Runner)
	p.Gain, p.GainText = "the job's place says what it does, and no run looks for a machine that is not there.", uimsg.Make("resources.tune.gain.runnerGone")
	p.Figures = figuresOf("gone", job.Runner)
	return p, true
}

// movedPlacement proposes a job that runs here a place that takes effect: a job already always remote has nothing to gain, a
// job kept here by the project's own rules (no ci.overflow, no working branch on origin) stays here whatever it is placed, and
// one the developer placed on this computer is left as they said.
func movedPlacement(in Inputs, job Job) (Proposal, bool) {
	runsHere := job.Effective == PlaceLoaded || (job.Effective == PlaceLocal && job.Unread)
	if !runsHere || job.Placement == PlaceLocal {
		return Proposal{}, false
	}
	if job.Runner != "" && (!job.Ready || job.Exposed) {
		return Proposal{}, false
	}
	stats := statsOf(in.Runs, job.Name)
	if stats.Runs < MinRuns || stats.MeanMs < MinJobMs {
		return Proposal{}, false
	}
	public := in.Visibility == VisibilityPublic
	free := public || job.Runner != ""
	waits := stats.waitsMost()
	to := ""
	switch {
	case free && stats.MeanMs >= HeavyJobMs:
		to = PlaceRemote
	case waits && job.Effective == PlaceLocal:
		to = PlaceLoaded
	default:
		return Proposal{}, false
	}
	p := Proposal{Id: IdPlace + job.Name, Band: BandPlacement, Kind: KindPlace, Job: job.Name, From: job.Effective, To: to, Runner: job.Runner}
	title := jobName(job)
	duration, wait := ntoa(int(minutes(stats.MeanMs))), ntoa(int(minutes(stats.WaitMeanMs)))
	waited, runs := ntoa(stats.Waited), ntoa(stats.Recorded)
	fill := func(text *uimsg.Text) *uimsg.Text {
		if text.Vars == nil {
			text.Vars = map[string]string{}
		}
		text.Vars["job"], text.Vars["duration"], text.Vars["wait"], text.Vars["waited"], text.Vars["runs"] = title, duration, wait, waited, runs
		return text
	}
	where := "GitHub"
	if job.Runner != "" {
		where = job.Runner
	}
	switch {
	case to == PlaceRemote && job.Runner != "":
		p.Title, p.TitleText = fmt.Sprintf("Move %s to %s", job.Name, where), uimsg.Make("resources.tune.title.placeRunner", "job", title, "runner", where)
	case to == PlaceRemote:
		p.Title, p.TitleText = fmt.Sprintf("Move %s to GitHub", job.Name), uimsg.Make("resources.tune.title.placeRemote", "job", title)
	case job.Runner != "":
		p.Title, p.TitleText = fmt.Sprintf("Send %s to %s when this computer is loaded", job.Name, where), uimsg.Make("resources.tune.title.placeLoadedRunner", "job", title, "runner", where)
	default:
		p.Title, p.TitleText = fmt.Sprintf("Send %s to GitHub when this computer is loaded", job.Name), uimsg.Make("resources.tune.title.placeLoaded", "job", title)
	}
	switch {
	case to == PlaceLoaded:
		p.Why = fmt.Sprintf("%s took %s min a run; it waited for a heavy-work slot in %s of its last %s runs (%s min on average).", job.Name, duration, waited, runs, wait)
		p.WhyText = fill(uimsg.Make("resources.tune.why.placeWaits"))
	case job.Runner != "" && waits:
		p.Why = fmt.Sprintf("%s is a machine of the project, online, and no fork's pull request can start a job on it; %s took %s min a run and waited %s min for a heavy-work slot on average (%s of its last %s runs).", job.Runner, job.Name, duration, wait, waited, runs)
		p.WhyText = fill(uimsg.Make("resources.tune.why.placeRunnerWaits", "runner", job.Runner))
	case job.Runner != "":
		p.Why = fmt.Sprintf("%s is a machine of the project, online, and no fork's pull request can start a job on it; %s took %s min a run (last %d runs).", job.Runner, job.Name, duration, stats.Runs)
		p.WhyText = fill(uimsg.Make("resources.tune.why.placeRunner", "runner", job.Runner))
		p.WhyText.Vars["runs"] = ntoa(stats.Runs)
	case waits:
		p.Why = fmt.Sprintf("the repository is public, so GitHub runs it at no cost; %s took %s min a run and waited %s min for a heavy-work slot on average (%s of its last %s runs).", job.Name, duration, wait, waited, runs)
		p.WhyText = fill(uimsg.Make("resources.tune.why.placePublicWaits"))
	default:
		p.Why = fmt.Sprintf("the repository is public, so GitHub runs it at no cost; %s took %s min a run (last %d runs).", job.Name, duration, stats.Runs)
		p.WhyText = fill(uimsg.Make("resources.tune.why.placePublic"))
		p.WhyText.Vars["runs"] = ntoa(stats.Runs)
	}
	if to == PlaceRemote {
		freed := stats.MeanMs + stats.WaitAllMs
		p.GainMs = freed
		p.Gain = fmt.Sprintf("about %d min less per run on this computer.", minutes(freed))
		p.GainText = uimsg.Make("resources.tune.gain.freed", "minutes", itoa(minutes(freed)))
		p.Key, p.KeyText = fmt.Sprintf("-%d min a run", minutes(freed)), uimsg.Make("resources.tune.key.freed", "minutes", itoa(minutes(freed)))
	} else {
		p.GainMs = stats.WaitMeanMs
		p.Gain = fmt.Sprintf("no wait when this computer is loaded (%s min on average, %s of %s runs); it still runs here when a slot is open.", wait, waited, runs)
		p.GainText = fill(uimsg.Make("resources.tune.gain.freedLoaded"))
		p.Key, p.KeyText = fmt.Sprintf("-%s min when loaded", wait), uimsg.Make("resources.tune.key.freedLoaded", "minutes", wait)
	}
	if !free {
		if in.Visibility == "" {
			p.Cost, p.CostText = "the repository's visibility could not be read: GitHub may bill the minutes of its remote runs.", uimsg.Make("resources.tune.cost.billedMaybe")
		} else {
			p.Cost, p.CostText = "GitHub bills the minutes of a private repository's remote runs.", uimsg.Make("resources.tune.cost.billed")
		}
	}
	p.Figures = figuresOf(to, minutes(stats.MeanMs), minutes(stats.WaitMeanMs), tenths(stats.Waited, stats.Recorded))
	return p, true
}
