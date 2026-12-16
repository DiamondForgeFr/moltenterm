// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/release"
	"github.com/wavetermdev/waveterm/pkg/molten/remoteci"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// The local CI overflows to the project's remote CI when this computer is loaded (#2980, FR-MC-049, DS-MC-032). A run
// that starts with no heavy-work place open runs nothing here for a job that may go remote: the remote jobs that run its
// commands on the exact commit under test (GitHub Actions, through the developer's gh) give its verdict, and its
// local-<job> status says where it ran ("ran on github-actions run <id>"). A job no remote job covers, or whose remote run
// cannot come, runs here as before and says why: no job is ever green without a run of its commands (NFR-MC-010).

const (
	CiPlaceLocal  = "local"
	CiPlaceRemote = "remote"

	// How often a job that runs remote looks at GitHub again: one read of the commit's runs and one per run, for all the
	// remote jobs of the run.
	ciRemotePoll = 30 * time.Second
	// How long a job waits for its remote jobs to end: past it, a run still going makes it red with the reason.
	ciRemoteLimit = 60 * time.Minute
	// How long a pushed commit may have no run before the job runs here: no workflow runs on that branch.
	ciRemoteNoRun = 5 * time.Minute
	// How long a commit of a branch may wait for its push before the job runs here.
	ciRemotePush = 10 * time.Minute
	// GitHub out of reach this many times in a row: the job runs here rather than wait for it.
	ciRemoteErrors = 3
	ciRemoteTarget = "github-actions"
)

// ciRemoteTiming holds the waits of a job that runs remote; a zero field takes its default. Tests shorten them.
type ciRemoteTiming struct {
	poll  time.Duration
	limit time.Duration
	noRun time.Duration
	push  time.Duration
}

func (c *Ci) remoteTiming() ciRemoteTiming {
	rtn := c.remote
	if rtn.poll <= 0 {
		rtn.poll = ciRemotePoll
	}
	if rtn.limit <= 0 {
		rtn.limit = ciRemoteLimit
	}
	if rtn.noRun <= 0 {
		rtn.noRun = ciRemoteNoRun
	}
	if rtn.push <= 0 {
		rtn.push = ciRemotePush
	}
	return rtn
}

// ciPlacement is where a job may run: here only, or remote while this computer is loaded, towards to.
type ciPlacement struct {
	overflow bool
	to       string
}

// jobPlacement is the one place that says where a job may run. A job with no remote job declared runs here, whatever the
// project says: nothing else runs its commands. In a SaaSFoundryAI project, ci.overflow of its manifest is the switch; the
// other projects get a placement of their own per job, with a default by the repository's visibility, from FR-MC-050
// (#2981), which plugs in here: until then they run every job here.
func jobPlacement(project string, job molten.PipelineJob) ciPlacement {
	if len(job.RemoteJobs) == 0 {
		return ciPlacement{}
	}
	if !molten.UsesSaaSFoundry(project) {
		return ciPlacement{}
	}
	overflow, ok := molten.SaaSFoundryCiOverflow(project)
	if !ok || overflow.To != molten.SfCiOverflowGithub {
		return ciPlacement{}
	}
	return ciPlacement{overflow: true, to: overflow.To}
}

// computerLoaded: no heavy-work place is open for a new heavy run now (FR-SHELL-161), because every one is taken or the
// computer is busy or short of memory. A CI with no places is never loaded.
func (c *Ci) computerLoaded() bool {
	if c.slots == nil {
		return false
	}
	_, free := c.slots.Probe()
	return !free
}

// ciPlace is where a job of a run starts, and why when it could have started elsewhere.
type ciPlace struct {
	place string
	why   string
	text  *uimsg.Text
}

