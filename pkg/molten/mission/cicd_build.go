// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
)

// How the live answer is made from what the sources say: every run converted, then the runs going, the runs waiting,
// the red runs held and the last ends told apart.

func cicdBranchesOf(dir string, snap Snapshot, ok bool) (string, string) {
	var trunk, release string
	if ok && snap.Git != nil {
		trunk, release = snap.Git.Trunk, snap.Git.Release
	}
	if trunk == "" || release == "" {
		configured := molten.ConfiguredBranches(dir)
		if trunk == "" {
			trunk = configured.Trunk
		}
		if release == "" {
			release = configured.Release
		}
	}
	return trunk, release
}

func prsByBranch(snap Snapshot, ok bool) map[string]ghReviewPr {
	rtn := map[string]ghReviewPr{}
	if !ok || snap.Github == nil || len(snap.Github.Prs) == 0 {
		return rtn
	}
	var prs []ghReviewPr
	if json.Unmarshal(snap.Github.Prs, &prs) != nil {
		return rtn
	}
	for _, pr := range prs {
		if _, taken := rtn[pr.HeadRefName]; !taken && !pr.IsCrossRepository {
			rtn[pr.HeadRefName] = pr
		}
	}
	return rtn
}

// isPullRequestEvent: the events whose runs are a pull request's own, on the branch it comes from.
func isPullRequestEvent(event string) bool {
	return event == "pull_request" || event == "pull_request_target"
}

