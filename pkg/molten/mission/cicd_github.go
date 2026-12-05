// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
)

// GitHub's runs as the CI/CD panel's live answer shows them (#2695): the runs queued, waiting or in progress with their
// jobs and the step each job is at, and the ones that ended. gh is the only reader (no token is stored), and a
// running job's log cannot be read through it: the steps and their states are what GitHub says while a job runs.

const (
	cicdGhRunLimit = "30"
	// Active runs whose jobs are read each time: the others of a busy repository wait for the next read.
	cicdGhActiveJobsMax = 8
	// The earlier green runs of a workflow whose jobs make its jobs' usual durations.
	cicdGhUsualRuns = 3
	// Completed runs' jobs never change: they are kept, up to this many, then forgotten all at once.
	cicdGhJobsCacheMax = 300
	// A workflow whose usual durations could not be read is tried again after this long.
	cicdGhUsualRetry = 10 * time.Minute
	// The red runs whose jobs are read, once each, to say why they failed.
	cicdGhFailureJobsMax = 6
	// A call of gh ends by itself after this long.
	cicdGhCallTimeout = 20 * time.Second
	// One read of a project makes this many calls besides the list, whichever of them fail: a failure is a call spent.
	cicdGhCallsMax = 24
)

type cicdGhRun struct {
	DatabaseId   int64  `json:"databaseId"`
	WorkflowName string `json:"workflowName"`
	Event        string `json:"event"`
	Status       string `json:"status"`
	Conclusion   string `json:"conclusion"`
	HeadBranch   string `json:"headBranch"`
	HeadSha      string `json:"headSha"`
	DisplayTitle string `json:"displayTitle"`
	CreatedAt    string `json:"createdAt"`
	UpdatedAt    string `json:"updatedAt"`
	StartedAt    string `json:"startedAt"`
	Url          string `json:"url"`
	Attempt      int    `json:"attempt"`
}

type cicdGhStep struct {
	Number      int    `json:"number"`
	Name        string `json:"name"`
	Status      string `json:"status"`
	Conclusion  string `json:"conclusion"`
	StartedAt   string `json:"startedAt"`
	CompletedAt string `json:"completedAt"`
}

type cicdGhJob struct {
	Name        string       `json:"name"`
	Status      string       `json:"status"`
	Conclusion  string       `json:"conclusion"`
	StartedAt   string       `json:"startedAt"`
	CompletedAt string       `json:"completedAt"`
	Url         string       `json:"url"`
	Steps       []cicdGhStep `json:"steps"`
}

// cicdGhView is `gh run view --json <runfields>,jobs`: a run as it is now, with its jobs.
type cicdGhView struct {
	cicdGhRun
	Jobs []cicdGhJob `json:"jobs"`
}

func cicdGhRunFields() string {
	return branchRunFields
}

func parseCicdGhRuns(raw json.RawMessage) []cicdGhRun {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var runs []cicdGhRun
	if json.Unmarshal(raw, &runs) != nil {
		return nil
	}
	return runs
}

func ghIsActive(status string) bool {
	return status != "" && !strings.EqualFold(status, "completed")
}

func ghIsRed(run cicdGhRun) bool {
	if !strings.EqualFold(run.Status, "completed") {
		return false
	}
	switch strings.ToLower(run.Conclusion) {
	case "failure", "timed_out", "startup_failure":
		return true
	}
	return false
}

func ghRunKey(run cicdGhRun) string {
	return strconv.FormatInt(run.DatabaseId, 10) + ":" + strconv.Itoa(max(run.Attempt, 1))
}

func ghRunId(run cicdGhRun) string {
	return cicdIdGithub + ghRunKey(run)
}

// cicdGhRunState says a GitHub run in the words of every source.
func cicdGhRunState(run cicdGhRun) string {
	switch strings.ToLower(run.Status) {
	case "in_progress":
		return CicdStateRunning
	case "waiting", "action_required":
		return CicdStateWaiting
	case "queued", "requested", "pending":
		return CicdStateQueued
	case "completed":
	default:
		return CicdStateQueued
	}
	switch strings.ToLower(run.Conclusion) {
	case "success":
		return CicdStateSuccess
	case "failure", "timed_out", "startup_failure":
		return CicdStateFailure
	case "cancelled":
		return CicdStateCancelled
	case "action_required":
		return CicdStateWaiting
	}
	return CicdStateNeutral
}

