// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// The chain runs against a throwaway project whose origin is a bare repository in the test's temporary folder: no
// tag, branch or release can reach a real remote. gh is a fake that records what it was asked.

const fixtureProject = `{
    "schema": 1,
    "name": "Fixture",
    "branches": { "trunk": "develop", "release": "main" },
    "versions": {
        "tagprefix": "v",
        "notes": "releases/{tag}.md",
        "firstpublic": "1.0.0",
        "files": [
            { "path": "package.json", "format": "json", "keys": [["version"]] },
            { "path": "package-lock.json", "format": "json", "keys": [["version"], ["packages", "", "version"]] }
        ]
    }
}
`

type fakeGh struct {
	lock   sync.Mutex
	calls  [][]string
	ciRuns map[string]string
	// The event of the runs ciRuns lists (default push), the checks the trunk requires, and the jobs of a run (JSON,
	// default one green job named like the only required check).
	ciEvent    string
	ciRequired []string
	ciJobs     string
	// The branch the runs ciRuns lists ran on (default develop): a release line's CI runs on the line.
	ciBranch string
	// The jobs of a workflow's run (JSON), by workflow file; ciJobs answers the others. ciWorkflows numbers the workflows
	// asked about, for their run ids.
	ciJobsOf    map[string]string
	ciWorkflows map[string]int
	dispatch    func()
	draft       bool
	noRelease   bool
	issues      string
	prs         string
	// The open milestones listed (JSON); empty for the default board.
	milestones string
	// The rehearsal runs listed (JSON), the states `run view` reports in turn, and the artifacts (JSON).
	rehearsals string
	views      []string
	artifacts  string
	// The answers to pending_deployments, in turn (JSON); `[]` once spent.
	pendings []string
	// The pages of the milestone's issues (JSON), by page number: a page not listed is empty. nil: `issues` answers every
	// page.
	issuePages map[int]string
	// Answers the milestones with this error, from the call after the first milestonesOkCalls ones (0: from the first).
	milestonesFail    error
	milestonesOkCalls int
	milestoneCalls    int
	// Answers the issues of the milestone with this error.
	issuesFail error
	// The number `issue create` answers with (default 1801), and the error that refuses it.
	createdNumber int
	createFails   error
	// The repository's latest open issues (JSON, default none), whatever their milestone (#2492).
	openIssues string
	// The issues `issue create` made, by number, which GitHub answers when asked for one by its number.
	created map[int]string
	// The edits (issue edit, issue close, pr edit) the fake accepts; one whose call holds this text fails.
	failWrite string
	// Called with each call before it is answered, outside the lock.
	onCall func(joined string)
}

var pageParamRegex = regexp.MustCompile(`[?&]page=(\d+)`)

func (f *fakeGh) record(args []string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.calls = append(f.calls, args)
}

func (f *fakeGh) called(prefix ...string) [][]string {
	f.lock.Lock()
	defer f.lock.Unlock()
	var rtn [][]string
	for _, call := range f.calls {
		if len(call) >= len(prefix) && strings.Join(call[:len(prefix)], " ") == strings.Join(prefix, " ") {
			rtn = append(rtn, call)
		}
	}
	return rtn
}

// failsMilestoneCall counts a call of the milestone list and says whether milestonesFail answers it.
func (f *fakeGh) failsMilestoneCall() bool {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.milestoneCalls++
	return f.milestonesFail != nil && f.milestoneCalls > f.milestonesOkCalls
}

