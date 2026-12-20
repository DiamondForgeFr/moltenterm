// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package remoteci

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
)

// #2982 (FR-MC-051, AC-2): the state of the project's runner is what GitHub lists to the developer's own gh. The gh here is
// a fake that records its calls: no test reaches GitHub, and none registers a runner.

type fakeRunnerGh struct {
	lock    sync.Mutex
	pages   [][]string
	total   int
	err     error
	calls   []string
	badJson bool
}

func runnerJson(id int, name string, status string, busy bool, labels ...string) string {
	named := make([]string, 0, len(labels))
	for _, label := range labels {
		named = append(named, fmt.Sprintf(`{"id":1,"name":%q,"type":"custom"}`, label))
	}
	return fmt.Sprintf(`{"id":%d,"name":%q,"os":"Linux","status":%q,"busy":%v,"labels":[%s]}`, id, name, status, busy, strings.Join(named, ","))
}

func (f *fakeRunnerGh) gh(ctx context.Context, args ...string) ([]byte, error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.calls = append(f.calls, strings.Join(args, " "))
	if f.err != nil {
		return nil, f.err
	}
	if f.badJson {
		return []byte("not json"), nil
	}
	var page int
	if _, err := fmt.Sscanf(args[1][strings.LastIndex(args[1], "page=")+len("page="):], "%d", &page); err != nil || page < 1 {
		return nil, fmt.Errorf("unexpected gh call: %v", args)
	}
	total := f.total
	if total == 0 {
		for _, items := range f.pages {
			total += len(items)
		}
	}
	items := []string{}
	if page <= len(f.pages) {
		items = f.pages[page-1]
	}
	return []byte(fmt.Sprintf(`{"total_count":%d,"runners":[%s]}`, total, strings.Join(items, ","))), nil
}

func (f *fakeRunnerGh) called() []string {
	f.lock.Lock()
	defer f.lock.Unlock()
	return append([]string{}, f.calls...)
}

func TestTheStateOfAProjectsRunnerComesFromTheRunnersGitHubLists(t *testing.T) {
	t.Parallel()
	selfHosted := func(status string, busy bool, labels ...string) []string {
		return []string{runnerJson(1, "box", status, busy, append([]string{"self-hosted", "Linux", "X64"}, labels...)...)}
	}
	cases := map[string]struct {
		runners    []string
		state      string
		registered int
		online     int
	}{
		"online and free":         {runners: selfHosted("online", false, "vps-atelier"), state: RunnerOnline, registered: 1, online: 1},
		"online with a job":       {runners: selfHosted("online", true, "vps-atelier"), state: RunnerBusy, registered: 1, online: 1},
		"offline":                 {runners: selfHosted("offline", false, "vps-atelier"), state: RunnerOffline, registered: 1},
		"another case":            {runners: selfHosted("online", false, "VPS-Atelier"), state: RunnerOnline, registered: 1, online: 1},
		"a label nobody carries":  {runners: selfHosted("online", false, "spare-desk"), state: RunnerOffline},
		"no runner at all":        {runners: nil, state: RunnerOffline},
		"two machines, one free":  {runners: []string{runnerJson(1, "a", "online", true, "self-hosted", "vps-atelier"), runnerJson(2, "b", "online", false, "self-hosted", "vps-atelier")}, state: RunnerOnline, registered: 2, online: 2},
		"two machines, all busy":  {runners: []string{runnerJson(1, "a", "online", true, "self-hosted", "vps-atelier"), runnerJson(2, "b", "online", true, "self-hosted", "vps-atelier")}, state: RunnerBusy, registered: 2, online: 2},
		"one machine up, one not": {runners: []string{runnerJson(1, "a", "offline", false, "self-hosted", "vps-atelier"), runnerJson(2, "b", "online", false, "self-hosted", "vps-atelier")}, state: RunnerOnline, registered: 2, online: 1},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := &fakeRunnerGh{pages: [][]string{tc.runners}}
			runners, reason := RepoRunners(context.Background(), f.gh, "acme/app")
			if reason != nil {
				t.Fatalf("reason %+v", reason)
			}
			got := StateOfLabel(runners, "vps-atelier")
			if got.State != tc.state || got.Registered != tc.registered || got.Online != tc.online {
				t.Fatalf("state %+v, want %s registered %d online %d", got, tc.state, tc.registered, tc.online)
			}
			if Ready(got.State) != (tc.state == RunnerOnline || tc.state == RunnerBusy) {
				t.Fatalf("ready is wrong for %s", got.State)
			}
		})
	}
}

