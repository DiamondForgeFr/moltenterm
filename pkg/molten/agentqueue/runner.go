// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentchoice"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

const (
	logPrefix = "molten: agentqueue:"

	// DefaultEvery is how often the queue looks at the budget while a launch waits; a change of the queue looks at once.
	DefaultEvery = 30 * time.Second
	// startGrace: a launch started this recently whose agent the budget does not count yet still takes an agent's place,
	// so one free place never starts several launches before their agents report.
	startGrace = 3 * time.Minute
	// startedKeep: a started launch stays in the Snapshot this long, for the window's transition to the agent's card.
	startedKeep = 10 * time.Minute
	// mergedRecheck: how often the pull request of a ticket a launch follows is looked for.
	mergedRecheck = 2 * time.Minute
	// startTimeout bounds one start: a fetch, a worktree and a terminal.
	startTimeout = 3 * time.Minute
	// maxStartsPerPass bounds what one pass starts, whatever the budget says.
	maxStartsPerPass = 8

	interruptedText = "MoltenTerm stopped while it was starting this launch, and no terminal of it was found"
	agentStartText  = "an agent never starts a queued launch itself: MoltenTerm starts it when this computer has room, " +
		"and only the developer starts one above the budget"
)

// Env is what the queue reaches outside its file; the tests give fakes. Start, Resources and ProjectRoot are required to
// start anything; a nil Found, Running, Merged, Title, IsAgent or Publish does nothing.
type Env struct {
	Store *Store
	// BriefDir holds MoltenTerm's copies of the briefs.
	BriefDir string
	// Resources is what this computer takes now (attention.ResourcesView).
	Resources func() resources.View
	// Start is the launcher (review.Restarter.StartQueued): the worktree, the provider's agent and its brief.
	Start func(ctx context.Context, l Launch) (Started, error)
	// Found looks for the terminal of a launch whose start was interrupted (it carries the launch's id).
	Found func(ctx context.Context, l Launch) (Started, bool)
	// Running: the budget counts the agent of this terminal now.
	Running func(blockId string) bool
	// Merged tells whether the ticket has a merged pull request in the project.
	Merged func(ctx context.Context, dir string, ticket int) (bool, error)
	// Title is the ticket's title.
	Title func(ctx context.Context, dir string, ticket int) (string, error)
	// ProjectRoot is the main checkout of the repository a folder is in.
	ProjectRoot func(ctx context.Context, dir string) (string, error)
	// BranchPattern is the project's naming of a feature branch (workflow.branchNaming.feature), "" for the default.
	BranchPattern func(dir string) string
	// IsAgent: an agent runs in this terminal (start-now is the developer's only).
	IsAgent func(blockId string) bool
	Publish func(Snapshot)
	Now     func() time.Time
	// Every: how often the loop looks; 0 runs no loop (the tests call Tick).
	Every time.Duration
}

// Runner orders the queue and starts its launches.
type Runner struct {
	env Env
	// pass: one pass over the queue at a time (the loop's, a start-now).
	pass sync.Mutex

	lock     sync.Mutex
	resumed  bool
	merged   map[string]mergedLook
	asked    map[string]bool
	lastSeen string
	wake     chan struct{}
}

type mergedLook struct {
	done bool
	at   time.Time
}

func MakeRunner(env Env) *Runner {
	if env.Now == nil {
		env.Now = time.Now
	}
	r := &Runner{env: env, merged: map[string]mergedLook{}, asked: map[string]bool{}, wake: make(chan struct{}, 1)}
	if env.Store != nil {
		env.Store.OnChange(r.publish)
	}
	return r
}

func newId() string {
	b := make([]byte, 5)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("q%010x", time.Now().UnixNano()&0xffffffffff)
	}
	return "q" + hex.EncodeToString(b)
}

// Wake asks the loop for a pass now.
func (r *Runner) Wake() {
	select {
	case r.wake <- struct{}{}:
	default:
	}
}

