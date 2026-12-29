// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/remoteci"
)

// #2982 (FR-MC-051): a machine of the project's own runs its remote CI. The fixtures are the overflow's: a project on GitHub
// (acme/app) with a fake gh, which now also lists the repository's runners. No test registers a runner, asks for a token or
// reaches GitHub: the fake gh records every call, and the tests read what it was asked.

const runnerLabel = "vps-atelier"

// A workflow whose Backend job runs on the project's machine and whose Lint job runs on GitHub's runners.
const runnerWorkflow = `name: CI
on:
  push:
    branches: [develop]
jobs:
  backend:
    name: Backend
    runs-on: [self-hosted, vps-atelier]
    steps:
      - run: go test ./...
  lint:
    name: Lint
    runs-on: ubuntu-latest
    steps:
      - run: golangci-lint run
`

func runnerJson(id int, status string, busy bool, labels ...string) string {
	named := make([]string, 0, len(labels))
	for _, label := range labels {
		named = append(named, fmt.Sprintf(`{"id":%d,"name":%q,"type":"custom"}`, id, label))
	}
	return fmt.Sprintf(`{"id":%d,"name":"box-%d","os":"Linux","status":%q,"busy":%v,"labels":[%s]}`, id, id, status, busy, strings.Join(named, ","))
}

func projectRunner(status string, busy bool) string {
	return runnerJson(1, status, busy, "self-hosted", "Linux", "X64", runnerLabel)
}

// remoteJobOnJson is a job of a run, with the labels it asked its runner for.
func remoteJobOnJson(name string, conclusion string, sha string, run int64, labels ...string) string {
	quoted := make([]string, 0, len(labels))
	for _, label := range labels {
		quoted = append(quoted, fmt.Sprintf("%q", label))
	}
	return fmt.Sprintf(`{"name":%q,"status":"completed","conclusion":%q,"head_sha":%q,"html_url":"https://github.example/acme/app/actions/runs/%d/job/7","labels":[%s]}`,
		name, conclusion, sha, run, strings.Join(quoted, ","))
}

// runnerJobs: gotest is run by ci.yml's Backend job, which runs on the project's machine; lint by its Lint job, which runs on
// GitHub's runners.
func runnerJobs(marks string) string {
	return `{"name":"gotest","run":` + jsonString("touch '"+marks+"/gotest'") + `,"remotejobs":["` + remoteJobName("Backend") + `"]},` +
		`{"name":"lint","run":` + jsonString("touch '"+marks+"/lint'") + `,"remotejobs":["` + remoteJobName("Lint") + `"]}`
}

// makeRunnerFixture: a project whose pipeline names the machine and whose workflow (on the commit under test, which is
// origin's working branch too) is the one given; the runners are what the fake gh lists.
func makeRunnerFixture(t *testing.T, workflow string, runners ...string) *overflowFixture {
	t.Helper()
	f := makeOverflowFixtureOf(t, overflowSf, runnerJobs, `,"runner":"`+runnerLabel+`","statuses":"github"`)
	f.commitOnTop(t, map[string]string{ciWorkflow: workflow})
	gitIn(t, f.dir, "update-ref", "refs/remotes/origin/develop", "HEAD")
	f.gh.set(func(g *fakeRemoteGh) { g.runners = runners })
	return f
}

func (f *overflowFixture) runnerAsk() ciPlaceAsk {
	return ciPlaceAsk{runners: []string{runnerLabel}}
}

// AC-2: a job whose remote jobs run on the project's machine is not handed to it while GitHub does not say it is up: it
// runs here, says why, and nothing waits for the machine. A job whose remote jobs run on GitHub's runners goes remote still.
func TestAJobWhoseRunnerIsNotUpRunsHereAndSaysWhy(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		runners []string
		err     error
		code    string
		why     string
		reads   int
	}{
		"offline":                  {runners: []string{projectRunner("offline", false)}, code: "mission.ci.overflow.runnerOffline", why: "local: the project's runner vps-atelier is offline"},
		"nothing registered":       {runners: []string{runnerJson(2, "online", false, "self-hosted", "spare-desk")}, code: "mission.ci.overflow.runnerOffline", why: "local: the project's runner vps-atelier is offline"},
		"no runner at all":         {code: "mission.ci.overflow.runnerOffline", why: "local: the project's runner vps-atelier is offline"},
		"without the admin role":   {err: errors.New("gh: Must have admin rights to Repository. (HTTP 403)"), code: "mission.ci.overflow.runnerUnknown", why: "local: the state of the project's runner vps-atelier is not known (GitHub does not list this repository's runners to your account (it needs the admin role))"},
		"gh signed out":            {err: errors.New("gh auth login: not logged in"), code: "mission.ci.overflow.runnerUnknown", why: "local: the state of the project's runner vps-atelier is not known (you are not signed in to GitHub (gh auth login))"},
		"GitHub cannot be reached": {err: errors.New("dial tcp: no such host"), code: "mission.ci.overflow.runnerUnknown", why: "local: the state of the project's runner vps-atelier is not known (GitHub could not be reached)"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeRunnerFixture(t, runnerWorkflow, tc.runners...)
			f.gh.set(func(g *fakeRemoteGh) { g.runnersErr = tc.err })
			f.load(t)
			places := f.decide(t, f.runnerAsk())
			got := places["gotest"]
			if got.place != CiPlaceLocal || got.why != tc.why || codeOf(got) != tc.code {
				t.Fatalf("gotest stays here, and says why: %+v (code %s)", got, codeOf(got))
			}
			if tc.err != nil {
				if got.text == nil || len(got.text.Parts) == 0 {
					t.Fatalf("the detail is a text a window words: %+v", got.text)
				}
			}
			if lint := places["lint"]; lint.place != CiPlaceRemote {
				t.Fatalf("a job on GitHub's runners goes remote still: %+v", lint)
			}
			if f.gh.runnerReadCount() != 1 {
				t.Fatalf("the runners are listed once for the run: %d", f.gh.runnerReadCount())
			}
		})
	}
}