func (f *fakeGh) answer(args []string) ([]byte, error) {
	f.record(args)
	joined := strings.Join(args, " ")
	if f.onCall != nil {
		f.onCall(joined)
	}
	switch {
	case strings.HasPrefix(joined, "run list") && strings.Contains(joined, "--event workflow_dispatch"):
		if f.rehearsals == "" {
			return []byte(`[]`), nil
		}
		return []byte(f.rehearsals), nil
	case strings.HasPrefix(joined, "run view"):
		f.lock.Lock()
		defer f.lock.Unlock()
		state := "completed success"
		if len(f.views) > 0 {
			state, f.views = f.views[0], f.views[1:]
		}
		status, conclusion, _ := strings.Cut(state, " ")
		return []byte(fmt.Sprintf(`{"databaseId":%s,"status":%q,"conclusion":%q,"url":"https://ci/run/%s"}`, args[2], status, conclusion, args[2])), nil
	case strings.HasSuffix(joined, "/pending_deployments"):
		f.lock.Lock()
		defer f.lock.Unlock()
		answer := "[]"
		if len(f.pendings) > 0 {
			answer, f.pendings = f.pendings[0], f.pendings[1:]
		}
		return []byte(answer), nil
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/actions/workflows/") && strings.Contains(joined, "/runs?head_sha="):
		f.lock.Lock()
		defer f.lock.Unlock()
		workflow := strings.Split(strings.TrimPrefix(args[1], "repos/{owner}/{repo}/actions/workflows/"), "/")[0]
		sha := strings.Split(strings.Split(args[1], "head_sha=")[1], "&")[0]
		event := f.ciEvent
		if event == "" {
			event = "push"
		}
		// A run's id carries its workflow's number (tens) and its state (units), so its jobs can be told apart.
		if f.ciWorkflows == nil {
			f.ciWorkflows = map[string]int{}
		}
		if f.ciWorkflows[workflow] == 0 {
			f.ciWorkflows[workflow] = len(f.ciWorkflows) + 1
		}
		branch := f.ciBranch
		if branch == "" {
			branch = "develop"
		}
		run := func(state int, status string, conclusion string) string {
			id := f.ciWorkflows[workflow]*10 + state
			return fmt.Sprintf(`{"workflow_runs":[{"id":%d,"event":%q,"status":%q,"conclusion":%q,"head_sha":%q,"head_branch":%q,"html_url":"https://ci/%d","repository":{"full_name":"acme/app"},"head_repository":{"full_name":"acme/app"}}]}`,
				id, event, status, conclusion, sha, branch, id)
		}
		switch f.ciRuns[workflow] {
		case "green":
			return []byte(run(1, "completed", "success")), nil
		case "red":
			return []byte(run(2, "completed", "failure")), nil
		case "running":
			return []byte(run(3, "in_progress", "")), nil
		}
		return []byte(`{"workflow_runs":[]}`), nil
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/rules/branches/"):
		checks := make([]string, 0, len(f.ciRequired))
		for _, c := range f.ciRequired {
			checks = append(checks, fmt.Sprintf(`{"context":%q}`, c))
		}
		return []byte(`[{"type":"required_status_checks","parameters":{"required_status_checks":[` + strings.Join(checks, ",") + `]}}]`), nil
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/actions/runs/") && strings.Contains(joined, "/jobs?"):
		f.lock.Lock()
		defer f.lock.Unlock()
		var id int
		fmt.Sscanf(strings.TrimPrefix(args[1], "repos/{owner}/{repo}/actions/runs/"), "%d", &id)
		for workflow, n := range f.ciWorkflows {
			if n == id/10 && f.ciJobsOf[workflow] != "" {
				return []byte(f.ciJobsOf[workflow]), nil
			}
		}
		if f.ciJobs != "" {
			return []byte(f.ciJobs), nil
		}
		return []byte(`{"total_count":1,"jobs":[{"name":"Required gate","status":"completed","conclusion":"success"}]}`), nil
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/actions/runs/"):
		if f.artifacts == "" {
			return []byte(`{"artifacts":[]}`), nil
		}
		return []byte(f.artifacts), nil
	case strings.HasPrefix(joined, "run download"):
		return nil, nil
	case strings.HasPrefix(joined, "run list"):
		return []byte(`[]`), nil
	case strings.HasPrefix(joined, "workflow run"):
		if f.dispatch != nil {
			f.dispatch()
		}
		return nil, nil
	case strings.HasPrefix(joined, "pr list"):
		if f.prs == "" {
			return []byte(`[]`), nil
		}
		return []byte(f.prs), nil
	case strings.HasPrefix(joined, "pr create"):
		return []byte("https://github.example/pr/9\n"), nil
	case strings.HasPrefix(joined, "issue edit"), strings.HasPrefix(joined, "issue close"), strings.HasPrefix(joined, "pr edit"):
		if f.failWrite != "" && strings.Contains(joined, f.failWrite) {
			return nil, fmt.Errorf("gh: HTTP 502")
		}
		return nil, nil
	case strings.HasPrefix(joined, "release view"):
		if f.noRelease {
			return nil, fmt.Errorf("gh release view: release not found")
		}
		return []byte(fmt.Sprintf(`{"isDraft":%v,"url":"https://github.example/releases/%s"}`, f.draft, args[2])), nil
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/milestones?") && f.failsMilestoneCall():
		return nil, f.milestonesFail
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/milestones?") && f.milestones != "":
		return []byte(f.milestones), nil
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/milestones?"):
		return []byte(`[{"number":7,"title":"Later","html_url":"https://m/7","open_issues":4},{"number":12,"title":"1.0.0","html_url":"https://m/12","open_issues":2},{"number":3,"title":"v1","html_url":"https://m/3","open_issues":0}]`), nil
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/issues?milestone=12&state=all") && f.issuesFail != nil:
		return nil, f.issuesFail
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/issues?milestone=12&state=all") && f.issuePages != nil:
		page := 1
		if m := pageParamRegex.FindStringSubmatch(joined); m != nil {
			page, _ = strconv.Atoi(m[1])
		}
		if text, ok := f.issuePages[page]; ok {
			return []byte(text), nil
		}
		return []byte(`[]`), nil
	case strings.HasPrefix(joined, "issue create"):
		if f.createFails != nil {
			return nil, f.createFails
		}
		n := f.createdNumber
		if n == 0 {
			n = 1801
		}
		f.lock.Lock()
		defer f.lock.Unlock()
		if f.created == nil {
			f.created = map[int]string{}
		}
		for i := 0; i+1 < len(args); i++ {
			if args[i] == "--title" {
				f.created[n] = args[i+1]
			}
		}
		return []byte(fmt.Sprintf("https://github.com/Example/app/issues/%d\n", n)), nil
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/issues?state=open"):
		if f.openIssues == "" {
			return []byte(`[]`), nil
		}
		return []byte(f.openIssues), nil
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/issues/") && len(args) == 2:
		f.lock.Lock()
		defer f.lock.Unlock()
		var n int
		fmt.Sscanf(strings.TrimPrefix(args[1], "repos/{owner}/{repo}/issues/"), "%d", &n)
		if title, ok := f.created[n]; ok {
			return []byte(fmt.Sprintf(`{"number":%d,"title":%q,"state":"open"}`, n, title)), nil
		}
		return nil, fmt.Errorf("gh: Not Found (HTTP 404)")
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/issues?milestone=12"):
		if f.issues != "" {
			return []byte(f.issues), nil
		}
		return []byte(`[{"number":41,"title":"An open bug","html_url":"https://i/41"},{"number":42,"title":"A pull request","html_url":"https://i/42","pull_request":{"url":"x"}}]`), nil
	case strings.HasPrefix(joined, "api --method PATCH"):
		return []byte(`{}`), nil
	}
	return nil, fmt.Errorf("fake gh: unexpected %s", joined)
}

