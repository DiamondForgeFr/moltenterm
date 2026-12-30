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
	"strings"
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
	// ticketRecheck: how often a waiting launch's ticket is read again (it may have been closed meanwhile).
	ticketRecheck = 5 * time.Minute
	// lookTimeout bounds one question to GitHub; the questions are asked outside the pass, so a slow GitHub never holds a
	// start nor a start-now.
	lookTimeout = 30 * time.Second
	// startTimeout bounds one start: a fetch, a worktree and a terminal.
	startTimeout = 3 * time.Minute
	// maxStartsPerPass bounds what one pass starts, whatever the budget says.
	maxStartsPerPass = 8
	// briefKeep: the brief of a launch that left the queue is kept this long (its agent may read it again), then deleted;
	// the briefs folder is swept at most every briefSweepEvery.
	briefKeep       = 72 * time.Hour
	briefSweepEvery = time.Hour

	interruptedText = "MoltenTerm stopped while it was starting this launch, and no terminal of it was found"
	busyText        = "the queue is busy starting a launch: try again in a moment"

	maxUrlBytes = 300
)

// Env is what the queue reaches outside its file; the tests give fakes. Start, Resources, ProjectRoot and Ticket are
// required to start anything; a nil Found, Running, Merged, Notify or Publish does nothing.
type Env struct {
	Store *Store
	// BriefDir holds MoltenTerm's copies of the briefs (the Store's briefDir).
	BriefDir string
	// Resources is what this computer takes now (attention.ResourcesView).
	Resources func() resources.View
	// Start is the launcher (review.Restarter.StartQueued): the worktree, the provider's agent and its brief. An error
	// that is an EnvironmentError is not counted towards MaxTries.
	Start func(ctx context.Context, l Launch) (Started, error)
	// Found looks for the terminal of a launch whose start was interrupted, or failed after its terminal opened (it
	// carries the launch's id).
	Found func(ctx context.Context, l Launch) (Started, bool)
	// Running: the budget counts the agent of this terminal now.
	Running func(blockId string) bool
	// Merged tells whether the ticket a launch follows is done in the project's own repository: a merged pull request of
	// its branch, or the issue closed as completed.
	Merged func(ctx context.Context, dir string, ticket int) (bool, error)
	// Ticket reads the launch's ticket in the project's own repository: a launch starts only for an open issue.
	Ticket func(ctx context.Context, dir string, ticket int) (TicketInfo, error)
	// ProjectRoot is the main checkout of the repository a folder is in.
	ProjectRoot func(ctx context.Context, dir string) (string, error)
	// BranchPattern is the project's naming of a feature branch (workflow.branchNaming.feature), "" for the default.
	BranchPattern func(dir string) string
	// Notify tells the developer that the queue started a launch on its own (no surprise in the UI).
	Notify func(ctx context.Context, l Launch)
	// NotifyAside tells the developer, once, that the queue's file could not be read and where its launches were set
	// aside (FR-MC-057). Only wavesrv's own runner calls it: an agent's `molten agent queue` command never reaches it.
	NotifyAside func(ctx context.Context, a Aside)
	// Lead is the agent of the terminal a token belongs to, with its first name; "" for no named agent. Link keeps that
	// it started the agent of blockId, and answers false while that one has no first name yet: a later pass asks again.
	Lead    func(token string) (blockId string, name string)
	Link    func(leadBlockId string, leadName string, blockId string) bool
	Publish func(Snapshot)
	// Scheduler orders the launches from the developer's priorities (#2986). Nil: Order, the project turns of FR-MC-054.
	Scheduler Scheduler
	Now       func() time.Time
	// Every: how often the loop looks; 0 runs no loop (the tests call Tick).
	Every time.Duration
}

// Runner orders the queue and starts its launches.
type Runner struct {
	env Env
	// pass: one pass of starts at a time (the loop's, a start-now). learning: one round of questions to GitHub at a time,
	// asked outside pass.
	pass     sync.Mutex
	learning sync.Mutex

	lock      sync.Mutex
	resumed   bool
	merged    map[string]look
	tickets   map[string]look
	lastSeen  string
	lastSweep time.Time
	// linked: the started launches whose link to their lead is kept, by id.
	linked map[string]bool
	wake   chan struct{}
}