func TestAJobWhoseRunnerIsUpIsHandedToIt(t *testing.T) {
	t.Parallel()
	for name, runner := range map[string]string{
		"online and free": projectRunner("online", false),
		"online and busy": projectRunner("online", true),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeRunnerFixture(t, runnerWorkflow, runner)
			f.load(t)
			places := f.decide(t, f.runnerAsk())
			if got := places["gotest"]; got.place != CiPlaceRemote || got.why != "remote: computer loaded" {
				t.Fatalf("gotest goes to the machine: %+v", got)
			}
		})
	}
}

// What the state decides is only where a job that would go remote goes: a computer with a slot open runs everything here
// and reads nothing, a job placed here stays here, and a project that names no machine reads nothing.
func TestTheStateOfTheRunnerIsReadOnlyWhenItDecides(t *testing.T) {
	t.Parallel()
	t.Run("a slot is open", func(t *testing.T) {
		t.Parallel()
		f := makeRunnerFixture(t, runnerWorkflow, projectRunner("offline", false))
		if got := f.decide(t, f.runnerAsk())["gotest"]; got.place != CiPlaceLocal || got.why != "local: a heavy-work slot is open" {
			t.Fatalf("%+v", got)
		}
		if f.gh.runnerReadCount() != 0 {
			t.Fatalf("nothing asked: %d", f.gh.runnerReadCount())
		}
	})
	t.Run("no machine named", func(t *testing.T) {
		t.Parallel()
		f := makeRunnerFixture(t, runnerWorkflow, projectRunner("offline", false))
		f.load(t)
		if got := f.decide(t, ciPlaceAsk{})["gotest"]; got.place != CiPlaceRemote {
			t.Fatalf("a project that names no machine sends the job as before: %+v", got)
		}
		if f.gh.runnerReadCount() != 0 {
			t.Fatalf("nothing asked: %d", f.gh.runnerReadCount())
		}
	})
	t.Run("a workflow that runs on no machine", func(t *testing.T) {
		t.Parallel()
		f := makeRunnerFixture(t, strings.ReplaceAll(runnerWorkflow, "[self-hosted, vps-atelier]", "ubuntu-latest"), projectRunner("offline", false))
		f.load(t)
		if got := f.decide(t, f.runnerAsk())["gotest"]; got.place != CiPlaceRemote {
			t.Fatalf("the job's remote job runs on GitHub's runners: %+v", got)
		}
		if f.gh.runnerReadCount() != 0 {
			t.Fatalf("nothing asked: %d", f.gh.runnerReadCount())
		}
	})
	t.Run("placed here", func(t *testing.T) {
		t.Parallel()
		f := makeOverflowFixtureOf(t, overflowSf, func(marks string) string {
			return `{"name":"gotest","run":"true","placement":"local","remotejobs":["` + remoteJobName("Backend") + `"]}`
		}, `,"runner":"`+runnerLabel+`"`)
		f.commitOnTop(t, map[string]string{ciWorkflow: runnerWorkflow})
		gitIn(t, f.dir, "update-ref", "refs/remotes/origin/develop", "HEAD")
		f.load(t)
		if got := f.decide(t, f.runnerAsk())["gotest"]; got.place != CiPlaceLocal || got.why != placedHereWhy {
			t.Fatalf("%+v", got)
		}
		if f.gh.runnerReadCount() != 0 {
			t.Fatalf("nothing asked: %d", f.gh.runnerReadCount())
		}
	})
}

// AC-2: a whole run reads the runners once, however many of its jobs run on the machine; a run that follows within the
// cadence reads nothing; the panel asks on demand, and GitHub is not asked again within the shortest gap.
func TestTheRunnersAreReadOnASlowCadenceAndOnDemand(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixtureOf(t, overflowSf, func(marks string) string {
		return `{"name":"gotest","run":"true","remotejobs":["` + remoteJobName("Backend") + `"]},` +
			`{"name":"unit","run":"true","remotejobs":["` + remoteJobName("Unit") + `"]}`
	}, `,"runner":"`+runnerLabel+`"`)
	f.commitOnTop(t, map[string]string{ciWorkflow: runnerWorkflow + "  unit:\n    name: Unit\n    runs-on: vps-atelier\n    steps:\n      - run: go test ./pkg/...\n"})
	gitIn(t, f.dir, "update-ref", "refs/remotes/origin/develop", "HEAD")
	f.gh.set(func(g *fakeRemoteGh) { g.runners = []string{projectRunner("online", false)} })
	var clock sync.Mutex
	now := time.Date(2026, 12, 20, 14, 0, 0, 0, time.UTC)
	f.c.now = func() time.Time {
		clock.Lock()
		defer clock.Unlock()
		return now
	}
	advance := func(d time.Duration) {
		clock.Lock()
		defer clock.Unlock()
		now = now.Add(d)
	}
	f.load(t)
	places := f.decide(t, f.runnerAsk())
	if places["gotest"].place != CiPlaceRemote || places["unit"].place != CiPlaceRemote {
		t.Fatalf("both jobs run on the machine, which is up: %+v", places)
	}
	if f.gh.runnerReadCount() != 1 {
		t.Fatalf("two jobs, one read: %d", f.gh.runnerReadCount())
	}
	f.decide(t, f.runnerAsk())
	if _, err := f.c.Runners(CiRunnersRequest{Dir: f.dir}); err != nil || f.gh.runnerReadCount() != 1 {
		t.Fatalf("a read that stands answers the next run and the panel: %d (%v)", f.gh.runnerReadCount(), err)
	}
	// On demand, but not at once: GitHub is asked once per gap.
	advance(time.Second)
	if _, err := f.c.Runners(CiRunnersRequest{Dir: f.dir, Refresh: true}); err != nil || f.gh.runnerReadCount() != 1 {
		t.Fatalf("a refresh within the gap reads nothing: %d (%v)", f.gh.runnerReadCount(), err)
	}
	advance(ciRunnersMinGap)
	if _, err := f.c.Runners(CiRunnersRequest{Dir: f.dir, Refresh: true}); err != nil || f.gh.runnerReadCount() != 2 {
		t.Fatalf("a refresh after the gap reads: %d (%v)", f.gh.runnerReadCount(), err)
	}
	advance(ciRunnersTTL - time.Second)
	f.c.Runners(CiRunnersRequest{Dir: f.dir})
	if f.gh.runnerReadCount() != 2 {
		t.Fatalf("a read stands for %s: %d", ciRunnersTTL, f.gh.runnerReadCount())
	}
	advance(2 * time.Second)
	f.c.Runners(CiRunnersRequest{Dir: f.dir})
	if f.gh.runnerReadCount() != 3 {
		t.Fatalf("and is read again once it has gone: %d", f.gh.runnerReadCount())
	}
}