type fixture struct {
	base     string
	checkout string
	origin   string
	gh       *fakeGh
	github   bool
	out      *bytes.Buffer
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

func writeFile(t *testing.T, path string, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0644); err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func makeFixture(t *testing.T) *fixture {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{base: base, checkout: filepath.Join(base, "app"), origin: filepath.Join(base, "origin.git"), out: &bytes.Buffer{}, github: true}
	f.gh = &fakeGh{ciRuns: map[string]string{"ci.yml": "green"}}
	gitIn(t, base, "init", "--quiet", "--bare", "-b", "develop", f.origin)
	gitIn(t, base, "init", "--quiet", "-b", "develop", f.checkout)
	gitIn(t, f.checkout, "remote", "add", "origin", f.origin)
	writeFile(t, filepath.Join(f.checkout, ".molten", "project.json"), fixtureProject)
	writeFile(t, filepath.Join(f.checkout, "package.json"), "{\n    \"name\": \"fixture\",\n    \"version\": \"1.0.0-0\"\n}\n")
	writeFile(t, filepath.Join(f.checkout, "package-lock.json"), "{\n  \"name\": \"fixture\",\n  \"version\": \"1.0.0-0\",\n  \"packages\": {\n    \"\": {\n      \"version\": \"1.0.0-0\"\n    }\n  }\n}\n")
	writeFile(t, filepath.Join(f.checkout, "app.txt"), "one\n")
	gitIn(t, f.checkout, "add", "-A")
	gitIn(t, f.checkout, "commit", "--quiet", "-m", "chore(#1): bootstrap")
	gitIn(t, f.checkout, "push", "--quiet", "-u", "origin", "develop")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop:main")
	return f
}

func (f *fixture) env() *Env {
	return &Env{
		Dir: f.checkout,
		Run: func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
			if name == "gh" {
				return f.gh.answer(args)
			}
			return ExecRunner(ctx, dir, name, args...)
		},
		Out:      f.out,
		IsGithub: func(ctx context.Context) bool { return f.github },
		Sleep:    func(time.Duration) {},
		CiPoll:   time.Millisecond,
		Repo:     "acme/app",
	}
}

// commitOnDevelop adds a commit to develop on origin, as a merged pull request would.
func (f *fixture) commitOnDevelop(t *testing.T, subject string) {
	t.Helper()
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")
	path := filepath.Join(f.checkout, "app.txt")
	writeFile(t, path, readFile(t, path)+subject+"\n")
	gitIn(t, f.checkout, "commit", "--quiet", "-am", subject)
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
}

func (f *fixture) originRef(t *testing.T, ref string) string {
	t.Helper()
	return gitIn(t, f.origin, "rev-parse", ref)
}

func (f *fixture) originFile(t *testing.T, ref string, path string) string {
	t.Helper()
	return gitIn(t, f.origin, "show", ref+":"+path)
}

func (f *fixture) worktree() string {
	return f.checkout + ReleaseWorktreeSuffix
}

func mustRun(t *testing.T, f *fixture, what string, err error) {
	t.Helper()
	if err != nil {
		t.Fatalf("%s: %v\n--- output ---\n%s", what, err, f.out.String())
	}
}

func mustFail(t *testing.T, f *fixture, what string, err error, want string) {
	t.Helper()
	if err == nil {
		t.Fatalf("%s succeeded, want a refusal containing %q\n--- output ---\n%s", what, want, f.out.String())
	}
	if !strings.Contains(err.Error(), want) {
		t.Fatalf("%s: %v, want it to contain %q", what, err, want)
	}
}

func cutRelease(t *testing.T, f *fixture, tag string) {
	t.Helper()
	ctx := context.Background()
	e := f.env()
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	mustRun(t, f, "prepare "+tag, e.Prepare(ctx, tag))
	mustRun(t, f, "finalize "+tag, e.Finalize(ctx, tag))
}

