// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/wps"
)

const (
	// NFR-MC-009: GitHub's active runs and their jobs are read this often, only while a CI/CD panel shows the project.
	cicdGithubEvery = 20 * time.Second
	// A panel asks the live answer every 15 s while it is shown: a project asked this recently is shown.
	cicdWatchWindow = 3 * 15 * time.Second
	cicdRecentCount = 4
	cicdQueuedMax   = 20
	cicdReadTimeout = 40 * time.Second
	// The reader gives up after this many failed reads in a row and leaves GitHub to the collector's cadence.
	cicdReadFailuresMax = 5
)

// cicdSources are where the live answer reads this computer from; the tests replace them with lists.
type cicdSources struct {
	ciRuns   func(dir string) []CiRunRecord
	runs     func(dir string) []RunRecord
	session  func(dir string) *ReleaseSession
	snapshot func(dir string) (Snapshot, bool)
	pipeline func(dir string) *molten.Pipeline
	closeRun func(dir string, runId string) error
}

type cicdJobsEntry struct {
	updatedAt string
	completed bool
	jobs      []cicdGhJob
}

type cicdUsualEntry struct {
	jobs map[string]int64
	at   time.Time
}

type cicdProject struct {
	watchedAt time.Time

	// What GitHub says of the project, from the collector's snapshot and the reader.
	ghState   string
	ghMessage string
	repo      string
	repoUrl   string
	runs      []cicdGhRun
	runsAt    time.Time
	// The runs come from the reader (every 20 s while something runs) rather than from the collector's minute-long read.
	runsLive  bool
	snapAt    int64
	known     map[int64]bool
	jobs      map[string]cicdJobsEntry
	usual     map[string]cicdUsualEntry
	tried     map[string]time.Time
	failures  int
	readError string
	looping   bool

	// The workflow files' display names, read again when the files change.
	flowStamp string
	flowFiles map[string]string

	answer              CicdLive
	has                 bool
	sum                 string
	rev                 int64
	dirty               bool
	building            bool
	again               bool
	buildSeq, storedSeq int64
}

func (p *cicdProject) watched(now time.Time) bool {
	return !p.watchedAt.IsZero() && now.Sub(p.watchedAt) < cicdWatchWindow
}

// Cicd is the project's CI/CD live answer (#2695): wavesrv builds it from the local CI's and the runs' records, the
// collector's snapshot and a reader of GitHub's active runs, and publishes it as CicdEvent when it changes, so that
// every panel that shows the project reads the same queue and GitHub is asked once.
type Cicd struct {
	lock     sync.Mutex
	run      Runner
	masks    *CicdMasks
	publish  func(CicdLive)
	now      func() time.Time
	after    func(time.Duration) <-chan time.Time
	sources  cicdSources
	projects map[string]*cicdProject
	// inflight counts the goroutines running, the reader's loops included: the tests wait for it to reach zero.
	inflight int
	stop     chan struct{}
}

func MakeCicd(collector *Collector, runs *Runs, ci *Ci, run Runner, masks *CicdMasks, publish func(CicdLive)) *Cicd {
	if masks == nil {
		masks = MakeCicdMasks("")
	}
	c := &Cicd{run: run, masks: masks, publish: publish, now: time.Now, after: time.After, projects: map[string]*cicdProject{}, stop: make(chan struct{})}
	c.sources = cicdSources{
		ciRuns: func(dir string) []CiRunRecord {
			if ci == nil {
				return nil
			}
			return ci.runs(dir)
		},
		runs: func(dir string) []RunRecord {
			if runs == nil {
				return nil
			}
			return runs.List(dir)
		},
		session: func(dir string) *ReleaseSession {
			if runs == nil {
				return nil
			}
			session, _ := runs.ReleaseSessionOf(dir)
			return session
		},
		snapshot: func(dir string) (Snapshot, bool) {
			if collector == nil {
				return Snapshot{}, false
			}
			return collector.Cached(dir)
		},
		pipeline: func(dir string) *molten.Pipeline {
			if report := molten.ValidatePipeline(dir); report.Valid {
				return report.Pipeline
			}
			return nil
		},
		closeRun: func(dir string, runId string) error {
			if runs == nil {
				return errors.New("closing a run is not available")
			}
			return runs.Close(dir, runId)
		},
	}
	return c
}