// look is a GitHub answer and when it was given.
type look struct {
	yes bool
	at  time.Time
}

func MakeRunner(env Env) *Runner {
	if env.Now == nil {
		env.Now = time.Now
	}
	r := &Runner{env: env, merged: map[string]look{}, tickets: map[string]look{}, wake: make(chan struct{}, 1)}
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

// Tick is one pass: what the waiting launches need is looked up on GitHub (outside the pass), then launches interrupted
// by a stop are settled, old started ones dropped, and as many launches started as the budget has room for.
func (r *Runner) Tick(ctx context.Context) {
	r.learn(ctx)
	r.tellAside(ctx)
	if r.env.Scheduler != nil {
		r.env.Scheduler.Tick(ctx)
	}
	r.pass.Lock()
	defer r.pass.Unlock()
	r.resume(ctx)
	r.prune()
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
	r.link()
	r.publishIfBudgetChanged()
}

// link keeps who started the agents of the started launches, once each. An agent gets its first name some seconds after its
// terminal opens, so a started launch is asked again at each pass while it stays in the queue (startedKeep).
func (r *Runner) link() {
	if r.env.Link == nil {
		return
	}
	linked := map[string]bool{}
	for _, l := range r.env.Store.List() {
		if l.State != StateStarted || l.LeadName == "" || l.BlockId == "" {
			continue
		}
		if r.linked[l.Id] || r.env.Link(l.LeadBlockId, l.LeadName, l.BlockId) {
			linked[l.Id] = true
		}
	}
	r.linked = linked
}

// tellAside hands the developer's notification the file the store set aside, the one time the store gives it.
func (r *Runner) tellAside(ctx context.Context) {
	aside, ok := r.env.Store.TakeAside()
	if !ok || r.env.NotifyAside == nil {
		return
	}
	r.env.NotifyAside(ctx, aside)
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
		if started, ok := r.found(ctx, l); ok {
			r.env.Store.MarkStarted(l.Id, started)
			continue
		}
		r.env.Store.FailWith(l.Id, interruptedText, ErrorOther, false)
	}
}

func (r *Runner) found(ctx context.Context, l Launch) (Started, bool) {
	if r.env.Found == nil {
		return Started{}, false
	}
	return r.env.Found(ctx, l)
}

// prune drops the launches started long ago, and later deletes the briefs of the launches that left the queue.
func (r *Runner) prune() {
	dropped, _ := r.env.Store.Prune(startedKeep)
	now := r.env.Now()
	for _, l := range dropped {
		// The brief's age counts from the launch's leaving: its agent may still read it for a while.
		if l.BriefFile != "" {
			os.Chtimes(l.BriefFile, now, now)
		}
	}
	r.lock.Lock()
	due := now.Sub(r.lastSweep) >= briefSweepEvery
	if due {
		r.lastSweep = now
	}
	r.lock.Unlock()
	if due {
		r.sweepBriefs(now)
	}
}

// sweepBriefs deletes the briefs no launch of the queue names that were last touched more than briefKeep ago.
func (r *Runner) sweepBriefs(now time.Time) {
	if r.env.BriefDir == "" {
		return
	}
	entries, err := os.ReadDir(r.env.BriefDir)
	if err != nil {
		return
	}
	named := map[string]bool{}
	for _, l := range r.env.Store.List() {
		named[l.Id+".md"] = true
	}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || named[name] || !strings.HasSuffix(name, ".md") || !ValidId(strings.TrimSuffix(name, ".md")) {
			continue
		}
		info, err := e.Info()
		if err != nil || now.Sub(info.ModTime()) < briefKeep {
			continue
		}
		os.Remove(filepath.Join(r.env.BriefDir, name))
	}
}

