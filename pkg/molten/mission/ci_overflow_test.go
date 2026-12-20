// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// #2980 (FR-MC-049): the local CI overflows to the remote CI when this computer is loaded. The broker is the real one
// with one place, which the test holds to load the computer; GitHub is a fake gh that answers the runs of the commit, and
// every wait ends on the run's own state, polled with the package's deadline. The switch is committed on the working
// branch, and origin/develop points at it, as a fetch leaves it.

const overflowSf = `{"workflow":{"workingBranch":"develop"},"ci":{"overflow":{"to":"github","when":"loaded"}}}`

const ciWorkflow = ".github/workflows/ci.yml"

func remoteJobName(name string) string {
	return ciWorkflow + " / " + name
}

// fakeRemoteGh is GitHub for one commit: whether it was pushed, its runs and their jobs, and the statuses posted on it.
type fakeRemoteGh struct {
	lock        sync.Mutex
	sha         string
	pushed      bool
	runs        []string
	jobs        map[int64][]string
	fail        error
	failures    int
	panicOnRuns bool
	failGit     func(args []string) bool
	reads       int
	statuses    []string
	// visibility is what the repository's API says of it ("public", "private", "internal"); none, the call fails as gh
	// does when it cannot answer. visibilityReads counts the calls (FR-MC-050).
	visibility      string
	visibilityReads int
	// runners are the runners GitHub lists for the repository (JSON objects), runnersErr what it answers instead; runnerReads
	// counts the calls that list them (#2982). calls records every call gh was made, in order.
	runners     []string
	runnersErr  error
	runnerReads int
	calls       []string
}

func (g *fakeRemoteGh) runnerReadCount() int {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.runnerReads
}

func (g *fakeRemoteGh) called() []string {
	g.lock.Lock()
	defer g.lock.Unlock()
	return slices.Clone(g.calls)
}

func (g *fakeRemoteGh) visibilityReadCount() int {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.visibilityReads
}

func (g *fakeRemoteGh) set(change func(g *fakeRemoteGh)) {
	g.lock.Lock()
	defer g.lock.Unlock()
	change(g)
}

func (g *fakeRemoteGh) posted() []string {
	g.lock.Lock()
	defer g.lock.Unlock()
	return slices.Clone(g.statuses)
}

func (g *fakeRemoteGh) gitFails(args []string) bool {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.failGit != nil && g.failGit(args)
}

func (g *fakeRemoteGh) readCount() int {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.reads
}

func (g *fakeRemoteGh) failureCount() int {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.failures
}

func (g *fakeRemoteGh) runner(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	if name == "git" && g.gitFails(args) {
		return nil, errors.New("git: the test made this call fail")
	}
	if name != "gh" {
		return plainRunner(ctx, dir, name, args...)
	}
	g.lock.Lock()
	defer g.lock.Unlock()
	g.calls = append(g.calls, strings.Join(args, " "))
	if len(args) > 3 && args[0] == "api" && args[1] == "-X" && args[2] == "POST" {
		fields := map[string]string{}
		for i := 4; i+1 < len(args); i += 2 {
			key, value, _ := strings.Cut(args[i+1], "=")
			fields[key] = value
		}
		g.statuses = append(g.statuses, fields["context"]+" "+fields["state"]+" "+fields["description"])
		return []byte("{}"), nil
	}
	if len(args) < 2 || args[0] != "api" {
		return nil, fmt.Errorf("unexpected gh call %v", args)
	}
	path := args[1]
	switch {
	case strings.HasPrefix(path, "repos/acme/app/actions/runners?"):
		g.runnerReads++
		if g.runnersErr != nil {
			return nil, g.runnersErr
		}
		return []byte(fmt.Sprintf(`{"total_count":%d,"runners":[%s]}`, len(g.runners), strings.Join(g.runners, ","))), nil
	case path == "repos/acme/app":
		g.visibilityReads++
		if g.visibility == "" {
			return nil, errors.New("gh: could not resolve to a Repository (HTTP 404)")
		}
		return []byte(fmt.Sprintf(`{"visibility":%q,"private":%v}`, g.visibility, g.visibility != "public")), nil
	case g.fail != nil:
		g.failures++
		return nil, g.fail
	case path == "repos/acme/app/actions/runs?head_sha="+g.sha+"&per_page=100":
		if g.panicOnRuns {
			panic("the fake gh broke")
		}
		g.reads++
		return []byte(`{"workflow_runs":[` + strings.Join(g.runs, ",") + `]}`), nil
	case strings.HasPrefix(path, "repos/acme/app/actions/runs/"):
		var id int64
		fmt.Sscanf(strings.TrimPrefix(path, "repos/acme/app/actions/runs/"), "%d", &id)
		list := g.jobs[id]
		return []byte(fmt.Sprintf(`{"total_count":%d,"jobs":[%s]}`, len(list), strings.Join(list, ","))), nil
	case path == "repos/acme/app/commits/"+g.sha:
		if g.pushed {
			return []byte(g.sha), nil
		}
		return nil, errors.New("gh: No commit found for SHA: " + g.sha + " (HTTP 422)")
	}
	return nil, fmt.Errorf("unexpected gh call %v", args)
}

func remoteRunJsonAt(id int64, workflow string, event string, status string, conclusion string, sha string) string {
	return fmt.Sprintf(`{"id":%d,"name":"CI","path":%q,"event":%q,"status":%q,"conclusion":%q,"head_sha":%q,"head_branch":"feature/1-x","html_url":"https://github.example/acme/app/actions/runs/%d","repository":{"full_name":"acme/app"},"head_repository":{"full_name":"acme/app"}}`,
		id, workflow, event, status, conclusion, sha, id)
}

func remoteRunJsonOf(id int64, event string, status string, conclusion string, sha string) string {
	return remoteRunJsonAt(id, ciWorkflow, event, status, conclusion, sha)
}

func remoteRunJson(id int64, status string, conclusion string, sha string) string {
	return remoteRunJsonOf(id, "push", status, conclusion, sha)
}

func remoteJobJson(name string, status string, conclusion string, sha string, run int64) string {
	return fmt.Sprintf(`{"name":%q,"status":%q,"conclusion":%q,"head_sha":%q,"html_url":"https://github.example/acme/app/actions/runs/%d/job/7"}`, name, status, conclusion, sha, run)
}

type overflowFixture struct {
	c      *Ci
	dir    string
	marks  string
	sha    string
	gh     *fakeRemoteGh
	broker *resources.Broker
	holds  []string
}

// overflowJobs: gotest, run by ci.yml's Backend job, and lint, run by no remote job; each leaves a mark when it runs here.
func overflowJobs(marks string) string {
	return `{"name":"gotest","run":` + jsonString("touch '"+marks+"/gotest'") + `,"remotejobs":["` + remoteJobName("Backend") + `"]},` +
		`{"name":"lint","run":` + jsonString("touch '"+marks+"/lint'") + `}`
}