// A caller that saw a read gone stale, and then waited for another caller's flight, must not start a flight of its own on
// the heels of the one that just read: the flight looks at the cache again, so two reads are never closer than the gap.
func TestTwoReadsOfTheRunnersAreNeverCloserThanTheGap(t *testing.T) {
	t.Parallel()
	f := makeRunnerFixture(t, runnerWorkflow, projectRunner("online", false))
	var clock sync.Mutex
	now := time.Date(2026, 12, 20, 14, 0, 0, 0, time.UTC)
	f.c.now = func() time.Time {
		clock.Lock()
		defer clock.Unlock()
		return now
	}
	advance := func(d time.Duration) {
		clock.Lock()
		defer clock.Unlock()
		now = now.Add(d)
	}
	project := canonicalRunDir(f.dir)
	repo := f.c.pinnedRepo(context.Background(), project)
	if repo != "acme/app" {
		t.Fatalf("the fixture's repository is %q", repo)
	}
	f.c.fetchRunners(project, repo)
	if f.gh.runnerReadCount() != 1 {
		t.Fatalf("the first flight reads: %d", f.gh.runnerReadCount())
	}
	advance(ciRunnersMinGap - time.Second)
	if read := f.c.fetchRunners(project, repo); f.gh.runnerReadCount() != 1 || len(read.runners) != 1 {
		t.Fatalf("a flight that starts within the gap of a read answers with it: %d reads, %+v", f.gh.runnerReadCount(), read)
	}
	advance(time.Second)
	f.c.fetchRunners(project, repo)
	if f.gh.runnerReadCount() != 2 {
		t.Fatalf("a flight that starts once the gap has passed reads: %d", f.gh.runnerReadCount())
	}
}

// What GitHub refuses stands longer: the same answer comes back until the account changes, and asking again every half
// minute would only spend the rate limit.
func TestARefusalOfGitHubStandsLongerThanAnAnswer(t *testing.T) {
	t.Parallel()
	f := makeRunnerFixture(t, runnerWorkflow)
	f.gh.set(func(g *fakeRemoteGh) {
		g.runnersErr = errors.New("gh: Must have admin rights to Repository. (HTTP 403)")
	})
	now := time.Date(2026, 12, 20, 14, 0, 0, 0, time.UTC)
	var clock sync.Mutex
	f.c.now = func() time.Time {
		clock.Lock()
		defer clock.Unlock()
		return now
	}
	advance := func(d time.Duration) {
		clock.Lock()
		defer clock.Unlock()
		now = now.Add(d)
	}
	for range 3 {
		if _, err := f.c.Runners(CiRunnersRequest{Dir: f.dir}); err != nil {
			t.Fatal(err)
		}
		advance(time.Minute)
	}
	if f.gh.runnerReadCount() != 1 {
		t.Fatalf("three panels in three minutes, one refused read: %d", f.gh.runnerReadCount())
	}
	advance(ciRunnersRefusedTTL)
	f.c.Runners(CiRunnersRequest{Dir: f.dir})
	if f.gh.runnerReadCount() != 2 {
		t.Fatalf("read again once it has gone: %d", f.gh.runnerReadCount())
	}
	f.gh.set(func(g *fakeRemoteGh) { g.runnersErr = nil; g.runners = []string{projectRunner("online", false)} })
	advance(ciRunnersMinGap)
	answer, _ := f.c.Runners(CiRunnersRequest{Dir: f.dir, Refresh: true})
	if f.gh.runnerReadCount() != 3 || answer.Runners[0].State != remoteci.RunnerOnline {
		t.Fatalf("the developer's refresh reads at once, signed in or not: %d %+v", f.gh.runnerReadCount(), answer.Runners)
	}
}

// AC-2: the answer the Remote CI block shows, for each machine the project names.
func TestTheStateOfTheProjectsMachinesIsAnswered(t *testing.T) {
	t.Parallel()
	f := makeRunnerFixture(t, runnerWorkflow, projectRunner("online", false))
	answer, err := f.c.Runners(CiRunnersRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	if len(answer.Runners) != 1 || answer.SaaSFoundry != true || answer.Problems != 0 || answer.At == 0 {
		t.Fatalf("answer: %+v", answer)
	}
	got := answer.Runners[0]
	if got.Label != runnerLabel || got.From != molten.RunnerFromPipeline || got.File != molten.ProjectPipelineFile || got.Key != "ci.runner" || got.Line == 0 {
		t.Fatalf("where the label is named: %+v", got)
	}
	if got.State != remoteci.RunnerOnline || got.Registered != 1 || got.Since == 0 || got.Reason != "" || got.Unused || len(got.Exposed) != 0 {
		t.Fatalf("its state: %+v", got)
	}
	if len(got.Jobs) != 1 || got.Jobs[0].Name != "gotest" {
		t.Fatalf("the jobs of the local CI that run on it, and not the one that runs on GitHub's runners: %+v", got.Jobs)
	}
	if len(got.Files) != 1 || got.Files[0].File != ".github/workflows/ci.yml" || got.Files[0].Line == 0 {
		t.Fatalf("the workflow that runs jobs on it: %+v", got.Files)
	}
}

func TestEachStateOfAMachineIsAnswered(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		runners []string
		err     error
		state   string
		reason  string
	}{
		"online":                 {runners: []string{projectRunner("online", false)}, state: remoteci.RunnerOnline},
		"busy":                   {runners: []string{projectRunner("online", true)}, state: remoteci.RunnerBusy},
		"offline":                {runners: []string{projectRunner("offline", false)}, state: remoteci.RunnerOffline},
		"unregistered":           {runners: []string{runnerJson(2, "online", false, "self-hosted", "spare-desk")}, state: remoteci.RunnerOffline},
		"without the admin role": {err: errors.New("gh: Not Found (HTTP 404)"), state: remoteci.RunnerUnknown, reason: remoteci.ReasonNoAdmin},
		"signed out":             {err: errors.New("gh auth login"), state: remoteci.RunnerUnknown, reason: remoteci.ReasonLoggedOut},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeRunnerFixture(t, runnerWorkflow, tc.runners...)
			f.gh.set(func(g *fakeRemoteGh) { g.runnersErr = tc.err })
			answer, err := f.c.Runners(CiRunnersRequest{Dir: f.dir})
			if err != nil || len(answer.Runners) != 1 {
				t.Fatalf("%+v %v", answer, err)
			}
			got := answer.Runners[0]
			if got.State != tc.state || got.Reason != "" != (tc.reason != "") {
				t.Fatalf("state %q, reason %q: %+v", tc.state, tc.reason, got)
			}
			if tc.reason != "" && (got.ReasonText == nil || got.ReasonText.Code != "mission.build.github."+tc.reason) {
				t.Fatalf("the reason is a text a window words: %+v", got.ReasonText)
			}
			if tc.state == remoteci.RunnerUnknown && got.Registered != 0 {
				t.Fatalf("an unknown state counts no runner: %+v", got)
			}
		})
	}
}