// Run starts the loop: a pass every Every while something is in the queue, and at each Wake.
func (r *Runner) Run() {
	if r.env.Every <= 0 {
		return
	}
	go func() {
		defer func() { panichandler.PanicHandler("molten:agentqueue:loop", recover()) }()
		ticker := time.NewTicker(r.env.Every)
		defer ticker.Stop()
		r.safeTick()
		for {
			select {
			case <-ticker.C:
			case <-r.wake:
			}
			if r.hasWork() {
				r.safeTick()
			}
		}
	}()
}

func (r *Runner) safeTick() {
	defer func() { panichandler.PanicHandler("molten:agentqueue:tick", recover()) }()
	r.Tick(context.Background())
}

func (r *Runner) hasWork() bool {
	for _, l := range r.env.Store.List() {
		if l.State != StateHeld {
			return true
		}
	}
	return false
}

// Tick is one pass: launches interrupted by a stop are settled, old started ones dropped, what the waiting ones need
// looked up, then as many launches started as the budget has room for.
func (r *Runner) Tick(ctx context.Context) {
	r.pass.Lock()
	defer r.pass.Unlock()
	r.resume(ctx)
	r.env.Store.Prune(startedKeep)
	r.learn(ctx)
	tried := map[string]bool{}
	for i := 0; i < maxStartsPerPass; i++ {
		launches := r.env.Store.List()
		next, ok := r.next(launches, tried)
		if !ok {
			break
		}
		if room, _ := r.room(launches); room <= 0 {
			break
		}
		tried[next.Id] = true
		r.start(ctx, next, false, false)
	}
	r.publishIfBudgetChanged()
}

// resume settles, once, the launches a stop of MoltenTerm left claimed: one whose terminal is there started; any other
// is a failed try, back in the queue.
func (r *Runner) resume(ctx context.Context) {
	r.lock.Lock()
	done := r.resumed
	r.resumed = true
	r.lock.Unlock()
	if done {
		return
	}
	for _, l := range r.env.Store.List() {
		if l.State != StateStarting {
			continue
		}
		if r.env.Found != nil {
			if started, ok := r.env.Found(ctx, l); ok {
				r.env.Store.MarkStarted(l.Id, started)
				continue
			}
		}
		r.env.Store.Fail(l.Id, interruptedText)
	}
}

func mergedKey(dir string, ticket int) string {
	return fmt.Sprintf("%s#%d", dir, ticket)
}

// learn looks up what the waiting launches need: whether the tickets they follow merged, and their titles.
func (r *Runner) learn(ctx context.Context) {
	launches := r.env.Store.List()
	for _, l := range launches {
		if l.State != StateWaiting {
			continue
		}
		if l.Title == "" && r.env.Title != nil && r.firstAsk(l.Id) {
			if title, err := r.env.Title(ctx, l.Dir, l.Ticket); err == nil && title != "" {
				r.env.Store.SetTitle(l.Id, title)
			}
		}
		if l.After <= 0 || r.env.Merged == nil || predecessorQueued(launches, l) {
			continue
		}
		key := mergedKey(l.Dir, l.After)
		r.lock.Lock()
		look, seen := r.merged[key]
		r.lock.Unlock()
		if seen && (look.done || r.env.Now().Sub(look.at) < mergedRecheck) {
			continue
		}
		done, err := r.env.Merged(ctx, l.Dir, l.After)
		if err != nil {
			log.Printf("%s the pull request of #%d could not be read: %v\n", logPrefix, l.After, err)
		}
		r.lock.Lock()
		r.merged[key] = mergedLook{done: done && err == nil, at: r.env.Now()}
		r.lock.Unlock()
	}
}

func (r *Runner) firstAsk(id string) bool {
	r.lock.Lock()
	defer r.lock.Unlock()
	if r.asked[id] {
		return false
	}
	r.asked[id] = true
	return true
}

// predecessorQueued: the ticket the launch follows has a launch of its own in the project's queue, not started yet.
func predecessorQueued(launches []Launch, l Launch) bool {
	for _, other := range launches {
		if other.Dir == l.Dir && other.Ticket == l.After && queued(other) {
			return true
		}
	}
	return false
}

