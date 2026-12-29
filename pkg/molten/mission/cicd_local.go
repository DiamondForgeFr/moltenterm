// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"fmt"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// This computer's runs as the CI/CD panel's live answer shows them (#2695): the local CI with its jobs, the builds with
// their phases, the release's steps, the pipeline's own steps (deploys included) and the dependency syncs.

// The earlier green runs behind a usual duration of this computer's own runs.
const cicdUsualRuns = 5

// ciJobSteps are the jobs of a local CI run as the segments of its bar, in the order the run lists them.
func ciJobSteps(jobs []CiJobRecord, usual map[string]int64) []CicdStep {
	rtn := make([]CicdStep, 0, len(jobs))
	for _, job := range jobs {
		step := CicdStep{
			Id:         job.Name,
			Name:       job.Title,
			Lane:       job.Lane,
			StartedAt:  job.StartedAt,
			FinishedAt: job.FinishedAt,
			UsualMs:    usual[job.Name],
		}
		if step.Name == "" {
			step.Name = job.Name
		}
		switch job.Status {
		case CiStateRunning:
			step.Status = CicdStepRunning
		case CiStateSuccess:
			step.Status = CicdStepDone
			if job.Reused {
				step.Conclusion, step.ReusedFrom = CicdConclusionReused, job.ReusedFrom
			}
		case CiStateFailure:
			step.Status = CicdStepFailed
		case CiStateInterrupted:
			step.Status, step.Conclusion = CicdStepFailed, CiStateInterrupted
		case CiStateCancelled:
			step.Status, step.Conclusion = CicdStepTodo, CiStateCancelled
		default:
			step.Status = CicdStepTodo
		}
		ciStepWhere(&step, job)
		rtn = append(rtn, step)
	}
	return rtn
}

// ciJobUsual is each job's usual duration: the median of the job's last green runs among the runs kept, newest first.
func ciJobUsual(runs []CiRunRecord) map[string]int64 {
	spans := map[string][]int64{}
	for _, rec := range runs {
		for _, job := range rec.Jobs {
			if job.Status != CiStateSuccess || job.StartedAt == 0 || job.FinishedAt <= job.StartedAt || len(spans[job.Name]) >= cicdUsualRuns {
				continue
			}
			spans[job.Name] = append(spans[job.Name], job.FinishedAt-job.StartedAt)
		}
	}
	rtn := map[string]int64{}
	for name, values := range spans {
		rtn[name] = medianMs(values)
	}
	return rtn
}

// ciUsualRunMs is how long a run of these jobs usually takes: the lanes run side by side and the jobs of a lane in
// order, so the longest lane. 0 when a job has no usual duration yet: the sum would be a guess.
func ciUsualRunMs(jobs []CiJobRecord, usual map[string]int64) int64 {
	lanes := map[string]int64{}
	for _, job := range jobs {
		if job.Reused {
			continue
		}
		ms := usual[job.Name]
		if ms == 0 {
			return 0
		}
		lane := job.Lane
		if lane == "" {
			lane = "\x00" + job.Name
		}
		lanes[lane] += ms
	}
	var longest int64
	for _, ms := range lanes {
		longest = max(longest, ms)
	}
	return longest
}

func ciRunState(status string) string {
	switch status {
	case CiStateRunning:
		return CicdStateRunning
	case CiStateSuccess:
		return CicdStateSuccess
	case CiStateFailure:
		return CicdStateFailure
	case CiStateCancelled:
		return CicdStateCancelled
	case CiStateInterrupted:
		return CicdStateInterrupted
	}
	return CicdStateNeutral
}