func (c *Cicd) projectLocked(dir string) *cicdProject {
	p := c.projects[dir]
	if p != nil {
		return p
	}
	if len(c.projects) >= maxProjects {
		var oldest string
		var oldestAt time.Time
		for key, other := range c.projects {
			if other.looping || other.building {
				continue
			}
			if oldest == "" || other.watchedAt.Before(oldestAt) {
				oldest, oldestAt = key, other.watchedAt
			}
		}
		delete(c.projects, oldest)
	}
	p = &cicdProject{known: map[int64]bool{}, jobs: map[string]cicdJobsEntry{}, usual: map[string]cicdUsualEntry{}, tried: map[string]time.Time{}}
	c.projects[dir] = p
	return p
}

func (c *Cicd) addInflight(delta int) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.inflight += delta
}

// Busy is the number of goroutines the live answer runs (tests, diagnostics).
func (c *Cicd) Busy() int {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.inflight
}

// Stop ends the readers' waits; the loops end as soon as they wake.
func (c *Cicd) Stop() {
	c.lock.Lock()
	defer c.lock.Unlock()
	select {
	case <-c.stop:
	default:
		close(c.stop)
	}
}

// start counts the goroutine before it starts, so that a goroutine started by another is counted before that one ends.
func (c *Cicd) start(name string, fn func()) {
	c.addInflight(1)
	go func() {
		defer c.addInflight(-1)
		defer func() {
			panichandler.PanicHandler(name, recover())
		}()
		fn()
	}()
}

func publishCicd(answer CicdLive) {
	wps.Broker.Publish(wps.WaveEvent{
		Event:  CicdEvent,
		Scopes: []string{answer.Dir},
		Data:   answer,
	})
}

// seedLocked takes what the collector's snapshot says of GitHub; true when the project's runs changed.
func (c *Cicd) seedLocked(p *cicdProject, snap Snapshot) bool {
	if snap.Github == nil {
		return false
	}
	p.ghState, p.ghMessage, p.repo, p.repoUrl = snap.Github.State, snap.Github.Message, snap.Github.Repo, snap.Github.Url
	if snap.GithubAt <= p.snapAt {
		return false
	}
	p.snapAt = snap.GithubAt
	at := time.UnixMilli(snap.GithubAt)
	if !at.After(p.runsAt) {
		return false
	}
	runs := parseCicdGhRuns(snap.Github.Runs)
	sortGhRunsNewest(runs)
	p.runs, p.runsAt, p.runsLive = runs, at, false
	p.known = map[int64]bool{}
	for _, run := range runs {
		if ghIsActive(run.Status) {
			p.known[run.DatabaseId] = true
		}
	}
	return true
}

// takeSnapshot reads the collector's cached snapshot for a project nobody told the live answer about yet.
func (c *Cicd) takeSnapshot(dir string) bool {
	snap, ok := c.sources.snapshot(dir)
	if !ok {
		return false
	}
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.seedLocked(c.projectLocked(dir), snap)
}

func hasActiveRun(runs []cicdGhRun) bool {
	for _, run := range runs {
		if ghIsActive(run.Status) {
			return true
		}
	}
	return false
}

// SnapshotChanged is the collector's listener: it read git or GitHub for a project.
func (c *Cicd) SnapshotChanged(snap Snapshot) {
	dir := filepath.Clean(snap.Dir)
	c.lock.Lock()
	p := c.projects[dir]
	if p == nil {
		c.lock.Unlock()
		return
	}
	c.seedLocked(p, snap)
	watched := p.watched(c.now())
	if !watched {
		p.dirty = true
	}
	c.lock.Unlock()
	if !watched {
		return
	}
	c.start("molten:mission:cicd:snapshot", func() {
		c.ensureReads(dir)
		c.refresh(dir)
	})
}

// Changed is the listener of the local runs and of the local CI: a record of the project changed.
func (c *Cicd) Changed(dir string) {
	dir = filepath.Clean(dir)
	c.lock.Lock()
	p := c.projects[dir]
	if p == nil {
		c.lock.Unlock()
		return
	}
	watched := p.watched(c.now())
	if !watched {
		p.dirty = true
	}
	c.lock.Unlock()
	if watched {
		c.start("molten:mission:cicd:changed", func() { c.refresh(dir) })
	}
}