// ghStepStatus says a job's or a step's state as a segment of the run's bar.
func ghStepStatus(status string, conclusion string) string {
	switch strings.ToLower(status) {
	case "in_progress":
		return CicdStepRunning
	case "waiting", "action_required":
		return CicdStepWaiting
	case "completed":
	default:
		return CicdStepTodo
	}
	switch strings.ToLower(conclusion) {
	case "failure", "timed_out", "startup_failure":
		return CicdStepFailed
	case "success", "skipped", "neutral":
		return CicdStepDone
	case "action_required":
		return CicdStepWaiting
	}
	return CicdStepTodo
}

func ghMillis(text string) int64 {
	at, ok := parseGhTime(text)
	if !ok {
		return 0
	}
	return at.UnixMilli()
}

func ghStartedAt(run cicdGhRun) int64 {
	if started := ghMillis(run.StartedAt); started > 0 {
		return started
	}
	return ghMillis(run.CreatedAt)
}

// ghDurationMs is how long a completed run took, 0 when it cannot be told.
func ghDurationMs(run cicdGhRun) int64 {
	start := ghStartedAt(run)
	end := ghMillis(run.UpdatedAt)
	if start == 0 || end <= start {
		return 0
	}
	return end - start
}

// ghUsualRunMs is the median duration of the workflow's last green runs of the same event before this run.
func ghUsualRunMs(runs []cicdGhRun, run cicdGhRun) int64 {
	var spans []int64
	for _, other := range runs {
		if len(spans) >= cicdGhUsualRuns {
			break
		}
		if other.DatabaseId == run.DatabaseId || other.WorkflowName != run.WorkflowName || other.Event != run.Event {
			continue
		}
		if !strings.EqualFold(other.Status, "completed") || !strings.EqualFold(other.Conclusion, "success") {
			continue
		}
		if ms := ghDurationMs(other); ms > 0 {
			spans = append(spans, ms)
		}
	}
	return medianMs(spans)
}

func sortGhRunsNewest(runs []cicdGhRun) {
	sort.SliceStable(runs, func(i, j int) bool {
		a, b := ghMillis(runs[i].CreatedAt), ghMillis(runs[j].CreatedAt)
		if a != b {
			return a > b
		}
		return runs[i].DatabaseId > runs[j].DatabaseId
	})
}

func ghSubsteps(steps []cicdGhStep) []CicdSubstep {
	rtn := make([]CicdSubstep, 0, len(steps))
	for _, step := range steps {
		rtn = append(rtn, CicdSubstep{
			Number:     step.Number,
			Name:       step.Name,
			Status:     ghStepStatus(step.Status, step.Conclusion),
			Conclusion: strings.ToLower(step.Conclusion),
			StartedAt:  ghMillis(step.StartedAt),
			FinishedAt: ghMillis(step.CompletedAt),
		})
	}
	return rtn
}

// ghSteps are a run's jobs as the segments of its bar, each with its own steps and the job's usual duration.
func ghSteps(jobs []cicdGhJob, usual map[string]int64) []CicdStep {
	rtn := make([]CicdStep, 0, len(jobs))
	for i, job := range jobs {
		rtn = append(rtn, CicdStep{
			Id:         strconv.Itoa(i),
			Name:       job.Name,
			Status:     ghStepStatus(job.Status, job.Conclusion),
			Conclusion: strings.ToLower(job.Conclusion),
			StartedAt:  ghMillis(job.StartedAt),
			FinishedAt: ghMillis(job.CompletedAt),
			UsualMs:    usual[job.Name],
			Url:        job.Url,
			Substeps:   ghSubsteps(job.Steps),
		})
	}
	return rtn
}

// nowOf says where a run is: its first running step, with that job's running step.
func nowOf(steps []CicdStep) *CicdNow {
	for i, step := range steps {
		if step.Status != CicdStepRunning {
			continue
		}
		now := &CicdNow{Index: i, Step: step.Name, Since: step.StartedAt}
		for j, sub := range step.Substeps {
			if sub.Status == CicdStepRunning {
				now.Sub, now.SubIndex, now.SubTotal = sub.Name, j+1, len(step.Substeps)
				break
			}
		}
		return now
	}
	return nil
}

// failureOf says why a red run is red: its first failed step, with that job's first failed step.
func failureOf(steps []CicdStep) *CicdFailure {
	for _, step := range steps {
		if step.Status != CicdStepFailed {
			continue
		}
		failure := &CicdFailure{Step: step.Name}
		for _, sub := range step.Substeps {
			if sub.Status == CicdStepFailed {
				failure.Sub = sub.Name
				break
			}
		}
		return failure
	}
	return nil
}