// ciRunToCicd is a run of the local CI as a row of the live answer.
func ciRunToCicd(rec CiRunRecord, usual map[string]int64) CicdRun {
	state := ciRunState(rec.Status)
	rtn := CicdRun{
		Id:         cicdIdCi + rec.Id,
		Source:     CicdSourceCi,
		Place:      CicdPlaceLocal,
		Ref:        rec.Id,
		ActionId:   CicdActionCi,
		State:      state,
		Branch:     rec.Branch,
		Detached:   rec.Detached,
		Sha:        rec.Sha,
		StartedAt:  rec.StartedAt,
		FinishedAt: rec.FinishedAt,
		UsualMs:    ciUsualRunMs(rec.Jobs, usual),
		Steps:      ciJobSteps(rec.Jobs, usual),
		Error:      rec.Error,
		ErrorText:  rec.ErrorText,
		Cancel:     state == CicdStateRunning,
	}
	if rtn.Detached && rtn.Branch == "" && len(rec.Heads) == 1 {
		rtn.Branch = rec.Heads[0]
	}
	if state == CicdStateRunning {
		rtn.Now = nowOf(rtn.Steps)
		rtn.Wait, rtn.WaitText = ciWaitOf(rec.Jobs)
	}
	if state == CicdStateFailure || state == CicdStateInterrupted {
		rtn.Failure = failureOf(rtn.Steps)
		ciRemoteFailure(rtn.Failure, rtn.Steps)
		if rec.Error != "" {
			if rtn.Failure == nil {
				rtn.Failure = &CicdFailure{}
			}
			rtn.Failure.Detail, rtn.Failure.DetailText = rec.Error, rec.ErrorText
		}
	}
	return rtn
}

// ciWaitOf is why a run's jobs wait for a heavy-work place: the first queued job that says it.
func ciWaitOf(jobs []CiJobRecord) (string, *uimsg.Text) {
	for _, job := range jobs {
		if job.Status == CiStateQueued && job.Wait != "" {
			return job.Wait, job.WaitText
		}
	}
	return ciRemoteWaitOf(jobs)
}

func runRunState(state string) string {
	switch state {
	case RunStateRunning:
		return CicdStateRunning
	case RunStateSuccess:
		return CicdStateSuccess
	case RunStateFailure:
		return CicdStateFailure
	case RunStateCancelled:
		return CicdStateCancelled
	case RunStateLost:
		return CicdStateInterrupted
	}
	return CicdStateNeutral
}

func runSource(kind string) string {
	switch kind {
	case RunKindBuild:
		return CicdSourceBuild
	case RunKindSync:
		return CicdSourceSync
	case RunKindRelease:
		return CicdSourceRelease
	}
	return CicdSourceStep
}

// syncIndexOf reads the dependency a sync run belongs to from its step id (DepSyncStepId).
func syncIndexOf(stepId string) (int, bool) {
	var index int
	if _, err := fmt.Sscanf(stepId, "dependson[%d]", &index); err != nil {
		return 0, false
	}
	return index, true
}

// runActionId is the action of the plan that starts a run again.
func runActionId(rec RunRecord) string {
	switch rec.Kind {
	case RunKindBuild:
		return CicdActionBuild + ":" + rec.StepId
	case RunKindRelease:
		return CicdActionRelease
	case RunKindSync:
		if index, ok := syncIndexOf(rec.StepId); ok {
			return fmt.Sprintf("%s:%d", CicdActionSync, index)
		}
		return ""
	}
	return CicdActionStep + ":" + rec.StepId
}

// previousSuccessOf is the last green run of the same step before this one, which a run is measured against. The
// list is newest first.
func previousSuccessOf(runs []RunRecord, rec RunRecord) *RunRecord {
	for i := range runs {
		other := runs[i]
		if other.Id != rec.Id && other.Kind == rec.Kind && other.StepId == rec.StepId && other.State == RunStateSuccess && other.FinishedAt > other.StartedAt {
			return &runs[i]
		}
	}
	return nil
}

// phaseDurationsOf is how long each phase of a run took, from when its marker was first seen to when the next one
// was, or the run ended. A run written before the markers were stamped has none.
func phaseDurationsOf(rec RunRecord) map[string]int64 {
	rtn := map[string]int64{}
	for i, id := range rec.Phases {
		if _, seen := rtn[id]; seen || i >= len(rec.PhaseAt) {
			continue
		}
		end := rec.FinishedAt
		if i+1 < len(rec.PhaseAt) {
			end = rec.PhaseAt[i+1]
		}
		if end == 0 || end < rec.PhaseAt[i] {
			continue
		}
		rtn[id] = end - rec.PhaseAt[i]
	}
	return rtn
}

type runPhaseDef struct {
	id    string
	title string
	text  string
}

