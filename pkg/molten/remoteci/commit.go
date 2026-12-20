// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package remoteci

import (
	"context"
	"encoding/json"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// The jobs GitHub Actions ran on one commit, for the local CI that overflows when this computer is loaded (#2980,
// FR-MC-049). Unlike Check, a pull request's run counts too: the local CI asks whether the remote jobs that run a local
// job's commands ran them on that exact commit, not whether the full suites passed. Only a push or a pull request starts
// such a run: another event (a dispatch, a schedule, a comment) runs what its trigger chose, not the commit's CI. A job
// that was skipped ran nothing, and never stands for a local one (NFR-MC-010).

// The states of the remote jobs that stand for one local job.
const (
	CoverGreen     = "green"
	CoverRed       = "red"
	CoverGoing     = "going"
	CoverMissing   = "missing"
	CoverAmbiguous = "ambiguous"

	EventPush        = "push"
	EventPullRequest = "pull_request"
)

var commitEvents = map[string]bool{EventPush: true, EventPullRequest: true}

// CommitJob is one job of a run of the commit, at its latest attempt. Path is its workflow's file, Event what started
// its run.
type CommitJob struct {
	Name       string `json:"name"`
	Workflow   string `json:"workflow,omitempty"`
	Path       string `json:"path,omitempty"`
	Event      string `json:"event,omitempty"`
	RunId      int64  `json:"runid"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion,omitempty"`
	Url        string `json:"url,omitempty"`
	// Labels are what the job asked its runner for (["self-hosted", "vps-atelier"]): they tell a job the project's own
	// machine ran from one GitHub's hosted runners ran (#2982).
	Labels []string `json:"labels,omitempty"`
}

// CommitRuns is what GitHub Actions ran or runs on a commit in the project's own repository, for a push or a pull
// request, the newest run of each workflow for each event: Runs runs, Going of them not over yet (GoingPaths their
// workflow files), and their jobs, the newest run's first.
type CommitRuns struct {
	Sha        string
	Runs       int
	Going      int
	GoingPaths []string
	Jobs       []CommitJob
}

// Coverage is the state of the remote jobs named for a local job. Jobs are the ones that stand for it (every one when
// green or red, those still going when going), Failed the one that ended badly, Missing the names no run ran, Ambiguous
// a name that matches jobs of more than one workflow. PullRequest: a pull request's run is among them, whose verdict
// holds for this commit only (it tests the merge of the commit into its base). All are the jobs that stand for it, the ones
// that are over included, which Jobs leaves out when going: a matrix leg already over on a machine says that the machine took
// the job.
type Coverage struct {
	State       string
	Jobs        []CommitJob
	All         []CommitJob
	Failed      *CommitJob
	Missing     []string
	Ambiguous   string
	PullRequest bool
	// Going: one of the jobs matched is still going, whatever the others say.
	Going bool
}

// CommitRunsOf reads the runs of the commit and their jobs. A failure is the reason gh could not answer.
func CommitRunsOf(ctx context.Context, gh Gh, repo string, sha string) (CommitRuns, *Reason) {
	if !shaRegex.MatchString(sha) {
		reason := makeReason(ReasonBadSha)
		return CommitRuns{}, &reason
	}
	own := ownerRepo(repo)
	if own == "" {
		reason := makeReason(ReasonNoRepo)
		return CommitRuns{}, &reason
	}
	out, err := gh(ctx, "api", runsPath(Query{Sha: sha}))
	if err != nil {
		reason := classify(err)
		return CommitRuns{}, &reason
	}
	var listed apiRuns
	if json.Unmarshal(out, &listed) != nil {
		reason := makeReason(ReasonUnreachable)
		return CommitRuns{}, &reason
	}
	var runs []apiRun
	for _, run := range listed.WorkflowRuns {
		// A fork's run of the same commit is not the project's CI, nor is a run another event started.
		if run.HeadSha == sha && commitEvents[run.Event] && strings.EqualFold(run.Repository.FullName, own) && strings.EqualFold(run.HeadRepository.FullName, own) {
			runs = append(runs, run)
		}
	}
	sort.SliceStable(runs, func(i, j int) bool { return runs[i].Id > runs[j].Id })
	// Only the newest run of a workflow for one event speaks for the commit: an older one was superseded (cancelled by
	// the workflow's concurrency, a draft marked ready, a pull request closed and opened again), and what it concluded
	// is no verdict on the commit.
	newest := map[string]bool{}
	runs = slices.DeleteFunc(runs, func(run apiRun) bool {
		key := runPath(run) + "\x00" + run.Event
		if newest[key] {
			return true
		}
		newest[key] = true
		return false
	})
	rtn := CommitRuns{Sha: sha, Runs: len(runs), Jobs: []CommitJob{}}
	for _, run := range runs {
		path := runPath(run)
		if run.Status != "completed" {
			rtn.Going++
			if !slices.Contains(rtn.GoingPaths, path) {
				rtn.GoingPaths = append(rtn.GoingPaths, path)
			}
		}
		jobs, err := listJobs(ctx, gh, run.Id)
		if err != nil {
			reason := makeReason(ReasonJobsUnreadable, "run", strconv.FormatInt(run.Id, 10))
			return CommitRuns{}, &reason
		}
		for _, job := range jobs.Jobs {
			if job.HeadSha != "" && job.HeadSha != sha {
				continue
			}
			rtn.Jobs = append(rtn.Jobs, CommitJob{Name: job.Name, Workflow: run.Name, Path: path, Event: run.Event, RunId: run.Id,
				Status: job.Status, Conclusion: job.Conclusion, Url: job.HtmlUrl, Labels: job.Labels})
		}
	}
	return rtn, nil
}

// runPath is the workflow file of a run, without the ref GitHub may add to it (".github/workflows/ci.yml@refs/pull/7/merge").
func runPath(run apiRun) string {
	path, _, _ := strings.Cut(run.Path, "@")
	return path
}

// GoingFor tells whether a run of the workflow file of one of the names ("<workflow file> / <job>") is still going: only
// such a run can still run a job no run ran so far.
func (r CommitRuns) GoingFor(names []string) bool {
	for _, name := range names {
		path, _, _ := strings.Cut(name, " / ")
		if slices.Contains(r.GoingPaths, path) {
			return true
		}
	}
	return false
}

// Pushed tells whether GitHub has the commit: a run only ever comes for a commit it has. A commit it does not know is no
// error; a failure is the reason gh could not answer.
func Pushed(ctx context.Context, gh Gh, sha string) (bool, *Reason) {
	if !shaRegex.MatchString(sha) {
		reason := makeReason(ReasonBadSha)
		return false, &reason
	}
	_, err := gh(ctx, "api", "repos/{owner}/{repo}/commits/"+sha, "--jq", ".sha")
	if err == nil {
		return true, nil
	}
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "no commit found") || strings.Contains(msg, "http 422") || strings.Contains(msg, "http 404") {
		return false, nil
	}
	reason := classify(err)
	return false, &reason
}