// placeJobs decides where each job of a run starts: remote for a job that may overflow while this computer is loaded,
// unless the developer chose to run here anyway; here for every other one.
func (c *Ci) placeJobs(project string, jobs []molten.PipelineJob, ask slotAsk) map[string]ciPlace {
	rtn := map[string]ciPlace{}
	probed, loaded := false, false
	for _, job := range jobs {
		placement := jobPlacement(project, job)
		if !placement.overflow {
			rtn[job.Name] = ciPlace{place: CiPlaceLocal}
			continue
		}
		if !probed {
			probed, loaded = true, c.computerLoaded()
		}
		switch {
		case ask.developer && ask.answer == SlotAnyway:
			rtn[job.Name] = ciPlace{place: CiPlaceLocal, why: "local: you chose to run here", text: uimsg.Make("mission.ci.overflow.chosenHere")}
		case loaded:
			rtn[job.Name] = ciPlace{place: CiPlaceRemote, why: "remote: computer loaded", text: uimsg.Make("mission.ci.overflow.loaded")}
		default:
			rtn[job.Name] = ciPlace{place: CiPlaceLocal, why: "local: a heavy-work slot is open", text: uimsg.Make("mission.ci.overflow.slotOpen")}
		}
	}
	return rtn
}

func countRemote(places map[string]ciPlace) int {
	count := 0
	for _, place := range places {
		if place.place == CiPlaceRemote {
			count++
		}
	}
	return count
}

// splitByPlace parts the jobs of a run into those that start here and those that start remote, in pipeline order.
func splitByPlace(rec CiRunRecord, jobs []molten.PipelineJob) ([]molten.PipelineJob, []molten.PipelineJob) {
	remote := map[string]bool{}
	for _, job := range rec.Jobs {
		remote[job.Name] = job.Place == CiPlaceRemote
	}
	var local, away []molten.PipelineJob
	for _, job := range jobs {
		if remote[job.Name] {
			away = append(away, job)
			continue
		}
		local = append(local, job)
	}
	return local, away
}

// ciStatusJobs says which jobs publish their local-<job> status: every one when the pipeline posts statuses, and in a
// SaaSFoundryAI project those its manifest requires (workflow.localCi.requiredStatuses), which its Local CI gate reads.
func ciStatusJobs(project string, pipeline *molten.Pipeline) func(string) bool {
	all := pipeline.Ci.Statuses == molten.PipelineCiStatusesGithub
	var required []string
	if molten.UsesSaaSFoundry(project) {
		required, _ = molten.SaaSFoundryLocalCiStatuses(project)
	}
	return func(job string) bool {
		return all || slices.Contains(required, "local-"+job)
	}
}

// remoteWhere names the runs that ran a job, as its status says it: "github-actions run 42".
func remoteWhere(jobs []remoteci.CommitJob) string {
	ids := remoteci.RunIds(jobs)
	if len(ids) == 0 {
		return ciRemoteTarget
	}
	words := make([]string, 0, len(ids))
	for _, id := range ids {
		words = append(words, strconv.FormatInt(id, 10))
	}
	if len(words) == 1 {
		return ciRemoteTarget + " run " + words[0]
	}
	return ciRemoteTarget + " runs " + strings.Join(words, ", ")
}

// ranOnNote is the description of a status published from a remote run: SaaSFoundryAI's gate reads "ran on <where>".
func ranOnNote(where string) string {
	return "ran on " + where
}

// githubRepo is the project's GitHub repository, as origin says.
func (c *Ci) githubRepo(ctx context.Context, project string) string {
	out, err := c.git(ctx, project, "remote", "get-url", "origin")
	if err != nil {
		return ""
	}
	return release.GithubRepo(out)
}

// remoteGh runs gh in the project with its repository named, so gh never picks a remote by itself.
func (c *Ci) remoteGh(project string, repo string) remoteci.Gh {
	return func(ctx context.Context, args ...string) ([]byte, error) {
		callCtx, cancel := context.WithTimeout(ctx, githubRunTimeout)
		defer cancel()
		return c.run(callCtx, project, "gh", ghRepoArgs(repo, args)...)
	}
}

// hardReason: GitHub cannot answer for this project at all (no gh, signed out, no GitHub repository), so waiting is no use.
func hardReason(reason remoteci.Reason) bool {
	switch reason.Code {
	case remoteci.ReasonNoGh, remoteci.ReasonLoggedOut, remoteci.ReasonNoRepo, remoteci.ReasonBadSha:
		return true
	}
	return false
}

// ciRemoteFollow is the jobs of a run that wait for the remote CI, and what is known of the commit's runs.
type ciRemoteFollow struct {
	c        *Ci
	progress *ciRunProgress
	rec      CiRunRecord
	statuses func(string) bool
	runHere  func(molten.PipelineJob)
	timing   ciRemoteTiming
	started  time.Time
	pending  []molten.PipelineJob
	errors   int
	noRunAt  time.Time
}