func TestReleaseChainEndToEnd(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	e := f.env()
	f.commitOnDevelop(t, "feat(#2): a second feature")
	f.commitOnDevelop(t, "fix(#3): a crash on start (#3)")

	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	if f.originRef(t, "main") != f.originRef(t, "develop") {
		t.Fatalf("main was not fast-forwarded onto develop")
	}

	f.out.Reset()
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))
	notesPath := filepath.Join(f.worktree(), "releases", "v1.0.0-1.md")
	if !strings.Contains(f.out.String(), NotesMarker+notesPath) {
		t.Fatalf("prepare did not announce the notes:\n%s", f.out.String())
	}
	notes := readFile(t, notesPath)
	for _, want := range []string{"## New", "- A second feature", "## Fixed", "- A crash on start"} {
		if !strings.Contains(notes, want) {
			t.Fatalf("notes lack %q:\n%s", want, notes)
		}
	}
	if strings.Contains(notes, "#3") || strings.Contains(notes, "bootstrap") {
		t.Fatalf("notes carry a ticket number or a chore:\n%s", notes)
	}
	if got := readFile(t, filepath.Join(f.worktree(), "package-lock.json")); strings.Count(got, "1.0.0-1") != 2 {
		t.Fatalf("package-lock.json not bumped at both places:\n%s", got)
	}
	if gitIn(t, f.checkout, "status", "--porcelain") != "" {
		t.Fatalf("the checkout was touched by prepare")
	}

	writeFile(t, notesPath, notes+"\nEdited before the cut.\n")
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.0.0-1"))
	if f.originRef(t, "v1.0.0-1") != f.originRef(t, "main") {
		t.Fatalf("the tag is not main's tip on origin")
	}
	if msg := gitIn(t, f.origin, "log", "-1", "--format=%s", "main"); msg != "chore(release): v1.0.0-1 (rc)" {
		t.Fatalf("release commit %q", msg)
	}
	if !strings.Contains(f.originFile(t, "v1.0.0-1", "releases/v1.0.0-1.md"), "Edited before the cut.") {
		t.Fatalf("the edited notes were not committed")
	}
	if !strings.Contains(f.originFile(t, "v1.0.0-1", "package.json"), `"version": "1.0.0-1"`) {
		t.Fatalf("package.json not bumped in the release commit")
	}

	// develop moved on while the release was cut.
	f.commitOnDevelop(t, "fix(#4): a fix merged during the release")
	mustRun(t, f, "sync-back", e.SyncBack(ctx, "v1.0.0-1"))
	creates := f.gh.called("pr", "create")
	if len(creates) != 1 || !strings.Contains(strings.Join(creates[0], " "), "--base develop --head chore/sync-back-v1.0.0-1") {
		t.Fatalf("sync-back pull request: %v", creates)
	}
	// The pull request is merged.
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "origin/chore/sync-back-v1.0.0-1:refs/heads/develop")
	// develop holds the release's change but not the tag (#2504): a second sync-back cherry-picks nothing and points at
	// the pull request of main into develop, here already open.
	f.out.Reset()
	f.gh.prs = `[{"number":10,"url":"https://github.example/pr/10","title":"chore(release): bring v1.0.0-1 back to develop","state":"OPEN","headRefOid":"` + f.originRef(t, "v1.0.0-1^{commit}") + `"}]`
	mustRun(t, f, "sync-back again", e.SyncBack(ctx, "v1.0.0-1"))
	f.gh.prs = ""
	if out := f.out.String(); strings.Contains(out, "nothing to carry back") || !strings.Contains(out, "https://github.example/pr/10 into develop with a merge commit, never squash or rebase") || len(f.gh.called("pr", "create")) != 1 {
		t.Fatalf("a second sync-back must point at main's pull request into develop, and open nothing:\n%s", out)
	}

	mustRun(t, f, "close-milestone of an rc", e.CloseMilestone(ctx, "v1.0.0-1"))
	if len(f.gh.called("api", "--method", "PATCH")) != 0 {
		t.Fatalf("a release candidate closed the milestone")
	}

	// The next promotion is a merge commit: main holds the release commit, develop its cherry-pick.
	f.commitOnDevelop(t, "feat(#5): a third feature")
	mustRun(t, f, "promote with a merge", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	if parent := gitIn(t, f.origin, "rev-parse", "main^2"); parent != f.originRef(t, "develop") {
		t.Fatalf("main is not a merge of develop: second parent %s", parent)
	}
	if gitIn(t, f.origin, "diff", "main", "develop") != "" {
		t.Fatalf("main's tree differs from develop's after the promotion")
	}

	f.out.Reset()
	mustRun(t, f, "prepare public", e.Prepare(ctx, "v1.0.0"))
	public := readFile(t, filepath.Join(f.worktree(), "releases", "v1.0.0.md"))
	for _, want := range []string{"A second feature", "A third feature"} {
		if !strings.Contains(public, want) {
			t.Fatalf("public notes start from the last public release, they lack %q:\n%s", want, public)
		}
	}
	mustRun(t, f, "finalize public", e.Finalize(ctx, "v1.0.0"))
	if msg := gitIn(t, f.origin, "log", "-1", "--format=%s", "v1.0.0"); msg != "chore(release): v1.0.0 (public)" {
		t.Fatalf("public release commit %q", msg)
	}

	f.gh.draft = true
	mustFail(t, f, "close-milestone of a draft", e.CloseMilestone(ctx, "v1.0.0"), "still a draft")
	f.gh.draft = false
	f.out.Reset()
	mustRun(t, f, "close-milestone", e.CloseMilestone(ctx, "v1.0.0"))
	patches := f.gh.called("api", "--method", "PATCH")
	if len(patches) != 1 || patches[0][3] != "repos/{owner}/{repo}/milestones/12" {
		t.Fatalf("milestone close: %v", patches)
	}
	if !strings.Contains(f.out.String(), "#41 An open bug") || strings.Contains(f.out.String(), "A pull request") {
		t.Fatalf("the open issues were not reported as a warning:\n%s", f.out.String())
	}
}

