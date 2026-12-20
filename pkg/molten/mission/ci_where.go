// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"path"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/remoteci"
)

// CiRemoteStopped is the final state of a remote job that was not over when the local job it serves was settled (another remote
// job gave a red verdict, the wait ran out, the run was cancelled or interrupted), or that GitHub ended with no verdict of its
// own (cancelled, stale): the run does not follow it any more, and says neither that it passed nor that it failed.
const CiRemoteStopped = "stopped"

// Where each job of a local CI run ran, and why (#2984, FR-MC-053). The place of a job and its reason are the run record's
// own (CiJobRecord.Place, Why, Where, Url); what this file adds is the remote jobs that gave a job its verdict, kept in the
// record so that the History still names them once the run is over, and the fact that a job started remote and came back.

// CiRemoteJob is a job of the remote CI that stands for a local job: its workflow file, its own name, its run and its page.
// Status is the job's state in the words of every source (CicdStep*), Conclusion GitHub's own word when it says more.
type CiRemoteJob struct {
	File       string `json:"file,omitempty"`
	Name       string `json:"name"`
	RunId      int64  `json:"runid"`
	Url        string `json:"url,omitempty"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion,omitempty"`
}

func (j CiRemoteJob) sameJob(other CiRemoteJob) bool {
	return j.File == other.File && j.Name == other.Name && j.RunId == other.RunId
}

// isSeed is a remote job listed when the local job was handed over, before any run of it was seen.
func (j CiRemoteJob) isSeed(other CiRemoteJob) bool {
	return j.RunId == 0 && j.File == other.File && j.Name == other.Name
}

// over: the job has its final state, so no later read changes it.
func (j CiRemoteJob) over() bool {
	return j.Status == CicdStepDone || j.Status == CicdStepFailed || j.Status == CiRemoteStopped
}

func remoteJobOf(job remoteci.CommitJob) CiRemoteJob {
	status := ghStepStatus(job.Status, job.Conclusion)
	if status == CicdStepTodo && strings.EqualFold(job.Status, "completed") {
		status = CiRemoteStopped
	}
	return CiRemoteJob{
		File:       path.Base(job.Path),
		Name:       job.Name,
		RunId:      job.RunId,
		Url:        job.Url,
		Status:     status,
		Conclusion: job.Conclusion,
	}
}

// stopRemote gives every remote job that is not over its final state, so that a settled local job never lists one as still
// going. The jobs already over keep theirs.
func stopRemote(jobs []CiRemoteJob) []CiRemoteJob {
	if !slices.ContainsFunc(jobs, func(job CiRemoteJob) bool { return !job.over() }) {
		return jobs
	}
	rtn := slices.Clone(jobs)
	for i := range rtn {
		if !rtn[i].over() {
			rtn[i].Status = CiRemoteStopped
		}
	}
	return rtn
}

// mergeRemoteJobs puts what the last read saw of the remote jobs over what the record knows: a job seen going and later
// over is one job, a seeded one (listed when the job was handed over) becomes the job seen, and one the last read no longer
// lists stays as it was.
func mergeRemoteJobs(known []CiRemoteJob, seen []remoteci.CommitJob) []CiRemoteJob {
	rtn := slices.Clone(known)
	for _, job := range seen {
		next := remoteJobOf(job)
		at := slices.IndexFunc(rtn, next.sameJob)
		if at < 0 {
			at = slices.IndexFunc(rtn, func(known CiRemoteJob) bool { return known.isSeed(next) })
		}
		if at < 0 {
			rtn = append(rtn, next)
			continue
		}
		rtn[at] = next
	}
	return rtn
}

// seed lists the remote jobs a job waits for as soon as it is handed over, each still to do with no run: a record read before
// the remote run starts already says which jobs will give the verdict.
func (f *ciRemoteFollow) seed(job molten.PipelineJob) {
	var seeded []CiRemoteJob
	for _, entry := range job.RemoteJobs {
		file, name, ok := molten.SplitRemoteJob(entry)
		if !ok {
			continue
		}
		seeded = append(seeded, CiRemoteJob{File: path.Base(file), Name: name, Status: CicdStepTodo})
	}
	if len(seeded) == 0 {
		return
	}
	f.progress.setJob(job.Name, func(j *CiJobRecord) { j.Remote = seeded })
}

// remember keeps the remote jobs a job's coverage lists in its record. It writes only when they changed: the follower reads
// the commit's runs every few seconds.
func (f *ciRemoteFollow) remember(name string, cover remoteci.Coverage) {
	known := f.progress.job(name).Remote
	merged := mergeRemoteJobs(known, cover.All)
	if slices.Equal(known, merged) {
		return
	}
	f.progress.setJob(name, func(j *CiJobRecord) { j.Remote = merged })
}

// cameBack records that a job started remote and runs here now: the remote jobs it waited for are no longer its own.
func (f *ciRemoteFollow) cameBack(name string) {
	f.progress.setJob(name, func(j *CiJobRecord) { j.Remote, j.Back = nil, true })
}