// followRemote follows the jobs of a run that start remote until each one has a verdict, or runs here (runHere) when its
// remote run cannot give one. It returns when none is left, or when the run is cancelled.
func (c *Ci) followRemote(progress *ciRunProgress, rec CiRunRecord, jobs []molten.PipelineJob, statuses func(string) bool, runHere func(molten.PipelineJob)) {
	defer func() {
		panichandler.PanicHandler("molten:mission:ci:remote", recover())
	}()
	ctx := c.runContext(rec.Dir)
	project := rec.executionProject()
	repo := c.githubRepo(ctx, project)
	gh := c.remoteGh(project, repo)
	f := &ciRemoteFollow{c: c, progress: progress, rec: rec, statuses: statuses, runHere: runHere, timing: c.remoteTiming(), started: c.now(), pending: jobs}
	names := make([]string, 0, len(jobs))
	for _, job := range jobs {
		names = append(names, job.Name)
		f.say(job.Name, fmt.Sprintf("remote: computer loaded: %s on %s gives this job's verdict (%s)", strings.Join(job.RemoteJobs, ", "), shortSha(rec.Sha), ciRemoteTarget))
		if statuses(job.Name) {
			go c.publishStatus(project, rec.Sha, job.Name, "pending", "computer loaded: waiting for the remote CI ("+ciRemoteTarget+")")
		}
	}
	progress.setJobs(names, func(j *CiJobRecord) {
		j.Status = CiStateRunning
		j.StartedAt = f.started.UnixMilli()
	})
	for len(f.pending) > 0 {
		if c.checkCancelled(rec.Dir) || ctx.Err() != nil {
			f.cancelAll()
			return
		}
		f.look(ctx, gh, repo)
		f.expire()
		if len(f.pending) == 0 {
			return
		}
		timer := time.NewTimer(f.timing.poll)
		select {
		case <-ctx.Done():
		case <-timer.C:
		}
		timer.Stop()
	}
}

// look reads the commit's runs once and settles every pending job it can.
func (f *ciRemoteFollow) look(ctx context.Context, gh remoteci.Gh, repo string) {
	runs, reason := remoteci.CommitRunsOf(ctx, gh, repo, f.rec.Sha)
	if reason != nil {
		f.unreachable(*reason)
		return
	}
	if runs.Runs == 0 {
		f.noRunYet(ctx, gh)
		return
	}
	f.errors = 0
	for _, job := range slices.Clone(f.pending) {
		cover := remoteci.Cover(runs, job.RemoteJobs)
		switch cover.State {
		case remoteci.CoverGreen:
			f.finish(job, CiStateSuccess, cover.Jobs, "", "", nil)
		case remoteci.CoverRed:
			failed := *cover.Failed
			conclusion := failed.Conclusion
			why := fmt.Sprintf("the remote job %s ended in %s in %s", failed.Name, conclusion, remoteWhere([]remoteci.CommitJob{failed}))
			f.finish(job, CiStateFailure, []remoteci.CommitJob{failed}, failed.Url, why,
				uimsg.Make("mission.ci.overflow.remoteRed", "job", failed.Name, "conclusion", conclusion, "run", strconv.FormatInt(failed.RunId, 10)))
		case remoteci.CoverGoing:
			where := remoteWhere(cover.Jobs)
			f.progress.setJob(job.Name, func(j *CiJobRecord) { j.Where = where })
			f.wait(job.Name, "waiting for "+where, uimsg.Make("mission.ci.overflow.waitRun", "where", where), cover.Jobs[0].Url)
		case remoteci.CoverMissing:
			if runs.Going > 0 {
				sha := shortSha(f.rec.Sha)
				f.wait(job.Name, "waiting for the remote runs of "+sha, uimsg.Make("mission.ci.overflow.waitRuns", "sha", sha), "")
				continue
			}
			missing := strings.Join(cover.Missing, ", ")
			f.here(job, fmt.Sprintf("local: no remote run ran %s on %s", missing, shortSha(f.rec.Sha)),
				uimsg.Make("mission.ci.overflow.notCovered", "jobs", missing, "sha", shortSha(f.rec.Sha)))
		}
	}
}