func TestPromoteRefusesWhatTheTrunkLacks(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	cutRelease(t, f, "v1.0.0-1")
	// No sync-back: develop lacks the release commit.
	f.commitOnDevelop(t, "feat(#3): another feature")
	before := f.originRef(t, "main")
	mustFail(t, f, "promote", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}), "not carried back")
	if f.originRef(t, "main") != before {
		t.Fatalf("main moved although the promotion was refused")
	}
}

func carryBack(t *testing.T, f *fixture, tag string) {
	t.Helper()
	mustRun(t, f, "sync-back "+tag, f.env().SyncBack(context.Background(), tag))
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "origin/chore/sync-back-"+tag+":refs/heads/develop")
}

// Two carried-back releases, then a change next to the version line: the merge base stays behind the last release
// commit, so git conflicts on package.json although main holds nothing develop lacks (v1.0.0-9). The first release
// commit is reachable from both branches' merge: only a commit-by-commit comparison still finds its equivalent.
func TestPromoteKeepsTheTrunkWhenTheConflictLosesNothing(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	cutRelease(t, f, "v1.0.0-1")
	// develop moves before each sync-back: within the same second, a cherry-pick onto the release commit's own parent
	// would be the very same commit, and the promotion a fast-forward.
	f.commitOnDevelop(t, "feat(#3): another feature")
	carryBack(t, f, "v1.0.0-1")
	cutRelease(t, f, "v1.0.0-2")
	f.commitOnDevelop(t, "feat(#4): a third feature")
	carryBack(t, f, "v1.0.0-2")
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")
	path := filepath.Join(f.checkout, "package.json")
	writeFile(t, path, strings.Replace(readFile(t, path), `"name": "fixture"`, `"name": "fixture-renamed"`, 1))
	gitIn(t, f.checkout, "commit", "--quiet", "-am", "chore(#5): rename the package")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
	before := f.originRef(t, "main")

	e := f.env()
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))

	if main, develop := f.originRef(t, "main^{tree}"), f.originRef(t, "develop^{tree}"); main != develop {
		t.Fatalf("main's tree is not develop's:\n%s", gitIn(t, f.origin, "diff", "--stat", "develop", "main"))
	}
	if parents := gitIn(t, f.origin, "log", "-1", "--format=%P", "main"); parents != before+" "+f.originRef(t, "develop") {
		t.Fatalf("the merge's parents are %s, want main then develop", parents)
	}
	if subject := gitIn(t, f.origin, "log", "-1", "--format=%s", "main"); subject != "Merge branch 'develop' into main" {
		t.Fatalf("the merge says %q", subject)
	}
	f.out.Reset()
	mustRun(t, f, "promote again", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	if !strings.Contains(f.out.String(), "nothing to promote") {
		t.Fatalf("a second promotion should do nothing:\n%s", f.out.String())
	}
}

func TestPromoteRefusesAConflictThatLosesACommit(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "hotfix", "origin/main")
	path := filepath.Join(f.checkout, "app.txt")
	writeFile(t, path, "changed on main\n")
	gitIn(t, f.checkout, "commit", "--quiet", "-am", "fix(#5): only on main")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "HEAD:main")
	gitIn(t, f.checkout, "checkout", "--quiet", "develop")
	writeFile(t, path, "changed on develop\n")
	gitIn(t, f.checkout, "commit", "--quiet", "-am", "fix(#6): only on develop")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
	before := f.originRef(t, "main")

	mustFail(t, f, "promote", f.env().Promote(context.Background(), PromoteOptions{Workflows: []string{"ci.yml"}}), "fix(#5): only on main")
	if f.originRef(t, "main") != before {
		t.Fatalf("main moved although the promotion was refused")
	}
}

// A second candidate cut before the first one's sync-back is merged would conflict when carried back.
func TestPrepareWaitsForTheLastReleaseToBeCarriedBack(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	cutRelease(t, f, "v1.0.0-1")
	e := f.env()
	mustRun(t, f, "promote with nothing new", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	mustFail(t, f, "prepare the next candidate", e.Prepare(ctx, "v1.0.0-2"), "lacks (v1.0.0-1)")
	mustRun(t, f, "sync-back", e.SyncBack(ctx, "v1.0.0-1"))
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "origin/chore/sync-back-v1.0.0-1:refs/heads/develop")
	mustRun(t, f, "prepare once carried back", e.Prepare(ctx, "v1.0.0-2"))
	mustFail(t, f, "a candidate below the last public release", func() error {
		mustRun(t, f, "finalize v1.0.0-2", e.Finalize(ctx, "v1.0.0-2"))
		gitIn(t, f.origin, "tag", "v1.1.0", "main")
		return e.Prepare(ctx, "v1.0.1-1")
	}(), "not above the last public release")
}

func TestCloseMilestoneLeavesALineMilestoneOpen(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.out.Reset()
	mustRun(t, f, "close-milestone of 1.0.1", f.env().CloseMilestone(context.Background(), "v1.0.1"))
	if len(f.gh.called("api", "--method", "PATCH")) != 0 || !strings.Contains(f.out.String(), "No open milestone named 1.0.1") {
		t.Fatalf("a milestone not named after the version was closed:\n%s", f.out.String())
	}
}