// ready: nothing the launch follows holds it.
func (r *Runner) ready(launches []Launch, l Launch) bool {
	if l.After <= 0 {
		return true
	}
	if predecessorQueued(launches, l) {
		return false
	}
	r.lock.Lock()
	defer r.lock.Unlock()
	return r.merged[mergedKey(l.Dir, l.After)].done
}

func waitingOf(launches []Launch) []Launch {
	var rtn []Launch
	for _, l := range launches {
		if l.State == StateWaiting {
			rtn = append(rtn, l)
		}
	}
	return rtn
}

func (r *Runner) ordered(launches []Launch) []Launch {
	return Order(waitingOf(launches), r.env.Store.LastStart())
}

// next is the first launch of the order that is ready and not tried in this pass.
func (r *Runner) next(launches []Launch, tried map[string]bool) (Launch, bool) {
	for _, l := range r.ordered(launches) {
		if !tried[l.Id] && r.ready(launches, l) {
			return l, true
		}
	}
	return Launch{}, false
}

// room is how many launches may start now: the agents the budget lets start, less the launches being started and those
// started whose agent it does not count yet. When there is none, why says what holds them.
func (r *Runner) room(launches []Launch) (int, string) {
	if r.env.Resources == nil {
		return 0, WhyLoaded
	}
	view := r.env.Resources()
	pending := 0
	now := r.env.Now().UnixMilli()
	for _, l := range launches {
		switch {
		case l.State == StateStarting:
			pending++
		case l.State == StateStarted && now-l.StartedAt < startGrace.Milliseconds():
			if l.BlockId == "" || r.env.Running == nil || !r.env.Running(l.BlockId) {
				pending++
			}
		}
	}
	room := view.Agents.Available - pending
	if room > 0 {
		return room, ""
	}
	return room, budgetWhy(view)
}

func budgetWhy(view resources.View) string {
	if view.Agents.Reason == resources.ReasonMachineBusy || !view.Slots.Open {
		if view.Machine.Pressure == resources.PressureWarn || view.Machine.Pressure == resources.PressureCritical {
			return WhyMemory
		}
		return WhyLoaded
	}
	return WhyAgentLimit
}

// start claims the launch and hands it to the launcher; true when its agent started. byHand: the developer's start-now,
// which may take a launch held for them; over: started above the budget, on their word.
func (r *Runner) start(ctx context.Context, l Launch, byHand bool, over bool) (Launch, bool) {
	if r.env.Start == nil {
		return l, false
	}
	claimed, ok, err := r.env.Store.Claim(l.Id, byHand, over)
	if err != nil || !ok {
		return claimed, false
	}
	sctx, cancel := context.WithTimeout(ctx, startTimeout)
	defer cancel()
	started, err := r.callStart(sctx, claimed)
	if err != nil {
		log.Printf("%s %s (#%d) did not start: %v\n", logPrefix, l.Id, l.Ticket, err)
		failed, _ := r.env.Store.Fail(l.Id, err.Error())
		return failed, false
	}
	done, err := r.env.Store.MarkStarted(l.Id, started)
	if err != nil {
		log.Printf("%s %s (#%d) started but could not be recorded: %v\n", logPrefix, l.Id, l.Ticket, err)
	}
	return done, true
}

// callStart runs the launcher; a panic in it is a failed start, never a launch left claimed for ever.
func (r *Runner) callStart(ctx context.Context, l Launch) (started Started, err error) {
	defer func() {
		if p := recover(); p != nil {
			panichandler.PanicHandler("molten:agentqueue:start", p)
			err = fmt.Errorf("the launcher failed: %v", p)
		}
	}()
	return r.env.Start(ctx, l)
}

