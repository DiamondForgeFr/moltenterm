// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"context"
	"encoding/json"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// rig is the agent queue on the bench: a real runner and store, a launcher that only records, and the room for agents the
// test sets. The runner takes its order from the bench's scheduler, which orders the broker's places too.
type rig struct {
	*bench
	alpha, bravo, charlie string
	queue                 *agentqueue.Store
	runner                *agentqueue.Runner

	startLock sync.Mutex
	started   []string
}

func makeRig(t *testing.T) *rig {
	t.Helper()
	b := makeBench(t, 1)
	dir := t.TempDir()
	r := &rig{bench: b, alpha: filepath.Join(dir, "alpha"), bravo: filepath.Join(dir, "bravo"), charlie: filepath.Join(dir, "charlie")}
	for _, project := range []string{r.alpha, r.bravo, r.charlie} {
		b.known[project] = true
	}
	r.queue = agentqueue.MakeStore(filepath.Join(dir, "queue", "queue.json"), filepath.Join(dir, "queue", "briefs"))
	r.queue.UseClock(func() time.Time { return storeClock })
	r.runner = agentqueue.MakeRunner(agentqueue.Env{
		Store:     r.queue,
		BriefDir:  filepath.Join(dir, "queue", "briefs"),
		Resources: func() resources.View { return b.view },
		Start: func(ctx context.Context, l agentqueue.Launch) (agentqueue.Started, error) {
			r.startLock.Lock()
			defer r.startLock.Unlock()
			r.started = append(r.started, l.Id)
			r.room(r.view.Agents.Available - 1)
			r.view.Agents.Working++
			return agentqueue.Started{WorkspaceId: "ws", TabId: "tab-" + l.Id, BlockId: "block-" + l.Id, Worktree: "/trees/" + l.Branch, AgentName: "Claude Code"}, nil
		},
		Running: func(string) bool { return true },
		Merged:  func(ctx context.Context, dir string, ticket int) (bool, error) { return false, nil },
		Ticket: func(ctx context.Context, dir string, ticket int) (agentqueue.TicketInfo, error) {
			return agentqueue.TicketInfo{Open: true, Title: "A ticket", Url: "https://example.invalid/issues/1"}, nil
		},
		ProjectRoot: func(ctx context.Context, dir string) (string, error) { return filepath.Clean(dir), nil },
		Scheduler:   b.sched,
		Publish:     func(agentqueue.Snapshot) { b.sched.Changed() },
		Now:         func() time.Time { return storeClock },
	})
	b.sched.UseAgents(r.runner)
	return r
}

// room sets how many more agents this computer lets start; an agent that starts takes one place of it, as a real one
// is counted at work by the next look.
func (r *rig) room(n int) {
	r.view.Agents.Available = max(n, 0)
	r.view.Agents.Reason = ""
	if r.view.Agents.Available == 0 {
		r.view.Agents.Reason = resources.ReasonAgentLimit
	}
}

func (r *rig) add(dir string, ticket int) string {
	r.t.Helper()
	answer, err := r.runner.Add(context.Background(), agentqueue.AddRequest{Dir: dir, Ticket: ticket, Provider: "claude", Route: "route", Brief: "Build the ticket"})
	if err != nil {
		r.t.Fatalf("queueing #%d: %v", ticket, err)
	}
	return answer.Id
}

func (r *rig) tick() {
	r.runner.Tick(context.Background())
}

func (r *rig) startedIds() []string {
	r.startLock.Lock()
	defer r.startLock.Unlock()
	return append([]string{}, r.started...)
}

// agentOrder is the launches that wait, in the order the one list gives them.
func (r *rig) agentOrder() []string {
	var rtn []string
	for _, row := range r.sched.Snapshot().Waiting {
		if row.Resource == ResourceAgents {
			rtn = append(rtn, row.Id)
		}
	}
	return rtn
}

func (r *rig) rowOf(id string) Row {
	r.t.Helper()
	for _, row := range r.sched.Snapshot().Waiting {
		if row.Id == id {
			return row
		}
	}
	r.t.Fatalf("%s does not wait", id)
	return Row{}
}

