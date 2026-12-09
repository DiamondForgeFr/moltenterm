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

// An hour of one project with Mission Control and the CI/CD panel open (#2850), read through a fake gh that logs its
// calls and counts what each costs GitHub's quota, once as the code did before the ticket (every gh call a program of its
// own, nothing conditional) and once through the GithubClient. The numbers are logged with -v and are the before/after of
// the ticket.
//
// What happens in the hour:
//   - the collector reads the project once a minute (minGithubInterval);
//   - the CI/CD panel reads the runs every 20 s (cicdGithubEvery);
//   - the branch CI reads the runs of 3 branches every 2 minutes;
//   - a run starts or ends every 5 minutes, so the page of runs changes then and only then; the pull requests, the
//     releases and the milestones do not change.
const (
	hourStep         = 20 * time.Second
	hourBranchCount  = 3
	hourRunsEvery    = 5 * time.Minute
	hourCollectEvery = time.Minute
	hourBranchEvery  = 2 * time.Minute
)

// hourlyGh answers what a GitHub project would, to the commands of both generations of the code.
type hourlyGh struct {
	lock sync.Mutex
	// What each command line cost: the programs started, and the calls GitHub counted, by quota.
	processes     int
	graphqlPoints int
	corePoints    int
	byKind        map[string]int
	version       int
}

func makeHourlyGh() *hourlyGh {
	return &hourlyGh{byKind: map[string]int{}}
}

func (h *hourlyGh) bump() {
	h.lock.Lock()
	defer h.lock.Unlock()
	h.version++
}

func (h *hourlyGh) snapshot() (processes int, graphql int, core int, kinds map[string]int) {
	h.lock.Lock()
	defer h.lock.Unlock()
	kinds = map[string]int{}
	for kind, count := range h.byKind {
		kinds[kind] = count
	}
	return h.processes, h.graphqlPoints, h.corePoints, kinds
}

func (h *hourlyGh) answer(args []string, kind string, resource string, etag string, body string) ([]byte, error) {
	include, sent := false, ""
	for i, arg := range args {
		if arg == "-i" {
			include = true
		}
		if arg == "-H" && i+1 < len(args) {
			sent = strings.TrimPrefix(args[i+1], "If-None-Match: ")
		}
	}
	headers := fmt.Sprintf("X-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: 4102444800\r\nX-Ratelimit-Resource: %s\r\n", resource)
	if etag != "" && sent == etag {
		h.byKind[kind+" 304"]++
		return []byte("HTTP/1.1 304 Not Modified\nEtag: " + etag + "\r\n" + headers + "\r\n"), errors.New("gh " + strings.Join(args, " ") + ": gh: HTTP 304")
	}
	h.byKind[kind]++
	if resource == GithubResourceGraphql {
		h.graphqlPoints++
	} else {
		h.corePoints++
	}
	if !include {
		return []byte(body), nil
	}
	if etag != "" {
		headers = "Etag: " + etag + "\r\n" + headers
	}
	return []byte("HTTP/1.1 200 OK\n" + headers + "\r\n" + body), nil
}

func (h *hourlyGh) run(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	h.lock.Lock()
	defer h.lock.Unlock()
	h.processes++
	switch {
	case args[0] == "api" && args[1] == "graphql":
		return h.answer(args, "graphql", GithubResourceGraphql, "", collectAnswer)
	case args[0] == "api" && strings.Contains(args[1], "/actions/runs"):
		return h.answer(args, "runs", GithubResourceCore, fmt.Sprintf(`W/"runs-%d-%s"`, h.version, args[1]), `{"workflow_runs":[{"id":1,"workflow_id":11,"status":"completed"}]}`)
	case args[0] == "api" && strings.Contains(args[1], "/actions/workflows"):
		return h.answer(args, "workflows", GithubResourceCore, `W/"workflows"`, `{"workflows":[{"id":11,"name":"CI"}]}`)
	case args[0] == "api" && strings.Contains(args[1], "/milestones"):
		return h.answer(args, "milestones", GithubResourceCore, `W/"milestones"`, `[{"number":1}]`)
	case args[0] == "run" && args[1] == "list":
		// gh asks for the runs, then for the workflows: two calls of the REST quota.
		h.byKind["run list"]++
		h.corePoints += 2
		return []byte("[]"), nil
	case args[0] == "repo" || args[0] == "pr" || args[0] == "release":
		h.byKind[args[0]+" "+args[1]]++
		h.graphqlPoints++
		if args[0] == "repo" {
			return []byte(`{"nameWithOwner":"acme/app","url":"https://github.com/acme/app"}`), nil
		}
		return []byte("[]"), nil
	}
	return nil, errors.New("not served: gh " + strings.Join(args, " "))
}

