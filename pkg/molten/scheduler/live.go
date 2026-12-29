// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"context"
	"log"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

const (
	// Event carries the Snapshot after a change of the queue, the places or the priorities, at most once per Debounce.
	Event = "molten:queue"

	// DefaultDebounce is how long changes are gathered into one event.
	DefaultDebounce = 250 * time.Millisecond

	// milestoneRecheck: how long a ticket's milestone is kept before it is read again; milestoneBound bounds the cache.
	milestoneRecheck = 15 * time.Minute
	milestoneBound   = 500
	milestoneTimeout = 30 * time.Second
	// maxAgentRuns is how many ended agent runs the median is taken over.
	maxAgentRuns = 9
	// minAgentRunMs: an agent that ran less says nothing of how long agents run.
	minAgentRunMs = int64(60 * 1000)
)

// AgentRun is what the scheduler needs of an agent at work: its terminal, when its run began, and whether it runs.
type AgentRun struct {
	BlockId string
	Started int64
	Running bool
}

// Env is what the scheduler reaches outside itself; the tests give fakes. Store and Broker are required to order anything.
type Env struct {
	Store  *Store
	Broker *resources.Broker
	// Resources is what this computer takes now; nil reads as no room.
	Resources func() resources.View
	// RunMs is how long a heavy command of a kind runs on this computer (resources.Learner.RunMs), 0 when unknown.
	RunMs func(kind string) int64
	// AgentRuns are the agents at work, for the median of an agent's run (the estimate of an agent's room).
	AgentRuns func() []AgentRun
	// Milestone reads the milestone of a ticket of a project (GitHub): asked outside every lock, once per ticket for a while.
	Milestone func(ctx context.Context, dir string, ticket int) (string, error)
	// Milestones lists the open milestones of a project with their due dates, for Brokk's draft.
	Milestones func(ctx context.Context, dir string) ([]MilestoneDue, error)
	// Repo reads the GitHub repository ("owner/name") of a project from its origin: asked outside every lock, once per project
	// for a while, so that a heavy run's ticket links to its page like a launch's does.
	Repo func(ctx context.Context, dir string) (string, error)
	// Known tells whether a folder is a project MoltenTerm knows: the priorities name only those.
	Known func(dir string) bool
	// Publish sends the Snapshot to the windows.
	Publish func(Snapshot)
	// NotifyAside tells the developer, once, that the priorities' file could not be read.
	NotifyAside func(ctx context.Context, a Aside)
	// NoteProposal tells the notification center what became of a proposal put before the developer (ProposalShown, Gone,
	// Expired), so that one he never opened in Brokk's window is not lost. It opens nothing.
	NoteProposal func(ctx context.Context, n ProposalNotice)
	// Proposer is the first name of the agent whose terminal (a block) called `molten queue propose`, "" when none can be told.
	Proposer func(blockId string) string
	// After runs f once d has passed and returns what stops it; nil uses a timer.
	After func(d time.Duration, f func()) func() bool
	Now   func() time.Time
	// Debounce is how long changes are gathered: 0 is DefaultDebounce.
	Debounce time.Duration
}

// Scheduler is the one scheduler of the agent queue and the heavy-work slots. It holds the developer's priorities, the
// memory the shares and the turns between projects are counted from, and the queue's snapshot.
type Scheduler struct {
	env  Env
	prio atomic.Pointer[Priorities]

	lock   sync.Mutex
	runner *agentqueue.Runner
	agents History
	slots  History
	clock  int64
	// pins are the places the developer gave heavy runs by hand (a wait lives as long as wavesrv: so does its pin).
	pins    map[string]int64
	pending bool
	// shown is the proposal an agent put before the developer, until he answers it (show.go).
	shown *Shown
	// shownId numbers the proposals shown: the timer of one that left must not drop the next one (show.go).
	shownId int64
	// started is when each agent run at work was first seen, and ran the durations of those that ended.
	started map[string]int64
	ran     []int64
	looked  map[string]milestoneLook
	// repos are the GitHub repositories of the projects, for the address of a heavy run's ticket (ticketurl.go).
	repos map[string]repoLook
}

type milestoneLook struct {
	milestone string
	at        time.Time
	inflight  bool
}