// GitHub gives no date for a runner going offline: "since" is when this computer first read the state, and it moves only
// when the state does.
func TestSinceIsWhenThisComputerFirstReadTheState(t *testing.T) {
	t.Parallel()
	f := makeRunnerFixture(t, runnerWorkflow, projectRunner("offline", false))
	var clock sync.Mutex
	now := time.Date(2026, 12, 20, 14, 2, 0, 0, time.UTC)
	f.c.now = func() time.Time {
		clock.Lock()
		defer clock.Unlock()
		return now
	}
	advance := func(d time.Duration) {
		clock.Lock()
		defer clock.Unlock()
		now = now.Add(d)
	}
	since := func(refresh bool) int64 {
		answer, err := f.c.Runners(CiRunnersRequest{Dir: f.dir, Refresh: refresh})
		if err != nil || len(answer.Runners) != 1 {
			t.Fatalf("%+v %v", answer, err)
		}
		return answer.Runners[0].Since
	}
	first := since(false)
	advance(10 * time.Minute)
	if got := since(true); got != first {
		t.Fatalf("still offline, still since %d: %d", first, got)
	}
	f.gh.set(func(g *fakeRemoteGh) { g.runners = []string{projectRunner("online", false)} })
	advance(time.Minute)
	online := since(true)
	if online != now.UnixMilli() {
		t.Fatalf("online now: %d, %d", online, now.UnixMilli())
	}
	f.gh.set(func(g *fakeRemoteGh) { g.runners = []string{projectRunner("online", true)} })
	advance(time.Minute)
	if got := since(true); got == online {
		t.Fatalf("a state that changed (busy) dates again: %d", got)
	}
}

func TestWhatTheValidatorFindsIsInTheAnswer(t *testing.T) {
	t.Parallel()
	unused := makeRunnerFixture(t, strings.ReplaceAll(runnerWorkflow, "[self-hosted, vps-atelier]", "ubuntu-latest"), projectRunner("online", false))
	answer, err := unused.c.Runners(CiRunnersRequest{Dir: unused.dir})
	if err != nil || len(answer.Runners) != 1 {
		t.Fatalf("%+v %v", answer, err)
	}
	if got := answer.Runners[0]; !got.Unused || got.Open != ".github/workflows/ci.yml" || len(got.Jobs) != 0 || answer.Problems != 1 {
		t.Fatalf("no workflow runs on the label: %+v (problems %d)", got, answer.Problems)
	}
	exposed := makeRunnerFixture(t, strings.Replace(runnerWorkflow, "on:\n  push:\n    branches: [develop]", "on: [push, pull_request]", 1), projectRunner("online", false))
	answer, err = exposed.c.Runners(CiRunnersRequest{Dir: exposed.dir})
	if err != nil || len(answer.Runners) != 1 {
		t.Fatalf("%+v %v", answer, err)
	}
	if got := answer.Runners[0]; got.Unused || len(got.Exposed) != 1 || got.Exposed[0] != ".github/workflows/ci.yml › Backend" || answer.Problems != 1 {
		t.Fatalf("a pull request from a fork can start the job: %+v (problems %d)", got, answer.Problems)
	}
	// A job of a reusable workflow is started by the pull requests of the workflow that calls it; a guard on the call keeps them off.
	reusable := makeRunnerFixture(t, strings.Replace(runnerWorkflow, "on:\n  push:\n    branches: [develop]", "on: workflow_call", 1), projectRunner("online", false))
	reusable.commitOnTop(t, map[string]string{".github/workflows/call.yml": "name: Call\non: pull_request\njobs:\n  call:\n    uses: ./.github/workflows/ci.yml\n"})
	answer, err = reusable.c.Runners(CiRunnersRequest{Dir: reusable.dir})
	if err != nil || len(answer.Runners) != 1 {
		t.Fatalf("%+v %v", answer, err)
	}
	if got := answer.Runners[0]; len(got.Exposed) != 1 || got.Exposed[0] != ".github/workflows/ci.yml › Backend" || answer.Problems != 1 {
		t.Fatalf("a pull request reaches the job through the workflow that calls it: %+v (problems %d)", got, answer.Problems)
	}
	guarded := makeRunnerFixture(t, strings.Replace(runnerWorkflow, "on:\n  push:\n    branches: [develop]", "on: workflow_call", 1), projectRunner("online", false))
	guarded.commitOnTop(t, map[string]string{".github/workflows/call.yml": "name: Call\non: pull_request\njobs:\n  call:\n    if: github.event.pull_request.head.repo.full_name == github.repository\n    uses: ./.github/workflows/ci.yml\n"})
	// The condition is a second line that the answer counts only on a repository read as private: with no visibility read, the
	// job is exposed all the same (TestAConditionDoesNotKeepAForkOffAJobOfAPublicRepository).
	guarded.gh.set(func(g *fakeRemoteGh) { g.visibility = "private" })
	answer, err = guarded.c.Runners(CiRunnersRequest{Dir: guarded.dir})
	if err != nil || len(answer.Runners) != 1 || len(answer.Runners[0].Exposed) != 0 || answer.Problems != 0 {
		t.Fatalf("the call keeps your own workflows from sending forks there: %+v %v", answer, err)
	}
}

