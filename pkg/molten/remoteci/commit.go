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
// FR-MC-049). Unlike Check, any event counts (a pull request's run too): the local CI asks whether the remote jobs that
// run a local job's commands ran them on that exact commit, not whether the full suites passed. A job that was skipped
// ran nothing, and never stands for a local one (NFR-MC-010).

// The states of the remote jobs that stand for one local job.
const (
	CoverGreen   = "green"
	CoverRed     = "red"
	CoverGoing   = "going"
	CoverMissing = "missing"
)

// CommitJob is one job of a run of the commit, at its latest attempt.
type CommitJob struct {
	Name       string `json:"name"`
	Workflow   string `json:"workflow,omitempty"`
	RunId      int64  `json:"runid"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion,omitempty"`
	Url        string `json:"url,omitempty"`
}

// CommitRuns is what GitHub Actions ran or runs on a commit in the project's own repository: Runs runs, Going of them
// not over yet, and their jobs, the newest run's first.
type CommitRuns struct {
	Sha   string
	Runs  int
	Going int
	Jobs  []CommitJob
}

// Coverage is the state of the remote jobs named for a local job. Jobs are the ones that stand for it (every one when
// green, those still going when going), Failed the one that ended badly, Missing the names no run ran.
type Coverage struct {
	State   string
	Jobs    []CommitJob
	Failed  *CommitJob
	Missing []string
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
		// A fork's run of the same commit is not the project's CI.
		if run.HeadSha == sha && strings.EqualFold(run.Repository.FullName, own) && strings.EqualFold(run.HeadRepository.FullName, own) {
			runs = append(runs, run)
		}
	}
	sort.SliceStable(runs, func(i, j int) bool { return runs[i].Id > runs[j].Id })
	rtn := CommitRuns{Sha: sha, Runs: len(runs), Jobs: []CommitJob{}}
	for _, run := range runs {
		if run.Status != "completed" {
			rtn.Going++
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
			rtn.Jobs = append(rtn.Jobs, CommitJob{Name: job.Name, Workflow: run.Name, RunId: run.Id, Status: job.Status, Conclusion: job.Conclusion, Url: job.HtmlUrl})
		}
	}
	return rtn, nil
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

// matches tells whether a remote job is the one named: by its name, or "<workflow> / <job>" as a pull request's checks
// list it.
func (j CommitJob) matches(name string) bool {
	return j.Name == name || (j.Workflow != "" && j.Workflow+" / "+j.Name == name)
}

func (j CommitJob) over() bool {
	return j.Status == "completed"
}

// Cover is the state of the remote jobs named for one local job on the commit. For each name it takes the newest run's
// job that ran or runs (a skipped one ran nothing); a name without one is missing. One that ended in anything but success
// makes it red, one missing makes it missing, one still going makes it going, else it is green.
func Cover(runs CommitRuns, names []string) Coverage {
	var chosen []CommitJob
	var missing []string
	for _, name := range names {
		found := false
		for _, job := range runs.Jobs {
			if !job.matches(name) || (job.over() && job.Conclusion == "skipped") {
				continue
			}
			chosen, found = append(chosen, job), true
			break
		}
		if !found {
			missing = append(missing, name)
		}
	}
	for i := range chosen {
		if chosen[i].over() && chosen[i].Conclusion != "success" {
			failed := chosen[i]
			return Coverage{State: CoverRed, Jobs: chosen, Failed: &failed, Missing: missing}
		}
	}
	if len(missing) > 0 {
		return Coverage{State: CoverMissing, Jobs: chosen, Missing: missing}
	}
	var going []CommitJob
	for _, job := range chosen {
		if !job.over() {
			going = append(going, job)
		}
	}
	if len(going) > 0 {
		return Coverage{State: CoverGoing, Jobs: going}
	}
	return Coverage{State: CoverGreen, Jobs: chosen}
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
