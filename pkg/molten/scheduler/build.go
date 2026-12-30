// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"slices"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// reading is one look at everything that waits and the order it will start in: the Snapshot, and what explain, propose and
// draft work from. It is made from what the two queues hold now, so the order shown is the order the pickers take.
type reading struct {
	now   time.Time
	prio  Priorities
	mem   Memory
	tasks []Task
	order []Ranked
	eta   map[string]int64
	snap  Snapshot
}

// read looks at the queue. It reads the agent queue and the broker's waiting list, each under its own lock and one after the
// other: what it shows may lag by a request, never contradict itself.
func (s *Scheduler) read() reading {
	now := s.env.Now()
	prio := s.Priorities()
	var aq agentqueue.Snapshot
	lastStart := map[string]int64{}
	if r := s.agentRunner(); r != nil {
		aq = r.Snapshot("")
		lastStart = r.LastStart()
	}
	var res resources.View
	if s.env.Resources != nil {
		res = s.env.Resources()
	}
	var waitingSlots []resources.QueuedView
	if s.env.Broker != nil {
		waitingSlots = s.env.Broker.Waiting()
	}
	var runs []AgentRun
	if s.env.AgentRuns != nil {
		runs = s.env.AgentRuns()
	}
	s.observeAgents(runs, now)

	rd := reading{now: now, prio: prio, mem: s.memory(lastStart)}
	launches := map[string]agentqueue.Row{}
	var agentTasks []Task
	for _, row := range aq.Launches {
		launches[row.Id] = row
		if row.State == agentqueue.StateWaiting {
			agentTasks = append(agentTasks, agentTask(row.Launch, holdsStart(row.Why)))
		}
	}
	slotTasks := s.slotTasks(waitingSlots)
	slotViews := make(map[string]resources.QueuedView, len(waitingSlots))
	for _, v := range waitingSlots {
		slotViews[v.Id] = v
	}
	rd.tasks = append(append([]Task{}, slotTasks...), agentTasks...)
	rd.order = Rank(rd.tasks, prio, rd.mem)
	rd.eta = Estimate(rd.order, s.places(res, runs, now), func(t Task) int64 { return s.runMs(t) })

	snap := Snapshot{At: now.UnixMilli(), Priorities: prio, Running: []RunningRow{}, Waiting: []Row{}, Yours: []Row{}, LongWait: []string{}}
	snap.Room = Room{
		Slots:  RoomPlaces{Max: res.Slots.Max, Ceiling: res.Slots.Ceiling, InUse: res.Slots.InUse, Open: res.Slots.Open, Reason: res.Slots.Reason},
		Agents: RoomAgents{Working: res.Agents.Working, Max: res.Agents.Max, Available: res.Agents.Available, Reason: roomAgentsWhy(res.Agents)},
	}
	for _, h := range append(slices.Clone(res.Slots.Holders), res.Slots.Small.Running...) {
		snap.Running = append(snap.Running, RunningRow{Id: h.Id, Kind: h.Kind, Dir: h.Dir, Ticket: h.Ticket, Agent: h.Agent, Branch: h.Branch,
			Since: h.Since, Over: h.Over, Developer: h.Developer, Finishing: h.Finishing, Small: h.Small})
	}
	for _, row := range aq.Launches {
		switch row.State {
		case agentqueue.StateStarting:
			snap.Running = append(snap.Running, RunningRow{Id: row.Id, Kind: KindAgent, State: agentqueue.StateStarting, Dir: row.Dir, Ticket: row.Ticket,
				Branch: row.Branch, Since: row.ClaimedAt})
		case agentqueue.StateHeld:
			snap.Yours = append(snap.Yours, yoursRow(row))
		}
	}
	for _, r := range rd.order {
		t := r.Task
		out := Row{Id: t.Id, Source: t.Source, Resource: t.Resource, Kind: t.Kind, Dir: t.Dir, Ticket: t.Ticket, Milestone: t.Milestone,
			Position: r.Merged, ResourcePosition: r.Position, Class: r.Class, By: r.By, ClassLabel: r.ClassLabel, Why: r.Why, Developer: t.Developer,
			Finishing: t.Finishing, Pinned: t.Pin > 0, EtaMs: Unknown, Since: t.Since}
		if eta, ok := rd.eta[t.Id]; ok {
			out.EtaMs = eta
		}
		if t.Source == SourceAgentQueue {
			row := launches[t.Id]
			out.Title, out.TicketUrl, out.Provider, out.Branch = row.Title, row.TicketUrl, row.Provider, row.Branch
			out.State, out.Error, out.ErrorCode, out.Tries = row.State, row.Error, row.ErrorCode, row.Tries
			out.Wait, out.WaitingFor = waitCode(row.Why), row.WaitingFor
		} else {
			v := slotViews[t.Id]
			out.Agent, out.Branch = v.Holder.Agent, v.Holder.Branch
			out.TicketUrl = s.ticketUrl(t.Dir, t.Ticket)
			if res.Slots.Reason == resources.ReasonMachineBusy {
				out.Wait = slotWaitWhy(res.Machine)
			}
		}
		snap.Waiting = append(snap.Waiting, out)
	}
	snap.Ask = AskOf(prio, snap.Waiting)
	snap.LongWait = LongWaiting(snap.Waiting, now)
	rd.snap = snap
	return rd
}