func TestPromoteRequiresGreenCi(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	before := f.originRef(t, "main")

	mustFail(t, f, "promote without workflows", f.env().Promote(ctx, PromoteOptions{}), "--workflow")
	f.gh.ciRuns["ci.yml"] = "red"
	mustFail(t, f, "promote on red", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}), "failed on develop")
	if f.originRef(t, "main") != before {
		t.Fatalf("main moved on a red CI")
	}

	f.gh.ciRuns["ci.yml"] = ""
	f.gh.dispatch = func() { f.gh.ciRuns["ci.yml"] = "green" }
	mustRun(t, f, "promote on a missing run", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	if len(f.gh.called("workflow", "run", "ci.yml", "--ref", "develop")) != 1 {
		t.Fatalf("the missing run was not started once: %v", f.gh.calls)
	}
	if f.originRef(t, "main") != f.originRef(t, "develop") {
		t.Fatalf("main was not promoted once CI turned green")
	}
}

// #2277: the trunk's CI is a run of the full suites on the exact commit; a pull request's run on the same commit (a
// draft's, or an affected-only one) is not it, so the CI is started on the trunk.
func TestPromoteIgnoresAPullRequestRunOnTheCommit(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	f.gh.ciEvent = "pull_request"
	f.gh.dispatch = func() { f.gh.ciEvent = "push" }
	mustRun(t, f, "promote with only a pull request run", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	if len(f.gh.called("workflow", "run", "ci.yml", "--ref", "develop")) != 1 {
		t.Fatalf("the trunk's CI was not started once: %v", f.gh.calls)
	}
	if f.originRef(t, "main") != f.originRef(t, "develop") {
		t.Fatalf("main was not promoted once the trunk's own run was green")
	}
}

// #2277: when the trunk requires checks, the run is green only when each is a successful job; a skipped one is not.
func TestPromoteRequiresTheTrunksRequiredChecksToSucceed(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	before := f.originRef(t, "main")
	f.gh.ciRequired = []string{"Required gate"}
	f.gh.ciJobs = `{"total_count":1,"jobs":[{"name":"Required gate","status":"completed","conclusion":"skipped"}]}`
	mustFail(t, f, "promote with a skipped required check", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}), "was skipped")
	if f.originRef(t, "main") != before {
		t.Fatalf("main moved on a skipped required check")
	}
	f.gh.ciJobs = ""
	mustRun(t, f, "promote with the required check green", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	if f.originRef(t, "main") != f.originRef(t, "develop") {
		t.Fatalf("main was not promoted on a green required check")
	}
}

// #2277: the checks the trunk requires may be jobs of different named workflows: each run answers for the ones it
// holds, and the workflows together must hold them all.
func TestPromoteWithSeveralWorkflowsHoldingTheRequiredChecksBetweenThem(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	before := f.originRef(t, "main")
	f.gh.ciRuns["lint.yml"] = "green"
	f.gh.ciRequired = []string{"Required gate", "Lint"}
	f.gh.ciJobsOf = map[string]string{
		"ci.yml":   `{"total_count":1,"jobs":[{"name":"Required gate","status":"completed","conclusion":"success"}]}`,
		"lint.yml": `{"total_count":1,"jobs":[{"name":"Lint","status":"completed","conclusion":"success"}]}`,
	}
	workflows := []string{"ci.yml", "lint.yml"}
	mustRun(t, f, "promote with both workflows green", f.env().Promote(ctx, PromoteOptions{Workflows: workflows}))
	if f.originRef(t, "main") != f.originRef(t, "develop") {
		t.Fatalf("main was not promoted although the workflows hold every required check")
	}

	g := makeFixture(t)
	g.commitOnDevelop(t, "feat(#2): a feature")
	before = g.originRef(t, "main")
	g.gh.ciRuns["lint.yml"] = "green"
	g.gh.ciRequired = []string{"Required gate", "Lint", "Deploy"}
	g.gh.ciJobsOf = f.gh.ciJobsOf
	mustFail(t, g, "promote with a required check no named workflow runs", g.env().Promote(ctx, PromoteOptions{Workflows: workflows}), "a job of none of ci.yml, lint.yml")
	if g.originRef(t, "main") != before {
		t.Fatalf("main moved while a required check was held by no named workflow")
	}

	h := makeFixture(t)
	h.commitOnDevelop(t, "feat(#2): a feature")
	h.gh.ciRuns["lint.yml"] = "green"
	h.gh.ciRequired = []string{"Required gate", "Lint"}
	h.gh.ciJobsOf = map[string]string{
		"ci.yml":   f.gh.ciJobsOf["ci.yml"],
		"lint.yml": `{"total_count":1,"jobs":[{"name":"Lint","status":"completed","conclusion":"skipped"}]}`,
	}
	mustFail(t, h, "promote with a required check skipped in the workflow that holds it", h.env().Promote(ctx, PromoteOptions{Workflows: workflows}), "was skipped")
}

