// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package remoteci

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

const commitSha = "0123456789abcdef0123456789abcdef01234567"

func commitRun(id int64, status string, conclusion string, repo string) string {
	return fmt.Sprintf(`{"id":%d,"name":"CI","event":"pull_request","status":%q,"conclusion":%q,"head_sha":%q,"head_branch":"feature/1-x","html_url":"https://github.example/acme/app/actions/runs/%d","repository":{"full_name":"acme/app"},"head_repository":{"full_name":%q}}`,
		id, status, conclusion, commitSha, id, repo)
}

func commitJob(name string, status string, conclusion string, id int64) string {
	return fmt.Sprintf(`{"name":%q,"status":%q,"conclusion":%q,"head_sha":%q,"html_url":"https://github.example/acme/app/actions/runs/1/job/%d"}`, name, status, conclusion, commitSha, id)
}

// commitGh answers the runs of commitSha and the jobs of each run, as the API does.
func commitGh(runs []string, jobs map[int64][]string) Gh {
	return func(ctx context.Context, args ...string) ([]byte, error) {
		path := args[1]
		if strings.Contains(path, "/actions/runs?head_sha="+commitSha) {
			return []byte(`{"workflow_runs":[` + strings.Join(runs, ",") + `]}`), nil
		}
		var id int64
		if _, err := fmt.Sscanf(strings.TrimPrefix(path, "repos/{owner}/{repo}/actions/runs/"), "%d", &id); err == nil {
			list := jobs[id]
			return []byte(fmt.Sprintf(`{"total_count":%d,"jobs":[%s]}`, len(list), strings.Join(list, ","))), nil
		}
		return nil, fmt.Errorf("unexpected gh call %v", args)
	}
}

func TestCommitRunsAreTheCommitsOwnNewestFirst(t *testing.T) {
	gh := commitGh([]string{
		commitRun(10, "completed", "success", "acme/app"),
		commitRun(12, "in_progress", "", "acme/app"),
		commitRun(11, "completed", "success", "fork/app"),
	}, map[int64][]string{
		10: {commitJob("Backend", "completed", "success", 1)},
		12: {commitJob("Backend", "queued", "", 2)},
		11: {commitJob("Backend", "completed", "success", 3)},
	})
	runs, reason := CommitRunsOf(context.Background(), gh, "acme/app", commitSha)
	if reason != nil {
		t.Fatalf("reason: %+v", reason)
	}
	if runs.Runs != 2 || runs.Going != 1 || len(runs.Jobs) != 2 || runs.Jobs[0].RunId != 12 || runs.Jobs[1].RunId != 10 || runs.Jobs[1].Workflow != "CI" {
		t.Fatalf("the project's own runs, newest first, a fork's left out: %+v", runs)
	}
}

func TestCommitRunsSayWhyGithubCannotAnswer(t *testing.T) {
	failing := func(ctx context.Context, args ...string) ([]byte, error) {
		return nil, errors.New("gh: To get started with GitHub CLI, please run:  gh auth login")
	}
	if _, reason := CommitRunsOf(context.Background(), failing, "acme/app", commitSha); reason == nil || reason.Code != ReasonLoggedOut {
		t.Fatalf("signed out: %+v", reason)
	}
	if _, reason := CommitRunsOf(context.Background(), failing, "", commitSha); reason == nil || reason.Code != ReasonNoRepo {
		t.Fatalf("no repository: %+v", reason)
	}
	if _, reason := CommitRunsOf(context.Background(), failing, "acme/app", "abc"); reason == nil || reason.Code != ReasonBadSha {
		t.Fatalf("a short commit id: %+v", reason)
	}
}

func TestPushedTellsAnUnknownCommitFromAnError(t *testing.T) {
	answer := func(err error) Gh {
		return func(ctx context.Context, args ...string) ([]byte, error) {
			if args[1] != "repos/{owner}/{repo}/commits/"+commitSha {
				return nil, fmt.Errorf("unexpected gh call %v", args)
			}
			return []byte(commitSha), err
		}
	}
	if pushed, reason := Pushed(context.Background(), answer(nil), commitSha); !pushed || reason != nil {
		t.Fatalf("GitHub has it: %v %+v", pushed, reason)
	}
	if pushed, reason := Pushed(context.Background(), answer(errors.New("gh: No commit found for SHA: x (HTTP 422)")), commitSha); pushed || reason != nil {
		t.Fatalf("GitHub does not have it, and that is no error: %v %+v", pushed, reason)
	}
	if _, reason := Pushed(context.Background(), answer(errors.New("dial tcp: i/o timeout")), commitSha); reason == nil || reason.Code != ReasonUnreachable {
		t.Fatalf("out of reach: %+v", reason)
	}
}

func TestCoverTakesTheNewestRunThatRanEachJob(t *testing.T) {
	job := func(name string, run int64, status string, conclusion string) CommitJob {
		return CommitJob{Name: name, Workflow: "CI", RunId: run, Status: status, Conclusion: conclusion, Url: fmt.Sprintf("u/%d/%s", run, name)}
	}
	runs := CommitRuns{Runs: 2, Jobs: []CommitJob{
		job("Backend", 12, "completed", "skipped"),
		job("Frontend", 12, "completed", "success"),
		job("Backend", 10, "completed", "success"),
		job("Frontend", 10, "completed", "failure"),
		job("Perf budgets", 10, "completed", "cancelled"),
		job("Lint", 12, "in_progress", ""),
	}}
	if got := Cover(runs, []string{"Backend", "CI / Frontend"}); got.State != CoverGreen || !reflect.DeepEqual(RunIds(got.Jobs), []int64{10, 12}) {
		t.Fatalf("a skipped job ran nothing, an older run that ran it stands: %+v", got)
	}
	if got := Cover(runs, []string{"Frontend", "Perf budgets"}); got.State != CoverRed || got.Failed == nil || got.Failed.Name != "Perf budgets" || got.Failed.Url != "u/10/Perf budgets" {
		t.Fatalf("a cancelled remote job makes it red, with its page: %+v", got)
	}
	if got := Cover(runs, []string{"Frontend", "Lint"}); got.State != CoverGoing || len(got.Jobs) != 1 || got.Jobs[0].Name != "Lint" {
		t.Fatalf("a job still going is waited for: %+v", got)
	}
	if got := Cover(runs, []string{"Frontend", "E2E"}); got.State != CoverMissing || !reflect.DeepEqual(got.Missing, []string{"E2E"}) {
		t.Fatalf("a job no run ran is missing: %+v", got)
	}
	skippedOnly := CommitRuns{Runs: 1, Jobs: []CommitJob{job("Backend", 12, "completed", "skipped")}}
	if got := Cover(skippedOnly, []string{"Backend"}); got.State != CoverMissing {
		t.Fatalf("a job only ever skipped never stands for a local one: %+v", got)
	}
}