// A condition on a job is no protection against a fork's pull request, which runs its own copy of the workflow file: on a
// public repository a job a pull request reaches is exposed whatever its condition says, and the answer says the repository
// is public so that the block warns strongly. A visibility gh cannot read fails safe: it is "unknown" in the answer and counts
// as public, so a public repository never shows no warning because gh could not say. Only a private or internal repository
// has the condition as a second line that the answer does not count.
func TestAConditionDoesNotKeepAForkOffAJobOfAPublicRepository(t *testing.T) {
	t.Parallel()
	guard := "    if: github.event.pull_request.head.repo.full_name == github.repository\n"
	open := strings.Replace(runnerWorkflow, "on:\n  push:\n    branches: [develop]", "on: [push, pull_request]", 1)
	guarded := strings.Replace(open, "    runs-on:", guard+"    runs-on:", 1)
	cases := map[string]struct {
		workflow   string
		visibility string
		// answered is the visibility the answer carries: what gh said, "unknown" when it could not say.
		answered string
		exposed  bool
		reads    int
	}{
		"a public repository, an open job":          {workflow: open, visibility: "public", answered: "public", exposed: true, reads: 1},
		"a public repository, a guarded job":        {workflow: guarded, visibility: "public", answered: "public", exposed: true, reads: 1},
		"a private repository, an open job":         {workflow: open, visibility: "private", answered: "private", exposed: true, reads: 1},
		"a private repository, a guarded job":       {workflow: guarded, visibility: "private", answered: "private", reads: 1},
		"an internal repository, a guarded job":     {workflow: guarded, visibility: "internal", answered: "internal", reads: 1},
		"a visibility that cannot be read, guarded": {workflow: guarded, answered: CiVisibilityUnknown, exposed: true, reads: 1},
		"a visibility that cannot be read, an open": {workflow: open, answered: CiVisibilityUnknown, exposed: true, reads: 1},
		"a public repository, pushes only":          {workflow: runnerWorkflow, visibility: "public"},
		"a visibility that cannot be read, pushes":  {workflow: runnerWorkflow},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeRunnerFixture(t, tc.workflow, projectRunner("online", false))
			f.gh.set(func(g *fakeRemoteGh) { g.visibility = tc.visibility })
			answer, err := f.c.Runners(CiRunnersRequest{Dir: f.dir})
			if err != nil || len(answer.Runners) != 1 {
				t.Fatalf("%+v %v", answer, err)
			}
			if got := len(answer.Runners[0].Exposed) == 1; got != tc.exposed {
				t.Fatalf("exposed %v, want %v: %+v", answer.Runners[0].Exposed, tc.exposed, answer)
			}
			if (answer.Problems == 1) != tc.exposed {
				t.Fatalf("problems %d, want %v", answer.Problems, tc.exposed)
			}
			if answer.Visibility != tc.answered {
				t.Fatalf("visibility %q, want %q", answer.Visibility, tc.answered)
			}
			if got := f.gh.visibilityReadCount(); got != tc.reads {
				t.Fatalf("the repository's visibility was read %d times, want %d: nothing is asked when no pull request reaches a job, and once when one does", got, tc.reads)
			}
		})
	}
}

// The block polls every minute: a visibility gh could not read stands for ciVisibilityRefusedTTL, as a runners read GitHub
// refused does, so the poll does not ask again for an answer that has not changed. The panel's own refresh asks again once
// ciRunnersMinGap has passed, and an answer that arrives is kept for the usual time.
func TestAFailedVisibilityReadIsHeldForThePollsOfTheBlock(t *testing.T) {
	t.Parallel()
	guard := "    if: github.event.pull_request.head.repo.full_name == github.repository\n"
	open := strings.Replace(runnerWorkflow, "on:\n  push:\n    branches: [develop]", "on: [push, pull_request]", 1)
	f := makeRunnerFixture(t, strings.Replace(open, "    runs-on:", guard+"    runs-on:", 1), projectRunner("online", false))
	advance := runnerClock(f.c)
	poll := func(refresh bool) CiRunners {
		t.Helper()
		answer, err := f.c.Runners(CiRunnersRequest{Dir: f.dir, Refresh: refresh})
		if err != nil || len(answer.Runners) != 1 {
			t.Fatalf("%+v %v", answer, err)
		}
		return answer
	}
	reads := func(want int, why string) {
		t.Helper()
		if got := f.gh.visibilityReadCount(); got != want {
			t.Fatalf("%s: %d reads of the visibility, want %d", why, got, want)
		}
	}
	if got := poll(false); got.Visibility != CiVisibilityUnknown || len(got.Runners[0].Exposed) != 1 {
		t.Fatalf("gh cannot say, so the job is exposed all the same: %+v", got)
	}
	reads(1, "the first poll")
	for range 4 {
		advance(time.Minute)
		if got := poll(false); got.Visibility != CiVisibilityUnknown || len(got.Runners[0].Exposed) != 1 {
			t.Fatalf("the failure stands: %+v", got)
		}
	}
	reads(1, "four minutes of polls every minute")
	advance(ciVisibilityRefusedTTL)
	poll(false)
	reads(2, "the hold is over")
	poll(true)
	reads(2, "a refresh before the shortest gap")
	advance(ciRunnersMinGap)
	poll(true)
	reads(3, "a refresh after the shortest gap asks again, held or not")
	f.gh.set(func(g *fakeRemoteGh) { g.visibility = "private" })
	advance(ciRunnersMinGap)
	if got := poll(false); got.Visibility != CiVisibilityUnknown {
		t.Fatalf("a poll is held while the failure stands: %+v", got)
	}
	reads(3, "a poll inside the hold")
	if got := poll(true); got.Visibility != "private" || len(got.Runners[0].Exposed) != 0 {
		t.Fatalf("the refresh reads what gh says now: %+v", got)
	}
	reads(4, "the refresh")
	advance(time.Minute)
	poll(false)
	reads(4, "an answer that arrived is kept")
}

func TestAProjectThatNamesNoMachineReadsNothing(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.gh.set(func(g *fakeRemoteGh) { g.runners = []string{projectRunner("online", false)} })
	answer, err := f.c.Runners(CiRunnersRequest{Dir: f.dir})
	if err != nil || len(answer.Runners) != 0 || answer.At != 0 || !answer.SaaSFoundry {
		t.Fatalf("%+v %v", answer, err)
	}
	if f.gh.runnerReadCount() != 0 {
		t.Fatalf("GitHub is not asked of a machine nobody named: %d", f.gh.runnerReadCount())
	}
}