// granted waits on the broker's own signal until the request holds its place: Watch returns when its state changes.
func (r *rig) granted(id string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), testDeadline)
	defer cancel()
	return r.broker.Watch(ctx, id, "").State == resources.SlotGranted
}

// TC-MC-061: the developer's priorities order the agent queue and the heavy-work places together, a finishing run keeps the
// agents of its priority back until it has its place, the developer's own run goes first, and nothing that runs is taken
// back when the priorities change.
func TestTCMC061ThePrioritiesOrderTheAgentQueueAndThePlacesTogether(t *testing.T) {
	t.Parallel()
	r := makeRig(t)
	r.setPriorities(listOf(project(r.alpha, 0), project(r.bravo, 0)))

	hold, held := r.enter(r.holder(1, r.charlie, 90))
	if !held {
		t.Fatal("the only place is free: the run of a project no priority names takes it")
	}
	b1, b2, b3 := r.add(r.bravo, 1), r.add(r.bravo, 2), r.add(r.bravo, 3)
	ci, _ := r.enter(r.holder(2, r.bravo, 1, finishingRun()))
	a1, a2 := r.add(r.alpha, 4), r.add(r.alpha, 5)

	r.room(0)
	r.tick()
	if got := r.startedIds(); len(got) != 0 {
		t.Fatalf("there is no room for an agent: %v", got)
	}
	equalIds(t, r.agentOrder(), a1, a2, b1, b2, b3)

	r.room(2)
	r.tick()
	equalIds(t, r.startedIds(), a1, a2)

	r.room(1)
	r.tick()
	equalIds(t, r.startedIds(), a1, a2)
	if row := r.rowOf(b1); row.Wait != agentqueue.WhyFinishing || row.By != KindProject || row.Class != 1 {
		t.Fatalf("the launch of project bravo waits for bravo's run to have its place: %+v", row)
	}

	r.broker.Release(hold)
	if !r.granted(ci) {
		t.Fatal("the run that finishes the ticket takes the place that was freed")
	}
	r.tick()
	equalIds(t, r.startedIds(), a1, a2, b1)

	a3 := r.add(r.alpha, 6)
	r.room(0)
	r.tick()
	equalIds(t, r.agentOrder(), a3, b2, b3)
	r.view.Slots.InUse = 1
	r.view.Slots.Holders = []resources.HeavyRun{{Id: ci, Kind: "moltenci", Ticket: 1, Dir: r.bravo, Since: storeClock.UnixMilli()}}

	r.setPriorities(listOf(project(r.bravo, 0), project(r.alpha, 0)))
	equalIds(t, r.agentOrder(), b2, b3, a3)
	r.room(1)
	r.tick()
	equalIds(t, r.startedIds(), a1, a2, b1, b2)

	for _, id := range []string{a1, a2, b1, b2} {
		if got, ok := r.queue.Get(id); !ok || got.State != agentqueue.StateStarted {
			t.Fatalf("%s was taken back: %+v", id, got)
		}
	}
	if r.state(ci) != resources.SlotGranted {
		t.Fatalf("a change of the priorities took a place back: %s", r.state(ci))
	}

	inAlpha, _ := r.enter(r.holder(3, r.alpha, 7))
	own, _ := r.enter(r.holder(4, r.charlie, 0, developerRun()))
	equalIds(t, r.waitingIds(), own, inAlpha)
	r.broker.Release(ci)
	if !r.granted(own) || r.state(inAlpha) != resources.SlotWaiting {
		t.Fatalf("the developer's own run goes before the first priority: %s %s", r.state(own), r.state(inAlpha))
	}

	listed, err := json.Marshal(r.sched.List(""))
	if err != nil {
		t.Fatal(err)
	}
	var contract map[string]json.RawMessage
	if err := json.Unmarshal(listed, &contract); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"at", "priorities", "room", "running", "waiting", "yours", "ask", "longwait"} {
		if _, ok := contract[key]; !ok {
			t.Errorf("`molten queue list --json` lacks %q: %s", key, listed)
		}
	}

	if len(r.pending()) != 1 {
		t.Fatalf("every change since the windows were told is one event, not %d", len(r.pending()))
	}
	r.fire()
	if r.publishedCount() != 1 {
		t.Fatalf("published %d events, want 1", r.publishedCount())
	}
}
