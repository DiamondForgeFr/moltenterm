// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"fmt"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The budget of this computer's heavy work (FR-SHELL-161): how many heavy runs go side by side, how many cores are kept
// for the developer's own apps and how many agents work at once. A change is proposed from what the runs read of the
// machine, never from the formula alone, and only over MinRuns runs that read it; the runs taken before an earlier answer
// to the same proposal are left out, since they say nothing of the budget that answer made. The number a proposal writes is
// the one of the recomputed proposal, never one a caller sends.

// answeredSince is the runs that started after the developer applied the proposal, all of them when it was not applied.
func answeredSince(in Inputs, id string) []Run {
	mark, ok := in.Marks[id]
	if !ok || mark.State != StateApplied {
		return in.Runs
	}
	return since(in.Runs, mark.At)
}

func budgetProposals(in Inputs) []Proposal {
	var rtn []Proposal
	for _, one := range []func(Inputs) (Proposal, bool){slotsLower, slotsRaise, coresKept, agentsAuto} {
		if p, ok := one(in); ok {
			rtn = append(rtn, p)
		}
	}
	return rtn
}

func slotsLower(in Inputs) (Proposal, bool) {
	view := in.Budget
	l := loadOf(answeredSince(in, IdSlots))
	if view.Slots.Max < 2 || l.Known < MinRuns || !mostOf(l.Pressured, l.Known) || !mostOf(l.Side, l.Pressured) {
		return Proposal{}, false
	}
	after := int64(view.Slots.Max - 1)
	p := Proposal{Id: IdSlots, Band: BandBudget, Kind: KindSlots, Setting: "slots", Before: int64(view.Slots.Max), After: after}
	p.Title, p.TitleText = fmt.Sprintf("Lower the heavy-work slots to %d", after), uimsg.Make("resources.tune.title.slots", "slots", itoa(after))
	pressured := fmt.Sprintf("memory was under pressure in %d of the last %d runs (%d %%), in %d of them while two or more heavy runs went side by side.", l.Pressured, l.Known, percent(l.Pressured, l.Known), l.Side)
	p.Why = pressured
	p.WhyText = uimsg.Make("resources.tune.why.slotsSide", "pressured", ntoa(l.Pressured), "runs", ntoa(l.Known), "percent", ntoa(percent(l.Pressured, l.Known)), "side", ntoa(l.Side))
	p.Gain = fmt.Sprintf("%d of those %d runs had two or more heavy runs side by side: with at most %d at a time, fewer can.", l.Side, l.Pressured, after)
	p.GainText = uimsg.Make("resources.tune.gain.slots", "side", ntoa(l.Side), "pressured", ntoa(l.Pressured), "slots", itoa(after))
	p.Cost = fmt.Sprintf("a second run waits for the first: %d of the last %d runs had two side by side.", l.Overlap, l.Looks)
	p.CostText = uimsg.Make("resources.tune.cost.slots", "overlap", ntoa(l.Overlap), "runs", ntoa(l.Looks))
	p.Key, p.KeyText = fmt.Sprintf("%d %% of runs under pressure", percent(l.Pressured, l.Known)), uimsg.Make("resources.tune.key.pressure", "percent", ntoa(percent(l.Pressured, l.Known)))
	p.GainMs = int64(percent(l.Pressured, l.Known))
	p.Figures = figuresOf(view.Slots.Max, tenths(l.Pressured, l.Known), tenths(l.Side, l.Pressured))
	return p, true
}

func slotsRaise(in Inputs) (Proposal, bool) {
	view := in.Budget
	runs := answeredSince(in, IdSlots)
	l := loadOf(runs)
	if !view.Machine.Known || view.Slots.Max >= resources.MaxSettingSlots || l.Known < MinRuns || l.Pressured > 0 || l.Loaded > 0 {
		return Proposal{}, false
	}
	var recorded, waited int
	var waits int64
	for _, run := range runs {
		recordedHere, waitedHere, longest := false, false, int64(0)
		for _, one := range run.Jobs {
			if one.WaitedMs < 0 {
				continue
			}
			recordedHere = true
			if one.WaitedMs >= WaitFloorMs {
				waitedHere = true
				longest = max(longest, one.WaitedMs)
			}
		}
		if recordedHere {
			recorded++
		}
		if waitedHere {
			waited++
			waits += longest
		}
	}
	if recorded < MinRuns || !mostOf(waited, recorded) {
		return Proposal{}, false
	}
	after := view.Slots.Max + 1
	heavyCores := max(view.Machine.Cores-view.Reserve.Cores, 0)
	threadsNow, threadsAfter := max(heavyCores/view.Slots.Max, resources.MinThreads), heavyCores/after
	byMem := (view.Machine.MemTotal - view.Reserve.Mem) / resources.MemPerSlot
	if threadsAfter < resources.MinThreads || int64(after) > byMem {
		return Proposal{}, false
	}
	wait := waits / int64(waited)
	p := Proposal{Id: IdSlots, Band: BandBudget, Kind: KindSlots, Setting: "slots", Before: int64(view.Slots.Max), After: int64(after)}
	p.Title, p.TitleText = fmt.Sprintf("Raise the heavy-work slots to %d", after), uimsg.Make("resources.tune.title.slotsRaise", "slots", ntoa(after))
	p.Why = fmt.Sprintf("a job waited for a heavy-work place in %d of the last %d runs (%d min on average) while this computer was calm in every run.", waited, recorded, minutes(wait))
	p.WhyText = uimsg.Make("resources.tune.why.slotsRaise", "waited", ntoa(waited), "runs", ntoa(recorded), "wait", itoa(minutes(wait)))
	p.Gain = fmt.Sprintf("up to %d min less for each run that waited.", minutes(wait))
	p.GainText = uimsg.Make("resources.tune.gain.slotsRaise", "wait", itoa(minutes(wait)))
	p.Cost = fmt.Sprintf("each heavy run gets %d cores instead of %d.", threadsAfter, threadsNow)
	p.CostText = uimsg.Make("resources.tune.cost.slotsRaise", "before", ntoa(threadsNow), "after", ntoa(threadsAfter))
	p.Key, p.KeyText = fmt.Sprintf("waited in %d of %d runs", waited, recorded), uimsg.Make("resources.tune.key.waits", "waited", ntoa(waited), "runs", ntoa(recorded))
	p.GainMs = wait
	p.Figures = figuresOf(view.Slots.Max, tenths(waited, recorded), minutes(wait))
	return p, true
}