// ghRunToCicd is a GitHub run as a row of the live answer. jobs may be nil: a run whose jobs were not read has no step.
func ghRunToCicd(run cicdGhRun, jobs []cicdGhJob, usualJobs map[string]int64, usualRun int64) CicdRun {
	state := cicdGhRunState(run)
	rtn := CicdRun{
		Id:        ghRunId(run),
		Source:    CicdSourceGithub,
		Place:     CicdPlaceGithub,
		Ref:       strconv.FormatInt(run.DatabaseId, 10),
		Name:      run.WorkflowName,
		State:     state,
		Branch:    run.HeadBranch,
		Sha:       run.HeadSha,
		Event:     run.Event,
		Attempt:   run.Attempt,
		Title:     run.DisplayTitle,
		Url:       run.Url,
		CreatedAt: ghMillis(run.CreatedAt),
		StartedAt: ghStartedAt(run),
		UsualMs:   usualRun,
		Steps:     ghSteps(jobs, usualJobs),
	}
	if state != CicdStateRunning && state != CicdStateQueued && state != CicdStateWaiting {
		rtn.FinishedAt = ghMillis(run.UpdatedAt)
	}
	if state == CicdStateQueued || state == CicdStateWaiting {
		rtn.StartedAt = 0
	}
	if state == CicdStateRunning {
		rtn.Now = nowOf(rtn.Steps)
	}
	if state == CicdStateFailure {
		rtn.Failure = failureOf(rtn.Steps)
		rtn.Rerun = &CicdRerunKey{RunId: run.DatabaseId, Failed: true}
	}
	return rtn
}

// usualJobsOf reads the jobs' usual durations from the jobs of earlier green runs of one workflow.
func usualJobsOf(jobsOfRuns [][]cicdGhJob) map[string]int64 {
	spans := map[string][]int64{}
	for _, jobs := range jobsOfRuns {
		for _, job := range jobs {
			if !strings.EqualFold(job.Conclusion, "success") {
				continue
			}
			if ms := spanMs(job.StartedAt, job.CompletedAt); ms > 0 {
				spans[job.Name] = append(spans[job.Name], ms)
			}
		}
	}
	rtn := map[string]int64{}
	for name, values := range spans {
		rtn[name] = medianMs(values)
	}
	return rtn
}

// cicdGh reads GitHub's runs for the live answer through gh; it keeps nothing, the project's state holds the reads.
type cicdGh struct {
	run     Runner
	repoRef string
	dir     string
}

// json is one call of gh, with a deadline of its own: a slow call cannot take the time of the calls after it.
func (g cicdGh) json(ctx context.Context, args ...string) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(ctx, cicdGhCallTimeout)
	defer cancel()
	return ghJson(ctx, g.run, g.dir, ghRepoArgs(g.repoRef, args)...)
}

func (g cicdGh) list(ctx context.Context) ([]cicdGhRun, error) {
	out, err := g.json(ctx, "run", "list", "--limit", cicdGhRunLimit, "--json", cicdGhRunFields())
	if err != nil {
		return nil, err
	}
	var runs []cicdGhRun
	if err := json.Unmarshal(out, &runs); err != nil {
		return nil, fmt.Errorf("the runs of GitHub could not be read: %w", err)
	}
	return runs, nil
}

// view reads one run as it is now with its jobs: gh gives the run's state and its jobs in the same call.
func (g cicdGh) view(ctx context.Context, id int64) (cicdGhView, error) {
	var view cicdGhView
	out, err := g.json(ctx, "run", "view", strconv.FormatInt(id, 10), "--json", cicdGhRunFields()+",jobs")
	if err != nil {
		return view, err
	}
	if err := json.Unmarshal(out, &view); err != nil {
		return view, fmt.Errorf("run %d of GitHub could not be read: %w", id, err)
	}
	return view, nil
}

func (g cicdGh) jobs(ctx context.Context, id int64) ([]cicdGhJob, error) {
	out, err := g.json(ctx, "run", "view", strconv.FormatInt(id, 10), "--json", "jobs")
	if err != nil {
		return nil, err
	}
	var view struct {
		Jobs []cicdGhJob `json:"jobs"`
	}
	if err := json.Unmarshal(out, &view); err != nil {
		return nil, err
	}
	return view.Jobs, nil
}