// MakeScheduler makes the scheduler and hooks it into the broker: from then on the places are granted in its order. The
// agent queue takes its order from it through Agents.
func MakeScheduler(env Env) *Scheduler {
	if env.Now == nil {
		env.Now = time.Now
	}
	if env.After == nil {
		env.After = func(d time.Duration, f func()) func() bool { return time.AfterFunc(d, f).Stop }
	}
	if env.Debounce == 0 {
		env.Debounce = DefaultDebounce
	}
	s := &Scheduler{env: env, pins: map[string]int64{}, started: map[string]int64{}, looked: map[string]milestoneLook{}, repos: map[string]repoLook{}}
	s.reload()
	if env.Store != nil {
		env.Store.OnChange(func() {
			s.reload()
			s.settleProposal()
			s.wakeAgents()
			s.Changed()
		})
	}
	if env.Broker != nil {
		env.Broker.Use(s.orderSlots, s.slotGranted, s.Changed)
	}
	return s
}

// UseAgents tells the scheduler which agent queue it publishes the snapshot of, and takes from its file the starts it kept: a
// restart of wavesrv must not forget what each priority has had, or every share would count as owed again.
func (s *Scheduler) UseAgents(r *agentqueue.Runner) {
	var kept []agentqueue.StartRecord
	if r != nil {
		kept = r.Starts()
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	s.runner = r
	s.recallStarts(kept)
}

// recallStarts counts the starts the queue's file kept as the oldest of the agent room's history. It does nothing once a start
// was counted: the file and the memory would count the same launch twice.
func (s *Scheduler) recallStarts(kept []agentqueue.StartRecord) {
	if len(s.agents.Starts) > 0 {
		return
	}
	for _, rec := range kept {
		s.clock++
		s.agents.Note(Start{Dir: rec.Dir, Ticket: rec.Ticket, Milestone: rec.Milestone}, s.clock)
	}
}

func (s *Scheduler) agentRunner() *agentqueue.Runner {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.runner
}

func (s *Scheduler) reload() {
	var p Priorities
	if s.env.Store != nil {
		p = s.env.Store.Get()
	}
	if p.Entries == nil {
		p.Entries = []Entry{}
	}
	s.prio.Store(&p)
}

// Priorities are the developer's priorities as they stand.
func (s *Scheduler) Priorities() Priorities {
	return *s.prio.Load()
}

func (s *Scheduler) wakeAgents() {
	if r := s.agentRunner(); r != nil {
		r.Wake()
	}
}

// Changed tells the windows, in one event within Debounce, that the queue, the places or the priorities changed. It never
// blocks: the broker calls it with its lock held.
func (s *Scheduler) Changed() {
	if s.env.Publish == nil {
		return
	}
	if s.setPending(true) {
		return
	}
	s.env.After(s.env.Debounce, s.flush)
}

// setPending says whether a publish was waiting already, and makes it wait or not.
func (s *Scheduler) setPending(pending bool) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	already := s.pending
	s.pending = pending
	return already
}

func (s *Scheduler) flush() {
	defer func() { panichandler.PanicHandler("molten:scheduler:flush", recover()) }()
	s.setPending(false)
	s.env.Publish(s.Snapshot())
}

// Tick is called by the agent queue at the start of each pass (agentqueue.Scheduler): it hands the developer's notification
// the file the store set aside, the one time the store gives it.
func (s *Scheduler) Tick(ctx context.Context) {
	if s.env.Store == nil || s.env.NotifyAside == nil {
		return
	}
	if aside, ok := s.env.Store.TakeAside(); ok {
		s.env.NotifyAside(ctx, aside)
	}
}

// agentMemory is the agent room's history: the starts counted here, the turns of the projects from the queue's own file.
func (s *Scheduler) agentMemory(lastStart map[string]int64) History {
	s.lock.Lock()
	defer s.lock.Unlock()
	rtn := History{Starts: append([]Start{}, s.agents.Starts...), LastStart: make(map[string]int64, len(lastStart))}
	for dir, at := range lastStart {
		rtn.LastStart[dir] = at
	}
	return rtn
}

func (s *Scheduler) slotMemory() History {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.slots.Clone()
}

func (s *Scheduler) memory(lastStart map[string]int64) Memory {
	return Memory{Agents: s.agentMemory(lastStart), Slots: s.slotMemory()}
}