// The machines a SaaSFoundryAI project lends are read from its manifest, by label.
func TestTheMachinesOfASaaSFoundryAIManifestAreListed(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	completionWrite(t, filepath.Join(f.dir, molten.ProjectSaaSFoundryFile), `{"workflow":{"workingBranch":"develop"},"ci":{"overflow":{"to":"github","when":"loaded"},"resources":{"machines":[
		{"label":"spare-desk","platform":"linux","trusted":false}]}}}`)
	f.gh.set(func(g *fakeRemoteGh) {
		g.runners = []string{runnerJson(3, "online", true, "self-hosted", "spare-desk")}
	})
	answer, err := f.c.Runners(CiRunnersRequest{Dir: f.dir})
	if err != nil || len(answer.Runners) != 1 {
		t.Fatalf("%+v %v", answer, err)
	}
	got := answer.Runners[0]
	if got.Label != "spare-desk" || got.From != molten.RunnerFromManifest || got.File != molten.ProjectSaaSFoundryFile || got.Key != "ci.resources.machines[0].label" || got.Line == 0 || got.State != remoteci.RunnerBusy {
		t.Fatalf("%+v", got)
	}
}

// AC-4: nothing that leaves MoltenTerm for a machine, or comes back from one, is an address or a credential.
func TestWhatCarriesAMachineToTheWindowHoldsNoAddressOrCredential(t *testing.T) {
	t.Parallel()
	for _, value := range []any{CiRunners{}, CiRunner{}, CiRunnerJob{}, CiRunnerFile{}, CiRunnerHanded{}, CiRunnersRequest{}} {
		typ := reflect.TypeOf(value)
		for i := 0; i < typ.NumField(); i++ {
			name, _, _ := strings.Cut(typ.Field(i).Tag.Get("json"), ",")
			if name != "" && molten.RefusedField("ci."+name) {
				t.Errorf("%s.%s (%q) would hold an address or a credential", typ.Name(), typ.Field(i).Name, name)
			}
		}
	}
	for _, typ := range []reflect.Type{reflect.TypeOf(CiJobRecord{}), reflect.TypeOf(CiVerdict{})} {
		field, ok := typ.FieldByName("Runner")
		if !ok || field.Type.Kind() != reflect.String || field.Tag.Get("json") != "runner,omitempty" {
			t.Errorf("%s names the machine by its label: %+v", typ.Name(), field)
		}
	}
}

// AC-4: MoltenTerm never asks for a registration token, never removes a runner and never writes where a machine is. The
// words of a registration are the guide's (a Markdown page and the interface's texts), never a call or a command of the code.
func TestNoCodeAsksForARunnerTokenOrRegistersOne(t *testing.T) {
	t.Parallel()
	forbidden := []string{"registration-token", "remove-token", "actions/runners/", "config.sh", "svc.sh", "ssh-keygen", "ssh-copy-id"}
	// Where code reaches a runner from: the molten packages, the wsh commands, the RPC layer and Electron's main process.
	roots := []string{filepath.Join("..", "..", "molten"), filepath.Join("..", "..", "..", "cmd", "wsh"), filepath.Join("..", "..", "wshrpc"), filepath.Join("..", "..", "..", "emain")}
	var seen int
	for _, root := range roots {
		err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			isCode := strings.HasSuffix(path, ".go") || strings.HasSuffix(path, ".ts") || strings.HasSuffix(path, ".tsx")
			isTest := strings.HasSuffix(path, "_test.go") || strings.Contains(filepath.Base(path), ".test.")
			if d.IsDir() || !isCode || isTest {
				return nil
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			seen++
			for _, word := range forbidden {
				// The one place that lists runners reads them: its path is "actions/runners?", never a path that changes one.
				text := strings.ReplaceAll(string(data), "actions/runners?", "")
				if strings.Contains(text, word) {
					t.Errorf("%s holds %q: no code of MoltenTerm registers, removes or reaches a runner", path, word)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if seen < 100 {
		t.Fatalf("only %d Go files were read: the scan is broken", seen)
	}
}

// AC-2, AC-4, end to end: a loaded computer, a machine that is up. The job goes to it, GitHub's run of the commit gives its
// verdict, every place says the machine's label where it would say GitHub, and no call of the whole run lists a token,
// registers or removes a runner.
func TestAJobThatRanOnTheMachineIsNamedByItsLabel(t *testing.T) {
	t.Parallel()
	f := makeRunnerFixture(t, runnerWorkflow, projectRunner("online", false))
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJsonOf(42, "push", "completed", "success", f.sha)}
		g.jobs[42] = []string{
			remoteJobOnJson("Backend", "success", f.sha, 42, "self-hosted", "vps-atelier"),
			remoteJobOnJson("Lint", "success", f.sha, 42, "ubuntu-latest"),
		}
	})
	f.load(t)
	started := f.start(t)
	f.unload()
	if job := jobOf(started, "gotest"); job.Place != CiPlaceRemote || job.Why != "remote: computer loaded" {
		t.Fatalf("handed to the machine: %+v", job)
	}
	rec := waitCi(t, f.c, f.dir, started.Id)
	if rec.Status != CiStateSuccess || f.ranHere("gotest") || f.ranHere("lint") {
		t.Fatalf("both ran remote: %+v", rec)
	}
	gotest := jobOf(rec, "gotest")
	if gotest.Where != "self-hosted vps-atelier run 42" || gotest.Runner != runnerLabel || gotest.Place != CiPlaceRemote {
		t.Fatalf("the machine's label where GitHub would be: %+v", gotest)
	}
	lint := jobOf(rec, "lint")
	if lint.Where != "github-actions run 42" || lint.Runner != "" {
		t.Fatalf("a job on GitHub's runners is still GitHub's: %+v", lint)
	}
	f.waitStatus(t, "local-gotest success ran on self-hosted vps-atelier run 42")
	f.waitStatus(t, "local-lint success ran on github-actions run 42")
	if chunk, err := f.c.ReadLog(f.dir, rec.Id, "gotest", 0); err != nil || !strings.Contains(chunk.Text, "success: ran on self-hosted vps-atelier run 42 ") {
		t.Fatalf("the log says where it ran: %+v %v", chunk, err)
	}
	verdict, err := f.c.Status(f.dir, "HEAD")
	if err != nil || verdict.Jobs["gotest"].Runner != runnerLabel || verdict.Jobs["gotest"].Where != "self-hosted vps-atelier run 42" {
		t.Fatalf("molten ci status says it too: %+v %v", verdict.Jobs["gotest"], err)
	}
	for _, call := range f.gh.called() {
		if strings.Contains(call, "registration-token") || strings.Contains(call, "remove-token") || (strings.Contains(call, "actions/runners") && strings.Contains(call, "-X")) {
			t.Fatalf("a run asks GitHub for a token or changes a runner: %q", call)
		}
	}
	if reads := f.gh.runnerReadCount(); reads != 1 {
		t.Fatalf("the runners were listed once: %d", reads)
	}
}

func TestAFailedJobOnTheMachineSaysWhereAndKeepsItsPage(t *testing.T) {
	t.Parallel()
	f := makeRunnerFixture(t, runnerWorkflow, projectRunner("online", false))
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJsonOf(42, "push", "completed", "failure", f.sha)}
		g.jobs[42] = []string{
			remoteJobOnJson("Backend", "failure", f.sha, 42, "self-hosted", "vps-atelier"),
			remoteJobOnJson("Lint", "success", f.sha, 42, "ubuntu-latest"),
		}
	})
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	gotest := jobOf(rec, "gotest")
	if rec.Status != CiStateFailure || gotest.Status != CiStateFailure || gotest.Runner != runnerLabel || gotest.Url == "" || !strings.Contains(gotest.Why, "self-hosted vps-atelier run 42") {
		t.Fatalf("red, on the machine, with its page: %+v", gotest)
	}
}

