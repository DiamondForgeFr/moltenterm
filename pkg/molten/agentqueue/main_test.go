// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/paralleltest"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

func TestMain(m *testing.M) {
	os.Exit(paralleltest.RunWithGit("Queue test", "queue@example.invalid", m.Run))
}

// Every test of this package runs in parallel: each one has its own folder, store, clock, budget and launcher, and no
// real agent is ever started (the launcher is a fake).
func TestEveryTestChoosesParallelism(t *testing.T) {
	t.Parallel()
	paralleltest.EveryTestChoosesParallelism(t, nil, nil)
}

type testClock struct {
	lock sync.Mutex
	at   time.Time
}

func (c *testClock) now() time.Time {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.at
}

func (c *testClock) advance(d time.Duration) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.at = c.at.Add(d)
}

// computerOf is a computer of 10 cores and 64 GiB the system read completely, with the pressure, the memory available and the
// load over 5 minutes given: a negative number is a value the system did not give.
func computerOf(pressure string, available int64, load5 float64) resources.Machine {
	m := resources.Machine{System: "test", Known: true, Cores: 10, PerfCores: 10, MemTotal: 64 * resources.GiB, Pressure: pressure}
	if available >= 0 {
		m.MemAvailable = &available
	}
	if load5 >= 0 {
		m.Load5 = &load5
	}
	return m
}

// fakeBudget is what this computer takes, as the test sets it.
type fakeBudget struct {
	lock      sync.Mutex
	available int
	reason    string
	pressure  string
	// machine, when set, is a look at the computer the real budget (resources.Budget) is worked out from, as the app does.
	machine *resources.Machine
}

func (b *fakeBudget) set(available int, reason string, pressure string) {
	b.lock.Lock()
	defer b.lock.Unlock()
	b.available, b.reason, b.pressure, b.machine = available, reason, pressure, nil
}

// setMachine makes the budget the one the real rules give for this look at the computer, no agent at work.
func (b *fakeBudget) setMachine(m resources.Machine) {
	b.lock.Lock()
	defer b.lock.Unlock()
	b.machine = &m
}

func (b *fakeBudget) view() resources.View {
	b.lock.Lock()
	defer b.lock.Unlock()
	if b.machine != nil {
		return resources.Budget(resources.Inputs{Machine: *b.machine})
	}
	pressure := b.pressure
	if pressure == "" {
		pressure = resources.PressureNormal
	}
	return resources.View{
		Machine: resources.Machine{Pressure: pressure, Loaded: b.reason == resources.ReasonMachineBusy},
		Slots:   resources.Slots{Open: b.reason != resources.ReasonMachineBusy},
		Agents:  resources.Agents{Available: b.available, Reason: b.reason},
	}
}

// fakeLauncher records each start; fails[id] makes the first starts of a launch fail, envFails[id] fail for this
// computer's setting.
type fakeLauncher struct {
	lock     sync.Mutex
	calls    []string
	fails    map[string]int
	envFails int
	running  map[string]bool
	panics   bool
}

func (f *fakeLauncher) start(ctx context.Context, l Launch) (Started, error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.calls = append(f.calls, l.Id)
	if f.panics {
		panic("the launcher broke")
	}
	if f.envFails > 0 {
		f.envFails--
		return Started{}, Environment(errors.New("no workspace is linked to the project"))
	}
	if f.fails[l.Id] > 0 {
		f.fails[l.Id]--
		return Started{}, errors.New("the worktree could not be created")
	}
	return Started{WorkspaceId: "ws-1", TabId: "tab-" + l.Id, BlockId: "block-" + l.Id, Worktree: "/trees/" + l.Branch, AgentName: "Claude Code"}, nil
}

func (f *fakeLauncher) started() []string {
	f.lock.Lock()
	defer f.lock.Unlock()
	return append([]string{}, f.calls...)
}

func (f *fakeLauncher) setRunning(blockId string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.running[blockId] = true
}

func (f *fakeLauncher) isRunning(blockId string) bool {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.running[blockId]
}

type fixture struct {
	t        *testing.T
	dir      string
	file     string
	briefs   string
	clock    *testClock
	budget   *fakeBudget
	launcher *fakeLauncher
	store    *Store
	runner   *Runner
	merged   map[string]bool
	asked    map[string]int
	// closed: the tickets GitHub does not say are open issues of the project's repository; ticketErr: GitHub cannot be
	// asked. notified: the launches the queue told the developer it started.
	closed    map[string]bool
	ticketErr error
	notified  []string
	// milestones: the milestone GitHub gives a ticket; scheduler: what orders the launches (nil: the queue's own order).
	milestones map[string]string
	scheduler  Scheduler
	// setAside: what the queue told the developer it set aside, one entry per notification it raised.
	setAside []Aside
	lock     sync.Mutex
}

func makeFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	f := &fixture{
		t: t, dir: dir, file: filepath.Join(dir, "queue", "queue.json"), briefs: filepath.Join(dir, "queue", "briefs"),
		clock:    &testClock{at: time.Date(2026, 12, 16, 9, 0, 0, 0, time.UTC)},
		budget:   &fakeBudget{available: 1},
		launcher: &fakeLauncher{fails: map[string]int{}, running: map[string]bool{}},
		merged:   map[string]bool{}, asked: map[string]int{}, closed: map[string]bool{}, milestones: map[string]string{},
	}
	f.open()
	return f
}

// open makes a store and a runner on the fixture's file: a second call is MoltenTerm started again.
func (f *fixture) open() {
	f.store = MakeStore(f.file, f.briefs)
	f.store.UseClock(f.clock.now)
	f.runner = MakeRunner(Env{
		Store:     f.store,
		BriefDir:  f.briefs,
		Resources: f.budget.view,
		Start:     f.launcher.start,
		Running:   f.launcher.isRunning,
		Merged: func(ctx context.Context, dir string, ticket int) (bool, error) {
			f.lock.Lock()
			defer f.lock.Unlock()
			key := fmt.Sprintf("%s#%d", dir, ticket)
			f.asked[key]++
			return f.merged[key], nil
		},
		Ticket: func(ctx context.Context, dir string, ticket int) (TicketInfo, error) {
			f.lock.Lock()
			defer f.lock.Unlock()
			if f.ticketErr != nil {
				return TicketInfo{}, f.ticketErr
			}
			return TicketInfo{Open: !f.closed[fmt.Sprintf("%s#%d", dir, ticket)], Title: fmt.Sprintf("Ticket %d", ticket),
				Url: fmt.Sprintf("https://example.test/issues/%d", ticket), Milestone: f.milestones[fmt.Sprintf("%s#%d", dir, ticket)]}, nil
		},
		ProjectRoot: func(ctx context.Context, dir string) (string, error) {
			if dir == "" {
				return "", errors.New("no folder")
			}
			return filepath.Clean(dir), nil
		},
		Notify: func(ctx context.Context, l Launch) {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.notified = append(f.notified, l.Id)
		},
		NotifyAside: func(ctx context.Context, a Aside) {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.setAside = append(f.setAside, a)
		},
		Scheduler: f.scheduler,
		Now:       f.clock.now,
	})
}

func (f *fixture) asides() []Aside {
	f.lock.Lock()
	defer f.lock.Unlock()
	return append([]Aside{}, f.setAside...)
}

func (f *fixture) setClosed(dir string, ticket int) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.closed[fmt.Sprintf("%s#%d", dir, ticket)] = true
}

func (f *fixture) notices() []string {
	f.lock.Lock()
	defer f.lock.Unlock()
	return append([]string{}, f.notified...)
}

func (f *fixture) project(name string) string {
	return filepath.Join(f.dir, name)
}

func (f *fixture) setMerged(dir string, ticket int) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.merged[fmt.Sprintf("%s#%d", dir, ticket)] = true
}

func (f *fixture) askedMerged(dir string, ticket int) int {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.asked[fmt.Sprintf("%s#%d", dir, ticket)]
}

func (f *fixture) add(dir string, ticket int, mods ...func(*AddRequest)) AddAnswer {
	f.t.Helper()
	req := AddRequest{Dir: dir, Ticket: ticket, Provider: "claude", Route: "route-" + fmt.Sprint(ticket), Brief: "Build ticket #" + fmt.Sprint(ticket)}
	for _, mod := range mods {
		mod(&req)
	}
	answer, err := f.runner.Add(context.Background(), req)
	if err != nil {
		f.t.Fatalf("adding #%d: %v", ticket, err)
	}
	return answer
}

func (f *fixture) get(id string) Launch {
	f.t.Helper()
	l, ok := f.store.Get(id)
	if !ok {
		f.t.Fatalf("%s is not in the queue", id)
	}
	return l
}

func (f *fixture) row(id string) Row {
	f.t.Helper()
	for _, row := range f.runner.Snapshot("").Launches {
		if row.Id == id {
			return row
		}
	}
	f.t.Fatalf("%s is not in the snapshot", id)
	return Row{}
}

func (f *fixture) tick() {
	f.runner.Tick(context.Background())
}

func gitIn(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

func execRunner(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	return cmd.Output()
}