func ticketKey(dir string, ticket int) string {
	return fmt.Sprintf("%s#%d", dir, ticket)
}

// ticketUrl is the page GitHub gave for a ticket when it is a web address the window may open, "" otherwise.
func ticketUrl(url string) string {
	url = strings.TrimSpace(url)
	if !strings.HasPrefix(url, "https://") || len(url) > maxUrlBytes || strings.ContainsAny(url, " \t\r\n") {
		return ""
	}
	return url
}

// learn asks GitHub what the waiting launches need: whether their tickets are open issues of the project's repository,
// and whether the tickets they follow are done. Each question is bounded by lookTimeout, and none is asked under pass.
func (r *Runner) learn(ctx context.Context) {
	r.learning.Lock()
	defer r.learning.Unlock()
	launches := r.env.Store.List()
	for _, l := range launches {
		if l.State != StateWaiting {
			continue
		}
		key := ticketKey(l.Dir, l.Ticket)
		if r.stale(r.tickets, key, ticketRecheck, false) && r.env.Ticket != nil {
			lctx, cancel := context.WithTimeout(ctx, lookTimeout)
			info, err := r.env.Ticket(lctx, l.Dir, l.Ticket)
			cancel()
			if err != nil {
				log.Printf("%s the ticket #%d could not be read: %v\n", logPrefix, l.Ticket, err)
			}
			r.remember(r.tickets, key, info.Open && err == nil)
			if err == nil && info.Milestone != l.Milestone {
				r.env.Store.SetMilestone(l.Id, info.Milestone)
			}
			if err == nil && ((l.Title == "" && info.Title != "") || (l.TicketUrl == "" && ticketUrl(info.Url) != "")) {
				title := ""
				if l.Title == "" {
					title = info.Title
				}
				r.env.Store.SetTicket(l.Id, title, ticketUrl(info.Url))
			}
		}
		if l.After <= 0 || r.env.Merged == nil || predecessorQueued(launches, l) {
			continue
		}
		key = ticketKey(l.Dir, l.After)
		if !r.stale(r.merged, key, mergedRecheck, true) {
			continue
		}
		lctx, cancel := context.WithTimeout(ctx, lookTimeout)
		done, err := r.env.Merged(lctx, l.Dir, l.After)
		cancel()
		if err != nil {
			log.Printf("%s the pull request of #%d could not be read: %v\n", logPrefix, l.After, err)
		}
		r.remember(r.merged, key, done && err == nil)
	}
}

// stale: the answer for key is missing or older than every; final: a yes is never asked again.
func (r *Runner) stale(answers map[string]look, key string, every time.Duration, final bool) bool {
	r.lock.Lock()
	defer r.lock.Unlock()
	answer, seen := answers[key]
	if !seen {
		return true
	}
	if final && answer.yes {
		return false
	}
	return r.env.Now().Sub(answer.at) >= every
}

func (r *Runner) remember(answers map[string]look, key string, yes bool) {
	r.lock.Lock()
	defer r.lock.Unlock()
	answers[key] = look{yes: yes, at: r.env.Now()}
}

func (r *Runner) answered(answers map[string]look, key string) bool {
	r.lock.Lock()
	defer r.lock.Unlock()
	return answers[key].yes
}