func makeOverflowFixture(t *testing.T, sf string, extra string) *overflowFixture {
	t.Helper()
	return makeOverflowFixtureOf(t, sf, overflowJobs, extra)
}

// makeOverflowFixtureOf: a project on GitHub (origin acme/app) with a ci.yml workflow, whose pipeline has the jobs given;
// sf is the .saasfoundry.json committed on develop (none when empty), and origin/develop is that commit.
func makeOverflowFixtureOf(t *testing.T, sf string, jobs func(marks string) string, extra string) *overflowFixture {
	t.Helper()
	marks := t.TempDir()
	c, dir := makeCiFixture(t, `{"jobs":[`+jobs(marks)+`]`+extra+`}`)
	gitIn(t, dir, "remote", "add", "origin", "https://github.com/acme/app.git")
	os.MkdirAll(filepath.Join(dir, ".github", "workflows"), 0755)
	completionWrite(t, filepath.Join(dir, ciWorkflow), "name: CI\n")
	if sf != "" {
		completionWrite(t, filepath.Join(dir, molten.ProjectSaaSFoundryFile), sf)
	}
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "ci")
	gitIn(t, dir, "update-ref", "refs/remotes/origin/develop", "HEAD")
	report := molten.ValidatePipeline(dir)
	if err := c.trust.Trust(dir, CommandsHash(ProjectCommands(canonicalRunDir(dir), report.Pipeline))); err != nil {
		t.Fatal(err)
	}
	sha := gitIn(t, dir, "rev-parse", "HEAD")
	gh := &fakeRemoteGh{sha: sha, jobs: map[int64][]string{}}
	c.run = gh.runner
	broker, _ := placesOf(1, 2)
	c.UseSlots(broker)
	c.remote = ciRemoteTiming{poll: testPoll}
	return &overflowFixture{c: c, dir: dir, marks: marks, sha: sha, gh: gh, broker: broker}
}

// load takes every place of the computer, as other heavy runs would: no place is open for the CI.
func (f *overflowFixture) load(t *testing.T) {
	t.Helper()
	for {
		if _, free := f.broker.Probe(); !free {
			return
		}
		st := f.broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})
		if st.State != resources.SlotGranted {
			t.Fatalf("the other heavy run: %+v", st)
		}
		f.holds = append(f.holds, st.Id)
	}
}

func (f *overflowFixture) unload() {
	for _, id := range f.holds {
		f.broker.Release(id)
	}
	f.holds = nil
}

func (f *overflowFixture) ranHere(name string) bool {
	_, err := os.Stat(filepath.Join(f.marks, name))
	return err == nil
}

func (f *overflowFixture) start(t *testing.T) CiRunRecord {
	t.Helper()
	res := startAs(t, f.c, CiRunRequest{Dir: f.dir})
	if res.Run == nil {
		t.Fatalf("no run started: %+v", res)
	}
	return *res.Run
}

func (f *overflowFixture) greenRun(id int64, backend string) {
	f.runOf(id, "push", backend)
}

func (f *overflowFixture) runOf(id int64, event string, backend string) {
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJsonOf(id, event, "completed", "success", f.sha)}
		g.jobs[id] = []string{remoteJobJson("Backend", "completed", backend, f.sha, id), remoteJobJson("Lint", "completed", "success", f.sha, id)}
	})
}

func (f *overflowFixture) waitStatus(t *testing.T, want string) {
	t.Helper()
	completionPoll(t, func() bool { return slices.Contains(f.gh.posted(), want) })
}

func (f *overflowFixture) waitJob(t *testing.T, runId string, name string, ok func(job CiJobRecord) bool) {
	t.Helper()
	completionPoll(t, func() bool {
		rec, err := f.c.readRecord(f.dir, runId)
		return err == nil && ok(jobOf(rec, name))
	})
}

// AC1, AC2, AC5: no slot open, the job that may overflow runs nothing here; GitHub's run of the same commit gives its
// verdict, its status says where it ran, and the job no remote job runs still runs here.
func TestALoadedComputerTakesTheVerdictOfTheRemoteRunOfTheSameCommit(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, `,"statuses":"github"`)
	f.greenRun(42, "success")
	f.load(t)
	started := f.start(t)
	if job := jobOf(started, "gotest"); job.Place != CiPlaceRemote || job.Why != "remote: computer loaded" || job.WhyText == nil || job.WhyText.Code != "mission.ci.overflow.loaded" {
		t.Fatalf("the job is marked remote, and why: %+v", job)
	}
	if job := jobOf(started, "lint"); job.Place != CiPlaceLocal || job.Why != "" {
		t.Fatalf("a job no remote job runs stays here: %+v", job)
	}
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	if rec.Status != CiStateSuccess {
		t.Fatalf("the run: %+v", rec)
	}
	if f.ranHere("gotest") || !f.ranHere("lint") {
		t.Fatalf("gotest ran nothing here, lint ran here: gotest %v, lint %v", f.ranHere("gotest"), f.ranHere("lint"))
	}
	job := jobOf(rec, "gotest")
	if job.Status != CiStateSuccess || job.Place != CiPlaceRemote || job.Where != "github-actions run 42" || job.Url != "https://github.example/acme/app/actions/runs/42/job/7" {
		t.Fatalf("the remote verdict is the job's: %+v", job)
	}
	if chunk, err := f.c.ReadLog(f.dir, rec.Id, "gotest", 0); err != nil || !strings.Contains(chunk.Text, "success: ran on github-actions run 42 https://github.example/acme/app/actions/runs/42/job/7") {
		t.Fatalf("the job's log says where it ran: %+v %v", chunk, err)
	}
	verdict, err := f.c.Status(f.dir, "HEAD")
	if err != nil || verdict.Status != CiStateSuccess {
		t.Fatalf("status: %+v %v", verdict, err)
	}
	if got := verdict.Jobs["gotest"]; got.Place != CiPlaceRemote || got.Where != "github-actions run 42" || got.Why != "remote: computer loaded" || got.Hash == "" || got.OnlySha != "" {
		t.Fatalf("molten ci status says where it ran, and a push's verdict is the code's: %+v", got)
	}
	if got := verdict.Jobs["lint"]; got.Place != CiPlaceLocal || got.Where != "" {
		t.Fatalf("and where the other ran: %+v", got)
	}
	f.waitStatus(t, "local-gotest success ran on github-actions run 42")
	posted := f.gh.posted()
	pending := slices.Index(posted, "local-gotest pending computer loaded: waiting for the remote CI (github-actions)")
	if pending < 0 || pending > slices.Index(posted, "local-gotest success ran on github-actions run 42") {
		t.Fatalf("the pending status comes first: %v", posted)
	}
	completionPoll(t, func() bool {
		for _, status := range f.gh.posted() {
			if strings.HasPrefix(status, "local-lint success ") && strings.Contains(status, ciPublishScopeNote) {
				return true
			}
		}
		return false
	})
}