func TestPromoteDryRunAndOffGithub(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	before := f.originRef(t, "main")
	f.gh.ciRuns["ci.yml"] = "running"
	f.gh.dispatch = nil
	e := f.env()
	e.CiLimit = time.Nanosecond
	mustFail(t, f, "promote while CI runs past the limit", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}), "still not done")
	f.gh.ciRuns["ci.yml"] = ""
	mustRun(t, f, "dry run", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, DryRun: true}))
	if f.originRef(t, "main") != before || len(f.gh.called("workflow", "run")) != 0 {
		t.Fatalf("a dry run pushed or started something")
	}
	f.github = false
	mustRun(t, f, "promote off GitHub", f.env().Promote(ctx, PromoteOptions{}))
	if f.originRef(t, "main") != f.originRef(t, "develop") {
		t.Fatalf("main was not promoted off GitHub")
	}
}

func TestPrepareRefusesWrongNumbers(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	e := f.env()
	f.commitOnDevelop(t, "feat(#2): a feature")
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	mustFail(t, f, "a skipped candidate", e.Prepare(ctx, "v1.0.0-2"), "next release candidate of 1.0.0 is v1.0.0-1")
	mustFail(t, f, "not a release", e.Prepare(ctx, "v1.0.0-0"), "not a release tag")
	mustFail(t, f, "below firstpublic", e.Prepare(ctx, "v0.9.0"), "not a release tag")
	mustFail(t, f, "an injected tag", e.Prepare(ctx, "v1.0.0-1;rm"), "not a release tag")
	mustRun(t, f, "finalize first", func() error {
		if err := e.Prepare(ctx, "v1.0.0-1"); err != nil {
			return err
		}
		return e.Finalize(ctx, "v1.0.0-1")
	}())
	mustFail(t, f, "a taken tag", e.Prepare(ctx, "v1.0.0-1"), "already exists")
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "origin/main:refs/heads/develop")
	mustRun(t, f, "public", func() error {
		if err := e.Prepare(ctx, "v1.0.0"); err != nil {
			return err
		}
		return e.Finalize(ctx, "v1.0.0")
	}())
	mustFail(t, f, "a candidate of a released version", e.Prepare(ctx, "v1.0.0-2"), "already released")
	mustFail(t, f, "a public release not above the last", e.Prepare(ctx, "v1.0.0"), "already exists")
}

func TestFinalizeChecksThePreparedTree(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	e := f.env()
	f.commitOnDevelop(t, "feat(#2): a feature")
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	mustFail(t, f, "finalize before prepare", e.Finalize(ctx, "v1.0.0-1"), "prepare v1.0.0-1 first")

	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))
	writeFile(t, filepath.Join(f.worktree(), "stray.txt"), "left over\n")
	mustFail(t, f, "a stray file", e.Finalize(ctx, "v1.0.0-1"), "stray.txt")

	mustRun(t, f, "prepare again", e.Prepare(ctx, "v1.0.0-1"))
	if _, err := os.Stat(filepath.Join(f.worktree(), "stray.txt")); err == nil {
		t.Fatalf("prepare did not reset the worktree")
	}
	writeFile(t, filepath.Join(f.worktree(), "releases", "v1.0.0-1.md"), "  \n")
	mustFail(t, f, "empty notes", e.Finalize(ctx, "v1.0.0-1"), "missing or empty")

	mustRun(t, f, "prepare again", e.Prepare(ctx, "v1.0.0-1"))
	writeFile(t, filepath.Join(f.worktree(), "package.json"), "{\n    \"name\": \"fixture\",\n    \"version\": \"1.0.0-7\"\n}\n")
	mustFail(t, f, "a changed version", e.Finalize(ctx, "v1.0.0-1"), "reads 1.0.0-7")

	mustRun(t, f, "prepare again", e.Prepare(ctx, "v1.0.0-1"))
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "hotfix", "origin/main")
	writeFile(t, filepath.Join(f.checkout, "hotfix.txt"), "x\n")
	gitIn(t, f.checkout, "add", "hotfix.txt")
	gitIn(t, f.checkout, "commit", "--quiet", "-m", "fix(#5): hotfix")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "hotfix:main")
	mustFail(t, f, "main moved", e.Finalize(ctx, "v1.0.0-1"), "moved since the preparation")
	if f.tagOnOrigin(t, "v1.0.0-1") {
		t.Fatalf("a refused finalize pushed the tag")
	}
}

func (f *fixture) tagOnOrigin(t *testing.T, tag string) bool {
	t.Helper()
	cmd := exec.Command("git", "rev-parse", "--verify", "--quiet", "refs/tags/"+tag)
	cmd.Dir = f.origin
	return cmd.Run() == nil
}

func TestFinalizeRetriesAfterARefusedPush(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	e := f.env()
	f.commitOnDevelop(t, "feat(#2): a feature")
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))
	hook := filepath.Join(f.origin, "hooks", "pre-receive")
	writeFile(t, hook, "#!/bin/sh\necho 'refused by the test' >&2\nexit 1\n")
	if err := os.Chmod(hook, 0755); err != nil {
		t.Fatal(err)
	}
	mustFail(t, f, "finalize on a refusing origin", e.Finalize(ctx, "v1.0.0-1"), "push was refused")
	if f.tagOnOrigin(t, "v1.0.0-1") {
		t.Fatalf("the tag reached origin")
	}
	if out := gitIn(t, f.worktree(), "tag", "--list", "v1.0.0-1"); out != "" {
		t.Fatalf("the local tag was left behind")
	}
	if !strings.Contains(readFile(t, filepath.Join(f.worktree(), "package.json")), "1.0.0-1") {
		t.Fatalf("the prepared bump was lost")
	}
	os.Remove(hook)
	mustRun(t, f, "finalize again", e.Finalize(ctx, "v1.0.0-1"))
	if !f.tagOnOrigin(t, "v1.0.0-1") {
		t.Fatalf("the retry did not push the tag")
	}
}

