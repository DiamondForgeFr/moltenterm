// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"slices"
	"strconv"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Where each job of a local CI run runs, as the live answer says it (#2984, FR-MC-053): the run record's own place, reason
// and remote jobs on the job's step, and the GitHub run of the same answer joined to them, so that a job handed to the remote
// CI follows its run like a GitHub run does, with no call of its own.

// ciStepWhere puts where a job runs, and why, on its step. A job that waits for its remote run to start has not begun
// anywhere: its step is still to do, and the wait says what for. The waiting colour is the developer's turn, which this is not.
func ciStepWhere(step *CicdStep, job CiJobRecord) {
	step.Place, step.Back = job.Place, job.Back
	step.Why, step.WhyText = job.Why, job.WhyText
	step.Wait, step.WaitText = job.Wait, job.WaitText
	if job.Place != CiPlaceRemote {
		return
	}
	step.Where, step.Runner, step.Url = job.Where, job.Runner, job.Url
	for _, remote := range job.Remote {
		step.Remote = append(step.Remote, CicdRemote{File: remote.File, Name: remote.Name, RunId: remote.RunId, Url: remote.Url,
			Status: remote.Status, Conclusion: remote.Conclusion})
	}
	if job.Status == CiStateRunning && job.Where == "" && job.Wait != "" {
		step.Status = CicdStepTodo
	}
}

// ciRemoteFailure gives a run that is red because of a remote job the reason the job recorded ("the remote job Backend ended
// in failure in GitHub Actions run 9160"), as the run's detail, unless the run said something itself.
func ciRemoteFailure(failure *CicdFailure, steps []CicdStep) {
	if failure == nil || failure.Detail != "" {
		return
	}
	for _, step := range steps {
		if step.Name == failure.Step && step.Status == CicdStepFailed && step.Place == CiPlaceRemote && step.Why != "" {
			failure.Detail, failure.DetailText = step.Why, step.WhyText
			return
		}
	}
}

// ciRemoteWaitOf is what a run waits for when nothing of it runs: every job that goes is a remote one whose run has not
// started. A job that runs, here or remote, is progress, and the run waits for nothing.
func ciRemoteWaitOf(jobs []CiJobRecord) (string, *uimsg.Text) {
	var wait string
	var text *uimsg.Text
	for _, job := range jobs {
		if job.Status != CiStateRunning {
			continue
		}
		if job.Place != CiPlaceRemote || job.Where != "" || job.Wait == "" {
			return "", nil
		}
		if wait == "" {
			wait, text = job.Wait, job.WaitText
		}
	}
	return wait, text
}

// joinRemote joins the runs of the local CI to the GitHub runs that give their jobs a verdict: the step each remote job is at,
// and on the GitHub run the local jobs it serves. The runs are the answer's, converted already; both sides are changed.
func joinRemote(runs []CicdRun) {
	byRun := map[int64]int{}
	for i, run := range runs {
		if run.Source != CicdSourceGithub {
			continue
		}
		if id, err := strconv.ParseInt(run.Ref, 10, 64); err == nil {
			byRun[id] = i
		}
	}
	for i := range runs {
		if runs[i].Source != CicdSourceCi {
			continue
		}
		for s := range runs[i].Steps {
			step := &runs[i].Steps[s]
			for r := range step.Remote {
				at, ok := byRun[step.Remote[r].RunId]
				if !ok {
					continue
				}
				gh := &runs[at]
				if !slices.Contains(gh.Serves, step.Name) {
					gh.Serves = append(gh.Serves, step.Name)
				}
				followRemoteJob(&step.Remote[r], *gh)
			}
		}
		pointRemote(&runs[i])
	}
}

// followRemoteJob takes the step a remote job is at from the GitHub run that runs it, as the run's own row would show it.
func followRemoteJob(remote *CicdRemote, gh CicdRun) {
	for _, job := range gh.Steps {
		if job.Name != remote.Name || job.Status != CicdStepRunning {
			continue
		}
		for i, sub := range job.Substeps {
			if sub.Status == CicdStepRunning {
				remote.Sub, remote.SubIndex, remote.SubTotal = sub.Name, i+1, len(job.Substeps)
				return
			}
		}
		return
	}
}

// pointRemote says where a run is when the step it is at is a remote job: that job's running step, as a GitHub run says it.
func pointRemote(run *CicdRun) {
	if run.Now == nil || run.Now.Index >= len(run.Steps) {
		return
	}
	for _, remote := range run.Steps[run.Now.Index].Remote {
		if remote.Sub != "" {
			run.Now.Sub, run.Now.SubIndex, run.Now.SubTotal = remote.Sub, remote.SubIndex, remote.SubTotal
			return
		}
	}
}