// remoteJobStateOnJson is a job of a run that is not over, with the labels it asked its runner for.
func remoteJobStateOnJson(name string, status string, sha string, run int64, labels ...string) string {
	quoted := make([]string, 0, len(labels))
	for _, label := range labels {
		quoted = append(quoted, fmt.Sprintf("%q", label))
	}
	return fmt.Sprintf(`{"name":%q,"status":%q,"conclusion":"","head_sha":%q,"html_url":"https://github.example/acme/app/actions/runs/%d/job/7","labels":[%s]}`,
		name, status, sha, run, strings.Join(quoted, ","))
}

// runnerClock puts the run's clock in the test's hands and returns how it moves forward.
func runnerClock(c *Ci) func(d time.Duration) {
	var lock sync.Mutex
	now := time.Date(2026, 12, 20, 14, 0, 0, 0, time.UTC)
	c.now = func() time.Time {
		lock.Lock()
		defer lock.Unlock()
		return now
	}
	return func(d time.Duration) {
		lock.Lock()
		defer lock.Unlock()
		now = now.Add(d)
	}
}

// waitingOnTheMachine: a run on a loaded computer whose Backend job (gotest) GitHub holds in the given state for the
// project's machine, and whose Lint job (lint) is done on GitHub's runners.
func waitingOnTheMachine(t *testing.T, status string, runner string) (*overflowFixture, CiRunRecord, func(d time.Duration)) {
	t.Helper()
	f := makeRunnerFixture(t, runnerWorkflow, runner)
	advance := runnerClock(f.c)
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJsonOf(42, "push", "in_progress", "", f.sha)}
		g.jobs[42] = []string{
			remoteJobStateOnJson("Backend", status, f.sha, 42, "self-hosted", runnerLabel),
			remoteJobOnJson("Lint", "success", f.sha, 42, "ubuntu-latest"),
		}
	})
	f.load(t)
	started := f.start(t)
	if job := jobOf(started, "gotest"); job.Place != CiPlaceRemote {
		t.Fatalf("handed to the machine, which was up: %+v", job)
	}
	f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool { return job.Wait == "waiting for self-hosted vps-atelier run 42" })
	return f, started, advance
}

// finishOnTheMachine: GitHub's run ends, the machine's job green.
func (f *overflowFixture) finishOnTheMachine() {
	f.gh.set(func(g *fakeRemoteGh) {
		g.runs = []string{remoteRunJsonOf(42, "push", "completed", "success", f.sha)}
		g.jobs[42] = []string{
			remoteJobOnJson("Backend", "success", f.sha, 42, "self-hosted", runnerLabel),
			remoteJobOnJson("Lint", "success", f.sha, 42, "ubuntu-latest"),
		}
	})
}

// AC-2, "nothing waits": the machine went offline after the job was handed to it, and GitHub keeps the job queued for a
// runner that is not there. The job is taken back here, with the reason, instead of waiting out the limit to end red.
func TestAJobStillQueuedForAMachineThatWentOfflineIsTakenBackHere(t *testing.T) {
	t.Parallel()
	f, started, advance := waitingOnTheMachine(t, "queued", projectRunner("online", false))
	f.gh.set(func(g *fakeRemoteGh) { g.runners = []string{projectRunner("offline", false)} })
	advance(ciRunnersTTL + time.Second)
	f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool { return job.Place == CiPlaceLocal })
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	gotest := jobOf(rec, "gotest")
	if rec.Status != CiStateSuccess || !f.ranHere("gotest") || f.ranHere("lint") {
		t.Fatalf("gotest ran here, and lint stayed remote: %+v", rec)
	}
	if gotest.Place != CiPlaceLocal || gotest.Runner != "" || gotest.Wait != "" || gotest.Why != "local: the project's runner vps-atelier went offline before it started the job" ||
		gotest.WhyText == nil || gotest.WhyText.Code != "mission.ci.overflow.runnerLost" {
		t.Fatalf("the job ran here and says why: %+v", gotest)
	}
	if chunk, err := f.c.ReadLog(f.dir, rec.Id, "gotest", 0); err != nil || !strings.Contains(chunk.Text, "went offline before it started the job") {
		t.Fatalf("the log says why: %+v %v", chunk, err)
	}
}

