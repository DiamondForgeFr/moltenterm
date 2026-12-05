// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The fixtures of the CI/CD live answer's tests (#2695). Nothing here reaches the real gh: a fake answers it, and the
// answer reads lists the test owns, so no process, no clock and no timer of the machine decides a test's outcome.

var cicdBase = time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)

func cicdAt(offset time.Duration) time.Time {
	return cicdBase.Add(offset)
}

func cicdMs(offset time.Duration) int64 {
	return cicdAt(offset).UnixMilli()
}

func ghTime(at time.Time) string {
	return at.UTC().Format(time.RFC3339)
}

// ghRunAt is a GitHub run that started at created and was last updated dur later.
func ghRunAt(id int64, workflow string, event string, branch string, status string, conclusion string, created time.Time, dur time.Duration) cicdGhRun {
	return cicdGhRun{DatabaseId: id, WorkflowName: workflow, Event: event, Status: status, Conclusion: conclusion, HeadBranch: branch,
		HeadSha: fmt.Sprintf("%07x", id), DisplayTitle: "title " + strconv.FormatInt(id, 10), CreatedAt: ghTime(created), StartedAt: ghTime(created),
		UpdatedAt: ghTime(created.Add(dur)), Url: "https://github.com/o/r/actions/runs/" + strconv.FormatInt(id, 10), Attempt: 1}
}

func ghJobAt(name string, status string, conclusion string, started time.Time, dur time.Duration, steps ...cicdGhStep) cicdGhJob {
	job := cicdGhJob{Name: name, Status: status, Conclusion: conclusion, StartedAt: ghTime(started), Steps: steps}
	if status == "completed" {
		job.CompletedAt = ghTime(started.Add(dur))
	}
	return job
}

func ghStepAt(number int, name string, status string, conclusion string) cicdGhStep {
	return cicdGhStep{Number: number, Name: name, Status: status, Conclusion: conclusion}
}

// cicdFakeGh answers gh for the live answer's reader: the latest runs, and a run with its jobs.
type cicdFakeGh struct {
	lock  sync.Mutex
	runs  []cicdGhRun
	jobs  map[int64][]cicdGhJob
	calls []string
	lists int
	views map[int64]int
	err   error
	// Runs whose jobs gh cannot read, and runs it cannot show.
	jobsErr map[int64]error
	viewErr map[int64]error
	// What `gh api rate_limit` says is the reset time, in Unix seconds; 0 when it says nothing.
	rateReset int64
	// Runs before each call that lists runs, outside the fake's lock.
	beforeList func()
	// How long each call had left before its deadline, -1 when it had none.
	left []time.Duration
}

func makeCicdFakeGh() *cicdFakeGh {
	return &cicdFakeGh{jobs: map[int64][]cicdGhJob{}, views: map[int64]int{}, jobsErr: map[int64]error{}, viewErr: map[int64]error{}}
}

func (g *cicdFakeGh) failViewOf(id int64, err error) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.viewErr[id] = err
}

func (g *cicdFakeGh) setErr(err error) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.err = err
}

func (g *cicdFakeGh) setRateReset(at int64) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.rateReset = at
}

func (g *cicdFakeGh) setBeforeList(fn func()) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.beforeList = fn
}

func (g *cicdFakeGh) callsCopy() []string {
	g.lock.Lock()
	defer g.lock.Unlock()
	return append([]string(nil), g.calls...)
}

func (g *cicdFakeGh) deadlinesLeft() []time.Duration {
	g.lock.Lock()
	defer g.lock.Unlock()
	return append([]time.Duration(nil), g.left...)
}

func (g *cicdFakeGh) failJobsOf(id int64, err error) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.jobsErr[id] = err
}

func (g *cicdFakeGh) set(runs []cicdGhRun, jobs map[int64][]cicdGhJob) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.runs = runs
	g.jobs = jobs
}

func (g *cicdFakeGh) listCount() int {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.lists
}

func (g *cicdFakeGh) callCount() int {
	g.lock.Lock()
	defer g.lock.Unlock()
	return len(g.calls)
}

func (g *cicdFakeGh) viewCount(id int64) int {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.views[id]
}

