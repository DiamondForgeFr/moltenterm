// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package remoteci

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
)

const commitSha = "0123456789abcdef0123456789abcdef01234567"

const ciYml = ".github/workflows/ci.yml"

func commitRunOf(id int64, event string, path string, status string, conclusion string, repo string) string {
	return fmt.Sprintf(`{"id":%d,"name":"CI","path":%q,"event":%q,"status":%q,"conclusion":%q,"head_sha":%q,"head_branch":"feature/1-x","html_url":"https://github.example/acme/app/actions/runs/%d","repository":{"full_name":"acme/app"},"head_repository":{"full_name":%q}}`,
		id, path, event, status, conclusion, commitSha, id, repo)
}

func commitRun(id int64, status string, conclusion string, repo string) string {
	return commitRunOf(id, EventPullRequest, ciYml, status, conclusion, repo)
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
		commitRunOf(10, EventPush, ciYml, "completed", "success", "acme/app"),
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
	if runs.Runs != 2 || runs.Going != 1 || len(runs.Jobs) != 2 || runs.Jobs[0].RunId != 12 || runs.Jobs[1].RunId != 10 || runs.Jobs[1].Workflow != "CI" || runs.Jobs[1].Path != ciYml || runs.Jobs[1].Event != EventPush {
		t.Fatalf("the project's own runs, newest first, a fork's left out: %+v", runs)
	}
}