// ticketOpen: the launch's ticket is an open issue of the project's repository, as the last answer said or, when there is
// none, as GitHub says now (bounded by lookTimeout, never under pass).
func (r *Runner) ticketOpen(ctx context.Context, l Launch) bool {
	key := ticketKey(l.Dir, l.Ticket)
	if r.answered(r.tickets, key) {
		return true
	}
	if r.env.Ticket == nil {
		return false
	}
	lctx, cancel := context.WithTimeout(ctx, lookTimeout)
	defer cancel()
	info, err := r.env.Ticket(lctx, l.Dir, l.Ticket)
	r.remember(r.tickets, key, info.Open && err == nil)
	return info.Open && err == nil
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

// holds says what keeps a waiting launch from starting besides the budget: the ticket it follows, its own ticket, or
// the backoff after a failed start; "" when nothing does.
func (r *Runner) holds(launches []Launch, l Launch) string {
	if l.After > 0 && (predecessorQueued(launches, l) || !r.answered(r.merged, ticketKey(l.Dir, l.After))) {
		return WhyAfter
	}
	if !r.answered(r.tickets, ticketKey(l.Dir, l.Ticket)) {
		return WhyTicket
	}
	if l.RetryAt > r.env.Now().UnixMilli() {
		return WhyRetry
	}
	return ""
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
	if r.env.Scheduler != nil {
		return r.env.Scheduler.Order(waitingOf(launches), r.env.Store.LastStart(), func(l Launch) bool { return r.holds(launches, l) != "" })
	}
	return Order(waitingOf(launches), r.env.Store.LastStart())
}

// waitsForFinishing: a heavy run that finishes work waits for a place, so no launch of its priority or a lower one starts.
func (r *Runner) waitsForFinishing(l Launch) bool {
	return r.env.Scheduler != nil && r.env.Scheduler.Waits(l)
}

// next is the first launch of the order that nothing holds and that was not tried in this pass.
func (r *Runner) next(launches []Launch, tried map[string]bool) (Launch, bool) {
	for _, l := range r.ordered(launches) {
		if !tried[l.Id] && r.holds(launches, l) == "" && !r.waitsForFinishing(l) {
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

// budgetWhy says what holds the launches: the computer's state only when it is a real risk (a critical memory pressure, the
// memory under its floor, an extreme load), never a `warn` pressure or a loaded computer alone (#3066).
func budgetWhy(view resources.View) string {
	if view.Agents.Reason != resources.ReasonMachineBusy {
		return WhyAgentLimit
	}
	if view.Agents.Cause == resources.CauseLoad {
		return WhyLoaded
	}
	return WhyMemory
}

// start claims the launch and hands it to the launcher; true when its agent started. byHand: the developer's start-now,
// which may take a launch held for them; over: started above the budget, on their word. A launch that failed before is
// first looked for among the terminals: a start that failed after its terminal opened is not started a second time.
func (r *Runner) start(ctx context.Context, l Launch, byHand bool, over bool) (Launch, bool) {
	if r.env.Start == nil {
		return l, false
	}
	claimed, ok, err := r.env.Store.Claim(l.Id, byHand, over)
	if err != nil || !ok {
		return claimed, false
	}
	if claimed.Tries > 0 || claimed.Error != "" {
		if started, found := r.found(ctx, claimed); found {
			done, _ := r.env.Store.MarkStarted(l.Id, started)
			return done, true
		}
	}
	sctx, cancel := context.WithTimeout(ctx, startTimeout)
	defer cancel()
	started, err := r.callStart(sctx, claimed)
	if err != nil {
		log.Printf("%s %s (#%d) did not start: %v\n", logPrefix, l.Id, l.Ticket, err)
		var envErr *EnvironmentError
		failed, _ := r.env.Store.FailWith(l.Id, err.Error(), ErrorCodeOf(err), errors.As(err, &envErr))
		return failed, false
	}
	done, err := r.env.Store.MarkStarted(l.Id, started)
	if err != nil {
		log.Printf("%s %s (#%d) started but could not be recorded: %v\n", logPrefix, l.Id, l.Ticket, err)
	}
	if r.env.Scheduler != nil {
		r.env.Scheduler.Started(done)
	}
	if !byHand && r.env.Notify != nil {
		r.env.Notify(ctx, done)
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

// Add queues a launch and wakes the loop; it never waits for the start. A ticket that GitHub says is not an open issue of
// the project's repository is refused; one GitHub cannot be asked about now is queued, and waits for the answer.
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
	url := ""
	milestone := ""
	if r.env.Ticket != nil {
		lctx, cancel := context.WithTimeout(ctx, lookTimeout)
		info, terr := r.env.Ticket(lctx, root, req.Ticket)
		cancel()
		if terr == nil && !info.Open {
			return AddAnswer{}, fmt.Errorf("#%d is not an open issue of this project's repository: the queue starts agents for its open tickets only", req.Ticket)
		}
		if terr == nil {
			r.remember(r.tickets, ticketKey(root, req.Ticket), true)
			url = ticketUrl(info.Url)
			// This read counts as the ticket's look for five minutes: without the milestone here, a launch would be
			// ranked as if its ticket had none until the next look.
			milestone = CleanLine(info.Milestone, maxTitleRunes)
			if title == "" {
				title = CleanLine(info.Title, maxTitleRunes)
			}
		}
	}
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
	leadBlockId, leadName := "", ""
	if req.Token != "" && r.env.Lead != nil {
		leadBlockId, leadName = r.env.Lead(req.Token)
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
		Tier: req.Tier, Branch: branch, Priority: priority, After: req.After, BriefFile: briefFile, TicketUrl: url, Milestone: milestone,
		LeadBlockId: leadBlockId, LeadName: leadName})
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

// Pin keeps the places the developer gave the waiting launches ids by hand (the scheduler's pin, from a window only).
func (r *Runner) Pin(ids []string) (int, error) {
	n, err := r.env.Store.SetPins(ids)
	if err == nil {
		r.Wake()
	}
	return n, err
}

// LastStart is when each project last had a launch started, the turn of the round-robin.
func (r *Runner) LastStart() map[string]int64 {
	return r.env.Store.LastStart()
}

// Starts are the last launches that started, oldest first, as the file kept them across restarts.
func (r *Runner) Starts() []StartRecord {
	return r.env.Store.Starts()
}

// Launches is every launch of the file, as the store keeps them.
func (r *Runner) Launches() []Launch {
	return r.env.Store.List()
}

// Remove drops a launch from the queue, and its brief when no agent was started with it (a started agent's brief is
// deleted briefKeep later).
func (r *Runner) Remove(req IdRequest) (Row, error) {
	if !ValidId(req.Id) {
		return Row{}, ErrNotFound
	}
	l, err := r.env.Store.Remove(req.Id)
	if err != nil {
		return Row{}, err
	}
	if l.BriefFile != "" && filepath.Dir(l.BriefFile) == filepath.Clean(r.env.BriefDir) {
		if l.State == StateStarted {
			now := r.env.Now()
			os.Chtimes(l.BriefFile, now, now)
		} else {
			os.Remove(l.BriefFile)
		}
	}
	r.Wake()
	return Row{Launch: l}, nil
}

// StartNow is the developer's start of one launch from a window (its route admits windows only), whatever the queue's
// order, its --after and its backoff: within the budget at once, above it once they confirmed. A request whose caller
// gave up while a pass ran is not started.
func (r *Runner) StartNow(ctx context.Context, req StartNowRequest) (StartNowAnswer, error) {
	if !ValidId(req.Id) {
		return StartNowAnswer{}, ErrNotFound
	}
	if l, ok := r.env.Store.Get(req.Id); ok && !r.ticketOpen(ctx, l) {
		return StartNowAnswer{Status: StartNowFailed,
			ErrorCode: ErrorTicket,
			Message:   fmt.Sprintf("#%d is not an open issue of this project's repository, or GitHub could not be asked: the queue starts agents for its open tickets only", l.Ticket)}, nil
	}
	r.pass.Lock()
	defer r.pass.Unlock()
	if ctx.Err() != nil {
		return StartNowAnswer{}, errors.New(busyText)
	}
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
		message := after.Error
		if message == "" {
			message = "the launch could not be started"
		}
		return StartNowAnswer{Status: StartNowFailed, Message: message, ErrorCode: after.ErrorCode, Launch: &row}, nil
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
		hold := r.holds(launches, l)
		switch {
		case hold != "":
			row.Why = hold
			if hold == WhyAfter {
				row.WaitingFor = l.After
			}
		case snap.Reason != "":
			row.Why = snap.Reason
			readyAhead++
		case r.waitsForFinishing(l):
			row.Why = WhyFinishing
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