// Add queues a launch and wakes the loop; it never waits for the start.
func (r *Runner) Add(ctx context.Context, req AddRequest) (AddAnswer, error) {
	if err := req.check(); err != nil {
		return AddAnswer{}, err
	}
	if !agentchoice.IsSupported(req.Provider) {
		return AddAnswer{}, fmt.Errorf("--provider must be one of %v", agentchoice.Supported)
	}
	if r.env.ProjectRoot == nil {
		return AddAnswer{}, errors.New("MoltenTerm cannot read projects here")
	}
	root, err := r.env.ProjectRoot(ctx, req.Dir)
	if err != nil {
		return AddAnswer{}, err
	}
	title := CleanLine(req.Title, maxTitleRunes)
	branch := req.Branch
	if branch == "" {
		pattern := ""
		if r.env.BranchPattern != nil {
			pattern = r.env.BranchPattern(root)
		}
		branch = DefaultBranch(pattern, req.Ticket, title)
	}
	priority := req.Priority
	if priority == "" {
		priority = PriorityNormal
	}
	id := newId()
	briefFile := filepath.Join(r.env.BriefDir, id+".md")
	if err := os.MkdirAll(r.env.BriefDir, 0700); err != nil {
		return AddAnswer{}, err
	}
	if err := os.WriteFile(briefFile, []byte(req.Brief), 0600); err != nil {
		return AddAnswer{}, fmt.Errorf("the brief could not be kept: %w", err)
	}
	l, err := r.env.Store.Insert(Launch{Id: id, Dir: root, Ticket: req.Ticket, Title: title, Provider: req.Provider, Route: req.Route,
		Tier: req.Tier, Branch: branch, Priority: priority, After: req.After, BriefFile: briefFile})
	if err != nil {
		os.Remove(briefFile)
		return AddAnswer{}, err
	}
	r.Wake()
	row := r.rowOf(l.Id, false)
	return AddAnswer{Id: l.Id, Position: row.Position, ProjectPosition: row.ProjectPosition, Launch: row}, nil
}

// Move moves a waiting launch in its project's queue.
func (r *Runner) Move(req MoveRequest) (Row, error) {
	if !ValidId(req.Id) {
		return Row{}, ErrNotFound
	}
	if _, err := r.env.Store.Move(req.Id, req.Where); err != nil {
		return Row{}, err
	}
	r.Wake()
	return r.rowOf(req.Id, false), nil
}

// Remove drops a launch from the queue, and its brief when no agent was started with it.
func (r *Runner) Remove(req IdRequest) (Row, error) {
	if !ValidId(req.Id) {
		return Row{}, ErrNotFound
	}
	l, err := r.env.Store.Remove(req.Id)
	if err != nil {
		return Row{}, err
	}
	if l.State != StateStarted && l.BriefFile != "" && filepath.Dir(l.BriefFile) == filepath.Clean(r.env.BriefDir) {
		os.Remove(l.BriefFile)
	}
	r.Wake()
	return Row{Launch: l}, nil
}

// StartNow is the developer's start of one launch, whatever the queue's order and its --after: within the budget at once,
// above it once they confirmed. An agent's terminal is refused: an agent never starts a queued launch itself.
func (r *Runner) StartNow(ctx context.Context, caller string, req StartNowRequest) (StartNowAnswer, error) {
	if caller != "" && r.env.IsAgent != nil && r.env.IsAgent(caller) {
		return StartNowAnswer{}, errors.New(agentStartText)
	}
	if !ValidId(req.Id) {
		return StartNowAnswer{}, ErrNotFound
	}
	r.pass.Lock()
	defer r.pass.Unlock()
	r.resume(ctx)
	launches := r.env.Store.List()
	l, ok := r.env.Store.Get(req.Id)
	if !ok {
		return StartNowAnswer{}, ErrNotFound
	}
	switch l.State {
	case StateStarting:
		return StartNowAnswer{}, ErrStarting
	case StateStarted:
		row := r.rowOf(l.Id, false)
		return StartNowAnswer{Status: StartNowFailed, Message: "the launch has started already", Launch: &row}, nil
	}
	room, why := r.room(launches)
	over := room <= 0
	if over && !req.Confirmed {
		row := r.rowOf(l.Id, true)
		return StartNowAnswer{Status: StartNowConfirm, Reason: why, Launch: &row,
			Message: fmt.Sprintf("this computer has no room for another agent (%s): starting this launch now goes past its budget and slows everything at work", why)}, nil
	}
	after, started := r.start(ctx, l, true, over)
	row := r.rowOf(after.Id, false)
	if !started {
		return StartNowAnswer{Status: StartNowFailed, Message: after.Error, Launch: &row}, nil
	}
	return StartNowAnswer{Status: StartNowStarted, Launch: &row}, nil
}