// runSteps are a run's phases as the segments of its bar: the ones the project declares for a build, all shown from
// the start, else the ones the run announced so far. The current one is the last announced, as the Project tab reads it.
func runSteps(rec RunRecord, declared []molten.PipelinePhase, previous *RunRecord) []CicdStep {
	var defs []runPhaseDef
	for _, phase := range declared {
		title := phase.Title
		if title == "" {
			title = phase.Id
		}
		defs = append(defs, runPhaseDef{id: phase.Id, title: title, text: phase.Text})
	}
	if len(defs) == 0 {
		seen := map[string]bool{}
		for _, id := range rec.Phases {
			if !seen[id] {
				seen[id] = true
				defs = append(defs, runPhaseDef{id: id, title: id})
			}
		}
	}
	rtn := make([]CicdStep, 0, len(defs))
	if len(defs) == 0 {
		return rtn
	}
	index := map[string]int{}
	for i, def := range defs {
		index[def.id] = i
	}
	current := 0
	startOf := map[string]int64{}
	var order []string
	for i, id := range rec.Phases {
		at, known := index[id]
		if !known {
			continue
		}
		current = at
		if _, seen := startOf[id]; !seen && i < len(rec.PhaseAt) {
			startOf[id] = rec.PhaseAt[i]
			order = append(order, id)
		}
	}
	endOf := map[string]int64{}
	for i, id := range order {
		if i+1 < len(order) {
			endOf[id] = startOf[order[i+1]]
		}
	}
	var earlier map[string]int64
	if previous != nil {
		earlier = phaseDurationsOf(*previous)
	}
	success := rec.State == RunStateSuccess
	for i, def := range defs {
		step := CicdStep{Id: def.id, Name: def.title, Text: def.text, Status: CicdStepTodo, StartedAt: startOf[def.id], FinishedAt: endOf[def.id], UsualMs: earlier[def.id]}
		switch {
		case success || i < current:
			step.Status = CicdStepDone
			if step.FinishedAt == 0 && i == current && success {
				step.FinishedAt = rec.FinishedAt
			}
		case i == current && rec.State == RunStateRunning:
			step.Status = CicdStepRunning
		case i == current:
			step.Status = CicdStepFailed
			if rec.State == RunStateCancelled {
				step.Conclusion = CicdStateCancelled
			}
		}
		rtn = append(rtn, step)
	}
	return rtn
}

// buildPhasesOf are the phases the pipeline declares for a build, nil for another kind of run.
func buildPhasesOf(pipeline *molten.Pipeline, rec RunRecord) []molten.PipelinePhase {
	if pipeline == nil || rec.Kind != RunKindBuild {
		return nil
	}
	for _, build := range pipeline.Builds {
		if build.Id == rec.StepId {
			return build.Phases
		}
	}
	return nil
}

// runToCicd is a run of a declared command as a row of the live answer. runs is the project's runs, newest first.
func runToCicd(rec RunRecord, pipeline *molten.Pipeline, runs []RunRecord) CicdRun {
	state := runRunState(rec.State)
	previous := previousSuccessOf(runs, rec)
	name := rec.Title
	if name == "" {
		name = rec.StepId
	}
	rtn := CicdRun{
		Id:         cicdIdRun + rec.Id,
		Source:     runSource(rec.Kind),
		Place:      CicdPlaceLocal,
		Ref:        rec.Id,
		Name:       name,
		ActionId:   runActionId(rec),
		State:      state,
		Preparing:  rec.Preparing,
		Sha:        rec.Commit,
		Branch:     rec.Branch,
		Tag:        rec.Tag,
		StartedAt:  rec.StartedAt,
		FinishedAt: rec.FinishedAt,
		Steps:      runSteps(rec, buildPhasesOf(pipeline, rec), previous),
		Verify:     rec.Verify,
		Cancel:     state == CicdStateRunning,
	}
	if previous != nil {
		rtn.UsualMs = previous.FinishedAt - previous.StartedAt
	}
	if state == CicdStateRunning {
		rtn.Now = nowOf(rtn.Steps)
	}
	if state == CicdStateFailure || state == CicdStateInterrupted || state == CicdStateCancelled {
		rtn.Failure = failureOf(rtn.Steps)
		if rec.Stopped != "" {
			if rtn.Failure == nil {
				rtn.Failure = &CicdFailure{}
			}
			rtn.Failure.Detail, rtn.Failure.DetailText = rec.Stopped, rec.StoppedText
		}
	}
	return rtn
}