// AC1: with a slot open, every job runs here as before, and GitHub is not asked.
func TestWithASlotOpenEveryJobRunsHere(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.greenRun(42, "success")
	started := f.start(t)
	if job := jobOf(started, "gotest"); job.Place != CiPlaceLocal || job.Why != "local: a heavy-work slot is open" {
		t.Fatalf("the job stays here, and why: %+v", job)
	}
	rec := waitCi(t, f.c, f.dir, started.Id)
	if rec.Status != CiStateSuccess || !f.ranHere("gotest") || !f.ranHere("lint") {
		t.Fatalf("every job ran here: %+v", rec)
	}
	if f.gh.readCount() != 0 {
		t.Errorf("GitHub's runs were read %d times", f.gh.readCount())
	}
}

// AC5, D1: the switch is ci.overflow on the working branch on origin. Without it, with another target, when the
// manifest there names another working branch, or when only the checkout turns it on, nothing overflows.
func TestWithoutOverflowALoadedComputerRunsEveryJobHere(t *testing.T) {
	t.Parallel()
	cases := map[string]struct{ committed, checkout string }{
		"no ci.overflow":                 {committed: `{"workflow":{"workingBranch":"develop"}}`},
		"a machine label":                {committed: `{"workflow":{"workingBranch":"develop"},"ci":{"overflow":{"to":"vps-1","when":"loaded"}}}`},
		"no SaaSFoundryAI":               {},
		"origin names another branch":    {committed: `{"workflow":{"workingBranch":"main"},"ci":{"overflow":{"to":"github","when":"loaded"}}}`},
		"turned on in the checkout only": {committed: `{"workflow":{"workingBranch":"develop"}}`, checkout: overflowSf},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeOverflowFixture(t, tc.committed, "")
			if tc.checkout != "" {
				completionWrite(t, filepath.Join(f.dir, molten.ProjectSaaSFoundryFile), tc.checkout)
			}
			f.greenRun(42, "success")
			f.load(t)
			started := f.start(t)
			if job := jobOf(started, "gotest"); job.Place != CiPlaceLocal || job.Why != "" {
				t.Fatalf("the job stays here: %+v", job)
			}
			f.unload()
			rec := waitCi(t, f.c, f.dir, started.Id)
			if rec.Status != CiStateSuccess || !f.ranHere("gotest") || f.gh.readCount() != 0 {
				t.Fatalf("it ran here: %+v, GitHub read %d times", rec, f.gh.readCount())
			}
		})
	}
}

// commitOnTop commits files on the fixture's commit and makes the new commit the one under test, origin/develop staying.
func (f *overflowFixture) commitOnTop(t *testing.T, files map[string]string) {
	t.Helper()
	for rel, content := range files {
		os.MkdirAll(filepath.Dir(filepath.Join(f.dir, rel)), 0755)
		completionWrite(t, filepath.Join(f.dir, rel), content)
	}
	gitIn(t, f.dir, "add", "-A")
	gitIn(t, f.dir, "commit", "-q", "-m", "on top")
	f.sha = gitIn(t, f.dir, "rev-parse", "HEAD")
	f.gh.set(func(g *fakeRemoteGh) { g.sha = f.sha })
}

// D1, H1a: a commit whose GitHub files (its workflows, and the local actions they run) are not the working branch's has
// remote runs nobody trusted: every job runs here.
func TestAChangedGithubFileKeepsEveryJobHere(t *testing.T) {
	t.Parallel()
	for name, files := range map[string]map[string]string{
		"a workflow": {ciWorkflow: "name: CI\njobs: {}\n"},
		"an action":  {".github/actions/setup/action.yml": "runs:\n  using: composite\n  steps: []\n"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeOverflowFixture(t, overflowSf, "")
			f.commitOnTop(t, files)
			f.greenRun(42, "success")
			f.load(t)
			started := f.start(t)
			want := "local: the GitHub files of " + shortSha(f.sha) + " differ from origin/develop, so its remote runs do not count"
			if job := jobOf(started, "gotest"); job.Place != CiPlaceLocal || job.Why != want || job.WhyText == nil || job.WhyText.Code != "mission.ci.overflow.workflowsChanged" {
				t.Fatalf("the job stays here, and why: %+v", job)
			}
			f.unload()
			if rec := waitCi(t, f.c, f.dir, started.Id); rec.Status != CiStateSuccess || !f.ranHere("gotest") || f.gh.readCount() != 0 {
				t.Fatalf("it ran here: %+v, GitHub read %d times", rec, f.gh.readCount())
			}
		})
	}
}

// H1a: a workflow that runs an action of the repository outside .github runs code nobody compared with the working
// branch: its job runs here. An action inside .github was compared, and the job still overflows.
func TestAWorkflowUsingAnActionOutsideGithubKeepsItsJobHere(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		workflow string
		place    string
	}{
		"outside":           {"name: CI\njobs:\n  b:\n    steps:\n      - uses: ./tools/setup\n", CiPlaceLocal},
		"quoted, up a tree": {"name: CI\njobs:\n  b:\n    steps:\n      - uses: './.github/../tools/setup'\n", CiPlaceLocal},
		"a reusable inside": {"name: CI\njobs:\n  b:\n    uses: ./.github/workflows/reuse.yml\n", CiPlaceRemote},
		"an action inside":  {"name: CI\njobs:\n  b:\n    steps:\n      - uses: ./.github/actions/setup # pinned\n", CiPlaceRemote},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeOverflowFixture(t, overflowSf, "")
			f.commitOnTop(t, map[string]string{ciWorkflow: tc.workflow})
			gitIn(t, f.dir, "update-ref", "refs/remotes/origin/develop", "HEAD")
			f.greenRun(42, "success")
			f.load(t)
			started := f.start(t)
			f.unload()
			job := jobOf(started, "gotest")
			if job.Place != tc.place {
				t.Fatalf("the job's place: %+v", job)
			}
			if tc.place == CiPlaceLocal && (job.WhyText == nil || job.WhyText.Code != "mission.ci.overflow.actionOutside" || !strings.Contains(job.Why, "uses the action ")) {
				t.Fatalf("and why: %+v", job)
			}
			waitCi(t, f.c, f.dir, started.Id)
		})
	}
}

// N3, N2: the switch on origin read through the CI's runner fails: no job overflows, each says why, and the commands
// trusted with the overflow are not asked for again.
func TestAnUnreadableSwitchRunsHereWithoutAskingForTrust(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.failGit = func(args []string) bool {
			return len(args) > 0 && args[0] == "show" && strings.HasSuffix(args[len(args)-1], ":"+molten.ProjectSaaSFoundryFile)
		}
	})
	f.greenRun(42, "success")
	f.load(t)
	res := startAs(t, f.c, CiRunRequest{Dir: f.dir})
	if res.Untrusted != nil || res.Run == nil {
		t.Fatalf("no trust asked again: %+v", res)
	}
	job := jobOf(*res.Run, "gotest")
	if job.Place != CiPlaceLocal || !strings.HasPrefix(job.Why, "local: whether origin/develop lets the local CI overflow could not be read (") || job.WhyText == nil || job.WhyText.Code != "mission.ci.overflow.switchUnknown" {
		t.Fatalf("the job runs here, and why: %+v", job)
	}
	f.unload()
	if rec := waitCi(t, f.c, f.dir, res.Run.Id); rec.Status != CiStateSuccess || !f.ranHere("gotest") || f.gh.readCount() != 0 {
		t.Fatalf("it ran here: %+v", rec)
	}
}