// legacyCollect is what CollectGithub asked before the ticket, call for call.
func legacyCollect(ctx context.Context, run Runner, dir string) {
	ghJson(ctx, run, dir, "repo", "view", "--json", "nameWithOwner,url")
	for _, args := range [][]string{
		{"pr", "list", "--state", "open", "--limit", "50", "--json", prFields},
		{"run", "list", "--limit", "30", "--json", runFields},
		{"release", "list", "--limit", "30", "--json", "tagName,name,isDraft,isPrerelease,isLatest,publishedAt,createdAt"},
		{"api", "repos/{owner}/{repo}/milestones?state=open&per_page=20"},
		{"pr", "list", "--state", "closed", "--limit", "40", "--search", "closed:>=2026-11-27 sort:updated-desc", "--json", "number,title,url,author,state,headRefName,headRefOid,baseRefName,isCrossRepository,mergedAt,closedAt,mergedBy,mergeCommit,closingIssuesReferences,body", "--base", "develop"},
	} {
		ghJson(ctx, run, dir, ghRepoArgs("acme/app", args)...)
	}
}

type hourResult struct {
	processes, graphql, core int
	kinds                    map[string]int
}

// readAnHour plays the hour. collect is one read of the collector and runs one read of the run lists, both as the code
// of the generation under test makes them.
func readAnHour(h *hourlyGh, tick func(at time.Duration), collect func(), runs func(branch string)) hourResult {
	branches := []string{"feature/1-a", "feature/2-b", "feature/3-c"}
	for at := time.Duration(0); at < time.Hour; at += hourStep {
		tick(at)
		if at > 0 && at%hourRunsEvery == 0 {
			h.bump()
		}
		if at%hourCollectEvery == 0 {
			collect()
		}
		runs("")
		if at%hourBranchEvery == 0 {
			for _, branch := range branches[:hourBranchCount] {
				runs(branch)
			}
		}
	}
	processes, graphql, core, kinds := h.snapshot()
	return hourResult{processes: processes, graphql: graphql, core: core, kinds: kinds}
}

func TestAnHourOfGithubReadsBeforeAndAfter(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dir := t.TempDir()
	runArgs := func(branch string) []string {
		args := []string{"run", "list", "--limit", "30", "--json", runFields, "--repo", "acme/app"}
		if branch != "" {
			args = append([]string{"run", "list", "--branch", branch}, args[2:]...)
		}
		return args
	}

	before := makeHourlyGh()
	beforeResult := readAnHour(before, func(time.Duration) {}, func() { legacyCollect(ctx, before.run, dir) }, func(branch string) {
		if _, err := before.run(ctx, dir, "gh", runArgs(branch)...); err != nil {
			t.Fatal(err)
		}
	})

	after := makeHourlyGh()
	client := MakeGithubClient(after.run)
	elapsed := time.Duration(0)
	client.now = func() time.Time { return time.Unix(1_000_000, 0).Add(elapsed) }
	afterResult := readAnHour(after, func(at time.Duration) { elapsed = at }, func() {
		snap := collectGithubAt(ctx, client.Run, dir, time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC))
		if snap.State != GithubStateOk || len(snap.Errors) != 0 {
			t.Fatalf("collect: %+v", snap)
		}
	}, func(branch string) {
		if _, err := client.Run(ctx, dir, "gh", runArgs(branch)...); err != nil {
			t.Fatal(err)
		}
	})

	line := func(name string, r hourResult) string {
		return fmt.Sprintf("%-7s gh programs %4d | quota: graphql %4d, rest %4d | calls %v", name, r.processes, r.graphql, r.core, r.kinds)
	}
	t.Log("\n" + line("before", beforeResult) + "\n" + line("after", afterResult))

	// The collector, a minute at a time: six programs before (the repository, the pull requests twice, the releases, the
	// runs and the milestones), the query and the two REST reads after.
	for kind, want := range map[string]int{"repo view": 60, "pr list": 120, "release list": 60} {
		if beforeResult.kinds[kind] != want {
			t.Fatalf("the baseline collector made %d %q in the hour, want %d", beforeResult.kinds[kind], kind, want)
		}
	}
	if afterResult.kinds["graphql"] != 60 || afterResult.kinds["repo view"] != 0 || afterResult.kinds["pr list"] != 0 || afterResult.kinds["release list"] != 0 {
		t.Fatalf("one query a minute and none of the calls it replaces: %v", afterResult.kinds)
	}
	if afterResult.processes >= beforeResult.processes*3/4 {
		t.Fatalf("the processes did not fall by a quarter: %d, was %d", afterResult.processes, beforeResult.processes)
	}
	if afterResult.core*4 > beforeResult.core {
		t.Fatalf("the REST quota did not fall to a quarter: %d, was %d", afterResult.core, beforeResult.core)
	}
	if afterResult.graphql*3 > beforeResult.graphql {
		t.Fatalf("the GraphQL quota did not fall to a third: %d, was %d", afterResult.graphql, beforeResult.graphql)
	}
}