func coresKept(in Inputs) (Proposal, bool) {
	view := in.Budget
	l := loadOf(answeredSince(in, IdCores))
	before := view.Reserve.Cores
	after := before + 1
	if !view.Machine.Known || l.Looks < MinRuns || !mostOf(l.Loaded, l.Looks) || after > resources.MaxSettingReserveCores || view.Machine.Cores-after < resources.MinThreads {
		return Proposal{}, false
	}
	heavyBefore, heavyAfter := view.Machine.Cores-before, view.Machine.Cores-after
	p := Proposal{Id: IdCores, Band: BandBudget, Kind: KindCores, Setting: "reservecores", Before: int64(before), After: int64(after)}
	p.Title, p.TitleText = fmt.Sprintf("Keep %d cores for you instead of %d", after, before), uimsg.Make("resources.tune.title.cores", "cores", ntoa(after), "before", ntoa(before))
	p.Why = fmt.Sprintf("this computer was loaded in %d of the last %d runs, up to %s per core.", l.Loaded, l.Looks, oneDecimal(l.PerCore))
	p.WhyText = uimsg.Make("resources.tune.why.cores", "loaded", ntoa(l.Loaded), "runs", ntoa(l.Looks), "load", oneDecimal(l.PerCore))
	p.Gain = fmt.Sprintf("%d cores stay free for your own apps during heavy work (now %d).", after, before)
	p.GainText = uimsg.Make("resources.tune.gain.cores", "cores", ntoa(after), "before", ntoa(before))
	p.Cost = fmt.Sprintf("heavy work gets %d cores instead of %d.", heavyAfter, heavyBefore)
	p.CostText = uimsg.Make("resources.tune.cost.cores", "after", ntoa(heavyAfter), "before", ntoa(heavyBefore))
	p.Key, p.KeyText = fmt.Sprintf("%d %% of runs loaded", percent(l.Loaded, l.Looks)), uimsg.Make("resources.tune.key.loaded", "percent", ntoa(percent(l.Loaded, l.Looks)))
	p.GainMs = int64(percent(l.Loaded, l.Looks))
	p.Figures = figuresOf(before, tenths(l.Loaded, l.Looks))
	return p, true
}

// agentsAuto: the developer set more agents than this computer's memory is worked out to take, and memory was under
// pressure in most runs. Applying it takes the number away, so that the budget works it out again with what the agents were
// measured to take.
func agentsAuto(in Inputs) (Proposal, bool) {
	view := in.Budget
	set := view.Settings.Agents
	l := loadOf(answeredSince(in, IdAgents))
	if !set.Set || set.Value <= set.Auto || set.Auto < 1 || l.Known < MinRuns || !mostOf(l.Pressured, l.Known) {
		return Proposal{}, false
	}
	p := Proposal{Id: IdAgents, Band: BandBudget, Kind: KindAgents, Setting: "agents", Before: set.Value, After: set.Auto}
	p.Title, p.TitleText = "Let the number of agents be worked out again", uimsg.Make("resources.tune.title.agents")
	mem := gigabytes(view.Agents.PerMem)
	p.Why = fmt.Sprintf("you set %d agents, worked out it is %d (an agent takes %s GB here), and memory was under pressure in %d of the last %d runs.", set.Value, set.Auto, mem, l.Pressured, l.Known)
	p.WhyText = uimsg.Make("resources.tune.why.agents", "value", itoa(set.Value), "auto", itoa(set.Auto), "mem", mem, "pressured", ntoa(l.Pressured), "runs", ntoa(l.Known))
	p.Gain = fmt.Sprintf("the agents fit this computer's memory again: %d at most.", set.Auto)
	p.GainText = uimsg.Make("resources.tune.gain.agents", "auto", itoa(set.Auto))
	p.Cost = fmt.Sprintf("fewer agents at once: %d become %d.", set.Value, set.Auto)
	p.CostText = uimsg.Make("resources.tune.cost.agents", "value", itoa(set.Value), "auto", itoa(set.Auto))
	p.Key, p.KeyText = fmt.Sprintf("%d %% of runs under pressure", percent(l.Pressured, l.Known)), uimsg.Make("resources.tune.key.pressure", "percent", ntoa(percent(l.Pressured, l.Known)))
	p.GainMs = int64(percent(l.Pressured, l.Known))
	p.Figures = figuresOf(set.Value, tenths(l.Pressured, l.Known))
	return p, true
}