// Only the admin role lists a repository's runners: the refusal is its own reason, and the state is not known.
func TestWithoutTheAdminRoleTheStateIsUnknownWithItsReason(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		err  error
		code string
	}{
		"a 403":              {err: errors.New("gh: Must have admin rights to Repository. (HTTP 403)"), code: ReasonNoAdmin},
		"a 404":              {err: errors.New("gh: Not Found (HTTP 404)"), code: ReasonNoAdmin},
		"a token without it": {err: errors.New("gh: Resource not accessible by personal access token (HTTP 403)"), code: ReasonNoAdmin},
		"a rate limit":       {err: errors.New("gh: API rate limit exceeded (HTTP 403)"), code: ReasonRateLimited},
		"signed out":         {err: errors.New("gh auth login: you are not logged in"), code: ReasonLoggedOut},
		"no gh":              {err: errors.New("gh is not installed"), code: ReasonNoGh},
		"no network":         {err: errors.New("dial tcp: lookup api.github.com: no such host"), code: ReasonUnreachable},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := &fakeRunnerGh{err: tc.err}
			runners, reason := RepoRunners(context.Background(), f.gh, "acme/app")
			if runners != nil || reason == nil || reason.Code != tc.code {
				t.Fatalf("runners %v, reason %+v, want %s", runners, reason, tc.code)
			}
			if english, text := reason.Describe(); english == "" || text == nil || text.Code != "mission.build.github."+tc.code {
				t.Fatalf("the reason is worded: %q %+v", english, text)
			}
			if len(f.called()) != 1 {
				t.Fatalf("one failed read, one call: %v", f.called())
			}
		})
	}
}

func TestTheRunnersAreReadFromTheRepositoryAndNothingIsChanged(t *testing.T) {
	t.Parallel()
	f := &fakeRunnerGh{pages: [][]string{{runnerJson(1, "box", "online", false, "self-hosted", "vps-atelier")}}}
	if _, reason := RepoRunners(context.Background(), f.gh, "acme/app"); reason != nil {
		t.Fatalf("reason %+v", reason)
	}
	calls := f.called()
	if len(calls) != 1 || !strings.HasPrefix(calls[0], "api repos/{owner}/{repo}/actions/runners?") {
		t.Fatalf("calls: %v", calls)
	}
	for _, call := range calls {
		for _, word := range []string{"-X", "POST", "DELETE", "registration-token", "remove-token", "--method", "-f ", "-F "} {
			if strings.Contains(call, word) {
				t.Fatalf("reading the runners changes nothing and asks for no token: %q", call)
			}
		}
	}
	if _, reason := RepoRunners(context.Background(), f.gh, ""); reason == nil || reason.Code != ReasonNoRepo {
		t.Fatalf("no repository, no call: %+v", reason)
	}
	if len(f.called()) != 1 {
		t.Fatalf("a repository that is not GitHub's reads nothing: %v", f.called())
	}
}