// Get is the panel's ask: the answer as it is, and the project is shown for the next 45 s.
func (c *Cicd) Get(req CicdLiveRequest) (CicdLive, error) {
	if err := checkDir(req.Dir); err != nil {
		return CicdLive{}, err
	}
	dir := filepath.Clean(req.Dir)
	changed := c.takeSnapshot(dir)
	c.lock.Lock()
	p := c.projectLocked(dir)
	if !req.Passive {
		p.watchedAt = c.now()
	}
	answer, fresh := p.answer, p.has && !p.dirty && !changed
	c.lock.Unlock()
	if !req.Passive {
		c.ensureReads(dir)
	}
	if fresh {
		return answer, nil
	}
	return c.refreshNow(dir), nil
}

// refresh builds the answer again, once at a time per project: a change that comes while it builds is read by one more
// build, never by several at once.
func (c *Cicd) refresh(dir string) {
	c.lock.Lock()
	p := c.projectLocked(dir)
	if p.building {
		p.again = true
		c.lock.Unlock()
		return
	}
	p.building = true
	c.lock.Unlock()
	for {
		c.refreshNow(dir)
		c.lock.Lock()
		if !p.again {
			p.building = false
			c.lock.Unlock()
			return
		}
		p.again = false
		c.lock.Unlock()
	}
}

func (c *Cicd) refreshNow(dir string) CicdLive {
	c.lock.Lock()
	p := c.projectLocked(dir)
	p.buildSeq++
	seq := p.buildSeq
	c.lock.Unlock()
	answer, changed := c.store(dir, c.build(dir), seq)
	if changed && c.publish != nil {
		c.publish(answer)
	}
	return answer
}