func (g *cicdFakeGh) runner() Runner {
	return func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if name != "gh" {
			return nil, fmt.Errorf("the fake gh answers gh only, not %s", name)
		}
		g.lock.Lock()
		before := g.beforeList
		g.lock.Unlock()
		if before != nil && len(args) >= 2 && args[0] == "run" && args[1] == "list" {
			before()
		}
		g.lock.Lock()
		defer g.lock.Unlock()
		g.calls = append(g.calls, strings.Join(args, " "))
		left := time.Duration(-1)
		if deadline, ok := ctx.Deadline(); ok {
			left = time.Until(deadline)
		}
		g.left = append(g.left, left)
		if len(args) >= 2 && args[0] == "api" && args[1] == "rate_limit" {
			return []byte(fmt.Sprintf(`{"resources":{"core":{"reset":%d}}}`, g.rateReset)), nil
		}
		if g.err != nil {
			return nil, g.err
		}
		switch {
		case len(args) >= 2 && args[0] == "run" && args[1] == "list":
			g.lists++
			return json.Marshal(g.runs)
		case len(args) >= 5 && args[0] == "run" && args[1] == "view":
			id, _ := strconv.ParseInt(args[2], 10, 64)
			g.views[id]++
			if args[4] == "jobs" {
				if g.jobsErr[id] != nil {
					return nil, g.jobsErr[id]
				}
				return json.Marshal(map[string]any{"jobs": g.jobs[id]})
			}
			if g.viewErr[id] != nil {
				return nil, g.viewErr[id]
			}
			for _, run := range g.runs {
				if run.DatabaseId == id {
					return json.Marshal(cicdGhView{cicdGhRun: run, Jobs: g.jobs[id]})
				}
			}
			return nil, fmt.Errorf("no run %d", id)
		}
		return nil, fmt.Errorf("the fake gh does not know %v", args)
	}
}

type cicdFixture struct {
	t   *testing.T
	c   *Cicd
	dir string
	gh  *cicdFakeGh

	lock      sync.Mutex
	clock     time.Time
	ciRuns    []CiRunRecord
	runs      []RunRecord
	session   *ReleaseSession
	snap      Snapshot
	haveSnap  bool
	pipeline  *molten.Pipeline
	closed    map[string]bool
	published []CicdLive
	waits     []time.Duration
	ticks     chan time.Time
	snapSeq   int64
	// How many times a local run was closed.
	closeCalls int
}

// withState reads or changes the project's state under the live answer's lock.
func (f *cicdFixture) withState(fn func(p *cicdProject)) {
	f.c.withProject(f.dir, fn)
}

// retryIn is how long from now the reader waits before it reads again.
func (f *cicdFixture) retryIn() time.Duration {
	var left time.Duration
	f.withState(func(p *cicdProject) { left = p.retryAt.Sub(f.c.now()) })
	return left
}

// makeCicdFixture makes a project folder with one workflow, and a live answer reading the fixture's lists. The clock
// stands at cicdBase until the test moves it.
func makeCicdFixture(t *testing.T) *cicdFixture {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, ".github", "workflows"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".github", "workflows", "ci.yml"), []byte("name: CI\non: [push, pull_request]\njobs:\n  gotest:\n    runs-on: ubuntu-latest\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	masks := t.TempDir()
	f := &cicdFixture{t: t, dir: dir, gh: makeCicdFakeGh(), clock: cicdBase, closed: map[string]bool{}, ticks: make(chan time.Time)}
	f.c = MakeCicd(nil, nil, nil, f.gh.runner(), MakeCicdMasks(masks), func(answer CicdLive) {
		f.lock.Lock()
		defer f.lock.Unlock()
		f.published = append(f.published, answer)
	})
	f.c.now = func() time.Time {
		f.lock.Lock()
		defer f.lock.Unlock()
		return f.clock
	}
	// The answer is built at once for a change: the debounce has its own tests.
	f.c.debounce = func(time.Duration) <-chan time.Time {
		ready := make(chan time.Time, 1)
		ready <- time.Time{}
		return ready
	}
	f.c.after = func(d time.Duration) <-chan time.Time {
		f.lock.Lock()
		defer f.lock.Unlock()
		f.waits = append(f.waits, d)
		return f.ticks
	}
	f.c.sources = cicdSources{
		ciRuns: func(string) []CiRunRecord {
			f.lock.Lock()
			defer f.lock.Unlock()
			return append([]CiRunRecord(nil), f.ciRuns...)
		},
		runs: func(string) []RunRecord {
			f.lock.Lock()
			defer f.lock.Unlock()
			return append([]RunRecord(nil), f.runs...)
		},
		session: func(string) *ReleaseSession {
			f.lock.Lock()
			defer f.lock.Unlock()
			return f.session
		},
		snapshot: func(string) (Snapshot, bool) {
			f.lock.Lock()
			defer f.lock.Unlock()
			return f.snap, f.haveSnap
		},
		pipeline: func(string) *molten.Pipeline {
			f.lock.Lock()
			defer f.lock.Unlock()
			return f.pipeline
		},
		closeRun: func(_ string, runId string) error {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.closed[runId] = true
			f.closeCalls++
			for i := range f.runs {
				if f.runs[i].Id == runId {
					f.runs[i].Closed = true
				}
			}
			return nil
		},
	}
	// Registered after the temp folders: it runs before their removal, when no goroutine of the answer writes any more.
	t.Cleanup(func() {
		f.c.Stop()
		waitCicdIdle(t, f.c)
	})
	return f
}