// slotWaitWhy is what a run waits for when no second heavy run may start beside another: the load, else the memory (a
// critical pressure, or a warning with no room for one more run). The first heavy run never waits for it.
func slotWaitWhy(m resources.Machine) string {
	if m.Loaded {
		return agentqueue.WhyLoaded
	}
	return agentqueue.WhyMemory
}

// roomAgentsWhy is the code the Queue view words for the room of agents (agentqueue's Why codes): the load or the memory when
// the computer's state refuses an agent, else the limit of the agents at work.
func roomAgentsWhy(a resources.Agents) string {
	switch {
	case a.Reason != resources.ReasonMachineBusy:
		return a.Reason
	case a.Cause == resources.CauseLoad:
		return agentqueue.WhyLoaded
	}
	return agentqueue.WhyMemory
}

// holdsStart: the launch keeps its place in the order but the picker skips it now.
func holdsStart(why string) bool {
	return why == agentqueue.WhyAfter || why == agentqueue.WhyTicket || why == agentqueue.WhyRetry
}

// waitCode is what a waiting launch waits for besides its turn; "" when it waits for its turn only.
func waitCode(why string) string {
	if why == agentqueue.WhyQueue {
		return ""
	}
	return why
}

func yoursRow(row agentqueue.Row) Row {
	return Row{Id: row.Id, Source: SourceAgentQueue, Resource: ResourceAgents, Kind: KindAgent, Dir: row.Dir, Ticket: row.Ticket, Title: row.Title,
		TicketUrl: row.TicketUrl, Milestone: row.Milestone, Provider: row.Provider, Branch: row.Branch, State: row.State, Error: row.Error,
		ErrorCode: row.ErrorCode, Tries: row.Tries, EtaMs: Unknown, Since: row.UpdatedAt, By: ByRest, Locked: false}
}

// runMs is how long a task is expected to run, 0 when nobody can say.
func (s *Scheduler) runMs(t Task) int64 {
	if t.Resource == ResourceAgents {
		return s.agentRunMs()
	}
	if s.env.RunMs == nil {
		return 0
	}
	return s.env.RunMs(t.Kind)
}

// places says when each place of each resource frees, from what runs now and how long that kind of run takes here.
func (s *Scheduler) places(res resources.View, runs []AgentRun, now time.Time) Places {
	var p Places
	// A busy computer starts no heavy run beside another, but the first still starts.
	free := 0
	switch {
	case res.Slots.Open:
		free = max(res.Slots.Ceiling-res.Slots.InUse, 0)
	case res.Slots.InUse == 0:
		free = 1
	}
	for i := 0; i < free; i++ {
		p.Slots = append(p.Slots, 0)
	}
	for _, h := range res.Slots.Holders {
		p.Slots = append(p.Slots, remaining(s.runMs(Task{Resource: ResourceSlot, Kind: h.Kind}), h.Since, now))
	}
	for i := 0; i < res.Agents.Available; i++ {
		p.Agents = append(p.Agents, 0)
	}
	agentMs := s.agentRunMs()
	for _, run := range runs {
		if run.Running {
			p.Agents = append(p.Agents, remaining(agentMs, run.Started, now))
		}
	}
	return p
}

// remaining is when a run that began at since ends, in milliseconds from now: Unknown when no time was learned or the run
// already took longer than the learned time (nobody can say how much longer).
func remaining(ms int64, since int64, now time.Time) int64 {
	if ms <= 0 || since <= 0 {
		return Unknown
	}
	left := ms - (now.UnixMilli() - since)
	if left <= 0 {
		return Unknown
	}
	return left
}

// Snapshot is the queue as the windows and `molten queue list` show it.
func (s *Scheduler) Snapshot() Snapshot {
	snap := s.read().snap
	snap.Proposed = s.shownNow()
	return snap
}
