// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/wps"
)

const (
	// A panel asks the live answer every 15 s while it is shown: a project asked this recently is shown.
	cicdWatchWindow = 3 * 15 * time.Second
	cicdRecentCount = 4
	cicdQueuedMax   = 20
	// The records of this computer change as often as every 700 ms while a build runs: the answer is built once for the
	// changes of this long, not once for each.
	cicdChangeDebounce = 250 * time.Millisecond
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

// cicdProject is what the live answer keeps of a project, by its folder: two linked folders of one repository are two
// projects (their own branches, pipeline and panels), each read on its own. Sharing one reader per repository would tie
// them by what they have in common, and MoltenTerm links the folders a developer works in, not the repositories.
type cicdProject struct {
	watchedAt time.Time

	// What GitHub says of the project, from the collector's snapshot and the reader.
	ghState   string
	ghMessage string
	repo      string
	repoUrl   string
	// When the reader found gh missing or signed out: a snapshot older than that does not say otherwise.
	stateAt time.Time
	runs    []cicdGhRun
	runsAt  time.Time
	// The runs come from the reader (every 20 s while something runs) rather than from the collector's minute-long read.
	runsLive bool
	snapAt   int64
	known    map[int64]bool
	jobs     map[string]cicdJobsEntry
	usual    map[string]cicdUsualEntry
	tried    map[string]time.Time
	// The failed reads in a row, and when the reader may read again: only a read that worked starts it over.
	failures  int
	retryAt   time.Time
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
	changePending       bool
	buildSeq, storedSeq int64
}

func (p *cicdProject) watched(now time.Time) bool {
	return !p.watchedAt.IsZero() && now.Sub(p.watchedAt) < cicdWatchWindow
}

// Cicd is the project's CI/CD live answer (#2695): wavesrv builds it from the local CI's and the runs' records, the
// collector's snapshot and a reader of GitHub's active runs, and publishes it as CicdEvent when it changes, so that
// every panel that shows the project reads the same queue and GitHub is asked once. It reads GitHub's rows from the
// collector's snapshot, which the panel's frame keeps current (it asks the collector every 15 s while it is shown): an
// ask of the live answer starts no collection of its own.
type Cicd struct {
	lock     sync.Mutex
	run      Runner
	masks    *CicdMasks
	publish  func(CicdLive)
	now      func() time.Time
	after    func(time.Duration) <-chan time.Time
	debounce func(time.Duration) <-chan time.Time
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
	c := &Cicd{run: run, masks: masks, publish: publish, now: time.Now, after: time.After, debounce: time.After,
		projects: map[string]*cicdProject{}, stop: make(chan struct{})}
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

// withProject runs fn on the project's state, made if it is not there yet, under the lock.
func (c *Cicd) withProject(dir string, fn func(p *cicdProject)) {
	c.lock.Lock()
	defer c.lock.Unlock()
	fn(c.projectLocked(dir))
}

// withKnown is withProject for a project somebody asked about: false, and fn not run, for any other.
func (c *Cicd) withKnown(dir string, fn func(p *cicdProject)) bool {
	c.lock.Lock()
	defer c.lock.Unlock()
	p := c.projects[dir]
	if p == nil {
		return false
	}
	fn(p)
	return true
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

// seedLocked takes what the collector's snapshot says of GitHub; true when it was news to the project. A snapshot that
// is not newer than the last one, or than what the reader found of gh (missing, signed out), says nothing new.
func (c *Cicd) seedLocked(p *cicdProject, snap Snapshot) bool {
	if snap.Github == nil || snap.GithubAt <= p.snapAt {
		return false
	}
	p.snapAt = snap.GithubAt
	at := time.UnixMilli(snap.GithubAt)
	if !at.After(p.stateAt) {
		return false
	}
	p.ghState, p.ghMessage, p.repo, p.repoUrl = snap.Github.State, snap.Github.Message, snap.Github.Repo, snap.Github.Url
	if snap.Github.State == GithubStateOk {
		p.readError = ""
	}
	if at.After(p.runsAt) {
		runs := parseCicdGhRuns(snap.Github.Runs)
		sortGhRunsNewest(runs)
		p.runs, p.runsAt, p.runsLive = runs, at, false
		p.known = map[int64]bool{}
		for _, run := range runs {
			if ghIsActive(run.Status) {
				p.known[run.DatabaseId] = true
			}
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
	changed := false
	c.withProject(dir, func(p *cicdProject) { changed = c.seedLocked(p, snap) })
	return changed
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
	watched := false
	known := c.withKnown(dir, func(p *cicdProject) {
		c.seedLocked(p, snap)
		watched = p.watched(c.now())
		if !watched {
			p.dirty = true
		}
	})
	if !known || !watched {
		return
	}
	c.start("molten:mission:cicd:snapshot", func() {
		c.ensureReads(dir)
		c.refresh(dir)
	})
}

// Changed is the listener of the local runs and of the local CI: a record of the project changed. The answer is built
// once for the changes of the next 250 ms.
func (c *Cicd) Changed(dir string) {
	dir = filepath.Clean(dir)
	schedule := false
	c.withKnown(dir, func(p *cicdProject) {
		if !p.watched(c.now()) {
			p.dirty = true
			return
		}
		schedule = !p.changePending
		p.changePending = true
	})
	if !schedule {
		return
	}
	c.start("molten:mission:cicd:changed", func() {
		cleared := false
		defer func() {
			if !cleared {
				c.clearChangePending(dir)
			}
		}()
		select {
		case <-c.debounce(cicdChangeDebounce):
		case <-c.stop:
		}
		c.clearChangePending(dir)
		cleared = true
		c.refresh(dir)
	})
}

func (c *Cicd) clearChangePending(dir string) {
	c.withProject(dir, func(p *cicdProject) { p.changePending = false })
}

// Get is the panel's ask: the answer as it is, and the project is shown for the next 45 s.
func (c *Cicd) Get(req CicdLiveRequest) (CicdLive, error) {
	if err := checkDir(req.Dir); err != nil {
		return CicdLive{}, err
	}
	dir := filepath.Clean(req.Dir)
	changed := c.takeSnapshot(dir)
	var answer CicdLive
	fresh := false
	c.withProject(dir, func(p *cicdProject) {
		now := c.now()
		if !req.Passive {
			p.watchedAt = now
		}
		answer = p.answer
		leaseLapsed := p.answer.GithubLive && !now.Before(p.runsAt.Add(cicdLiveLease))
		fresh = p.has && !p.dirty && !changed && !leaseLapsed
	})
	if !req.Passive {
		c.ensureReads(dir)
	}
	if fresh {
		return answer, nil
	}
	return c.refreshNow(dir), nil
}

// refresh builds the answer again, once at a time per project: a change that comes while it builds is read by one more
// build, never by several at once. A build that panics leaves the project free to build again.
func (c *Cicd) refresh(dir string) {
	if !c.beginBuild(dir) {
		return
	}
	finished := false
	defer func() {
		if !finished {
			c.abandonBuild(dir)
		}
	}()
	for {
		c.refreshNow(dir)
		if c.finishBuild(dir) {
			finished = true
			return
		}
	}
}

func (c *Cicd) beginBuild(dir string) bool {
	started := false
	c.withProject(dir, func(p *cicdProject) {
		if p.building {
			p.again = true
			return
		}
		p.building, started = true, true
	})
	return started
}

// finishBuild ends the build, unless a change came meanwhile (then it clears it, and a build is due again).
func (c *Cicd) finishBuild(dir string) bool {
	finished := false
	c.withProject(dir, func(p *cicdProject) {
		if p.again {
			p.again = false
			return
		}
		p.building, finished = false, true
	})
	return finished
}

func (c *Cicd) abandonBuild(dir string) {
	c.withProject(dir, func(p *cicdProject) { p.building, p.again = false, false })
}

func (c *Cicd) refreshNow(dir string) CicdLive {
	seq := int64(0)
	c.withProject(dir, func(p *cicdProject) {
		p.buildSeq++
		seq = p.buildSeq
	})
	answer, changed := c.store(dir, c.build(dir), seq)
	if changed && c.publish != nil {
		c.publish(answer)
	}
	return answer
}

// cicdSumOf is what makes an answer news. The share of the usual time a run has gone through is not: it moves with the
// clock, and a panel computes it again from the run's start and its usual time.
func cicdSumOf(answer CicdLive) string {
	answer.Rev, answer.At, answer.GithubAt = 0, 0, 0
	lasts := make(map[string]CicdLast, len(answer.Lasts))
	for key, last := range answer.Lasts {
		last.Progress = 0
		lasts[key] = last
	}
	answer.Lasts = lasts
	data, _ := json.Marshal(answer)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// store keeps a built answer unless a later build was stored first or nothing changed; changed says it is news.
func (c *Cicd) store(dir string, answer CicdLive, seq int64) (CicdLive, bool) {
	var stored CicdLive
	changed := false
	c.withProject(dir, func(p *cicdProject) {
		if seq < p.storedSeq {
			stored = p.answer
			return
		}
		p.storedSeq = seq
		sum := cicdSumOf(answer)
		if p.has && sum == p.sum {
			p.dirty = false
			stored = p.answer
			return
		}
		p.rev++
		answer.Rev, answer.At = p.rev, c.now().UnixMilli()
		p.answer, p.has, p.sum, p.dirty = answer, true, sum, false
		stored, changed = answer, true
	})
	return stored, changed
}

// flowFilesOf maps the workflows' display names to their files, read again when the files change.
func (c *Cicd) flowFilesOf(dir string) map[string]string {
	stamp := WorkflowsStamp(dir)
	var cached map[string]string
	c.withProject(dir, func(p *cicdProject) {
		if p.flowFiles != nil && p.flowStamp == stamp {
			cached = p.flowFiles
		}
	})
	if cached != nil {
		return cached
	}
	files := map[string]string{}
	for _, wf := range ReadWorkflowFiles(dir) {
		files[workflowDisplayName(wf)] = wf.Name
	}
	c.withProject(dir, func(p *cicdProject) { p.flowStamp, p.flowFiles = stamp, files })
	return files
}

// hiddenRun tells whether a run was dismissed or closed: it is in no list of the answer.
func (c *Cicd) hiddenRun(dir string, id string) bool {
	if c.masks.Dismissed(dir)[id] {
		return true
	}
	runId, local := strings.CutPrefix(id, cicdIdRun)
	if !local {
		return false
	}
	for _, rec := range c.sources.runs(dir) {
		if rec.Id == runId {
			return rec.Closed
		}
	}
	return false
}

// Dismiss takes a red run off the project's queue: the run itself, so that the next failure of the same kind is news.
// Only a red run is dismissed, and a run already dismissed stays so.
func (c *Cicd) Dismiss(req CicdDismissRequest) error {
	if err := checkDir(req.Dir); err != nil {
		return err
	}
	dir := filepath.Clean(req.Dir)
	if c.hiddenRun(dir, req.Id) {
		return nil
	}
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
	if !cicdIsRed(*found) {
		return uimsg.Errorf(uimsg.Make("mission.cicd.notRed"), "only a red run is dismissed")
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