func biasOf(priority string) int {
	switch priority {
	case agentqueue.PriorityHigh:
		return -1
	case agentqueue.PriorityLow:
		return 1
	}
	return 0
}

func agentTask(l agentqueue.Launch, held bool) Task {
	return Task{Id: l.Id, Source: SourceAgentQueue, Resource: ResourceAgents, Kind: KindAgent, Dir: l.Dir, Ticket: l.Ticket, Milestone: l.Milestone,
		Arrival: l.Seq, Pin: l.Pin, Bias: biasOf(l.Priority), After: l.After, Held: held, Since: l.CreatedAt}
}

// Order is the agent queue's order (agentqueue.Scheduler).
func (s *Scheduler) Order(waiting []agentqueue.Launch, lastStart map[string]int64, held func(agentqueue.Launch) bool) []agentqueue.Launch {
	tasks := make([]Task, 0, len(waiting))
	byId := make(map[string]agentqueue.Launch, len(waiting))
	for _, l := range waiting {
		byId[l.Id] = l
		tasks = append(tasks, agentTask(l, held != nil && held(l)))
	}
	if s.Priorities().Empty() && !AnyPin(tasks) {
		return agentqueue.Order(waiting, lastStart)
	}
	ranked := RankResource(tasks, s.Priorities(), s.agentMemory(lastStart))
	rtn := make([]agentqueue.Launch, 0, len(ranked))
	for _, r := range ranked {
		rtn = append(rtn, byId[r.Task.Id])
	}
	return rtn
}

// Waits is the gate (agentqueue.Scheduler).
func (s *Scheduler) Waits(l agentqueue.Launch) bool {
	prio := s.Priorities()
	if prio.Empty() || s.env.Broker == nil {
		return false
	}
	held, _ := HoldsAgents(prio, s.slotTasks(s.env.Broker.Waiting()), agentTask(l, false))
	return held
}

// Started notes the start of a launch (agentqueue.Scheduler).
func (s *Scheduler) Started(l agentqueue.Launch) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.clock++
	s.agents.Note(StartOf(agentTask(l, false)), s.clock)
}

// slotTasks makes tasks of the requests that wait for a place, in the order the broker holds them.
func (s *Scheduler) slotTasks(queue []resources.QueuedView) []Task {
	tasks := make([]Task, 0, len(queue))
	for _, v := range queue {
		h := v.Holder
		tasks = append(tasks, Task{Id: v.Id, Source: SourceSlot, Resource: ResourceSlot, Kind: h.Kind, Dir: h.Dir, Ticket: h.Ticket,
			Milestone: s.milestoneOf(h.Dir, h.Ticket), Developer: v.Developer, Finishing: h.Finishing, Arrival: v.Asked.UnixNano(), Pin: s.pinOf(v.Id),
			Since: v.Asked.UnixMilli()})
	}
	return tasks
}

func (s *Scheduler) pinOf(id string) int64 {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.pins[id]
}

// orderSlots is the broker's order (resources.BrokerConfig.Order). With no priorities it answers nothing, which leaves the
// queue as it was: first come first served, the developer's own runs first.
func (s *Scheduler) orderSlots(queue []resources.QueuedView) []int {
	prio := s.Priorities()
	tasks := s.slotTasks(queue)
	if prio.Empty() && !AnyPin(tasks) {
		return nil
	}
	at := make(map[string]int, len(queue))
	for i, v := range queue {
		at[v.Id] = i
	}
	ranked := RankResource(tasks, prio, s.slotMemory())
	order := make([]int, len(ranked))
	for i, r := range ranked {
		order[i] = at[r.Task.Id]
	}
	return order
}

// slotGranted notes the start of a heavy run (resources.BrokerConfig.OnGrant).
func (s *Scheduler) slotGranted(v resources.QueuedView) {
	m := s.milestoneOf(v.Holder.Dir, v.Holder.Ticket)
	s.lock.Lock()
	defer s.lock.Unlock()
	s.clock++
	s.slots.Note(Start{Dir: v.Holder.Dir, Ticket: v.Holder.Ticket, Milestone: m}, s.clock)
	delete(s.pins, v.Id)
}

