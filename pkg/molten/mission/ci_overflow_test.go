// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2980 (FR-MC-049): the local CI overflows to the remote CI when this computer is loaded. The broker is the real one
// with one place, which the test holds to load the computer; GitHub is a fake gh that answers the runs of the commit, and
// every wait ends on the run's own state, polled with the package's deadline.

const overflowSf = `{"ci":{"overflow":{"to":"github","when":"loaded"}}}`

// fakeRemoteGh is GitHub for one commit: whether it was pushed, its runs and their jobs, and the statuses posted on it.
type fakeRemoteGh struct {
	lock     sync.Mutex
	sha      string
	pushed   bool
	runs     []string
	jobs     map[int64][]string
	fail     error
	reads    int
	statuses []string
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

func (g *fakeRemoteGh) readCount() int {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.reads
}

func (g *fakeRemoteGh) runner(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	if name != "gh" {
		return plainRunner(ctx, dir, name, args...)
	}
	g.lock.Lock()
	defer g.lock.Unlock()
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
	case g.fail != nil:
		return nil, g.fail
	case path == "repos/acme/app/actions/runs?head_sha="+g.sha+"&per_page=100":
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

func remoteRunJson(id int64, status string, conclusion string, sha string) string {
	return fmt.Sprintf(`{"id":%d,"name":"CI","event":"pull_request","status":%q,"conclusion":%q,"head_sha":%q,"head_branch":"feature/1-x","html_url":"https://github.example/acme/app/actions/runs/%d","repository":{"full_name":"acme/app"},"head_repository":{"full_name":"acme/app"}}`,
		id, status, conclusion, sha, id)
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
	hold   string
}

// makeOverflowFixture: a project on GitHub (origin acme/app) whose pipeline has gotest, run by CI's Backend job, and lint,
// run by no remote job; each job leaves a mark when it runs here. sf is its .saasfoundry.json, none when empty.
func makeOverflowFixture(t *testing.T, sf string, extra string) *overflowFixture {
	t.Helper()
	marks := t.TempDir()
	ci := `{"jobs":[{"name":"gotest","run":` + jsonString("touch '"+marks+"/gotest'") + `,"remotejobs":["Backend"]},{"name":"lint","run":` + jsonString("touch '"+marks+"/lint'") + `}]` + extra + `}`
	c, dir := makeCiFixture(t, ci)
	gitIn(t, dir, "remote", "add", "origin", "https://github.com/acme/app.git")
	if sf != "" {
		completionWrite(t, filepath.Join(dir, molten.ProjectSaaSFoundryFile), sf)
	}
	sha := gitIn(t, dir, "rev-parse", "HEAD")
	gh := &fakeRemoteGh{sha: sha, jobs: map[int64][]string{}}
	c.run = gh.runner
	broker, _ := placesOf(1, 2)
	c.UseSlots(broker)
	c.remote = ciRemoteTiming{poll: testPoll}
	return &overflowFixture{c: c, dir: dir, marks: marks, sha: sha, gh: gh, broker: broker}
}

// load takes the computer's one place, as another heavy run would: no place is open for the CI.
func (f *overflowFixture) load(t *testing.T) {
	t.Helper()
	st := f.broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})
	if st.State != resources.SlotGranted {
		t.Fatalf("the other heavy run: %+v", st)
	}
	f.hold = st.Id
}

func (f *overflowFixture) unload() {
	if f.hold != "" {
		f.broker.Release(f.hold)
		f.hold = ""
	}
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
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(id, "completed", "success", f.sha)}
		g.jobs[id] = []string{remoteJobJson("Backend", "completed", backend, f.sha, id), remoteJobJson("Lint", "completed", "success", f.sha, id)}
	})
}