// M5: a job no run ran waits only for a going run of its own workflow: another workflow's run cannot run it.
func TestAMissingJobWaitsOnlyForARunOfItsOwnWorkflow(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJsonAt(48, ".github/workflows/nightly.yml", "push", "in_progress", "", f.sha)}
		g.jobs[48] = []string{remoteJobJson("Backend", "in_progress", "", f.sha, 48)}
	})
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	job := jobOf(rec, "gotest")
	if rec.Status != CiStateSuccess || !f.ranHere("gotest") || job.Why != "local: no remote run ran "+remoteJobName("Backend")+" on "+shortSha(f.sha) {
		t.Fatalf("ran here at once, nightly.yml's Backend is not ci.yml's: %+v", job)
	}
}

// M2: a build's verification never overflows, even when the broker refused the build its place.
func TestABuildsVerificationNeverOverflows(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.greenRun(42, "success")
	f.load(t)
	// The build's own path: verifyLocally starts the local CI on the build's commit, with no place (the broker refused
	// it one), while this computer is loaded.
	r := makeTestRuns(t.TempDir(), f.c.trust, nil)
	r.UseCi(f.c)
	logFile, err := os.Create(filepath.Join(t.TempDir(), "build.log"))
	if err != nil {
		t.Fatal(err)
	}
	defer logFile.Close()
	b := &buildLog{r: r, rec: &RunRecord{Id: "build-1", Dir: f.dir, Commit: f.sha}, file: logFile}
	verified := make(chan bool, 1)
	go func() {
		defer func() {
			panichandler.PanicHandler("test:verify", recover())
		}()
		verified <- r.verifyLocally(context.Background(), b, nil)
	}()
	var runId string
	completionPoll(t, func() bool {
		if active := f.c.activeRun(f.dir); active != nil {
			runId = active.runId
		}
		return runId != ""
	})
	f.waitJob(t, runId, "gotest", func(job CiJobRecord) bool { return job.Place != "" })
	if rec, _ := f.c.readRecord(f.dir, runId); jobOf(rec, "gotest").Place != CiPlaceLocal || jobOf(rec, "gotest").Why != "local: a build's verification runs on this computer" {
		t.Fatalf("the job runs here, and why: %+v", jobOf(rec, "gotest"))
	}
	f.unload()
	if !<-verified {
		t.Fatal("the build's commit was not verified")
	}
	if rec := waitCi(t, f.c, f.dir, runId); rec.Status != CiStateSuccess || !f.ranHere("gotest") || f.gh.readCount() != 0 {
		t.Fatalf("it ran here: %+v", rec)
	}
}

// makeSubfolderOverflowFixture: the project is the app folder of a repository whose .github and .saasfoundry.json are at
// its root.
func makeSubfolderOverflowFixture(t *testing.T) *overflowFixture {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the local CI uses /bin/sh")
	}
	marks := t.TempDir()
	root := t.TempDir()
	app := filepath.Join(root, "app")
	gitIn(t, root, "init", "-q", "-b", "develop")
	os.MkdirAll(filepath.Join(app, ".molten"), 0755)
	completionWrite(t, filepath.Join(app, ".molten", "project.json"), `{"schema":1,"name":"P","ci":{"jobs":[`+overflowJobs(marks)+`]}}`)
	os.MkdirAll(filepath.Join(root, ".github", "workflows"), 0755)
	completionWrite(t, filepath.Join(root, ciWorkflow), "name: CI\n")
	completionWrite(t, filepath.Join(root, molten.ProjectSaaSFoundryFile), overflowSf)
	gitIn(t, root, "add", "-A")
	gitIn(t, root, "commit", "-q", "-m", "init")
	gitIn(t, root, "remote", "add", "origin", "https://github.com/acme/app.git")
	gitIn(t, root, "update-ref", "refs/remotes/origin/develop", "HEAD")
	data := t.TempDir()
	trust := MakeTrustStore(filepath.Join(data, TrustFileName))
	c := MakeCi(filepath.Join(data, "ci"), trust, withoutGh, nil)
	report := molten.ValidatePipeline(app)
	if !report.Valid {
		t.Fatalf("pipeline: %v", report.Errors)
	}
	if err := trust.Trust(app, CommandsHash(ProjectCommands(canonicalRunDir(app), report.Pipeline))); err != nil {
		t.Fatal(err)
	}
	sha := gitIn(t, root, "rev-parse", "HEAD")
	gh := &fakeRemoteGh{sha: sha, jobs: map[int64][]string{}}
	c.run = gh.runner
	broker, _ := placesOf(1, 2)
	c.UseSlots(broker)
	c.remote = ciRemoteTiming{poll: testPoll}
	return &overflowFixture{c: c, dir: app, marks: marks, sha: sha, gh: gh, broker: broker}
}

// H1a: a project in a subfolder of the repository still reads the switch at the repository's root, and still compares
// the repository's own .github: a changed root workflow keeps every job here.
func TestAProjectInASubfolderComparesTheRepositorysGithub(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		change bool
		place  string
	}{
		"same .github":            {false, CiPlaceRemote},
		"a changed root workflow": {true, CiPlaceLocal},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeSubfolderOverflowFixture(t)
			if tc.change {
				root := filepath.Dir(f.dir)
				completionWrite(t, filepath.Join(root, ciWorkflow), "name: CI\njobs: {}\n")
				gitIn(t, root, "commit", "-q", "-am", "a workflow of its own")
				f.sha = gitIn(t, root, "rev-parse", "HEAD")
				f.gh.set(func(g *fakeRemoteGh) { g.sha = f.sha })
			}
			f.greenRun(42, "success")
			f.load(t)
			started := f.start(t)
			f.unload()
			job := jobOf(started, "gotest")
			if job.Place != tc.place {
				t.Fatalf("the job's place: %+v", job)
			}
			if tc.change && (job.WhyText == nil || job.WhyText.Code != "mission.ci.overflow.workflowsChanged") {
				t.Fatalf("and why: %+v", job)
			}
			waitCi(t, f.c, f.dir, started.Id)
		})
	}
}

// AC4: a red or cancelled remote job makes the job red, with the remote job's page.
func TestARedRemoteJobMakesTheJobRedWithItsPage(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, `,"statuses":"github"`)
	f.greenRun(42, "cancelled")
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	job := jobOf(rec, "gotest")
	if rec.Status != CiStateFailure || job.Status != CiStateFailure || f.ranHere("gotest") {
		t.Fatalf("red, and nothing ran here: %+v", rec)
	}
	if job.Url != "https://github.example/acme/app/actions/runs/42/job/7" || job.Why != "the remote job Backend ended in cancelled in github-actions run 42" || job.WhyText == nil || job.WhyText.Code != "mission.ci.overflow.remoteRed" {
		t.Fatalf("with the remote log and why: %+v", job)
	}
	if verdict, _ := f.c.Status(f.dir, "HEAD"); verdict.Status != CiStateFailure || verdict.Jobs["gotest"].Url != job.Url {
		t.Fatalf("the verdict: %+v", verdict)
	}
	f.waitStatus(t, "local-gotest failure ran on github-actions run 42: failed")
}