func TestMoreRunnersThanOnePageAreReadPageByPage(t *testing.T) {
	t.Parallel()
	page := func(from int, count int) []string {
		items := make([]string, 0, count)
		for i := 0; i < count; i++ {
			items = append(items, runnerJson(from+i, fmt.Sprintf("r%d", from+i), "offline", false, "self-hosted", fmt.Sprintf("m%d", from+i)))
		}
		return items
	}
	last := append(page(100, 1), runnerJson(999, "box", "online", false, "self-hosted", "vps-atelier"))
	f := &fakeRunnerGh{pages: [][]string{page(0, 100), last}}
	runners, reason := RepoRunners(context.Background(), f.gh, "acme/app")
	if reason != nil || len(runners) != 102 {
		t.Fatalf("%d runners, reason %+v", len(runners), reason)
	}
	if got := StateOfLabel(runners, "vps-atelier"); got.State != RunnerOnline {
		t.Fatalf("the runner on page two is online: %+v", got)
	}
	if calls := f.called(); len(calls) != 2 || !strings.Contains(calls[1], "page=2") {
		t.Fatalf("calls: %v", calls)
	}
	// A list that never ends is no state: the machine may be where nothing looked.
	endless := &fakeRunnerGh{pages: [][]string{page(0, 100), page(100, 100), page(200, 100), page(300, 100), page(400, 100), page(500, 100), page(600, 100), page(700, 100), page(800, 100), page(900, 100)}, total: 5000}
	if runners, reason := RepoRunners(context.Background(), endless.gh, "acme/app"); runners != nil || reason == nil || reason.Code != ReasonUnreachable {
		t.Fatalf("runners %d, reason %+v", len(runners), reason)
	}
	if got := len(endless.called()); got != runnersMaxPages {
		t.Fatalf("%d calls, want at most %d", got, runnersMaxPages)
	}
}

func TestAnAnswerThatIsNotJsonIsNoState(t *testing.T) {
	t.Parallel()
	f := &fakeRunnerGh{badJson: true}
	if runners, reason := RepoRunners(context.Background(), f.gh, "acme/app"); runners != nil || reason == nil || reason.Code != ReasonUnreachable {
		t.Fatalf("runners %v, reason %+v", runners, reason)
	}
}

// What a job asked its runner for tells where it ran: a verdict is named by the project's machine only when all of it came
// from there.
func TestAVerdictIsNamedByTheMachineOnlyWhenAllOfItRanThere(t *testing.T) {
	t.Parallel()
	on := func(labels ...string) CommitJob { return CommitJob{Name: "Backend", RunId: 7, Labels: labels} }
	labels := []string{"spare-desk", "vps-atelier"}
	cases := map[string]struct {
		jobs []CommitJob
		want string
	}{
		"one job on the machine":    {jobs: []CommitJob{on("self-hosted", "vps-atelier")}, want: "vps-atelier"},
		"another case":              {jobs: []CommitJob{on("self-hosted", "VPS-ATELIER")}, want: "vps-atelier"},
		"two jobs on the machine":   {jobs: []CommitJob{on("self-hosted", "vps-atelier"), on("vps-atelier")}, want: "vps-atelier"},
		"hosted":                    {jobs: []CommitJob{on("ubuntu-latest")}},
		"hosted and the machine":    {jobs: []CommitJob{on("ubuntu-latest"), on("self-hosted", "vps-atelier")}},
		"two machines":              {jobs: []CommitJob{on("self-hosted", "vps-atelier"), on("self-hosted", "spare-desk")}},
		"no label known":            {jobs: []CommitJob{on()}},
		"no job":                    {},
		"the other machine":         {jobs: []CommitJob{on("self-hosted", "spare-desk")}, want: "spare-desk"},
		"a label that is only part": {jobs: []CommitJob{on("self-hosted", "vps-atelier-2")}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			if got := RunnerOf(tc.jobs, labels); got != tc.want {
				t.Fatalf("named %q, want %q", got, tc.want)
			}
		})
	}
	if RunnerOf([]CommitJob{on("self-hosted", "vps-atelier")}, nil) != "" {
		t.Fatal("a project that names no machine names none")
	}
}
