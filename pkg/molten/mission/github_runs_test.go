// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeGhRest answers `gh api` for the routes it is given (by endpoint, query left out), with ETags and the 304 gh
// reports as a failure, and logs every call. A route it lacks is a 404.
type fakeGhRest struct {
	lock   sync.Mutex
	calls  []string
	bodies map[string]string
	// fail: an endpoint that answers with this failure of gh instead of its body.
	fail  map[string]string
	other func(args []string) ([]byte, error)
}

func (f *fakeGhRest) run(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.calls = append(f.calls, strings.Join(args, " "))
	if args[0] != "api" {
		if f.other != nil {
			return f.other(args)
		}
		return nil, errors.New("gh " + strings.Join(args, " ") + ": not served")
	}
	endpoint, _, _ := strings.Cut(args[1], "?")
	body, found := f.bodies[endpoint]
	headers := "X-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: 4102444800\r\nX-Ratelimit-Resource: core\r\n"
	if failure, failing := f.fail[endpoint]; failing {
		return []byte("HTTP/1.1 502 Bad Gateway\n" + headers + "\r\n{}"), errors.New("gh " + strings.Join(args, " ") + ": gh: " + failure)
	}
	if !found {
		return []byte("HTTP/1.1 404 Not Found\n" + headers + "\r\n{\"message\":\"Not Found\"}"), errors.New("gh " + strings.Join(args, " ") + ": gh: Not Found (HTTP 404)")
	}
	etag := fmt.Sprintf(`W/"%d-%s"`, len(body), endpoint)
	for i, arg := range args {
		if arg == "-H" && i+1 < len(args) && args[i+1] == "If-None-Match: "+etag {
			return []byte("HTTP/1.1 304 Not Modified\nEtag: " + etag + "\r\n" + headers + "\r\n"), errors.New("gh " + strings.Join(args, " ") + ": gh: HTTP 304")
		}
	}
	return []byte("HTTP/1.1 200 OK\nEtag: " + etag + "\r\n" + headers + "\r\n" + body), nil
}

func (f *fakeGhRest) log() []string {
	f.lock.Lock()
	defer f.lock.Unlock()
	return append([]string(nil), f.calls...)
}

func (f *fakeGhRest) serve(endpoint string, body string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.bodies[endpoint] = body
}

func makeFakeGhRuns(t *testing.T) *fakeGhRest {
	return &fakeGhRest{bodies: map[string]string{
		"repos/o/r/actions/runs":      string(readGithubTestdata(t, "actions_runs.response.json")),
		"repos/o/r/actions/workflows": string(readGithubTestdata(t, "actions_workflows.response.json")),
	}}
}

const allRunFields = "databaseId,workflowName,event,status,conclusion,headBranch,headSha,displayTitle,createdAt,updatedAt,startedAt,url,attempt"

func TestRunListIsWhatGhRunListPrintsForTheSameAnswer(t *testing.T) {
	t.Parallel()
	gh := makeFakeGhRuns(t)
	client := MakeGithubClient(gh.run)
	out, err := client.Run(context.Background(), t.TempDir(), "gh", "run", "list", "--limit", "30", "--json", allRunFields, "--repo", "o/r")
	if err != nil {
		t.Fatal(err)
	}
	sameJson(t, out, readGithubTestdata(t, "actions_runs.gh.json"))
	calls := gh.log()
	if len(calls) != 3 || !strings.HasPrefix(calls[0], "api repos/o/r/actions/runs?exclude_pull_requests=true&per_page=30 ") ||
		!strings.HasPrefix(calls[1], "api repos/o/r/actions/workflows?page=1&per_page=100 ") || !strings.HasPrefix(calls[2], "api repos/o/r/actions/workflows/99 ") {
		t.Fatalf("the reads gh makes, as gh makes them: %v", calls)
	}
}