// pinKey names what a red run is pinned for: the next run of the same key that reached a verdict ends the pin. A pull
// request's run and a push's are not of the same key, whichever branch name they share: a pull request from develop
// does not answer for develop.
func pinKey(run CicdRun) string {
	switch run.Source {
	case CicdSourceCi:
		return "ci|" + firstNonEmpty(run.Branch, run.Sha)
	case CicdSourceGithub:
		class := "other"
		if isPullRequestEvent(run.Event) {
			class = "pr"
		}
		return strings.Join([]string{"gh", run.Name, run.Branch, class}, "|")
	}
	return strings.Join([]string{run.Source, run.ActionId, run.Tag}, "|")
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func cicdIsGoing(state string) bool {
	return state == CicdStateRunning || state == CicdStateQueued || state == CicdStateWaiting
}

func cicdIsRed(run CicdRun) bool {
	return run.State == CicdStateFailure || run.State == CicdStateInterrupted
}

// cicdIsVerdict: a run that ended in a word on its code. A cancelled run, a skipped one or one with no verdict says
// nothing of what an earlier red run found, so it does not take its place.
func cicdIsVerdict(run CicdRun) bool {
	return run.State == CicdStateSuccess || run.State == CicdStateFailure || run.State == CicdStateInterrupted
}

// ghPinnable tells whether a red GitHub run belongs in the queue until it is dismissed: the trunk's and the release
// branch's, a scheduled one and a release tag's. A pull request's run never is: it is the Integration card's, whatever
// its branch is called.
func ghPinnable(run CicdRun, trunk string, release string, pipeline *molten.Pipeline) bool {
	if isPullRequestEvent(run.Event) {
		return false
	}
	if run.Event == "schedule" || (run.Branch != "" && (run.Branch == trunk || run.Branch == release)) {
		return true
	}
	if pipeline == nil || run.Branch == "" {
		return false
	}
	_, _, err := releaseVersion(pipeline, run.Branch)
	return err == nil
}

// cicdProgressOf is the share of the usual time a run has gone through when the answer is built.
func cicdProgressOf(run CicdRun, now int64) float64 {
	if run.State != CicdStateRunning {
		return -1
	}
	if run.UsualMs > 0 && run.StartedAt > 0 {
		return min(0.98, max(0.02, float64(now-run.StartedAt)/float64(run.UsualMs)))
	}
	done := 0
	for _, step := range run.Steps {
		if step.Status == CicdStepDone {
			done++
		}
	}
	if len(run.Steps) == 0 {
		return -1
	}
	return float64(done) / float64(len(run.Steps))
}

func cicdLastOf(run CicdRun, now int64) CicdLast {
	last := CicdLast{State: run.State, RunId: run.Id, Source: run.Source, StartedAt: run.StartedAt, FinishedAt: run.FinishedAt, Tag: run.Tag,
		UsualMs: run.UsualMs, Progress: cicdProgressOf(run, now)}
	if run.Now != nil {
		last.Step = run.Now.Step
	}
	return last
}

// lastKeyOf is the action a run belongs to, whose last run it may be.
func lastKeyOf(run CicdRun, flows map[string]string) string {
	if run.Source == CicdSourceGithub {
		if file, ok := flows[run.Name]; ok {
			return CicdActionFlow + ":" + file
		}
		return ""
	}
	return run.ActionId
}

// cicdLasts is the last run of each action, from every run newest first, and the release on its way.
func cicdLasts(runs []CicdRun, session *ReleaseSession, flows map[string]string, now int64) map[string]CicdLast {
	rtn := map[string]CicdLast{}
	ordered := append([]CicdRun(nil), runs...)
	sort.SliceStable(ordered, func(i, j int) bool {
		a, b := ordered[i], ordered[j]
		if a.StartedAt != b.StartedAt {
			return a.StartedAt > b.StartedAt
		}
		return a.CreatedAt > b.CreatedAt
	})
	for _, run := range ordered {
		key := lastKeyOf(run, flows)
		if key == "" {
			continue
		}
		if _, seen := rtn[key]; !seen {
			rtn[key] = cicdLastOf(run, now)
		}
	}
	if session != nil {
		rtn[CicdActionRelease] = CicdLast{State: CicdStateRunning, Source: CicdSourceRelease, StartedAt: session.StartedAt, Tag: session.Tag, Progress: -1}
	}
	return rtn
}

// cicdGathered is what the sources say of a project now, every run converted: the live answer and the plan are made
// from it.
type cicdGathered struct {
	now      int64
	pipeline *molten.Pipeline
	ciRuns   []CiRunRecord
	runs     []RunRecord
	session  *ReleaseSession
	flows    map[string]string
	trunk    string
	release  string
	// Every run, whichever its state, as rows of the answer.
	all []CicdRun
	// The local runs the developer closed.
	closed map[string]bool
	// The answer's GitHub facts, the rest empty.
	live CicdLive
	// A GitHub workflow's jobs' usual durations, by workflow name.
	ghUsual map[string]cicdUsualEntry
}

// githubView is a copy of what the project knows of GitHub, to build from without holding the lock.
type githubView struct {
	runs  []cicdGhRun
	jobs  map[string]cicdJobsEntry
	usual map[string]cicdUsualEntry
	live  CicdLive
}

func (c *Cicd) githubViewOf(dir string, now time.Time, session *ReleaseSession) githubView {
	var view githubView
	c.withProject(dir, func(p *cicdProject) {
		view.runs = append([]cicdGhRun(nil), p.runs...)
		view.jobs = make(map[string]cicdJobsEntry, len(p.jobs))
		for key, entry := range p.jobs {
			view.jobs[key] = entry
		}
		view.usual = make(map[string]cicdUsualEntry, len(p.usual))
		for key, entry := range p.usual {
			view.usual[key] = entry
		}
		view.live = CicdLive{
			Dir:           dir,
			GithubState:   p.ghState,
			GithubMessage: firstNonEmpty(p.readError, p.ghMessage),
			Repo:          p.repo,
			GithubLive:    p.runsLive && now.Before(p.runsAt.Add(cicdLiveLease)),
			Release:       session,
		}
		if !p.runsAt.IsZero() {
			view.live.GithubAt = p.runsAt.UnixMilli()
		}
	})
	return view
}

func (c *Cicd) gather(dir string) cicdGathered {
	now := c.now()
	snap, haveSnap := c.sources.snapshot(dir)
	pipeline := c.sources.pipeline(dir)
	ciRuns := c.sources.ciRuns(dir)
	runs := c.sources.runs(dir)
	session := c.sources.session(dir)
	flows := c.flowFilesOf(dir)
	github := c.githubViewOf(dir, now, session)

	trunk, release := cicdBranchesOf(dir, snap, haveSnap)
	prs := prsByBranch(snap, haveSnap)
	ticketRes := ticketref.For(dir)
	annotate := func(run CicdRun) CicdRun {
		if session != nil && run.Source == CicdSourceGithub && run.Branch == session.Tag {
			run.Tag = session.Tag
		}
		if run.Branch == "" {
			return run
		}
		if pr, ok := prs[run.Branch]; ok {
			run.Pr = &CicdPr{Number: pr.Number, Title: pr.Title, Url: pr.Url}
			if len(pr.ClosingIssuesReferences) > 0 {
				run.Ticket = pr.ClosingIssuesReferences[0].Number
			}
		}
		// A pull request's run with no pull request of the project is a fork's: its branch is the fork's, and the number it
		// names is not one of this project's tickets.
		fork := run.Source == CicdSourceGithub && isPullRequestEvent(run.Event) && run.Pr == nil
		if run.Ticket == 0 && !fork {
			run.Ticket = ticketRes.Branch(run.Branch)
		}
		return run
	}

	var all []CicdRun
	closed := map[string]bool{}
	usualCi := ciJobUsual(ciRuns)
	for _, rec := range ciRuns {
		all = append(all, annotate(ciRunToCicd(rec, usualCi)))
	}
	for _, rec := range runs {
		run := annotate(runToCicd(rec, pipeline, runs))
		if rec.Closed {
			closed[run.Id] = true
		}
		all = append(all, run)
	}
	for _, ghRun := range github.runs {
		entry := github.jobs[ghRunKey(ghRun)]
		all = append(all, annotate(ghRunToCicd(ghRun, entry.jobs, github.usual[ghRun.WorkflowName].jobs, ghUsualRunMs(github.runs, ghRun))))
	}
	joinRemote(all)
	return cicdGathered{now: now.UnixMilli(), pipeline: pipeline, ciRuns: ciRuns, runs: runs, session: session, flows: flows,
		trunk: trunk, release: release, all: all, closed: closed, live: github.live, ghUsual: github.usual}
}

// build makes the answer from what the sources say now: what runs, what waits, the red runs held and the last ends.
func (c *Cicd) build(dir string) CicdLive {
	g := c.gather(dir)
	answer := g.live
	all, closed, trunk, release, pipeline := g.all, g.closed, g.trunk, g.release, g.pipeline
	dismissed := c.masks.Dismissed(dir)

	var going, queued, finished []CicdRun
	for _, run := range all {
		switch run.State {
		case CicdStateRunning:
			going = append(going, run)
		case CicdStateQueued, CicdStateWaiting:
			queued = append(queued, run)
		default:
			finished = append(finished, run)
		}
	}
	sort.SliceStable(going, func(i, j int) bool {
		if going[i].StartedAt != going[j].StartedAt {
			return going[i].StartedAt < going[j].StartedAt
		}
		return going[i].Id < going[j].Id
	})
	sort.SliceStable(queued, func(i, j int) bool {
		if queued[i].CreatedAt != queued[j].CreatedAt {
			return queued[i].CreatedAt < queued[j].CreatedAt
		}
		return queued[i].Id < queued[j].Id
	})
	sort.SliceStable(finished, func(i, j int) bool {
		if finished[i].FinishedAt != finished[j].FinishedAt {
			return finished[i].FinishedAt > finished[j].FinishedAt
		}
		return finished[i].Id > finished[j].Id
	})

	var pinned, recent []CicdRun
	latest := map[string]bool{}
	if len(finished) > 0 {
		answer.Summary.LastEndAt, answer.Summary.LastEndState = finished[0].FinishedAt, finished[0].State
	}
	for _, run := range finished {
		key := pinKey(run)
		superseded := latest[key]
		if cicdIsVerdict(run) {
			latest[key] = true
		}
		hidden := dismissed[run.Id] || closed[run.Id]
		pinnable := run.Source != CicdSourceGithub || ghPinnable(run, trunk, release, pipeline)
		if !superseded && cicdIsRed(run) && pinnable && !hidden {
			run.Pinned = true
			pinned = append(pinned, run)
			continue
		}
		if hidden || run.State == CicdStateNeutral || len(recent) >= cicdRecentCount {
			continue
		}
		recent = append(recent, run)
	}
	if len(queued) > cicdQueuedMax {
		queued = queued[:cicdQueuedMax]
	}
	answer.Runs = append(append([]CicdRun{}, pinned...), going...)
	answer.Queued = append([]CicdRun{}, queued...)
	answer.Recent = append([]CicdRun{}, recent...)
	answer.Summary.Running, answer.Summary.Failed, answer.Summary.Queued = len(going), len(pinned), len(queued)
	answer.Lasts = cicdLasts(all, g.session, g.flows, g.now)
	return answer
}