func waitCicdIdle(t *testing.T, c *Cicd) {
	t.Helper()
	waitUntil(t, "the live answer's goroutines to end", func() bool { return c.Busy() == 0 })
}

func (f *cicdFixture) setNow(at time.Time) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.clock = at
}

// setSnapshot is what the collector read of GitHub a minute ago, each one a millisecond after the one before.
func (f *cicdFixture) setSnapshot(runs []cicdGhRun, prs string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	data, _ := json.Marshal(runs)
	f.snapSeq++
	f.snap = Snapshot{Dir: f.dir, Git: &GitSnapshot{Trunk: "develop", Release: "main"}, GithubAt: f.clock.UnixMilli() - 60000 + f.snapSeq,
		Github: &GithubSnapshot{State: GithubStateOk, Repo: "o/r", Url: "https://github.com/o/r", Runs: data}}
	if prs != "" {
		f.snap.Github.Prs = json.RawMessage(prs)
	}
	f.haveSnap = true
}

func (f *cicdFixture) setCi(runs ...CiRunRecord) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.ciRuns = runs
}

func (f *cicdFixture) setRuns(runs ...RunRecord) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.runs = runs
}

func (f *cicdFixture) setPipeline(p *molten.Pipeline) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.pipeline = p
}

func (f *cicdFixture) latest() (CicdLive, bool) {
	f.lock.Lock()
	defer f.lock.Unlock()
	if len(f.published) == 0 {
		return CicdLive{}, false
	}
	return f.published[len(f.published)-1], true
}

func (f *cicdFixture) publishedCount() int {
	f.lock.Lock()
	defer f.lock.Unlock()
	return len(f.published)
}

func (f *cicdFixture) waitCount() int {
	f.lock.Lock()
	defer f.lock.Unlock()
	return len(f.waits)
}

// waited are the waits the reader asked for between its reads.
func (f *cicdFixture) waited() []time.Duration {
	f.lock.Lock()
	defer f.lock.Unlock()
	return append([]time.Duration(nil), f.waits...)
}

func (f *cicdFixture) setSnapshotAt(at int64) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.snap.GithubAt = at
}

// waitAnswer waits for a published answer that satisfies the condition, and returns it.
func (f *cicdFixture) waitAnswer(what string, cond func(CicdLive) bool) CicdLive {
	f.t.Helper()
	deadline := time.Now().Add(time.Minute)
	for {
		answer, ok := f.latest()
		if ok && cond(answer) {
			return answer
		}
		if time.Now().After(deadline) {
			data, _ := json.MarshalIndent(answer, "", " ")
			f.t.Fatalf("waited a minute for %s; the last answer (%d published, %d gh calls %v):\n%s", what, f.publishedCount(), f.gh.callCount(), f.gh.callsCopy(), data)
		}
		time.Sleep(testPoll)
	}
}

// tick lets the reader's wait end, as 20 s would; it fails when the reader no longer waits.
func (f *cicdFixture) tick() {
	f.t.Helper()
	select {
	case f.ticks <- time.Time{}:
	case <-time.After(time.Minute):
		f.t.Fatal("the reader did not wait for its next read")
	}
}

func runById(runs []CicdRun, id string) (CicdRun, bool) {
	for _, run := range runs {
		if run.Id == id {
			return run, true
		}
	}
	return CicdRun{}, false
}

func runIds(runs []CicdRun) []string {
	ids := []string{}
	for _, run := range runs {
		ids = append(ids, run.Id)
	}
	return ids
}

func sameStrings(a []string, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
