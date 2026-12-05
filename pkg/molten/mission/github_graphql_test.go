// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

func responseNodes(t *testing.T, name string, path ...string) []json.RawMessage {
	t.Helper()
	var node any
	if err := json.Unmarshal(readGithubTestdata(t, name), &node); err != nil {
		t.Fatal(err)
	}
	for _, key := range path {
		node = node.(map[string]any)[key]
	}
	raw, err := json.Marshal(node.(map[string]any)["nodes"])
	if err != nil {
		t.Fatal(err)
	}
	var nodes []json.RawMessage
	if err := json.Unmarshal(raw, &nodes); err != nil {
		t.Fatal(err)
	}
	return nodes
}

func TestOpenPrsAreWhatGhPrCreatesForTheSameAnswer(t *testing.T) {
	t.Parallel()
	got, err := openPrsJson(responseNodes(t, "open_prs.response.json", "data", "repository", "pullRequests"))
	if err != nil {
		t.Fatal(err)
	}
	sameJson(t, got, readGithubTestdata(t, "open_prs.gh.json"))
}

func TestClosedPrsAreWhatGhPrCreatesForTheSameAnswer(t *testing.T) {
	t.Parallel()
	got, err := closedPrsJson(responseNodes(t, "closed_prs.response.json", "data", "search"))
	if err != nil {
		t.Fatal(err)
	}
	sameJson(t, got, readGithubTestdata(t, "closed_prs.gh.json"))
}

func TestReleasesAreWhatGhReleaseListPrintsForTheSameAnswer(t *testing.T) {
	t.Parallel()
	got, err := releasesJson(responseNodes(t, "releases.response.json", "data", "repository", "releases"))
	if err != nil {
		t.Fatal(err)
	}
	sameJson(t, got, readGithubTestdata(t, "releases.gh.json"))
}

func TestACloseRunOfNothingIsAnEmptyListAndNotNull(t *testing.T) {
	t.Parallel()
	for name, convert := range map[string]func([]json.RawMessage) (json.RawMessage, error){"open": openPrsJson, "closed": closedPrsJson, "releases": releasesJson} {
		got, err := convert(nil)
		if err != nil || string(got) != "[]" {
			t.Fatalf("%s: %q, %v", name, got, err)
		}
	}
}

// ghLog is a fake gh that logs its calls and answers the collector's reads.
type ghLog struct {
	lock    sync.Mutex
	calls   []string
	graphql string
	rest    map[string]string
	failure error
}

func (g *ghLog) run(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.calls = append(g.calls, strings.Join(args[:min(2, len(args))], " "))
	if args[0] == "api" && args[1] == "graphql" {
		return []byte(g.graphql), g.failure
	}
	if answer, ok := g.rest[strings.Join(args[:min(2, len(args))], " ")]; ok {
		return []byte(answer), nil
	}
	return []byte("[]"), nil
}

const collectAnswer = `{"data":{"repository":{"nameWithOwner":"acme/app","url":"https://github.com/acme/app","prs":{"nodes":[{"number":4,"title":"Four","author":{"login":"alice","id":"U_1","name":"Alice"}}]},"releases":{"nodes":[{"tagName":"v1.0.0","isLatest":true}]}},"merged":{"nodes":[{"number":3,"state":"MERGED","mergedAt":"2026-12-04T10:00:00Z"}]}}}`

// The collector makes one GraphQL call for the repository, the open and closed pull requests and the releases, where it
// made four (`repo view`, `pr list` twice, `release list`); the runs and the milestones stay the two REST reads.
func TestCollectorReadsTheRepositoryPrsAndReleasesInOneCall(t *testing.T) {
	t.Parallel()
	gh := &ghLog{graphql: collectAnswer}
	snap := CollectGithub(context.Background(), gh.run, t.TempDir())
	if snap.State != GithubStateOk || snap.Repo != "acme/app" || snap.Url != "https://github.com/acme/app" || len(snap.Errors) != 0 {
		t.Fatalf("snapshot: %+v", snap)
	}
	if !strings.Contains(string(snap.Prs), `"number":4`) || !strings.Contains(string(snap.Releases), `"tagName":"v1.0.0"`) || !strings.Contains(string(snap.Merged), `"state":"MERGED"`) {
		t.Fatalf("sections: prs %s releases %s merged %s", snap.Prs, snap.Releases, snap.Merged)
	}
	graphql := 0
	for _, call := range gh.calls {
		switch call {
		case "api graphql":
			graphql++
		case "repo view", "pr list", "release list":
			t.Fatalf("a call the query replaces: %v", gh.calls)
		}
	}
	if graphql != 1 || len(gh.calls) != 3 {
		t.Fatalf("calls: %v", gh.calls)
	}
}