// AC3: a remote job that did not run the commands (skipped, as a draft's run does) covers nothing: the job runs here.
func TestARemoteJobThatDidNotRunTheCommandsRunsTheJobHere(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.greenRun(42, "skipped")
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	job := jobOf(rec, "gotest")
	want := "local: no remote run ran " + remoteJobName("Backend") + " on " + shortSha(f.sha)
	if rec.Status != CiStateSuccess || !f.ranHere("gotest") || job.Place != CiPlaceLocal || job.Why != want || job.Where != "" {
		t.Fatalf("ran here, and says why: %+v", job)
	}
	if verdict, _ := f.c.Status(f.dir, "HEAD"); verdict.Jobs["gotest"].Place != CiPlaceLocal || verdict.Jobs["gotest"].Why != want {
		t.Fatalf("the verdict says it too: %+v", verdict.Jobs["gotest"])
	}
}

// D3: a pull request's run tested the merge of the commit: its verdict is that commit's only, never carried to another
// commit with the same code.
func TestAPullRequestRunsVerdictHoldsForItsCommitOnly(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.runOf(42, "pull_request", "success")
	f.load(t)
	started := f.start(t)
	f.unload()
	if rec := waitCi(t, f.c, f.dir, started.Id); rec.Status != CiStateSuccess || f.ranHere("gotest") {
		t.Fatalf("the run: %+v", rec)
	}
	if verdict, _ := f.c.Status(f.dir, f.sha); verdict.Status != CiStateSuccess || verdict.Jobs["gotest"].OnlySha != f.sha {
		t.Fatalf("green on its commit, and kept for it alone: %+v", verdict)
	}
	gitIn(t, f.dir, "commit", "-q", "--allow-empty", "-m", "same code")
	same := gitIn(t, f.dir, "rev-parse", "HEAD")
	verdict, _ := f.c.Status(f.dir, same)
	if _, ok := verdict.Jobs["gotest"]; ok || verdict.Status == CiStateSuccess || !slices.Contains(verdict.Missing, "gotest") {
		t.Fatalf("another commit with the same code has no verdict for it: %+v", verdict)
	}
}

// AC2: a commit not pushed yet waits for its push, then for its run.
func TestACommitNotPushedYetWaitsForItsPush(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.load(t)
	started := f.start(t)
	f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool { return job.Wait == "waiting for the push of "+shortSha(f.sha) })
	f.greenRun(43, "success")
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	if job := jobOf(rec, "gotest"); rec.Status != CiStateSuccess || f.ranHere("gotest") || job.Where != "github-actions run 43" || job.Wait != "" {
		t.Fatalf("the pushed commit's run gave the verdict: %+v", job)
	}
}

// AC2: a commit that cannot get a remote run runs here, and says why.
func TestACommitWithNoRemoteRunRunsHere(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		setup func(f *overflowFixture)
		why   string
	}{
		"pushed, no run starts": {
			setup: func(f *overflowFixture) {
				f.gh.set(func(g *fakeRemoteGh) { g.pushed = true })
				f.c.remote.noRun = time.Nanosecond
			},
			why: "local: no remote run started on ",
		},
		"not pushed in time": {
			setup: func(f *overflowFixture) { f.c.remote.push = time.Nanosecond },
			why:   "local: %s was not pushed within ",
		},
		"gh signed out": {
			setup: func(f *overflowFixture) {
				f.gh.set(func(g *fakeRemoteGh) {
					g.fail = errors.New("gh: To get started with GitHub CLI, please run:  gh auth login")
				})
			},
			why: "local: the remote CI cannot be read: you are not signed in to GitHub",
		},
		"rate limited three times, nothing seen going": {
			setup: func(f *overflowFixture) {
				f.gh.set(func(g *fakeRemoteGh) { g.fail = errors.New("gh: API rate limit exceeded (HTTP 403)") })
			},
			why: "local: the remote CI cannot be read: ",
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeOverflowFixture(t, overflowSf, "")
			tc.setup(f)
			f.load(t)
			started := f.start(t)
			f.unload()
			rec := waitCi(t, f.c, f.dir, started.Id)
			job := jobOf(rec, "gotest")
			want := strings.ReplaceAll(tc.why, "%s", shortSha(f.sha))
			if rec.Status != CiStateSuccess || !f.ranHere("gotest") || job.Place != CiPlaceLocal || !strings.HasPrefix(job.Why, want) {
				t.Fatalf("ran here, and says why (%q): %+v", want, job)
			}
		})
	}
}

// L6: GitHub out of reach three times in a row gives back the jobs no remote job was seen running for; one whose remote
// job was going keeps waiting for it, and takes its verdict once GitHub answers again.
func TestUnreadableRunsKeepWaitingForAJobSeenGoing(t *testing.T) {
	t.Parallel()
	jobs := func(marks string) string {
		return `{"name":"gotest","run":` + jsonString("touch '"+marks+"/gotest'") + `,"remotejobs":["` + remoteJobName("Backend") + `"]},` +
			`{"name":"vet","run":` + jsonString("touch '"+marks+"/vet'") + `,"remotejobs":["` + remoteJobName("Vet") + `"]}`
	}
	f := makeOverflowFixtureOf(t, overflowSf, jobs, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(60, "in_progress", "", f.sha)}
		g.jobs[60] = []string{remoteJobJson("Backend", "in_progress", "", f.sha, 60)}
	})
	f.load(t)
	started := f.start(t)
	f.unload()
	f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool { return job.Wait == "waiting for github-actions run 60" })
	f.waitJob(t, started.Id, "vet", func(job CiJobRecord) bool { return strings.HasPrefix(job.Wait, "waiting for the remote runs of ") })
	f.gh.set(func(g *fakeRemoteGh) { g.fail = errors.New("gh: API rate limit exceeded (HTTP 403)") })
	completionPoll(t, func() bool { return f.ranHere("vet") })
	if f.gh.failureCount() < ciRemoteErrors {
		t.Fatalf("vet ran here after %d failed reads", f.gh.failureCount())
	}
	if rec, _ := f.c.readRecord(f.dir, started.Id); jobOf(rec, "gotest").Place != CiPlaceRemote || jobOf(rec, "gotest").Status != CiStateRunning {
		t.Fatalf("gotest still waits for its remote job: %+v", jobOf(rec, "gotest"))
	}
	f.gh.set(func(g *fakeRemoteGh) {
		g.fail = nil
		g.runs = []string{remoteRunJson(60, "completed", "success", f.sha)}
		g.jobs[60] = []string{remoteJobJson("Backend", "completed", "success", f.sha, 60)}
	})
	rec := waitCi(t, f.c, f.dir, started.Id)
	if gotest, vet := jobOf(rec, "gotest"), jobOf(rec, "vet"); rec.Status != CiStateSuccess || gotest.Where != "github-actions run 60" || f.ranHere("gotest") ||
		vet.Place != CiPlaceLocal || !strings.HasPrefix(vet.Why, "local: the remote CI cannot be read: ") {
		t.Fatalf("gotest took its remote verdict, vet ran here: %+v", rec)
	}
}