// #2980 (D3): only a push or a pull request runs the commit's CI; a dispatch, a schedule or a comment runs what its
// trigger chose.
func TestCommitRunsAreThePushesAndThePullRequestsOnly(t *testing.T) {
	gh := commitGh([]string{
		commitRunOf(20, EventPush, ciYml, "completed", "success", "acme/app"),
		commitRunOf(21, "workflow_dispatch", ciYml, "completed", "success", "acme/app"),
		commitRunOf(22, "schedule", ciYml, "completed", "success", "acme/app"),
		commitRunOf(23, EventPullRequest, ciYml+"@refs/pull/7/merge", "completed", "success", "acme/app"),
	}, map[int64][]string{
		20: {commitJob("Backend", "completed", "success", 1)},
		21: {commitJob("Backend", "completed", "success", 2)},
		22: {commitJob("Backend", "completed", "success", 3)},
		23: {commitJob("Backend", "completed", "success", 4)},
	})
	runs, reason := CommitRunsOf(context.Background(), gh, "acme/app", commitSha)
	if reason != nil {
		t.Fatalf("reason: %+v", reason)
	}
	if runs.Runs != 2 || !reflect.DeepEqual(RunIds(runs.Jobs), []int64{23, 20}) || runs.Jobs[0].Path != ciYml {
		t.Fatalf("the push's and the pull request's runs, the workflow's file without its ref: %+v", runs)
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

func coverJob(path string, name string, event string, run int64, status string, conclusion string) CommitJob {
	return CommitJob{Name: name, Workflow: "CI", Path: path, Event: event, RunId: run, Status: status, Conclusion: conclusion, Url: fmt.Sprintf("u/%d/%s", run, name)}
}

// #2980 (N1): only the newest run of a workflow for one event speaks for the commit: a run it superseded (cancelled by
// the workflow's concurrency, a draft marked ready) never makes it red, and only a going run of a job's own workflow can
// still run it.
func TestOnlyTheNewestRunOfAWorkflowForAnEventCounts(t *testing.T) {
	const nightly = ".github/workflows/nightly.yml"
	gh := commitGh([]string{
		commitRunOf(30, EventPush, ciYml, "completed", "cancelled", "acme/app"),
		commitRunOf(31, EventPush, ciYml, "completed", "success", "acme/app"),
		commitRunOf(32, EventPullRequest, ciYml, "completed", "success", "acme/app"),
		commitRunOf(33, EventPush, nightly, "in_progress", "", "acme/app"),
	}, map[int64][]string{
		30: {commitJob("Backend", "completed", "cancelled", 1)},
		31: {commitJob("Backend", "completed", "success", 2)},
		32: {commitJob("Backend", "completed", "success", 3)},
		33: {},
	})
	runs, reason := CommitRunsOf(context.Background(), gh, "acme/app", commitSha)
	if reason != nil {
		t.Fatalf("reason: %+v", reason)
	}
	if runs.Runs != 3 || runs.Going != 1 || !reflect.DeepEqual(runs.GoingPaths, []string{nightly}) || slices.Contains(RunIds(runs.Jobs), 30) {
		t.Fatalf("run 30 was superseded by 31: %+v", runs)
	}
	if got := Cover(runs, []string{ciYml + " / Backend"}); got.State != CoverGreen || !reflect.DeepEqual(RunIds(got.Jobs), []int64{32, 31}) {
		t.Fatalf("the superseded run's cancel is no verdict: %+v", got)
	}
	if runs.GoingFor([]string{ciYml + " / E2E"}) || !runs.GoingFor([]string{nightly + " / E2E"}) {
		t.Fatalf("only a going run of the job's own workflow may still run it: %+v", runs.GoingPaths)
	}
}

// #2980 (D2): every job a name matches must be green; a skipped one ran nothing. Run 12 is a push's run and run 10 a pull
// request's, so both speak for the commit.
func TestCoverAsksEveryMatchingJobToBeGreen(t *testing.T) {
	job := func(name string, run int64, status string, conclusion string) CommitJob {
		event := EventPush
		if run == 10 {
			event = EventPullRequest
		}
		return coverJob(ciYml, name, event, run, status, conclusion)
	}
	runs := CommitRuns{Runs: 2, Jobs: []CommitJob{
		job("Backend", 12, "completed", "skipped"),
		job("Frontend", 12, "completed", "success"),
		job("Backend", 10, "completed", "success"),
		job("Frontend", 10, "completed", "failure"),
		job("Perf budgets", 10, "completed", "cancelled"),
		job("Lint", 12, "in_progress", ""),
		job("Docs", 12, "completed", "success"),
	}}
	ci := func(names ...string) []string {
		var rtn []string
		for _, name := range names {
			rtn = append(rtn, ciYml+" / "+name)
		}
		return rtn
	}
	if got := Cover(runs, ci("Backend", "Docs")); got.State != CoverGreen || !reflect.DeepEqual(RunIds(got.Jobs), []int64{10, 12}) {
		t.Fatalf("a skipped job ran nothing, the run that ran it stands: %+v", got)
	}
	if got := Cover(runs, ci("Frontend")); got.State != CoverRed || got.Failed == nil || got.Failed.RunId != 10 {
		t.Fatalf("a green job does not hide a red one of the same name: %+v", got)
	}
	if got := Cover(runs, ci("Docs", "Perf budgets")); got.State != CoverRed || got.Failed == nil || got.Failed.Name != "Perf budgets" || got.Failed.Url != "u/10/Perf budgets" {
		t.Fatalf("a cancelled remote job makes it red, with its page: %+v", got)
	}
	if got := Cover(runs, ci("Docs", "Lint")); got.State != CoverGoing || !got.Going || len(got.Jobs) != 1 || got.Jobs[0].Name != "Lint" {
		t.Fatalf("a job still going is waited for: %+v", got)
	}
	if got := Cover(runs, ci("Docs", "E2E")); got.State != CoverMissing || got.Going || !reflect.DeepEqual(got.Missing, []string{ciYml + " / E2E"}) {
		t.Fatalf("a job no run ran is missing: %+v", got)
	}
	if got := Cover(runs, ci("Lint", "E2E")); got.State != CoverMissing || !got.Going {
		t.Fatalf("missing, with a matched job still going: %+v", got)
	}
	if got := Cover(runs, nil); got.State != CoverMissing {
		t.Fatalf("no remote job named stands for nothing: %+v", got)
	}
	skippedOnly := CommitRuns{Runs: 1, Jobs: []CommitJob{job("Backend", 12, "completed", "skipped")}}
	if got := Cover(skippedOnly, ci("Backend")); got.State != CoverMissing {
		t.Fatalf("a job only ever skipped never stands for a local one: %+v", got)
	}
}

// A job that is going keeps only the legs not over in Jobs, which are the ones waited for; All still holds the legs that are
// over, since the follower reads from them that a machine took the job (#2982).
func TestCoverKeepsTheLegsThatAreOverBesideTheOnesGoing(t *testing.T) {
	runs := CommitRuns{Runs: 1, Jobs: []CommitJob{
		coverJob(ciYml, "Backend", EventPush, 12, "completed", "success"),
		coverJob(ciYml, "Backend", EventPush, 12, "queued", ""),
	}}
	got := Cover(runs, []string{ciYml + " / Backend"})
	if got.State != CoverGoing || len(got.Jobs) != 1 || got.Jobs[0].Status != "queued" || len(got.All) != 2 || got.All[0].Status != "completed" {
		t.Fatalf("going on the queued leg, with the finished one still known: %+v", got)
	}
}

// Anything but success is red: neutral, timed out, a run waiting for an approval.
func TestCoverIsRedForEveryConclusionButSuccess(t *testing.T) {
	for _, conclusion := range []string{"neutral", "timed_out", "action_required", "stale", "startup_failure"} {
		runs := CommitRuns{Runs: 1, Jobs: []CommitJob{coverJob(ciYml, "Backend", EventPush, 30, "completed", conclusion)}}
		if got := Cover(runs, []string{ciYml + " / Backend"}); got.State != CoverRed || got.Failed.Conclusion != conclusion {
			t.Errorf("%s: %+v", conclusion, got)
		}
	}
}

// #2980 (D1): a remote job is pinned by its workflow file: a job of the same name in another workflow is not it, and
// neither is the workflow's display name.
func TestCoverPinsAJobByItsWorkflowFile(t *testing.T) {
	runs := CommitRuns{Runs: 2, Jobs: []CommitJob{
		coverJob(".github/workflows/nightly.yml", "Backend", EventPush, 41, "completed", "failure"),
		coverJob(ciYml, "Backend", EventPush, 40, "completed", "success"),
	}}
	if got := Cover(runs, []string{ciYml + " / Backend"}); got.State != CoverGreen || len(got.Jobs) != 1 || got.Jobs[0].RunId != 40 {
		t.Fatalf("ci.yml's Backend, not nightly.yml's: %+v", got)
	}
	if got := Cover(runs, []string{"CI / Backend"}); got.State != CoverMissing {
		t.Fatalf("a workflow's name pins nothing: %+v", got)
	}
	twice := CommitRuns{Runs: 2, Jobs: []CommitJob{
		{Name: "Backend", Path: ciYml, RunId: 50, Status: "completed", Conclusion: "success"},
		{Name: "Backend", Path: ciYml, RunId: 51, Status: "completed", Conclusion: "success", Event: EventPullRequest},
	}}
	if got := Cover(twice, []string{ciYml + " / Backend"}); got.State != CoverGreen || !got.PullRequest || len(got.Jobs) != 2 {
		t.Fatalf("a push's and a pull request's run of one workflow both count, and the pull request's is told: %+v", got)
	}
}