// GitHub says a job no runner has picked up with more than "queued": a job held for an environment's approval is "waiting",
// one that has not been dispatched "pending" or "requested". Each is taken back, the same as a queued one.
func TestAJobNoRunnerHasPickedUpIsTakenBackWhateverItsWaitingStatus(t *testing.T) {
	t.Parallel()
	for _, status := range []string{"waiting", "pending", "requested"} {
		t.Run(status, func(t *testing.T) {
			t.Parallel()
			f, started, advance := waitingOnTheMachine(t, status, projectRunner("online", false))
			f.gh.set(func(g *fakeRemoteGh) { g.runners = []string{projectRunner("offline", false)} })
			advance(ciRunnersTTL + time.Second)
			f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool { return job.Place == CiPlaceLocal })
			f.unload()
			rec := waitCi(t, f.c, f.dir, started.Id)
			if gotest := jobOf(rec, "gotest"); rec.Status != CiStateSuccess || !f.ranHere("gotest") || gotest.Why != "local: the project's runner vps-atelier went offline before it started the job" {
				t.Fatalf("a job in %q is taken back here: %+v", status, gotest)
			}
		})
	}
}

// A leg of a matrix that the machine has already run to its end says the machine took the job: the legs still queued behind
// it stay remote when the machine goes offline, they are not sent back here with the whole job.
func TestAMatrixLegTheMachineFinishedKeepsTheQueuedLegsRemoteWhenItGoesOffline(t *testing.T) {
	t.Parallel()
	f := makeRunnerFixture(t, runnerWorkflow, projectRunner("online", false))
	advance := runnerClock(f.c)
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJsonOf(42, "push", "in_progress", "", f.sha)}
		g.jobs[42] = []string{
			remoteJobOnJson("Backend", "success", f.sha, 42, "self-hosted", runnerLabel),
			remoteJobStateOnJson("Backend", "queued", f.sha, 42, "self-hosted", runnerLabel),
			remoteJobOnJson("Lint", "success", f.sha, 42, "ubuntu-latest"),
		}
	})
	f.load(t)
	started := f.start(t)
	f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool { return job.Wait == "waiting for self-hosted vps-atelier run 42" })
	f.gh.set(func(g *fakeRemoteGh) { g.runners = []string{projectRunner("offline", false)} })
	advance(ciRunnersTTL + time.Second)
	// Two more reads of the commit's runs: a whole poll has looked at the job after the machine went offline.
	reads := f.gh.readCount()
	completionPoll(t, func() bool { return f.gh.readCount() >= reads+2 })
	f.finishOnTheMachine()
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	gotest := jobOf(rec, "gotest")
	if rec.Status != CiStateSuccess || f.ranHere("gotest") || gotest.Place != CiPlaceRemote || gotest.Runner != runnerLabel {
		t.Fatalf("the machine gave the verdict, the queued leg was not sent back: %+v", gotest)
	}
}

// A job the machine has started stays with it: a started job is not taken back mid-run, even when the machine reads offline.
func TestAJobTheMachineStartedStaysWithItWhenItGoesOffline(t *testing.T) {
	t.Parallel()
	f, started, advance := waitingOnTheMachine(t, "in_progress", projectRunner("online", true))
	f.gh.set(func(g *fakeRemoteGh) { g.runners = []string{projectRunner("offline", false)} })
	advance(ciRunnersTTL + time.Second)
	// Two more reads of the commit's runs: a whole poll has looked at the job after the machine went offline.
	reads := f.gh.readCount()
	completionPoll(t, func() bool { return f.gh.readCount() >= reads+2 })
	f.finishOnTheMachine()
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	gotest := jobOf(rec, "gotest")
	if rec.Status != CiStateSuccess || f.ranHere("gotest") || gotest.Place != CiPlaceRemote || gotest.Runner != runnerLabel {
		t.Fatalf("the machine gave the verdict: %+v", gotest)
	}
}

// Only a machine that reads offline takes a queued job back: one that is online or busy will start it, and one whose state
// is not known (no admin role, gh signed out) says nothing about the job.
func TestAJobQueuedForAMachineThatIsNotOfflineKeepsWaiting(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		runners []string
		err     error
	}{
		"online":  {runners: []string{projectRunner("online", false)}},
		"busy":    {runners: []string{projectRunner("online", true)}},
		"unknown": {err: errors.New("gh: Must have admin rights to Repository. (HTTP 403)")},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f, started, advance := waitingOnTheMachine(t, "queued", projectRunner("online", false))
			f.gh.set(func(g *fakeRemoteGh) { g.runners, g.runnersErr = tc.runners, tc.err })
			advance(ciRunnersRefusedTTL + time.Second)
			// The poll asked again for the machine's state, and the job stayed where it was.
			completionPoll(t, func() bool { return f.gh.runnerReadCount() >= 2 })
			reads := f.gh.readCount()
			completionPoll(t, func() bool { return f.gh.readCount() >= reads+2 })
			f.finishOnTheMachine()
			f.unload()
			rec := waitCi(t, f.c, f.dir, started.Id)
			gotest := jobOf(rec, "gotest")
			if rec.Status != CiStateSuccess || f.ranHere("gotest") || gotest.Place != CiPlaceRemote || gotest.Runner != runnerLabel {
				t.Fatalf("the machine gave the verdict: %+v", gotest)
			}
		})
	}
}

// AC-2, end to end: the machine is offline, the run starts, and nothing waits for it.
func TestARunWhoseMachineIsOfflineRunsItsJobsHere(t *testing.T) {
	t.Parallel()
	f := makeRunnerFixture(t, runnerWorkflow, projectRunner("offline", false))
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJsonOf(42, "push", "completed", "success", f.sha)}
		g.jobs[42] = []string{remoteJobOnJson("Lint", "success", f.sha, 42, "ubuntu-latest")}
	})
	f.load(t)
	started := f.start(t)
	f.unload()
	gotest := jobOf(started, "gotest")
	if gotest.Place != CiPlaceLocal || gotest.Why != "local: the project's runner vps-atelier is offline" || gotest.WhyText == nil || gotest.WhyText.Code != "mission.ci.overflow.runnerOffline" {
		t.Fatalf("the job runs here, and says why: %+v", gotest)
	}
	rec := waitCi(t, f.c, f.dir, started.Id)
	if rec.Status != CiStateSuccess || !f.ranHere("gotest") || f.ranHere("lint") {
		t.Fatalf("gotest ran here, lint ran remote: %+v", rec)
	}
	if got := jobOf(rec, "gotest"); got.Runner != "" || got.Where != "" || got.Why != "local: the project's runner vps-atelier is offline" {
		t.Fatalf("%+v", got)
	}
}