// milestoneOf is the milestone of a ticket as the cache knows it, "" when it does not: the answer is asked from GitHub
// outside every lock, and the order is made again when it comes. Called under the broker's lock, it only reads memory.
func (s *Scheduler) milestoneOf(dir string, ticket int) string {
	if dir == "" || ticket <= 0 || !s.Priorities().NamesMilestone() {
		return ""
	}
	milestone, ask := s.knownMilestone(dir, ticket)
	if ask {
		go s.lookMilestone(dir, ticket)
	}
	return milestone
}

// knownMilestone is the cached milestone of a ticket, and whether the cache wants it read again (it then marks the read as
// under way, so that one read runs at a time).
func (s *Scheduler) knownMilestone(dir string, ticket int) (string, bool) {
	key := ticketKey(dir, ticket)
	now := s.env.Now()
	s.lock.Lock()
	defer s.lock.Unlock()
	look, seen := s.looked[key]
	ask := s.env.Milestone != nil && !look.inflight && (!seen || now.Sub(look.at) >= milestoneRecheck)
	if ask {
		look.inflight = true
		if len(s.looked) >= milestoneBound {
			clear(s.looked)
		}
		s.looked[key] = look
	}
	return look.milestone, ask
}

func (s *Scheduler) lookMilestone(dir string, ticket int) {
	defer func() { panichandler.PanicHandler("molten:scheduler:milestone", recover()) }()
	ctx, cancel := context.WithTimeout(context.Background(), milestoneTimeout)
	defer cancel()
	milestone, err := s.env.Milestone(ctx, dir, ticket)
	if err != nil {
		log.Printf("%s the milestone of #%d could not be read: %v\n", logPrefix, ticket, err)
	}
	changed := s.noteMilestone(dir, ticket, milestone, err == nil)
	if changed {
		s.wakeAgents()
		s.Changed()
	}
}

// noteMilestone keeps a ticket's milestone; it says whether the answer is a milestone the priorities may name that the
// order did not know.
func (s *Scheduler) noteMilestone(dir string, ticket int, milestone string, ok bool) bool {
	key := ticketKey(dir, ticket)
	s.lock.Lock()
	defer s.lock.Unlock()
	before := s.looked[key].milestone
	look := milestoneLook{milestone: before, at: s.env.Now()}
	if ok {
		look.milestone = milestone
	}
	s.looked[key] = look
	return ok && milestone != before
}

func ticketKey(dir string, ticket int) string {
	return dir + "#" + strconv.Itoa(ticket)
}

// observeAgents notes how long the agents run: an agent seen running that is not any more ran from its start to now. The
// median of the last runs is how long a room is expected to stay taken.
func (s *Scheduler) observeAgents(runs []AgentRun, now time.Time) {
	seen := map[string]bool{}
	s.lock.Lock()
	defer s.lock.Unlock()
	for _, run := range runs {
		if !run.Running || run.BlockId == "" {
			continue
		}
		seen[run.BlockId] = true
		if _, ok := s.started[run.BlockId]; !ok {
			s.started[run.BlockId] = run.Started
		}
	}
	for block, started := range s.started {
		if seen[block] {
			continue
		}
		delete(s.started, block)
		if ms := now.UnixMilli() - started; started > 0 && ms >= minAgentRunMs {
			s.ran = append(s.ran, ms)
			if len(s.ran) > maxAgentRuns {
				s.ran = append([]int64{}, s.ran[len(s.ran)-maxAgentRuns:]...)
			}
		}
	}
}

func (s *Scheduler) agentRunMs() int64 {
	s.lock.Lock()
	defer s.lock.Unlock()
	return Median(s.ran)
}

// PinSlots gives the heavy runs ids the places the developer put them in by hand, and says which of them still wait.
func (s *Scheduler) PinSlots(ids []string) []string {
	waiting := map[string]bool{}
	if s.env.Broker != nil {
		for _, v := range s.env.Broker.Waiting() {
			waiting[v.Id] = true
		}
	}
	pinned := s.pinWaiting(ids, waiting)
	s.Changed()
	return pinned
}

func (s *Scheduler) pinWaiting(ids []string, waiting map[string]bool) []string {
	s.lock.Lock()
	defer s.lock.Unlock()
	var pinned []string
	for i, id := range ids {
		if waiting[id] {
			s.pins[id] = int64(i + 1)
			pinned = append(pinned, id)
		}
	}
	return pinned
}