// matches tells whether a remote job is the one named "<workflow file> / <job>": a workflow's name is the branch's to
// choose, its file is not another workflow's.
func (j CommitJob) matches(name string) bool {
	return j.Path != "" && j.Path+" / "+j.Name == name
}

func (j CommitJob) over() bool {
	return j.Status == "completed"
}

// Cover is the state of the remote jobs named for one local job on the commit. Each name stands for every job of the
// commit's runs it matches (a push's run and a pull request's run of the same workflow both count), except the skipped
// ones, which ran nothing; a name with none is missing, and so is an empty list of names. One that ended in anything but
// success makes it red, one missing makes it missing, one still going makes it going, else it is green.
func Cover(runs CommitRuns, names []string) Coverage {
	if len(names) == 0 {
		return Coverage{State: CoverMissing}
	}
	var chosen []CommitJob
	var missing []string
	for _, name := range names {
		var matched []CommitJob
		paths := map[string]bool{}
		for _, job := range runs.Jobs {
			if !job.matches(name) || (job.over() && job.Conclusion == "skipped") {
				continue
			}
			matched = append(matched, job)
			paths[job.Path] = true
		}
		if len(paths) > 1 {
			return Coverage{State: CoverAmbiguous, Ambiguous: name}
		}
		if len(matched) == 0 {
			missing = append(missing, name)
			continue
		}
		chosen = append(chosen, matched...)
	}
	rtn := Coverage{Jobs: chosen, All: chosen, Missing: missing}
	for _, job := range chosen {
		rtn.PullRequest = rtn.PullRequest || job.Event == EventPullRequest
		rtn.Going = rtn.Going || !job.over()
	}
	for i := range chosen {
		if chosen[i].over() && chosen[i].Conclusion != "success" {
			failed := chosen[i]
			rtn.State, rtn.Failed = CoverRed, &failed
			return rtn
		}
	}
	if len(missing) > 0 {
		rtn.State = CoverMissing
		return rtn
	}
	if rtn.Going {
		rtn.State = CoverGoing
		rtn.Jobs = slices.DeleteFunc(slices.Clone(chosen), func(job CommitJob) bool { return job.over() })
		return rtn
	}
	rtn.State = CoverGreen
	return rtn
}

// RunIds are the runs of the jobs, each once, in order.
func RunIds(jobs []CommitJob) []int64 {
	var ids []int64
	for _, job := range jobs {
		if !slices.Contains(ids, job.RunId) {
			ids = append(ids, job.RunId)
		}
	}
	return ids
}