func (f *overflowFixture) waitStatus(t *testing.T, want string) {
	t.Helper()
	completionPoll(t, func() bool { return slices.Contains(f.gh.posted(), want) })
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
	if got := verdict.Jobs["gotest"]; got.Place != CiPlaceRemote || got.Where != "github-actions run 42" || got.Why != "remote: computer loaded" || got.Hash == "" {
		t.Fatalf("molten ci status says where it ran: %+v", got)
	}
	if got := verdict.Jobs["lint"]; got.Place != CiPlaceLocal || got.Where != "" {
		t.Fatalf("and where the other ran: %+v", got)
	}
	f.waitStatus(t, "local-gotest pending computer loaded: waiting for the remote CI (github-actions)")
	f.waitStatus(t, "local-gotest success ran on github-actions run 42")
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

// AC5: without ci.overflow, a SaaSFoundryAI project never overflows; a project without SaaSFoundryAI waits for its own
// placement (FR-MC-050) and runs here.
func TestWithoutOverflowALoadedComputerRunsEveryJobHere(t *testing.T) {
	t.Parallel()
	for name, sf := range map[string]string{"no ci.overflow": `{"workflow":{"workingBranch":"develop"}}`, "a machine label": `{"ci":{"overflow":{"to":"vps-1","when":"loaded"}}}`, "no SaaSFoundryAI": ""} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeOverflowFixture(t, sf, "")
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
	want := "local: no remote run ran Backend on " + shortSha(f.sha)
	if rec.Status != CiStateSuccess || !f.ranHere("gotest") || job.Place != CiPlaceLocal || job.Why != want || job.Where != "" {
		t.Fatalf("ran here, and says why: %+v", job)
	}
	if verdict, _ := f.c.Status(f.dir, "HEAD"); verdict.Jobs["gotest"].Place != CiPlaceLocal || verdict.Jobs["gotest"].Why != want {
		t.Fatalf("the verdict says it too: %+v", verdict.Jobs["gotest"])
	}
}

// AC2: a commit not pushed yet waits for its push, then for its run.
func TestACommitNotPushedYetWaitsForItsPush(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.load(t)
	started := f.start(t)
	completionPoll(t, func() bool {
		rec, err := f.c.readRecord(f.dir, started.Id)
		return err == nil && jobOf(rec, "gotest").Wait == "waiting for the push of "+shortSha(f.sha)
	})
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

// AC4: a remote run that does not finish within the job's limit makes it red with the reason.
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
	completionPoll(t, func() bool {
		rec, err := f.c.readRecord(f.dir, started.Id)
		return err == nil && jobOf(rec, "gotest").Wait == "waiting for github-actions run 45"
	})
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
	// The developer's "run here anyway" keeps every job here.
	f.unload()
	f.load(t)
	res = startAs(t, f.c, CiRunRequest{Dir: f.dir, Developer: true, Ask: true, Place: SlotAnyway, Only: []string{"gotest"}, Force: true})
	if job := jobOf(*res.Run, "gotest"); job.Place != CiPlaceLocal || job.Why != "local: you chose to run here" {
		t.Fatalf("run here anyway: %+v", job)
	}
	if rec := waitCi(t, f.c, f.dir, res.Run.Id); rec.Status != CiStateSuccess || !f.ranHere("gotest") {
		t.Fatalf("it ran here: %+v", rec)
	}
	f.unload()
}

// The remote jobs are trusted with the command and belong to the job's verdict; a pipeline without them keeps its hash.
func TestRemoteJobsAreTrustedWithTheCommand(t *testing.T) {
	t.Parallel()
	plain := []TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./..."}}
	empty := []TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./...", Remote: []string{}}}
	remote := []TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./...", Remote: []string{"Backend"}}}
	if CommandsHash(plain) != CommandsHash(empty) {
		t.Error("no remote job keeps the hash a pipeline was trusted under")
	}
	if CommandsHash(plain) == CommandsHash(remote) {
		t.Error("declaring remote jobs asks for trust again")
	}
	job := molten.PipelineJob{Name: "gotest", PipelineCommand: molten.PipelineCommand{Run: "go test ./..."}}
	withRemote := job
	withRemote.RemoteJobs = []string{"Backend"}
	if jobHash(job) == jobHash(withRemote) {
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
	if got := carriedNoteOf(remote, "aaaaaaaa", "bbbbbbbb"); got != "ran on github-actions run 42, carried over from aaaaaaa, same code" {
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
	statuses := ciStatusJobs(dir, &molten.Pipeline{Ci: &molten.PipelineCi{}})
	if !statuses("gotest") || statuses("lint") {
		t.Errorf("only the required one: gotest %v, lint %v", statuses("gotest"), statuses("lint"))
	}
	all := ciStatusJobs(t.TempDir(), &molten.Pipeline{Ci: &molten.PipelineCi{Statuses: molten.PipelineCiStatusesGithub}})
	if !all("lint") {
		t.Error("a pipeline that posts statuses posts every job's")
	}
}