// A page of runs that did not change costs no quota and no workflow names: the second read is the one conditional call.
func TestRunListIsAConditionalReadAndKeepsTheWorkflowNames(t *testing.T) {
	t.Parallel()
	gh := makeFakeGhRuns(t)
	client := MakeGithubClient(gh.run)
	now := time.Unix(1_000_000, 0)
	client.now = func() time.Time { return now }
	dir := t.TempDir()
	ask := func() []byte {
		out, err := client.Run(context.Background(), dir, "gh", "run", "list", "--limit", "30", "--json", allRunFields, "--repo", "o/r")
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	first := ask()
	second := ask()
	if string(first) != string(second) {
		t.Fatalf("a 304 gives the same list\n%s\n%s", first, second)
	}
	calls := gh.log()
	if len(calls) != 4 || !strings.Contains(calls[3], `-H If-None-Match: W/"`) || !strings.HasPrefix(calls[3], "api repos/o/r/actions/runs?") {
		t.Fatalf("the second read is one conditional call: %v", calls)
	}
	if got := client.Stats(); got.NotModified != 1 || got.Started != 4 {
		t.Fatalf("stats: %+v", got)
	}
	// The names are read again once they are old: the listing, then the workflow the listing lacks.
	now = now.Add(githubWorkflowNamesTtl + time.Minute)
	ask()
	calls = gh.log()
	if len(calls) != 7 || !strings.HasPrefix(calls[5], "api repos/o/r/actions/workflows?") || !strings.HasPrefix(calls[6], "api repos/o/r/actions/workflows/99 ") {
		t.Fatalf("the names after their time: %v", calls)
	}
	// A changed page is read in full.
	gh.serve("repos/o/r/actions/runs", `{"workflow_runs":[{"id":7,"workflow_id":11,"status":"completed","conclusion":"failure"}]}`)
	changed, err := client.Run(context.Background(), dir, "gh", "run", "list", "--limit", "30", "--json", "databaseId,workflowName,conclusion", "--repo", "o/r")
	if err != nil {
		t.Fatal(err)
	}
	sameJson(t, changed, []byte(`[{"databaseId":7,"workflowName":"CI Workflow","conclusion":"failure"}]`))
}

func TestRunListAsksForTheBranchAndTheFolderRepository(t *testing.T) {
	t.Parallel()
	gh := makeFakeGhRuns(t)
	gh.serve("repos/{owner}/{repo}/actions/runs", `{"workflow_runs":[]}`)
	gh.serve("repos/{owner}/{repo}/actions/workflows", `{"workflows":[]}`)
	client := MakeGithubClient(gh.run)
	out, err := client.Run(context.Background(), t.TempDir(), "gh", "run", "list", "--branch", "feature/5-a", "--limit", "7", "--json", "databaseId,headBranch")
	if err != nil || string(out) != "[]" {
		t.Fatalf("no run: %q, %v", out, err)
	}
	if calls := gh.log(); len(calls) != 1 || !strings.HasPrefix(calls[0], "api repos/{owner}/{repo}/actions/runs?branch=feature%2F5-a&exclude_pull_requests=true&per_page=7 ") {
		t.Fatalf("the branch is a query of the runs, the folder names the repository: %v", calls)
	}
	if _, err := client.Run(context.Background(), t.TempDir(), "gh", "run", "list", "--limit", "7", "--json", "databaseId", "--repo", "ghe.example.com/o/r"); err != nil {
		t.Fatal(err)
	}
	last := gh.log()[len(gh.log())-1]
	if !strings.HasPrefix(last, "api repos/o/r/actions/runs?exclude_pull_requests=true&per_page=7 --hostname ghe.example.com ") {
		t.Fatalf("an enterprise host is named: %v", last)
	}
}

// The branch CI groups runs by their workflow's name: a read of the names that failed must fail the list, and leave no
// blank name behind once GitHub answers again.
func TestRunListNeverKeepsABlankNameForAFailedRead(t *testing.T) {
	t.Parallel()
	gh := makeFakeGhRuns(t)
	gh.fail = map[string]string{"repos/o/r/actions/workflows": "HTTP 502: Bad Gateway"}
	client := MakeGithubClient(gh.run)
	dir := t.TempDir()
	ask := func() ([]byte, error) {
		return client.Run(context.Background(), dir, "gh", "run", "list", "--limit", "30", "--json", "databaseId,workflowName", "--repo", "o/r")
	}
	_, err := ask()
	if err == nil || !strings.HasPrefix(err.Error(), "gh run list --limit 30 --json databaseId,workflowName --repo o/r: ") || !strings.Contains(err.Error(), "502") {
		t.Fatalf("a failed read of the names fails the list, naming the command asked: %v", err)
	}
	delete(gh.fail, "repos/o/r/actions/workflows")
	out, err := ask()
	if err != nil || !strings.Contains(string(out), `"workflowName":"CI Workflow"`) {
		t.Fatalf("once GitHub answers: %s, %v", out, err)
	}
	// A workflow GitHub does not know (404) is an answer; any other failure of its read is not.
	gh.fail["repos/o/r/actions/workflows/99"] = "HTTP 500: Server Error"
	client.workflows = map[string]*ghWorkflowNames{}
	if _, err := ask(); err == nil || !strings.Contains(err.Error(), "500") {
		t.Fatalf("a failed read of a workflow: %v", err)
	}
	delete(gh.fail, "repos/o/r/actions/workflows/99")
	out, err = ask()
	if err != nil || !strings.Contains(string(out), `"databaseId":98,"workflowName":""`) {
		t.Fatalf("the removed workflow has no name: %s, %v", out, err)
	}
}

func TestRunListErrorNamesTheCommandTheCallerRan(t *testing.T) {
	t.Parallel()
	client := MakeGithubClient((&fakeGhRest{bodies: map[string]string{}}).run)
	_, err := client.Run(context.Background(), t.TempDir(), "gh", "run", "list", "--limit", "7", "--json", "databaseId", "--repo", "o/r")
	if err == nil || err.Error() != "gh run list --limit 7 --json databaseId --repo o/r: gh: Not Found (HTTP 404)" {
		t.Fatalf("the error: %v", err)
	}
}

// What the client does not know how to turn into a REST read runs as gh.
func TestRunListFallsBackToGhForWhatItDoesNotKnow(t *testing.T) {
	t.Parallel()
	for _, args := range [][]string{
		{"run", "list", "--workflow", "ci.yml", "--limit", "5", "--json", "databaseId"},
		{"run", "list", "--limit", "200", "--json", "databaseId"},
		{"run", "list", "--limit", "5", "--json", "databaseId,jobs"},
		{"run", "list", "--limit", "5"},
		{"run", "list", "--json", "databaseId"},
		{"run", "list", "--limit", "x", "--json", "databaseId"},
		{"run", "list", "--limit", "5", "--json"},
	} {
		gh := makeFakeGhRuns(t)
		gh.other = func(args []string) ([]byte, error) { return []byte("[]"), nil }
		client := MakeGithubClient(gh.run)
		out, err := client.Run(context.Background(), t.TempDir(), "gh", args...)
		calls := gh.log()
		if err != nil || string(out) != "[]" || len(calls) != 1 || calls[0] != strings.Join(args, " ") {
			t.Errorf("%v: %q, %v, calls %v", args, out, err, calls)
		}
	}
}