func TestSyncBackReusesAnOpenPullRequest(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	cutRelease(t, f, "v1.0.0-1")
	f.gh.prs = `[{"url":"https://github.example/pr/8"}]`
	f.out.Reset()
	mustRun(t, f, "sync-back", f.env().SyncBack(ctx, "v1.0.0-1"))
	if len(f.gh.called("pr", "create")) != 0 || !strings.Contains(f.out.String(), "pr/8") {
		t.Fatalf("an open pull request was not reused:\n%s", f.out.String())
	}
	mustFail(t, f, "sync-back of an unpushed tag", f.env().SyncBack(ctx, "v1.0.0-2"), "not on origin")
}

// fakeClock moves on by each sleep, so a wait bounded in time ends without waiting.
func fakeClock(e *Env) {
	now := time.Unix(1_800_000_000, 0)
	e.Now = func() time.Time { return now }
	e.Sleep = func(d time.Duration) { now = now.Add(d) }
	e.CiPoll = time.Minute
}

func TestCloseMilestoneWithoutRelease(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.noRelease = true
	e := f.env()
	fakeClock(e)
	mustFail(t, f, "close-milestone", e.CloseMilestone(context.Background(), "v1.0.0"), "still not published")
}

// close-milestone waits for the tag's runs, an environment approval included, and closes nothing when one fails
// (#1046).
func TestCloseMilestoneWaitsForThePublication(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.noRelease = true
	states := []string{`"waiting",""`, `"in_progress",""`, `"completed","success"`}
	e := f.env()
	fakeClock(e)
	runs := func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if name == "gh" && strings.HasPrefix(strings.Join(args, " "), "run list --limit 50") {
			state := states[0]
			if len(states) > 1 {
				states = states[1:]
			}
			return []byte(fmt.Sprintf(`[{"headBranch":"v1.0.0","status":%s,"url":"https://ci/9","workflowName":"Publish stable package"},{"headBranch":"develop","status":"completed","conclusion":"failure"}]`, strings.Replace(state, `",`, `","conclusion":`, 1))), nil
		}
		return f.env().Run(ctx, dir, name, args...)
	}
	e.Run = runs
	mustRun(t, f, "close-milestone", e.CloseMilestone(context.Background(), "v1.0.0"))
	if !strings.Contains(f.out.String(), "Publish stable package (waiting)") || len(f.gh.called("api", "--method", "PATCH")) != 1 {
		t.Fatalf("the milestone must close only after the run ended green:\n%s", f.out.String())
	}
	states = []string{`"completed","failure"`}
	mustFail(t, f, "a failed publication", e.CloseMilestone(context.Background(), "v1.0.0"), "Publish stable package ended in failure")
}

func TestPlanReportsTheMilestone(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.commitOnDevelop(t, "feat(#2): a feature")
	reports, err := f.env().Plan(context.Background(), []string{"rc", "public"}, "")
	mustRun(t, f, "plan", err)
	if reports[0].Tag != "v1.0.0-1" || reports[1].Tag != "v1.0.0" {
		t.Fatalf("plan tags: %+v", reports)
	}
	m := reports[0].Milestone
	if m == nil || m.Title != "1.0.0" || len(m.Issues) != 1 || m.Issues[0].Number != 41 {
		t.Fatalf("plan milestone: %+v", m)
	}
	data, _ := json.Marshal(reports[0])
	if !strings.Contains(string(data), `"tag":"v1.0.0-1"`) || !strings.Contains(string(data), `"milestone":{`) {
		t.Fatalf("plan json: %s", data)
	}
}

func TestReleaseWorktreeIsBesideTheMainCheckout(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	other := filepath.Join(f.base, "elsewhere", "task")
	gitIn(t, f.checkout, "worktree", "add", "--quiet", "--detach", other)
	e := f.env()
	e.Dir = other
	wt, err := e.ReleaseWorktree(ctx, other)
	mustRun(t, f, "release worktree", err)
	if wt != f.worktree() {
		t.Fatalf("release worktree %s, want %s", wt, f.worktree())
	}
}

func TestLockRefusesASecondStep(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	e := f.env()
	unlock, err := e.lock(ctx, f.checkout)
	mustRun(t, f, "lock", err)
	mustFail(t, f, "second lock", func() error { _, err := e.lock(ctx, f.checkout); return err }(), "already running")
	unlock()
	common := gitIn(t, f.checkout, "rev-parse", "--path-format=absolute", "--git-common-dir")
	writeFile(t, filepath.Join(common, lockDirName, "release.lock"), "999999999\n")
	unlock, err = e.lock(ctx, f.checkout)
	mustRun(t, f, "take over a stale lock", err)
	unlock()
}