// unreachable: GitHub could not answer. A project it can never answer for runs here at once; one out of reach for a
// moment is asked again, and runs here after ciRemoteErrors failures in a row.
func (f *ciRemoteFollow) unreachable(reason remoteci.Reason) {
	f.errors++
	if !hardReason(reason) && f.errors < ciRemoteErrors {
		return
	}
	detail, _ := reason.Describe()
	f.hereAll("local: the remote CI cannot be read: "+detail, uimsg.Make("mission.ci.overflow.unreadable", "detail", detail))
}

// noRunYet: the commit has no run on GitHub yet. A pushed commit waits for its run to start, and runs here when none
// starts within the timing's noRun (no workflow runs on that branch); a commit of a branch not pushed yet waits for its
// push as long as the timing's push; a commit on no branch can never have one.
func (f *ciRemoteFollow) noRunYet(ctx context.Context, gh remoteci.Gh) {
	pushed, reason := remoteci.Pushed(ctx, gh, f.rec.Sha)
	if reason != nil {
		f.unreachable(*reason)
		return
	}
	f.errors = 0
	now := f.c.now()
	sha := shortSha(f.rec.Sha)
	switch {
	case pushed:
		if f.noRunAt.IsZero() {
			f.noRunAt = now
		}
		if now.Sub(f.noRunAt) >= f.timing.noRun {
			minutes := minutesOf(f.timing.noRun)
			f.hereAll(fmt.Sprintf("local: no remote run started on %s within %s min of its push", sha, minutes),
				uimsg.Make("mission.ci.overflow.noRun", "sha", sha, "minutes", minutes))
			return
		}
		f.waitAll("waiting for the remote run of "+sha+" to start", uimsg.Make("mission.ci.overflow.waitStart", "sha", sha))
	case f.c.branchOf(f.rec) != "":
		if now.Sub(f.started) >= f.timing.push {
			minutes := minutesOf(f.timing.push)
			f.hereAll(fmt.Sprintf("local: %s was not pushed within %s min, so no remote run can come", sha, minutes),
				uimsg.Make("mission.ci.overflow.notPushed", "sha", sha, "minutes", minutes))
			return
		}
		f.waitAll("waiting for the push of "+sha, uimsg.Make("mission.ci.overflow.waitPush", "sha", sha))
	default:
		f.hereAll(fmt.Sprintf("local: %s is on no branch, so no remote run can come", sha), uimsg.Make("mission.ci.overflow.noBranch", "sha", sha))
	}
}

func minutesOf(d time.Duration) string {
	minutes := d.Minutes()
	if minutes >= 1 {
		return strconv.Itoa(int(minutes))
	}
	return strconv.FormatFloat(minutes, 'f', -1, 64)
}

// expire makes red every job whose remote jobs did not end within the timing's limit.
func (f *ciRemoteFollow) expire() {
	if f.c.now().Sub(f.started) < f.timing.limit {
		return
	}
	minutes := minutesOf(f.timing.limit)
	for _, job := range slices.Clone(f.pending) {
		rec := f.progress.job(job.Name)
		where := rec.Where
		if where == "" {
			where = ciRemoteTarget
		}
		why := fmt.Sprintf("%s did not finish within %s min", where, minutes)
		f.finishWhere(job, CiStateFailure, where, rec.Url, "remote: "+why, why, uimsg.Make("mission.ci.overflow.timeout", "where", where, "minutes", minutes))
	}
}