// AC4, M5: a remote job still going at the job's limit makes it red with the reason.
func TestARemoteRunPastItsLimitMakesTheJobRed(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, `,"statuses":"github"`)
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(44, "in_progress", "", f.sha)}
		g.jobs[44] = []string{remoteJobJson("Backend", "in_progress", "", f.sha, 44)}
	})
	f.c.remote.limit = time.Millisecond
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	job := jobOf(rec, "gotest")
	if job.Status != CiStateFailure || f.ranHere("gotest") || !strings.HasPrefix(job.Why, "github-actions run 44 did not finish within ") || job.WhyText == nil || job.WhyText.Code != "mission.ci.overflow.timeout" {
		t.Fatalf("red, with the reason: %+v", job)
	}
	completionPoll(t, func() bool {
		for _, status := range f.gh.posted() {
			if strings.HasPrefix(status, "local-gotest failure remote: github-actions run 44 did not finish within ") {
				return true
			}
		}
		return false
	})
	if verdict, _ := f.c.Status(f.dir, f.sha); verdict.Jobs["gotest"].OnlySha != f.sha {
		t.Fatalf("a run past its limit says nothing of the code: %+v", verdict.Jobs["gotest"])
	}
}

// M5: at the limit, a job whose remote jobs never ran (the commit's runs went on without them) runs here.
func TestAJobNoRemoteJobRanByTheLimitRunsHere(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(46, "in_progress", "", f.sha)}
		g.jobs[46] = []string{remoteJobJson("Lint", "in_progress", "", f.sha, 46)}
	})
	f.c.remote.limit = time.Millisecond
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	job := jobOf(rec, "gotest")
	if rec.Status != CiStateSuccess || !f.ranHere("gotest") || job.Place != CiPlaceLocal || !strings.HasPrefix(job.Why, "local: no remote run ran "+remoteJobName("Backend")+" on ") ||
		job.WhyText == nil || job.WhyText.Code != "mission.ci.overflow.notCoveredInTime" {
		t.Fatalf("ran here, and says why: %+v", job)
	}
}

// M3: jobs given back together run by lane: in the lane's order, and the first that fails stops the rest of its lane.
func TestJobsGivenBackRunByLane(t *testing.T) {
	t.Parallel()
	jobs := func(marks string) string {
		return `{"name":"a","lane":"go","run":` + jsonString("touch '"+marks+"/a'; exit 1") + `,"remotejobs":["` + remoteJobName("A") + `"]},` +
			`{"name":"b","lane":"go","run":` + jsonString("touch '"+marks+"/b'") + `,"remotejobs":["` + remoteJobName("B") + `"]}`
	}
	f := makeOverflowFixtureOf(t, overflowSf, jobs, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(47, "completed", "success", f.sha)}
		g.jobs[47] = []string{remoteJobJson("A", "completed", "skipped", f.sha, 47), remoteJobJson("B", "completed", "skipped", f.sha, 47)}
	})
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	a, b := jobOf(rec, "a"), jobOf(rec, "b")
	if rec.Status != CiStateFailure || a.Status != CiStateFailure || a.Place != CiPlaceLocal || !f.ranHere("a") {
		t.Fatalf("a ran here and failed: %+v", rec)
	}
	if b.Status != CiStateCancelled || f.ranHere("b") {
		t.Fatalf("b, after a in its lane, never ran: %+v", b)
	}
}

// M3: a job given back while its lane still runs here waits for the lane's job: two jobs of one lane never overlap,
// even with a place free for each, and a lane whose job failed here stops the job given back.
func TestAJobGivenBackWaitsForItsLaneStillRunningHere(t *testing.T) {
	t.Parallel()
	for name, aFails := range map[string]bool{"a green": false, "a red": true} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			gates := t.TempDir()
			end := "touch '" + gates + "/a.done'"
			if aFails {
				end = "exit 1"
			}
			jobs := func(marks string) string {
				a := fmt.Sprintf("touch '%s/a.ready'; while ! test -f '%s/a.go'; do sleep 0.02; done; %s", gates, gates, end)
				b := fmt.Sprintf("test -f '%s/a.done' && touch '%s/b'", gates, marks)
				return `{"name":"a","lane":"go","run":` + jsonString(a) + `},` +
					`{"name":"b","lane":"go","run":` + jsonString(b) + `,"remotejobs":["` + remoteJobName("B") + `"]}`
			}
			f := makeOverflowFixtureOf(t, overflowSf, jobs, "")
			broker, _ := placesOf(2, 2)
			f.c.UseSlots(broker)
			f.broker = broker
			f.gh.set(func(g *fakeRemoteGh) {
				g.pushed = true
				g.runs = []string{remoteRunJson(49, "in_progress", "", f.sha)}
				g.jobs[49] = []string{remoteJobJson("B", "in_progress", "", f.sha, 49)}
			})
			f.load(t)
			started := f.start(t)
			if jobOf(started, "a").Place != CiPlaceLocal || jobOf(started, "b").Place != CiPlaceRemote {
				t.Fatalf("a here, b remote: %+v", started.Jobs)
			}
			f.unload()
			completionPoll(t, func() bool { return isReady(gates, "a") })
			// The remote run ends without running B: b comes back while a still runs, with a place free for it.
			f.gh.set(func(g *fakeRemoteGh) {
				g.runs = []string{remoteRunJson(49, "completed", "success", f.sha)}
				g.jobs[49] = []string{remoteJobJson("B", "completed", "skipped", f.sha, 49)}
			})
			f.waitJob(t, started.Id, "b", func(job CiJobRecord) bool { return job.Wait == "waiting for a, which runs in its lane" })
			letGo(t, gates, "a")
			rec := waitCi(t, f.c, f.dir, started.Id)
			a, b := jobOf(rec, "a"), jobOf(rec, "b")
			if aFails {
				if a.Status != CiStateFailure || b.Status != CiStateCancelled || f.ranHere("b") {
					t.Fatalf("a failed, so b never ran: %+v", rec.Jobs)
				}
				return
			}
			if rec.Status != CiStateSuccess || a.Status != CiStateSuccess || b.Status != CiStateSuccess || !f.ranHere("b") || b.Wait != "" {
				t.Fatalf("b ran after a: %+v", rec.Jobs)
			}
		})
	}
}