// rowOf is the launch's row of the Snapshot; budget: read the budget for its why (a reading of the computer).
func (r *Runner) rowOf(id string, budget bool) Row {
	for _, row := range r.snapshot("", budget).Launches {
		if row.Id == id {
			return row
		}
	}
	return Row{}
}

// Snapshot is the queue as the windows and `molten agent queue list` show it, of one project when dir is set.
func (r *Runner) Snapshot(dir string) Snapshot {
	return r.snapshot(dir, true)
}

func (r *Runner) snapshot(dir string, budget bool) Snapshot {
	launches := r.env.Store.List()
	snap := Snapshot{At: r.env.Now().UnixMilli(), Launches: []Row{}}
	ordered := r.ordered(launches)
	room := 0
	if budget && len(ordered) > 0 {
		room, snap.Reason = r.room(launches)
		snap.Available = max(room, 0)
	}
	perProject := map[string]int{}
	readyAhead := 0
	for i, l := range ordered {
		perProject[l.Dir]++
		row := Row{Launch: l, Position: i + 1, ProjectPosition: perProject[l.Dir]}
		switch {
		case !r.ready(launches, l):
			row.Why, row.WaitingFor = WhyAfter, l.After
		case snap.Reason != "":
			row.Why = snap.Reason
			readyAhead++
		default:
			if !budget || readyAhead >= room {
				row.Why = WhyQueue
			}
			readyAhead++
		}
		snap.Launches = append(snap.Launches, row)
	}
	var rest []Launch
	for _, l := range launches {
		if l.State != StateWaiting {
			rest = append(rest, l)
		}
	}
	sort.SliceStable(rest, func(i, j int) bool { return stateRank(rest[i].State) < stateRank(rest[j].State) })
	for _, l := range rest {
		row := Row{Launch: l}
		switch l.State {
		case StateStarting:
			row.Why = WhyStarting
		case StateHeld:
			row.Why = WhyFailed
		}
		snap.Launches = append(snap.Launches, row)
	}
	if dir == "" {
		return snap
	}
	kept := snap.Launches[:0:0]
	for _, row := range snap.Launches {
		if row.Dir == filepath.Clean(dir) {
			kept = append(kept, row)
		}
	}
	snap.Launches = kept
	return snap
}

func stateRank(state string) int {
	switch state {
	case StateStarting:
		return 0
	case StateHeld:
		return 1
	}
	return 2
}

func (r *Runner) publish() {
	if r.env.Publish == nil {
		return
	}
	snap := r.Snapshot("")
	r.lock.Lock()
	r.lastSeen = budgetKey(snap)
	r.lock.Unlock()
	r.env.Publish(snap)
}

func budgetKey(snap Snapshot) string {
	return fmt.Sprintf("%d/%s", snap.Available, snap.Reason)
}

// publishIfBudgetChanged tells the windows when the budget changed what the waiting launches wait for, though the queue
// did not change.
func (r *Runner) publishIfBudgetChanged() {
	if r.env.Publish == nil || len(waitingOf(r.env.Store.List())) == 0 {
		return
	}
	snap := r.Snapshot("")
	r.lock.Lock()
	same := r.lastSeen == budgetKey(snap)
	r.lastSeen = budgetKey(snap)
	r.lock.Unlock()
	if !same {
		r.env.Publish(snap)
	}
}