// say appends a line to the job's log, the one a job run here writes: the panel and `molten ci` read it the same way.
func (f *ciRemoteFollow) say(name string, line string) {
	file, err := os.OpenFile(filepath.Join(f.c.runDir(f.rec.Dir, f.rec.Id), name+".log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		return
	}
	defer file.Close()
	fmt.Fprintf(file, "%s\n", line)
}

// wait tells what a remote job waits for, once per change.
func (f *ciRemoteFollow) wait(name string, line string, text *uimsg.Text, url string) {
	if f.progress.job(name).Wait == line {
		return
	}
	f.progress.setJob(name, func(j *CiJobRecord) {
		j.Wait, j.WaitText = line, text
		if url != "" {
			j.Url = url
		}
	})
	if url != "" {
		line += " " + url
	}
	f.say(name, line)
}

func (f *ciRemoteFollow) waitAll(line string, text *uimsg.Text) {
	for _, job := range f.pending {
		f.wait(job.Name, line, text, "")
	}
}

func (f *ciRemoteFollow) drop(job molten.PipelineJob) {
	f.pending = slices.DeleteFunc(f.pending, func(p molten.PipelineJob) bool { return p.Name == job.Name })
}

func (f *ciRemoteFollow) hereAll(why string, text *uimsg.Text) {
	for _, job := range slices.Clone(f.pending) {
		f.here(job, why, text)
	}
}

// here gives a job back to this computer, with why: it queues again and runs in a lane of its own, as any local job.
func (f *ciRemoteFollow) here(job molten.PipelineJob, why string, text *uimsg.Text) {
	f.drop(job)
	f.say(job.Name, why)
	f.progress.setJob(job.Name, func(j *CiJobRecord) {
		j.Status, j.StartedAt = CiStateQueued, 0
		j.Place, j.Why, j.WhyText = CiPlaceLocal, why, text
		j.Where, j.Url, j.Wait, j.WaitText = "", "", "", nil
	})
	f.runHere(job)
}

func (f *ciRemoteFollow) cancelAll() {
	names := make([]string, 0, len(f.pending))
	for _, job := range f.pending {
		names = append(names, job.Name)
	}
	f.pending = nil
	f.progress.setJobs(names, func(j *CiJobRecord) {
		j.Status, j.Wait, j.WaitText = CiStateCancelled, "", nil
	})
}

// finish records what the remote jobs that ran a job's commands concluded: green, or red with the one that failed.
func (f *ciRemoteFollow) finish(job molten.PipelineJob, status string, remote []remoteci.CommitJob, url string, why string, text *uimsg.Text) {
	if url == "" && len(remote) > 0 {
		url = remote[0].Url
	}
	where := remoteWhere(remote)
	note := ranOnNote(where)
	if status == CiStateFailure {
		note += ": failed"
	}
	f.finishWhere(job, status, where, url, note, why, text)
}

// finishWhere records a remote verdict as the job's own on this code, and publishes it, with note, where the job
// publishes statuses.
func (f *ciRemoteFollow) finishWhere(job molten.PipelineJob, status string, where string, url string, note string, why string, text *uimsg.Text) {
	f.drop(job)
	line := status + ": " + note
	if url != "" {
		line += " " + url
	}
	if why != "" {
		line += " (" + why + ")"
	}
	f.say(job.Name, line)
	finished := f.c.now()
	rec := f.progress.setJob(job.Name, func(j *CiJobRecord) {
		j.Status, j.FinishedAt = status, finished.UnixMilli()
		j.Where, j.Url, j.Wait, j.WaitText = where, url, "", nil
		if why != "" {
			j.Why, j.WhyText = why, text
		}
	})
	place := jobRecordOf(rec, job.Name)
	f.c.writeVerdict(f.rec.Dir, f.rec.Sha, f.rec.Tree, job.Name, CiVerdict{
		Status: status, RunId: f.rec.Id, FinishedAt: finished.UnixMilli(), Hash: jobHash(job),
		Place: CiPlaceRemote, Where: where, Url: url, Why: place.Why, WhyText: place.WhyText,
	})
	if !f.statuses(job.Name) {
		return
	}
	state := "success"
	if status == CiStateFailure {
		state = "failure"
	}
	go f.c.publishStatus(f.rec.executionProject(), f.rec.Sha, job.Name, state, note)
}

func jobRecordOf(rec CiRunRecord, name string) CiJobRecord {
	for _, job := range rec.Jobs {
		if job.Name == name {
			return job
		}
	}
	return CiJobRecord{}
}

// carriedNoteOf is the description of a verdict carried over to sha: one made remote still says where it ran, which is
// what SaaSFoundryAI's gate shows.
func carriedNoteOf(verdict CiVerdict, from string, sha string) string {
	note := carriedNote(from, sha)
	if verdict.Place != CiPlaceRemote || verdict.Where == "" {
		return note
	}
	if from == "" || from == sha {
		return ranOnNote(verdict.Where)
	}
	return fmt.Sprintf("%s, carried over from %s, same code", ranOnNote(verdict.Where), shortSha(from))
}