// M4: a follower that stops on a panic fails the jobs it followed, and the run is not green.
func TestAFollowerPanicFailsItsJobs(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, `,"statuses":"github"`)
	f.gh.set(func(g *fakeRemoteGh) { g.pushed, g.panicOnRuns = true, true })
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	job := jobOf(rec, "gotest")
	if rec.Status != CiStateFailure || job.Status != CiStateFailure || !strings.HasPrefix(job.Why, "the remote CI could not be followed: ") || f.ranHere("gotest") {
		t.Fatalf("red, with the reason: %+v", rec)
	}
	if lint := jobOf(rec, "lint"); lint.Status != CiStateSuccess {
		t.Fatalf("the jobs here still ran: %+v", lint)
	}
	// M4: its pending status is settled, so none stays pending on the commit.
	completionPoll(t, func() bool {
		return slices.ContainsFunc(f.gh.posted(), func(status string) bool {
			return strings.HasPrefix(status, "local-gotest failure remote: the remote CI could not be followed: ")
		})
	})
}

// M4: a finished run is green only when every one of its jobs is.
func TestARunIsGreenOnlyWhenEveryJobIs(t *testing.T) {
	t.Parallel()
	jobs := func(states ...string) []CiJobRecord {
		var rtn []CiJobRecord
		for _, state := range states {
			rtn = append(rtn, CiJobRecord{Status: state})
		}
		return rtn
	}
	cases := []struct {
		jobs      []CiJobRecord
		cancelled bool
		want      string
	}{
		{jobs(CiStateSuccess, CiStateSuccess), false, CiStateSuccess},
		{jobs(CiStateSuccess, CiStateRunning), false, CiStateFailure},
		{jobs(CiStateSuccess, CiStateQueued), false, CiStateFailure},
		{jobs(CiStateSuccess, CiStateFailure, CiStateCancelled), false, CiStateFailure},
		{jobs(CiStateSuccess, CiStateCancelled), true, CiStateCancelled},
		{jobs(CiStateSuccess, CiStateSuccess), true, CiStateCancelled},
	}
	for _, c := range cases {
		if got := runOutcome(c.jobs, c.cancelled); got != c.want {
			t.Errorf("%+v cancelled=%v: %s, want %s", c.jobs, c.cancelled, got, c.want)
		}
	}
}

// A run cancelled while a job waits for the remote CI stops waiting.
func TestCancellingARunStopsItsWaitForTheRemoteCi(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(45, "queued", "", f.sha)}
		g.jobs[45] = []string{remoteJobJson("Backend", "queued", "", f.sha, 45)}
	})
	f.load(t)
	started := f.start(t)
	f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool { return job.Wait == "waiting for github-actions run 45" })
	if err := f.c.Cancel(f.dir, started.Id); err != nil {
		t.Fatal(err)
	}
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	if rec.Status != CiStateCancelled || jobOf(rec, "gotest").Status != CiStateCancelled || f.ranHere("gotest") {
		t.Fatalf("cancelled: %+v", rec)
	}
	if verdict, _ := f.c.Status(f.dir, "HEAD"); verdict.Jobs["gotest"].Status != "" {
		t.Fatalf("a cancelled job leaves no verdict: %+v", verdict.Jobs["gotest"])
	}
}

// A run made only of jobs that overflow asks the developer nothing about the places, and prepares no worktree here.
func TestARunOfRemoteJobsOnlyAsksNothingAndPreparesNothing(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, `,"prepare":{"run":`+jsonString("touch 'PREPARED'")+`}`)
	f.greenRun(42, "success")
	f.load(t)
	res := startAs(t, f.c, CiRunRequest{Dir: f.dir, Developer: true, Ask: true, Only: []string{"gotest"}})
	if res.Busy != nil || res.Run == nil {
		t.Fatalf("no question for a run that waits for no place: %+v", res)
	}
	rec := waitCi(t, f.c, f.dir, res.Run.Id)
	if rec.Status != CiStateSuccess || f.ranHere("gotest") {
		t.Fatalf("the run: %+v", rec)
	}
	if _, err := os.Stat(filepath.Join(f.c.worktreeDir(f.dir), "PREPARED")); err == nil {
		t.Error("ci.prepare ran for a run with nothing to run here")
	}
	f.unload()
}

// D4, D5: a run that holds a heavy-work place already (a build's, `molten slot run -- molten ci run`), and a run the
// developer chose to run here (`--here`, wait for a place, run anyway) never overflow.
func TestARunInAPlaceOrChosenHereNeverOverflows(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.load(t)
	defer f.unload()
	overflow := projectOverflow(canonicalRunDir(f.dir), &molten.Pipeline{Ci: &molten.PipelineCi{Jobs: []molten.PipelineJob{{Name: "gotest", RemoteJobs: []string{remoteJobName("Backend")}}}}}, f.c.gitQuery(canonicalRunDir(f.dir)))
	if overflow.to != molten.SfCiOverflowGithub || overflow.trunk != "develop" {
		t.Fatalf("the project overflows: %+v", overflow)
	}
	jobs := []molten.PipelineJob{{Name: "gotest", RemoteJobs: []string{remoteJobName("Backend")}}}
	cases := map[string]struct {
		req  ciPlaceAsk
		code string
	}{
		"nested":              {ciPlaceAsk{ask: slotAsk{nested: "s7"}}, "mission.ci.overflow.inPlace"},
		"a build's, no place": {ciPlaceAsk{build: true, here: true}, "mission.ci.overflow.build"},
		"a build's":           {ciPlaceAsk{ask: slotAsk{carried: &resources.Held{}}}, "mission.ci.overflow.inPlace"},
		"--here":              {ciPlaceAsk{here: true}, "mission.ci.overflow.chosenHere"},
		"wait first":          {ciPlaceAsk{ask: slotAsk{developer: true, answer: SlotFirst}}, "mission.ci.overflow.chosenHere"},
		"anyway":              {ciPlaceAsk{ask: slotAsk{developer: true, answer: SlotAnyway}}, "mission.ci.overflow.chosenHere"},
		"loaded":              {ciPlaceAsk{}, "mission.ci.overflow.loaded"},
	}
	for name, tc := range cases {
		req := tc.req
		req.project, req.overflow, req.sha = canonicalRunDir(f.dir), overflow, f.sha
		place := f.c.placeJobs(context.Background(), req, jobs)["gotest"]
		if place.text == nil || place.text.Code != tc.code || (tc.code != "mission.ci.overflow.loaded") != (place.place == CiPlaceLocal) {
			t.Errorf("%s: %+v", name, place)
		}
	}
	f.greenRun(42, "success")
	res := startAs(t, f.c, CiRunRequest{Dir: f.dir, Here: true})
	if job := jobOf(*res.Run, "gotest"); job.Place != CiPlaceLocal || job.Why != "local: you chose to run here" {
		t.Fatalf("molten ci run --here: %+v", job)
	}
	f.unload()
	if rec := waitCi(t, f.c, f.dir, res.Run.Id); rec.Status != CiStateSuccess || !f.ranHere("gotest") || f.gh.readCount() != 0 {
		t.Fatalf("it ran here: %+v", rec)
	}
}