func TestCollectArgsAskForTheRepositoryOfTheFolder(t *testing.T) {
	t.Parallel()
	args := githubCollectArgs(t.TempDir(), time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC))
	joined := strings.Join(args, "\x00")
	for _, want := range []string{"api\x00graphql", "-F\x00owner={owner}", "-F\x00repo={repo}", "-F\x00prs=50", "-F\x00releases=30", "-F\x00closed=40", "closed:>=2026-11-27", "repo:{owner}/{repo} state:closed type:pr", "-f\x00query=query MoltenGithub("} {
		if !strings.Contains(joined, want) {
			t.Errorf("no %q in %q", want, args)
		}
	}
	if !classifyGhCall(args).readOnly {
		t.Fatal("the collector's query is a read: identical ones run once and the quota budget counts them")
	}
}

// GraphQL answers a section it could not read with null and an entry in errors, and gh then exits with a failure: the
// other sections are kept, the failed one is told by its name.
func TestCollectorKeepsTheSectionsGitHubAnswered(t *testing.T) {
	t.Parallel()
	answer := `{"data":{"repository":{"nameWithOwner":"acme/app","url":"https://github.com/acme/app","prs":{"nodes":[{"number":4}]},"releases":{"nodes":[]}},"merged":null},` +
		`"errors":[{"type":"RATE_LIMITED","path":["merged"],"message":"API rate limit exceeded for search"}]}`
	gh := &ghLog{graphql: answer, failure: errors.New("gh api graphql: gh: API rate limit exceeded for search")}
	snap := CollectGithub(context.Background(), gh.run, t.TempDir())
	if snap.State != GithubStateOk || snap.Repo != "acme/app" || snap.Errors["merged"] != "API rate limit exceeded for search" {
		t.Fatalf("snapshot: %+v", snap)
	}
	if snap.Merged != nil || !strings.Contains(string(snap.Prs), `"number":4`) || string(snap.Releases) != "[]" || len(snap.Errors) != 1 {
		t.Fatalf("sections: prs %s releases %s merged %s errors %v", snap.Prs, snap.Releases, snap.Merged, snap.Errors)
	}
}

func TestCollectorTellsWhyAnswerlessReadsFailed(t *testing.T) {
	t.Parallel()
	args := githubCollectArgs(t.TempDir(), time.Now())
	long := "gh " + strings.Join(args, " ") + ": gh: HTTP 503: No server is currently available"
	gh := &ghLog{failure: errors.New(long)}
	snap := CollectGithub(context.Background(), gh.run, t.TempDir())
	if snap.State != GithubStateError || snap.Message != "gh api graphql: gh: HTTP 503: No server is currently available" {
		t.Fatalf("the message is gh's, without the command line: %q (%s)", snap.Message, snap.State)
	}
	missing := CollectGithub(context.Background(), (&ghLog{failure: &MissingProgramError{Name: "gh"}}).run, t.TempDir())
	if missing.State != GithubStateNoGh {
		t.Fatalf("gh missing: %+v", missing)
	}
	notFound := &ghLog{graphql: `{"data":{"repository":null},"errors":[{"type":"NOT_FOUND","path":["repository"],"message":"Could not resolve to a Repository with the name 'a/b'."}]}`,
		failure: errors.New("gh api graphql: gh: Could not resolve to a Repository with the name 'a/b'.")}
	snap = CollectGithub(context.Background(), notFound.run, t.TempDir())
	if snap.State != GithubStateError || !strings.Contains(snap.Message, "Could not resolve") || snap.Repo != "" {
		t.Fatalf("a repository GitHub does not know: %+v", snap)
	}
	unreadable := CollectGithub(context.Background(), (&ghLog{graphql: "not json"}).run, t.TempDir())
	if unreadable.State != GithubStateError || !strings.Contains(unreadable.Message, "unreadable") {
		t.Fatalf("an answer that is not JSON: %+v", unreadable)
	}
}