func cicdSumOf(answer CicdLive) string {
	answer.Rev, answer.At, answer.GithubAt = 0, 0, 0
	data, _ := json.Marshal(answer)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// store keeps a built answer unless a later build was stored first or nothing changed; changed says it is news.
func (c *Cicd) store(dir string, answer CicdLive, seq int64) (CicdLive, bool) {
	c.lock.Lock()
	defer c.lock.Unlock()
	p := c.projectLocked(dir)
	if seq < p.storedSeq {
		return p.answer, false
	}
	p.storedSeq = seq
	sum := cicdSumOf(answer)
	if p.has && sum == p.sum {
		p.dirty = false
		return p.answer, false
	}
	p.rev++
	answer.Rev, answer.At = p.rev, c.now().UnixMilli()
	p.answer, p.has, p.sum, p.dirty = answer, true, sum, false
	return answer, true
}

// flowFilesOf maps the workflows' display names to their files, read again when the files change.
func (c *Cicd) flowFilesOf(dir string) map[string]string {
	stamp := WorkflowsStamp(dir)
	c.lock.Lock()
	p := c.projectLocked(dir)
	if p.flowFiles != nil && p.flowStamp == stamp {
		files := p.flowFiles
		c.lock.Unlock()
		return files
	}
	c.lock.Unlock()
	files := map[string]string{}
	for _, wf := range ReadWorkflowFiles(dir) {
		files[workflowDisplayName(wf)] = wf.Name
	}
	c.lock.Lock()
	p.flowStamp, p.flowFiles = stamp, files
	c.lock.Unlock()
	return files
}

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

// pinKey names what a red run is pinned for: the next finished run of the same key ends the pin.
func pinKey(run CicdRun) string {
	switch run.Source {
	case CicdSourceCi:
		return "ci|" + firstNonEmpty(run.Branch, run.Sha)
	case CicdSourceGithub:
		return "gh|" + run.Name + "|" + run.Branch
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

// ghPinnable tells whether a red GitHub run belongs in the queue until it is dismissed: the trunk's and the release
// branch's, a scheduled one and a release tag's. A red pull request's run is the Integration card's.
func ghPinnable(run CicdRun, trunk string, release string, pipeline *molten.Pipeline) bool {
	if run.Event == "schedule" || (run.Branch != "" && (run.Branch == trunk || run.Branch == release)) {
		return true
	}
	if pipeline == nil || run.Branch == "" {
		return false
	}
	_, _, err := releaseVersion(pipeline, run.Branch)
	return err == nil
}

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
	last := CicdLast{State: run.State, RunId: run.Id, Source: run.Source, StartedAt: run.StartedAt, FinishedAt: run.FinishedAt, Tag: run.Tag, Progress: cicdProgressOf(run, now)}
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

func (c *Cicd) gather(dir string) cicdGathered {
	now := c.now()
	snap, haveSnap := c.sources.snapshot(dir)
	pipeline := c.sources.pipeline(dir)
	ciRuns := c.sources.ciRuns(dir)
	runs := c.sources.runs(dir)
	session := c.sources.session(dir)
	flows := c.flowFilesOf(dir)

	c.lock.Lock()
	p := c.projectLocked(dir)
	ghRuns := append([]cicdGhRun(nil), p.runs...)
	jobs := make(map[string]cicdJobsEntry, len(p.jobs))
	for key, entry := range p.jobs {
		jobs[key] = entry
	}
	usual := make(map[string]cicdUsualEntry, len(p.usual))
	for key, entry := range p.usual {
		usual[key] = entry
	}
	answer := CicdLive{
		Dir:           dir,
		GithubState:   p.ghState,
		GithubMessage: firstNonEmpty(p.readError, p.ghMessage),
		Repo:          p.repo,
		GithubLive:    p.runsLive && now.Sub(p.runsAt) < 3*cicdGithubEvery,
		Release:       session,
	}
	if !p.runsAt.IsZero() {
		answer.GithubAt = p.runsAt.UnixMilli()
	}
	c.lock.Unlock()

	trunk, release := cicdBranchesOf(dir, snap, haveSnap)
	prs := prsByBranch(snap, haveSnap)
	ticketRes := branchTicketRes(readBranchNaming(dir))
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
		if run.Ticket == 0 {
			run.Ticket = ticketOfBranch(run.Branch, ticketRes)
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
	for _, ghRun := range ghRuns {
		entry := jobs[ghRunKey(ghRun)]
		all = append(all, annotate(ghRunToCicd(ghRun, entry.jobs, usual[ghRun.WorkflowName].jobs, ghUsualRunMs(ghRuns, ghRun))))
	}
	return cicdGathered{now: now.UnixMilli(), pipeline: pipeline, ciRuns: ciRuns, runs: runs, session: session, flows: flows,
		trunk: trunk, release: release, all: all, closed: closed, live: answer, ghUsual: usual}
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
		first := !latest[key]
		latest[key] = true
		hidden := dismissed[run.Id] || closed[run.Id]
		pinnable := run.Source != CicdSourceGithub || ghPinnable(run, trunk, release, pipeline)
		if first && cicdIsRed(run) && pinnable && !hidden {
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

// Dismiss takes a red run off the project's queue: the run itself, so that the next failure of the same kind is news.
func (c *Cicd) Dismiss(req CicdDismissRequest) error {
	if err := checkDir(req.Dir); err != nil {
		return err
	}
	dir := filepath.Clean(req.Dir)
	answer := c.refreshNow(dir)
	var found *CicdRun
	for _, list := range [][]CicdRun{answer.Runs, answer.Queued, answer.Recent} {
		for i := range list {
			if list[i].Id == req.Id {
				found = &list[i]
			}
		}
	}
	if found == nil {
		return uimsg.Errorf(uimsg.Make("mission.cicd.notInQueue"), "this run is not in the project's queue")
	}
	if cicdIsGoing(found.State) {
		return uimsg.Errorf(uimsg.Make("mission.cicd.stillGoing"), "this run is still going: cancel it first")
	}
	var err error
	if runId, local := strings.CutPrefix(found.Id, cicdIdRun); local {
		err = c.sources.closeRun(dir, runId)
	} else {
		err = c.masks.Dismiss(dir, found.Id)
	}
	if err != nil {
		return err
	}
	c.refreshNow(dir)
	return nil
}

// lacksFailureJobs tells whether a red run has no jobs read yet, and none asked for in vain lately: they say which step
// failed.
func lacksFailureJobs(p *cicdProject, now time.Time) bool {
	for _, run := range p.runs {
		if !ghIsRed(run) {
			continue
		}
		key := ghRunKey(run)
		if entry, ok := p.jobs[key]; (!ok || !entry.completed) && !recentlyTried(p.tried, key, now) {
			return true
		}
	}
	return false
}

// ensureReads starts the reader of GitHub's active runs when a panel shows the project and a run is active: it reads
// them every 20 s until none is, or until nobody shows the project. Otherwise GitHub keeps the collector's cadence, and
// only a red run whose jobs are not known yet is read, once.
func (c *Cicd) ensureReads(dir string) {
	c.lock.Lock()
	p := c.projectLocked(dir)
	shown := !p.looping && p.watched(c.now()) && p.ghState == GithubStateOk
	loop := shown && hasActiveRun(p.runs)
	once := shown && !loop && lacksFailureJobs(p, c.now())
	if loop || once {
		p.looping = true
	}
	c.lock.Unlock()
	switch {
	case loop:
		c.start("molten:mission:cicd:github", func() { c.loop(dir) })
	case once:
		c.start("molten:mission:cicd:github:once", func() {
			c.readGithub(dir, false)
			c.lock.Lock()
			c.projectLocked(dir).looping = false
			c.lock.Unlock()
		})
	}
}

// loopEnds tells whether the reader's loop is over, and marks it so: nobody shows the project any more, or after a read,
// nothing is active (the collector's cadence is enough again), GitHub cannot be read or keeps failing.
func (c *Cicd) loopEnds(dir string, afterRead bool) bool {
	c.lock.Lock()
	defer c.lock.Unlock()
	p := c.projectLocked(dir)
	ends := !p.watched(c.now())
	if afterRead {
		ends = ends || p.ghState != GithubStateOk || !hasActiveRun(p.runs) || p.failures >= cicdReadFailuresMax
	}
	if ends {
		p.looping = false
	}
	return ends
}

func (c *Cicd) loop(dir string) {
	for {
		c.readGithub(dir, true)
		if c.loopEnds(dir, true) {
			return
		}
		select {
		case <-c.after(cicdGithubEvery):
		case <-c.stop:
			c.lock.Lock()
			c.projectLocked(dir).looping = false
			c.lock.Unlock()
			return
		}
		if c.loopEnds(dir, false) {
			return
		}
	}
}

func sortedActive(runs []cicdGhRun) []int {
	var order []int
	for i, run := range runs {
		if ghIsActive(run.Status) {
			order = append(order, i)
		}
	}
	sort.SliceStable(order, func(a, b int) bool {
		running := func(i int) bool { return strings.EqualFold(runs[i].Status, "in_progress") }
		if running(order[a]) != running(order[b]) {
			return running(order[a])
		}
		return false
	})
	return order
}

// readGithub reads GitHub for a project and publishes what changed. With the list it reads the latest runs, then the
// jobs and steps of the active ones; without, it reads only what the runs already known lack: why a red run failed.
func (c *Cicd) readGithub(dir string, withList bool) {
	c.lock.Lock()
	p := c.projectLocked(dir)
	repoRef := ghRepoRef(p.repo, p.repoUrl)
	ok := p.ghState == GithubStateOk
	runs := append([]cicdGhRun(nil), p.runs...)
	known := make(map[int64]bool, len(p.known))
	for id := range p.known {
		known[id] = true
	}
	jobs := make(map[string]cicdJobsEntry, len(p.jobs))
	for key, entry := range p.jobs {
		jobs[key] = entry
	}
	usual := make(map[string]cicdUsualEntry, len(p.usual))
	for key, entry := range p.usual {
		usual[key] = entry
	}
	tried := make(map[string]time.Time, len(p.tried))
	for key, at := range p.tried {
		tried[key] = at
	}
	c.lock.Unlock()
	if !ok {
		c.refresh(dir)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), cicdReadTimeout)
	defer cancel()
	gh := cicdGh{run: c.run, repoRef: repoRef, dir: dir}
	read := cicdRead{runs: runs, jobs: jobs, usual: usual, known: known, tried: tried, now: c.now()}
	err := read.fetch(ctx, gh, withList)

	c.lock.Lock()
	p = c.projectLocked(dir)
	switch {
	case err == nil:
		p.failures, p.readError = 0, ""
	default:
		p.failures++
		p.readError = err.Error()
		var missing *MissingProgramError
		switch {
		case errors.As(err, &missing):
			p.ghState = GithubStateNoGh
		case isLoggedOutError(err):
			p.ghState = GithubStateLoggedOut
		}
	}
	if withList && err == nil {
		sortGhRunsNewest(read.runs)
		p.runs, p.runsAt, p.runsLive = read.runs, c.now(), true
		p.known = read.active()
	}
	for key, entry := range read.fresh {
		p.jobs[key] = entry
	}
	if len(p.jobs) > cicdGhJobsCacheMax {
		kept := map[string]cicdJobsEntry{}
		for _, run := range p.runs {
			if entry, ok := p.jobs[ghRunKey(run)]; ok {
				kept[ghRunKey(run)] = entry
			}
		}
		p.jobs = kept
	}
	for key, entry := range read.usual {
		p.usual[key] = entry
	}
	for key, at := range read.tried {
		p.tried[key] = at
	}
	c.lock.Unlock()
	c.refresh(dir)
}