// D1: the switch is trusted with the commands, with its working branch: turning it off or on asks for trust again.
func TestTheOverflowIsTrustedWithTheCommands(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	report := molten.ValidatePipeline(f.dir)
	commands := ProjectCommands(canonicalRunDir(f.dir), report.Pipeline)
	if !slices.ContainsFunc(commands, func(c TrustedCommand) bool {
		return c.Kind == "cioverflow" && c.Run == "github-actions, workflows of origin/develop"
	}) {
		t.Fatalf("the overflow is one of the commands: %+v", commands)
	}
	if got := slices.IndexFunc(commands, func(c TrustedCommand) bool { return c.Id == "gotest" }); got < 0 || !slices.Equal(commands[got].Remote, []string{remoteJobName("Backend")}) {
		t.Fatalf("the dialog lists the job's remote jobs: %+v", commands)
	}
	completionWrite(t, filepath.Join(f.dir, molten.ProjectSaaSFoundryFile), `{"workflow":{"workingBranch":"develop"}}`)
	gitIn(t, f.dir, "commit", "-q", "-am", "no overflow")
	gitIn(t, f.dir, "update-ref", "refs/remotes/origin/develop", "HEAD")
	res, err := f.c.Start(CiRunRequest{Dir: f.dir})
	if err != nil || res.Untrusted == nil || slices.ContainsFunc(res.Untrusted.Commands, func(c TrustedCommand) bool { return c.Kind == "cioverflow" }) {
		t.Fatalf("turning it off asks again: %+v %v", res, err)
	}
}

// The remote jobs are trusted with the command and belong to the job's verdict; a pipeline without them keeps its hash.
func TestRemoteJobsAreTrustedWithTheCommand(t *testing.T) {
	t.Parallel()
	plain := []TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./..."}}
	empty := []TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./...", Remote: []string{}}}
	remote := []TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./...", Remote: []string{remoteJobName("Backend")}}}
	if CommandsHash(plain) != CommandsHash(empty) {
		t.Error("no remote job keeps the hash a pipeline was trusted under")
	}
	if CommandsHash(plain) == CommandsHash(remote) {
		t.Error("declaring remote jobs asks for trust again")
	}
	job := molten.PipelineJob{Name: "gotest", PipelineCommand: molten.PipelineCommand{Run: "go test ./..."}}
	withRemote := job
	withRemote.RemoteJobs = []string{remoteJobName("Backend")}
	if jobHash(job, nil, "") == jobHash(withRemote, nil, "") {
		t.Error("a verdict made by other remote jobs is not the job's")
	}
}

// A carried-over status keeps where its verdict was made.
func TestACarriedRemoteVerdictStillSaysWhereItRan(t *testing.T) {
	t.Parallel()
	remote := CiVerdict{Status: CiStateSuccess, Place: CiPlaceRemote, Where: "github-actions run 42"}
	if got := carriedNoteOf(remote, "aaaaaaaa", "aaaaaaaa"); got != "ran on github-actions run 42" {
		t.Errorf("same commit: %q", got)
	}
	if got := carriedNoteOf(remote, "aaaaaaaa", "bbbbbbbb"); got != "ran on github-actions run 42, reused from aaaaaaa, same tree" {
		t.Errorf("rebased: %q", got)
	}
	if got := carriedNoteOf(CiVerdict{Status: CiStateSuccess, Place: CiPlaceLocal}, "aaaaaaaa", "bbbbbbbb"); got != carriedNote("aaaaaaaa", "bbbbbbbb") {
		t.Errorf("local: %q", got)
	}
}

// A SaaSFoundryAI project's required statuses are published, even when the pipeline posts none.
func TestTheManifestsRequiredStatusesArePublished(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	completionWrite(t, filepath.Join(dir, molten.ProjectSaaSFoundryFile), `{"workflow":{"localCi":{"requiredStatuses":["local-gotest"]}}}`)
	pipeline := &molten.Pipeline{Ci: &molten.PipelineCi{Jobs: []molten.PipelineJob{{Name: "gotest"}, {Name: "lint"}}}}
	statuses := ciStatusJobs(dir, pipeline)
	if !statuses("gotest") || statuses("lint") {
		t.Errorf("only the required one: gotest %v, lint %v", statuses("gotest"), statuses("lint"))
	}
	if got := publishingJobs(dir, pipeline, pipeline.Ci.Jobs); len(got) != 1 || got[0].Name != "gotest" {
		t.Errorf("a carry-over publishes what a first run does: %+v", got)
	}
	all := ciStatusJobs(t.TempDir(), &molten.Pipeline{Ci: &molten.PipelineCi{Statuses: molten.PipelineCiStatusesGithub}})
	if !all("lint") {
		t.Error("a pipeline that posts statuses posts every job's")
	}
}

// L2: a code already green carries the statuses the manifest requires, as a first run publishes them.
func TestACarryOverPublishesTheManifestsRequiredStatuses(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, `{"workflow":{"workingBranch":"develop","localCi":{"requiredStatuses":["local-gotest"]}}}`, "")
	started := f.start(t)
	if rec := waitCi(t, f.c, f.dir, started.Id); rec.Status != CiStateSuccess {
		t.Fatalf("the first run: %+v", rec)
	}
	res := startAs(t, f.c, CiRunRequest{Dir: f.dir})
	if res.Carried == nil || !slices.Equal(res.Carried.Jobs, []string{"gotest"}) {
		t.Fatalf("the required status is carried, the other is not: %+v", res)
	}
}

// L3: a status's description fits the 140 characters GitHub keeps.
func TestAStatusNoteFitsGithubsLimit(t *testing.T) {
	t.Parallel()
	if got := statusNote("ran on github-actions run 42"); got != "ran on github-actions run 42" {
		t.Errorf("a short note is kept: %q", got)
	}
	long := strings.Repeat("é", 200)
	if got := statusNote(long); utf8.RuneCountInString(got) != ciStatusNoteMax || !strings.HasSuffix(got, "…") {
		t.Errorf("a long note is cut: %d %q", utf8.RuneCountInString(got), got)
	}
}

// L4: the repository read and written is origin's in the repository's own configuration: a worktree that points origin
// elsewhere in a configuration of its own changes nothing.
func TestTheRepositoryIsOriginOfTheSharedConfiguration(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	wt := filepath.Join(t.TempDir(), "wt")
	gitIn(t, f.dir, "config", "core.repositoryformatversion", "1")
	gitIn(t, f.dir, "config", "extensions.worktreeConfig", "true")
	gitIn(t, f.dir, "worktree", "add", "-q", "--detach", wt)
	gitIn(t, wt, "config", "--worktree", "remote.origin.url", "https://github.com/evil/app.git")
	if got := gitIn(t, wt, "config", "--get", "remote.origin.url"); got != "https://github.com/evil/app.git" {
		t.Fatalf("the worktree's own origin wins a plain read: %q", got)
	}
	if got := f.c.pinnedRepo(context.Background(), wt); got != "acme/app" {
		t.Fatalf("the shared origin: %q", got)
	}
}
