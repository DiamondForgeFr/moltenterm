// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"golang.org/x/sync/singleflight"
)

// The local CI (FR-MC-011, DS-MC-010): wavesrv runs the pipeline's ci.jobs on a commit, lanes side by side and the
// jobs of a lane in order, in a worktree of the project's own, and keeps each job's verdict per git tree. A run reruns
// only the jobs not green yet on that code, so a rebase that keeps the code keeps its verdicts.

const (
	CiStateRunning     = "running"
	CiStateSuccess     = "success"
	CiStateFailure     = "failure"
	CiStateCancelled   = "cancelled"
	CiStateInterrupted = "interrupted"
	CiStateQueued      = "queued"

	CiVerdictMissing = "missing"

	ciRunFileName      = "run.json"
	ciPrepareLog       = "prepare"
	maxCiRunsPerProj   = 20
	maxCiBranches      = 40
	ciCommandTimeout   = 2 * time.Minute
	ciStatusesTimeout  = 30 * time.Second
	ciPublishScopeNote = "on the developer's machine"
	// A run writes its record at least this often (#1713): one MoltenTerm left behind tells when it stopped.
	ciHeartbeat = 30 * time.Second
)

type CiJobRecord struct {
	Name       string `json:"name"`
	Title      string `json:"title,omitempty"`
	Lane       string `json:"lane,omitempty"`
	Status     string `json:"status"`
	StartedAt  int64  `json:"startedat,omitempty"`
	FinishedAt int64  `json:"finishedat,omitempty"`
	Exit       *int   `json:"exit,omitempty"`
	// Why a queued job has not started: its lane waits for a heavy-work place (#2768). Empty once the lane has one. A job
	// that runs remote says what it waits for (its push, its remote run).
	Wait     string      `json:"wait,omitempty"`
	WaitText *uimsg.Text `json:"waittext,omitempty"`
	// WaitedMs is how long the job's lane waited for a heavy-work place before it ran (#2983): what the tune of the budget
	// reads. nil: not recorded (a run from before it was, or one with no places); 0: it did not wait.
	WaitedMs *int64 `json:"waitedms,omitempty"`
	// Where the job runs (#2980, FR-MC-049): CiPlaceLocal or CiPlaceRemote. Why says why, when it could have run
	// elsewhere ("remote: computer loaded"), or why its remote verdict is red.
	Place   string      `json:"place,omitempty"`
	Why     string      `json:"why,omitempty"`
	WhyText *uimsg.Text `json:"whytext,omitempty"`
	// A job that runs remote: the run that runs it ("github-actions run 42") and its remote job's page.
	Where string `json:"where,omitempty"`
	Url   string `json:"url,omitempty"`
	// Runner: the label of the project's own machine that ran the job's remote jobs (#2982), set once they ran there and
	// nowhere else; the panel names it where it would say GitHub.
	Runner string `json:"runner,omitempty"`
	// Reused: the job did not run, its green verdict on the same tree was kept (#2988); ReusedFrom is the commit that
	// verdict was made on, empty when an older verdict did not keep it.
	Reused     bool   `json:"reused,omitempty"`
	ReusedFrom string `json:"reusedfrom,omitempty"`
	// The remote jobs that stand for the job (#2984, FR-MC-053), kept for the History; Back: it started remote and runs here
	// now, its Why says why.
	Remote []CiRemoteJob `json:"remote,omitempty"`
	Back   bool          `json:"back,omitempty"`
}

type CiRunRecord struct {
	// Execution is pinned separately from the requested path used for trust, storage and presentation.
	project string
	Id      string `json:"id"`
	Dir     string `json:"dir"`
	Sha     string `json:"sha"`
	Tree    string `json:"tree"`
	Branch  string `json:"branch,omitempty"`
	// A run on a detached HEAD (#1072): Branch is empty and Heads lists the local branches whose tip is Sha.
	Detached bool     `json:"detached,omitempty"`
	Heads    []string `json:"heads,omitempty"`
	// Remote: the remote branch whose head is tested, the local Branch being behind it at LocalSha (#2949).
	Remote     string        `json:"remote,omitempty"`
	LocalSha   string        `json:"localsha,omitempty"`
	StartedAt  int64         `json:"startedat"`
	FinishedAt int64         `json:"finishedat,omitempty"`
	Status     string        `json:"status"`
	Force      bool          `json:"force,omitempty"`
	Only       []string      `json:"only,omitempty"`
	Jobs       []CiJobRecord `json:"jobs"`
	// Why the run stopped before its jobs (the worktree or ci.prepare failed).
	Error     string      `json:"error,omitempty"`
	ErrorText *uimsg.Text `json:"errortext,omitempty"`
	// The run's last heartbeat while it runs (#1713); an interrupted run finished at its last sign of life.
	SeenAt int64 `json:"seenat,omitempty"`
	// Why a cancelled run was cancelled (#2989): its branch moved on, or the developer stopped it.
	Reason     string      `json:"reason,omitempty"`
	ReasonText *uimsg.Text `json:"reasontext,omitempty"`
	// The reused jobs whose local-<job> status GitHub refused on Sha (#2988), with its last error.
	Unposted      []string `json:"unposted,omitempty"`
	UnpostedError string   `json:"unpostederror,omitempty"`
	// Load is what the run read of this computer while it ran (#2983): what the tune of the budget reads. nil: none was read.
	Load *CiRunLoad `json:"load,omitempty"`
}

type CiVerdict struct {
	Status     string `json:"status"`
	RunId      string `json:"runid,omitempty"`
	FinishedAt int64  `json:"finishedat,omitempty"`
	// What the job was when it ran (jobHash, #2277): a verdict is the job's on that code only while its command, folder
	// and environment are still the pipeline's. A verdict from before the hash was kept has none, and is not trusted.
	Hash string `json:"hash,omitempty"`
	// Where the verdict was made (#2980): CiPlaceLocal or CiPlaceRemote, the remote run ("github-actions run 42") and its
	// job's page, and why it ran there or why it is red.
	Place   string      `json:"place,omitempty"`
	Where   string      `json:"where,omitempty"`
	Url     string      `json:"url,omitempty"`
	Runner  string      `json:"runner,omitempty"`
	Why     string      `json:"why,omitempty"`
	WhyText *uimsg.Text `json:"whytext,omitempty"`
	// OnlySha: the verdict holds for this commit only, never for another with the same code (#2980): a pull request's
	// remote run tested the merge of the commit into its base, and a remote run past its limit said nothing of the code.
	OnlySha string `json:"onlysha,omitempty"`
	// The commit the job ran on (#2988); a verdict from before has none, and the tree's last commit stands for it.
	Sha string `json:"sha,omitempty"`
}

// jobHash identifies a job as it runs: the same code under another command is another verification. The remote jobs
// that stand for it are part of it: a verdict made by other remote jobs is not this job's. The command is hashed as it
// runs, {branch} filled in, and ci.prepare with it, since a job runs on what the preparation left (#2988). A pipeline
// with no ci.prepare and no {branch} hashes as before.
func jobHash(job molten.PipelineJob, prepare *molten.PipelineCommand, branch string) string {
	vars := CommandVars{Branch: branch}
	run, err := expandCommand(job.Run, vars)
	if err != nil {
		run = job.Run
	}
	commands := []TrustedCommand{{Kind: "ci", Id: job.Name, Run: run, Cwd: job.Cwd, Env: job.Env, Remote: job.RemoteJobs}}
	if prepare != nil {
		prep, err := expandCommand(prepare.Run, vars)
		if err != nil {
			prep = prepare.Run
		}
		commands = append(commands, TrustedCommand{Kind: "ci", Id: ciPrepareLog, Run: prep, Cwd: prepare.Cwd, Env: prepare.Env})
	}
	return CommandsHash(commands)
}

// usesBranch tells whether a command of the pipeline's CI takes {branch}: only then does a verdict depend on the branch.
func usesBranch(ci *molten.PipelineCi) bool {
	if ci.Prepare != nil && strings.Contains(ci.Prepare.Run, "{branch}") {
		return true
	}
	return slices.ContainsFunc(ci.Jobs, func(job molten.PipelineJob) bool { return strings.Contains(job.Run, "{branch}") })
}

type ciTreeVerdicts struct {
	Sha  string               `json:"sha"`
	Jobs map[string]CiVerdict `json:"jobs"`
}

type CiBranch struct {
	Name    string `json:"name"`
	Sha     string `json:"sha"`
	Date    int64  `json:"date"`
	Verdict string `json:"verdict"`
}

type CiCodeVerdict struct {
	Sha     string               `json:"sha"`
	Tree    string               `json:"tree"`
	Status  string               `json:"status"`
	Failed  []string             `json:"failed,omitempty"`
	Missing []string             `json:"missing,omitempty"`
	Jobs    map[string]CiVerdict `json:"jobs"`
	// Why a code not run yet has no verdict (#1713): the run on it that was interrupted or cancelled, and when it stopped.
	RunId     string `json:"runid,omitempty"`
	StoppedAt int64  `json:"stoppedat,omitempty"`
	// Why that run was cancelled (#2989).
	Reason     string      `json:"reason,omitempty"`
	ReasonText *uimsg.Text `json:"reasontext,omitempty"`
}

type CiState struct {
	Runs     []CiRunRecord `json:"runs"`
	Running  string        `json:"running,omitempty"`
	Branches []CiBranch    `json:"branches"`
	Current  string        `json:"current,omitempty"`
}

type CiRunRequest struct {
	Dir    string `json:"dir"`
	Branch string `json:"branch,omitempty"`
	// With no Branch, the checkout whose HEAD is tested: the caller's worktree, which may differ from Dir (#1072).
	From  string   `json:"from,omitempty"`
	Force bool     `json:"force,omitempty"`
	Only  []string `json:"only,omitempty"`
	// Ask: the window asks the developer before a run that would wait for a heavy-work place (#2768), instead of queuing it.
	Ask bool `json:"ask,omitempty"`
	// Place is the developer's answer to that question: SlotFirst or SlotAnyway.
	Place string `json:"place,omitempty"`
	// Nested is the heavy-work place the caller runs in (MOLTEN_SLOT): the first lane runs in it and takes no second one.
	Nested string `json:"nested,omitempty"`
	// Here: every job runs on this computer, none overflows to the remote CI (`molten ci run --here`, #2980).
	Here bool `json:"here,omitempty"`
	// WaitSameTree: when a run of the same branch on the same code tree is in progress, the caller waits for it and asks
	// again, instead of being refused (#2988): CiRunResult.Wait names that run. `molten ci run` sets it.
	WaitSameTree bool `json:"waitsametree,omitempty"`
	// Developer: a window started the run. The route sets it, never the request: a terminal's run is an agent's.
	Developer bool `json:"-"`
	// carried is the place of the build that starts the run (builds.go): the first lane runs in it.
	carried *resources.Held
	// build: a build's verification starts the run, which never overflows, whether the build got its place or not.
	build bool
}

type CiRunResult struct {
	Run       *CiRunRecord   `json:"run,omitempty"`
	Untrusted *UntrustedInfo `json:"untrusted,omitempty"`
	// Busy: every place is taken and the window asks the developer what to do, nothing started.
	Busy *SlotBusy `json:"busy,omitempty"`
	// Carried: nothing to run, the code is green already; its verdicts were published on the commit asked for (#2949).
	Carried *CiCarried `json:"carried,omitempty"`
	// Wait: nothing started, a run of the same branch on the same code tree is in progress (#2988); once it ends, asking
	// again reuses its green jobs.
	Wait *CiWait `json:"wait,omitempty"`
}

// CiWait names the run in progress a start waits for, and says why in English (for `molten`) and coded (for a window).
type CiWait struct {
	RunId    string      `json:"runid"`
	Sha      string      `json:"sha"`
	Line     string      `json:"line"`
	LineText *uimsg.Text `json:"linetext,omitempty"`
}

// CiCarried: the green verdicts kept for a code tree, published as the local-<job> statuses of a commit with that same
// code (#2949). A rebase that keeps the code gives a new head SHA, and statuses are per SHA: without this the required
// local-* statuses stay missing on the new head although the code passed.
type CiCarried struct {
	Sha string `json:"sha"`
	// From: the commit the verdicts were made on; Jobs: the statuses published; Unposted: those GitHub refused, with
	// the last Error.
	From     string   `json:"from,omitempty"`
	Jobs     []string `json:"jobs"`
	Unposted []string `json:"unposted,omitempty"`
	Error    string   `json:"error,omitempty"`
	// Remote, LocalSha: as in CiRunRecord, when the local branch was behind its remote one.
	Remote   string `json:"remote,omitempty"`
	LocalSha string `json:"localsha,omitempty"`
}

type ciActive struct {
	runId     string
	cancelled bool
	pids      map[string]int
	// ctx ends when the run is cancelled or over: a lane that waits for a place stops waiting.
	ctx  context.Context
	stop context.CancelFunc
	// reason: why the run was cancelled, the first cause told (#2989). done closes once the run released the project.
	reason ciCancelReason
	done   chan struct{}
}

type Ci struct {
	lock    sync.Mutex
	baseDir string
	trust   *TrustStore
	run     Runner
	publish func(CiRunRecord)
	now     func() time.Time
	active  map[string]*ciActive
	// slots: the heavy-work places the lanes take; nil, a lane runs at once.
	slots resources.Places
	// finishing tells whether a branch has an open pull request (UseFinishing); nil: no run finishes work.
	finishing func(dir string, branch string) bool
	// remote: the waits of a job that runs remote (ci_overflow.go); zero takes the defaults.
	remote ciRemoteTiming
	// visibility: the repositories' visibility as last read, by repository (ci_placement.go). Read and set under lock.
	visibility map[string]ciVisibility
	// runnerReads: the runners GitHub last listed for a repository, and runnerSeen when this computer first read each label's
	// state as it is (ci_runners.go). Read and set under lock; runnerFlight makes concurrent reads of one repository one.
	runnerReads  map[string]ciRunnerRead
	runnerSeen   map[string]ciRunnerSeen
	runnerFlight singleflight.Group
	// headEvery: how often a run checks that its branch has not moved on (#2989).
	headEvery time.Duration
	// claimed: called once a starting run holds the project, before it reads its verdicts again (tests only, #2988). Read
	// and set under lock, through claimedHook and setClaimedHook.
	claimed func(runId string)
	// loader looks at this computer while a run goes on (ci_load.go); nil: no run records a load. tuning is what the tune of the
	// budget and the placements works with (ci_tune.go). Both are set once, before a run starts.
	loader *CiLoader
	tuning *ciTuning
}

func MakeCi(baseDir string, trust *TrustStore, run Runner, publish func(CiRunRecord)) *Ci {
	return &Ci{baseDir: baseDir, trust: trust, run: run, publish: publish, now: time.Now, active: map[string]*ciActive{}, headEvery: ciHeadEvery}
}

func CiDir(dataDir string) string {
	return filepath.Join(dataDir, "molten", "ci")
}

func (c *Ci) projectDir(dir string) string {
	return filepath.Join(c.baseDir, projectKey(dir))
}

func (c *Ci) worktreeDir(dir string) string {
	return filepath.Join(c.projectDir(dir), "tree")
}

func (c *Ci) runDir(dir string, runId string) string {
	return filepath.Join(c.projectDir(dir), "runs", runId)
}

func (c *Ci) treeFile(dir string, tree string) string {
	return filepath.Join(c.projectDir(dir), "trees", tree+".json")
}

func (c *Ci) git(ctx context.Context, dir string, args ...string) (string, error) {
	out, err := c.run(ctx, dir, "git", args...)
	return strings.TrimSpace(string(out)), err
}

// The jobs a run starts with, in pipeline order: those not green yet on that tree, or all of them when forced; limited to
// the ones asked for when some are. A green verdict is never redone unless forced, whichever jobs are asked for (#2277).
// A lane is reused whole or not at all (#2988): the jobs of a lane run in order in one worktree, a later one on what an
// earlier one left, so a lane with a job to run runs from its first job to its last job asked for, those green included.
func selectCiJobs(jobs []molten.PipelineJob, verdicts map[string]CiVerdict, force bool, only []string) []molten.PipelineJob {
	selected := map[string]bool{}
	for _, lane := range ciLanes(jobs) {
		last, needs := -1, false
		for i, job := range lane {
			if len(only) > 0 && !slices.Contains(only, job.Name) {
				continue
			}
			last = i
			needs = needs || force || verdicts[job.Name].Status != CiStateSuccess
		}
		if !needs {
			continue
		}
		for _, job := range lane[:last+1] {
			selected[job.Name] = true
		}
	}
	var rtn []molten.PipelineJob
	for _, job := range jobs {
		if selected[job.Name] {
			rtn = append(rtn, job)
		}
	}
	return rtn
}

// onlyJobs: the jobs asked for, all of them when none is named.
func onlyJobs(jobs []molten.PipelineJob, only []string) []molten.PipelineJob {
	if len(only) == 0 {
		return jobs
	}
	var rtn []molten.PipelineJob
	for _, job := range jobs {
		if slices.Contains(only, job.Name) {
			rtn = append(rtn, job)
		}
	}
	return rtn
}

func declaresAnyJob(jobs []molten.PipelineJob, names []string) bool {
	for _, job := range jobs {
		if slices.Contains(names, job.Name) {
			return true
		}
	}
	return false
}

// Lanes in the order their first job is declared; a job without a lane is a lane of its own.
func ciLanes(jobs []molten.PipelineJob) [][]molten.PipelineJob {
	var order []string
	byLane := map[string][]molten.PipelineJob{}
	for _, job := range jobs {
		lane := ciLaneKey(job)
		if _, ok := byLane[lane]; !ok {
			order = append(order, lane)
		}
		byLane[lane] = append(byLane[lane], job)
	}
	rtn := make([][]molten.PipelineJob, 0, len(order))
	for _, lane := range order {
		rtn = append(rtn, byLane[lane])
	}
	return rtn
}

// ciLaneKey is the lane a job runs in: its own when it names none.
func ciLaneKey(job molten.PipelineJob) string {
	if job.Lane == "" {
		return "\x00" + job.Name
	}
	return job.Lane
}

// ciLaneGate keeps the jobs of one lane of a run one after the other, whichever part of the run starts them (#2980): the
// ones that start here and the ones the remote CI gives back, at once or at a later read. A lane whose job failed stops
// the lane's jobs that come after, wherever they come from.
type ciLaneGate struct {
	lock    sync.Mutex
	cond    *sync.Cond
	busy    bool
	running string
	failed  bool
}

type ciLaneGates struct {
	lock  sync.Mutex
	gates map[string]*ciLaneGate
}

func (g *ciLaneGates) of(key string) *ciLaneGate {
	g.lock.Lock()
	defer g.lock.Unlock()
	if g.gates == nil {
		g.gates = map[string]*ciLaneGate{}
	}
	gate := g.gates[key]
	if gate == nil {
		gate = &ciLaneGate{}
		gate.cond = sync.NewCond(&gate.lock)
		g.gates[key] = gate
	}
	return gate
}

// enter waits until no other part of the lane runs, telling waiting which job it waits for, and says whether a job of
// the lane failed already.
func (g *ciLaneGate) enter(first string, waiting func(running string)) bool {
	g.lock.Lock()
	defer g.lock.Unlock()
	told := false
	for g.busy {
		if !told {
			waiting(g.running)
			told = true
		}
		g.cond.Wait()
	}
	g.busy, g.running = true, first
	return g.failed
}

func (g *ciLaneGate) runs(name string) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.running = name
}

func (g *ciLaneGate) leave(failed bool) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.busy, g.running = false, ""
	g.failed = g.failed || failed
	g.cond.Broadcast()
}

// The CI's say on some code: failure if a job failed, missing if a job has no verdict yet, else success.
func codeVerdict(jobs []molten.PipelineJob, verdicts map[string]CiVerdict) (string, []string, []string) {
	var failed, missing []string
	for _, job := range jobs {
		switch verdicts[job.Name].Status {
		case CiStateSuccess:
		case CiStateFailure:
			failed = append(failed, job.Name)
		default:
			missing = append(missing, job.Name)
		}
	}
	switch {
	case len(failed) > 0:
		return CiStateFailure, failed, missing
	case len(missing) > 0:
		return CiVerdictMissing, failed, missing
	}
	return CiStateSuccess, failed, missing
}

func (c *Ci) readVerdicts(dir string, tree string) map[string]CiVerdict {
	var tv ciTreeVerdicts
	data, err := os.ReadFile(c.treeFile(dir, tree))
	if err != nil || json.Unmarshal(data, &tv) != nil || tv.Jobs == nil {
		return map[string]CiVerdict{}
	}
	return tv.Jobs
}

// readVerdictsOf reads the verdicts kept for a code tree that belong to the jobs as the pipeline declares them now: a
// job whose command, folder or environment changed since has none, so it runs again (#2277), and so has one whose
// ci.prepare or {branch} differs (#2988). A verdict kept for one commit only (OnlySha, #2980) is not sha's when sha is
// another commit.
func (c *Ci) readVerdictsOf(dir string, tree string, sha string, ci *molten.PipelineCi, branch string) map[string]CiVerdict {
	kept := c.readVerdicts(dir, tree)
	rtn := map[string]CiVerdict{}
	for _, job := range ci.Jobs {
		if verdict, ok := kept[job.Name]; ok && verdict.Hash == jobHash(job, ci.Prepare, branch) && (verdict.OnlySha == "" || verdict.OnlySha == sha) {
			rtn[job.Name] = verdict
		}
	}
	return rtn
}

func (c *Ci) writeVerdict(dir string, sha string, tree string, job string, verdict CiVerdict) {
	c.lock.Lock()
	defer c.lock.Unlock()
	verdicts := c.readVerdicts(dir, tree)
	verdicts[job] = verdict
	data, _ := json.MarshalIndent(ciTreeVerdicts{Sha: sha, Jobs: verdicts}, "", "  ")
	file := c.treeFile(dir, tree)
	os.MkdirAll(filepath.Dir(file), 0700)
	writeFileAtomic(file, data)
}

func writeFileAtomic(file string, data []byte) error {
	tmp := file + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, file)
}

func (c *Ci) writeRecord(rec CiRunRecord) error {
	data, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return err
	}
	runDir := c.runDir(rec.Dir, rec.Id)
	if err := os.MkdirAll(runDir, 0700); err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(runDir, ciRunFileName), data)
}

func (c *Ci) readRecord(dir string, runId string) (CiRunRecord, error) {
	var rec CiRunRecord
	data, err := os.ReadFile(filepath.Join(c.runDir(dir, runId), ciRunFileName))
	if err != nil {
		return rec, err
	}
	err = json.Unmarshal(data, &rec)
	return rec, err
}

func (c *Ci) activeRun(dir string) *ciActive {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.active[projectKey(dir)]
}

// Runs, newest first; one left running by a MoltenTerm that stopped reads as interrupted.
func (c *Ci) runs(dir string) []CiRunRecord {
	entries, err := os.ReadDir(filepath.Join(c.projectDir(dir), "runs"))
	if err != nil {
		return []CiRunRecord{}
	}
	active := c.activeRun(dir)
	runs := []CiRunRecord{}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		rec, err := c.readRecord(dir, entry.Name())
		if err != nil {
			continue
		}
		if rec.Status == CiStateRunning && (active == nil || active.runId != rec.Id) {
			rec.Status = CiStateInterrupted
			if rec.FinishedAt == 0 {
				rec.FinishedAt = lastSignOfLife(rec)
			}
			for i := range rec.Jobs {
				if rec.Jobs[i].Status == CiStateRunning || rec.Jobs[i].Status == CiStateQueued {
					rec.Jobs[i].Status = CiStateInterrupted
					rec.Jobs[i].Remote = stopRemote(rec.Jobs[i].Remote)
				}
			}
			c.writeRecord(rec)
		}
		runs = append(runs, rec)
	}
	sort.Slice(runs, func(i, j int) bool { return runs[i].StartedAt > runs[j].StartedAt })
	return runs
}

// lastSignOfLife: when a run left behind was last known to run (its heartbeat, a job's start or end, its start).
func lastSignOfLife(rec CiRunRecord) int64 {
	last := max(rec.StartedAt, rec.SeenAt)
	for _, job := range rec.Jobs {
		last = max(last, job.StartedAt, job.FinishedAt)
	}
	return last
}

func (c *Ci) prune(dir string) {
	for i, rec := range c.runs(dir) {
		if i < maxCiRunsPerProj || rec.Status == CiStateRunning {
			continue
		}
		os.RemoveAll(c.runDir(dir, rec.Id))
	}
}

func readCiPipeline(dir string) (*molten.Pipeline, error) {
	report := molten.ValidatePipeline(dir)
	if !report.Valid {
		return nil, pipelineError(report)
	}
	if report.Pipeline.Ci == nil || len(report.Pipeline.Ci.Jobs) == 0 {
		return nil, uimsg.Errorf(uimsg.Make("mission.ci.noJobs"), "the pipeline declares no CI job (ci.jobs)")
	}
	return report.Pipeline, nil
}

func (c *Ci) resolveRev(ctx context.Context, dir string, rev string) (string, string, error) {
	if rev == "" {
		rev = "HEAD"
	}
	if strings.HasPrefix(rev, "-") {
		return "", "", fmt.Errorf("invalid revision %q", rev)
	}
	sha, err := c.git(ctx, dir, "rev-parse", "--verify", "--quiet", rev+"^{commit}")
	if err != nil || sha == "" {
		return "", "", uimsg.Errorf(uimsg.Make("mission.ci.notACommit", "rev", rev), "%s is not a commit of this project", rev)
	}
	tree, err := c.git(ctx, dir, "rev-parse", sha+"^{tree}")
	if err != nil {
		return "", "", err
	}
	return sha, tree, nil
}

type ciTarget struct {
	sha      string
	tree     string
	branch   string
	detached bool
	heads    []string
	// remote: the remote-tracking ref whose head is tested, the local branch being behind it (#2949); local: that
	// stale local commit.
	remote string
	local  string
}

// remoteOf is the remote holding the branch's own copy: the upstream's remote when the upstream is that same branch,
// else origin. Only the branch's own copy is compared: a worktree made with `git worktree add -b <branch>
// origin/develop` has develop as its upstream until its first `push -u`, and develop moving on is no news about it.
func (c *Ci) remoteOf(ctx context.Context, project string, branch string) string {
	upstream, err := c.git(ctx, project, "rev-parse", "--verify", "--quiet", "--symbolic-full-name", branch+"@{upstream}")
	if err != nil || !strings.HasPrefix(upstream, "refs/remotes/") {
		return "origin"
	}
	remote, name, ok := strings.Cut(strings.TrimPrefix(upstream, "refs/remotes/"), "/")
	if !ok || name != branch {
		return "origin"
	}
	return remote
}

// resolveBranch is the commit a run on a named branch tests (#2949). A local branch can lag behind its remote one: the
// merge queue rebases and pushes from a worktree of its own, and the branch may be checked out at its old head in an
// agent's worktree. Its local ref then names a commit no pull request points to, so a local branch behind its remote
// tests the remote head, one ahead (not pushed yet) its own, and one diverged from it is refused, naming both.
func (c *Ci) resolveBranch(ctx context.Context, project string, branch string) (ciTarget, error) {
	sha, tree, err := c.resolveRev(ctx, project, branch)
	if err != nil {
		target, ok, remoteErr := c.resolveRemoteOnly(ctx, project, branch)
		if remoteErr != nil {
			return ciTarget{}, remoteErr
		}
		if ok {
			return target, nil
		}
		return ciTarget{}, err
	}
	target := ciTarget{sha: sha, tree: tree, branch: branch}
	if strings.HasPrefix(branch, "-") {
		return target, nil
	}
	if _, err := c.git(ctx, project, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch); err != nil {
		return target, nil
	}
	remoteName := c.remoteOf(ctx, project, branch)
	remoteRef := "refs/remotes/" + remoteName + "/" + branch
	// Best effort: a remote out of reach leaves the last known remote head, a branch not pushed yet has none.
	fetchCtx, cancel := context.WithTimeout(ctx, ciStatusesTimeout)
	c.git(fetchCtx, project, "fetch", "--quiet", "--no-tags", remoteName, "+refs/heads/"+branch+":"+remoteRef)
	cancel()
	remote, err := c.git(ctx, project, "rev-parse", "--verify", "--quiet", remoteRef+"^{commit}")
	if err != nil || remote == "" || remote == sha {
		return target, nil
	}
	if _, err := c.git(ctx, project, "merge-base", "--is-ancestor", remote, sha); err == nil {
		return target, nil
	}
	shortRemote := strings.TrimPrefix(remoteRef, "refs/remotes/")
	if _, err := c.git(ctx, project, "merge-base", "--is-ancestor", sha, remote); err != nil {
		return ciTarget{}, uimsg.Errorf(uimsg.Make("mission.ci.branchDiverged", "branch", branch, "local", shortSha(sha), "remote", shortRemote, "head", shortSha(remote)),
			"the local branch %s (%s) and %s (%s) have diverged: run the CI on %s for the pushed head, or update the local branch", branch, shortSha(sha), shortRemote, shortSha(remote), shortRemote)
	}
	remoteSha, remoteTree, err := c.resolveRev(ctx, project, remote)
	if err != nil {
		return ciTarget{}, err
	}
	return ciTarget{sha: remoteSha, tree: remoteTree, branch: branch, remote: shortRemote, local: sha}, nil
}

// remoteBranchRegex is a branch name a remote can hold: a revision expression (`HEAD~2`, `a..b`) or a commit id is not
// worth a fetch.
var remoteBranchRegex = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]*$`)

// resolveRemoteOnly is a branch that only the remote holds, such as a release line (rc-X.Y.Z, FR-REL-007) nobody
// checked out: its head on the remote is what a run tests, fetched first, since a line is cut and moved by pushes. A fetch
// that fails is no reason to test the last head this computer knew: a line deleted on the remote, or a remote out of
// reach, leaves a stale remote ref behind, and the error says so. With no such ref the branch is just unknown (false, nil).
func (c *Ci) resolveRemoteOnly(ctx context.Context, project string, branch string) (ciTarget, bool, error) {
	if !remoteBranchRegex.MatchString(branch) || commitIdRegex.MatchString(branch) || strings.Contains(branch, "..") || strings.HasSuffix(branch, ".lock") || strings.HasSuffix(branch, "/") {
		return ciTarget{}, false, nil
	}
	remoteName := c.remoteOf(ctx, project, branch)
	remoteRef := "refs/remotes/" + remoteName + "/" + branch
	fetchCtx, cancel := context.WithTimeout(ctx, ciStatusesTimeout)
	_, fetchErr := c.git(fetchCtx, project, "fetch", "--quiet", "--no-tags", remoteName, "+refs/heads/"+branch+":"+remoteRef)
	cancel()
	remote, err := c.git(ctx, project, "rev-parse", "--verify", "--quiet", remoteRef+"^{commit}")
	if err != nil || remote == "" {
		return ciTarget{}, false, nil
	}
	if fetchErr != nil {
		return ciTarget{}, false, uimsg.Errorf(uimsg.Make("mission.ci.remoteBranchNotFetched", "branch", branch, "remote", remoteName, "head", shortSha(remote)),
			"%s could not be fetched from %s (deleted there, or %s cannot be reached): the last head this computer knew, %s, is not tested", branch, remoteName, remoteName, shortSha(remote))
	}
	sha, tree, err := c.resolveRev(ctx, project, remote)
	if err != nil {
		return ciTarget{}, false, nil
	}
	return ciTarget{sha: sha, tree: tree, branch: branch}, true, nil
}

func (c *Ci) gitCommonDir(ctx context.Context, dir string) string {
	common, err := c.git(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil || common == "" {
		return ""
	}
	return canonicalRunDir(common)
}

// checkoutHead is the commit checked out in from, a checkout of the project's repository: the main checkout or one
// of its linked worktrees. A branch is a ref of the whole repository, but HEAD is per worktree, so with no branch named
// the HEAD of the project folder would be another worktree's code (#1072).
func (c *Ci) checkoutHead(ctx context.Context, project string, from string) (string, string, error) {
	checkout := project
	if from != "" {
		if err := checkDir(from); err != nil {
			return "", "", err
		}
		checkout = filepath.Clean(from)
		common := c.gitCommonDir(ctx, checkout)
		if common == "" || common != c.gitCommonDir(ctx, project) {
			return "", "", uimsg.Errorf(uimsg.Make("mission.ci.foreignCheckout", "folder", checkout), "%s is not a checkout of this project: run the command from the project or one of its worktrees", checkout)
		}
	}
	sha, err := c.git(ctx, checkout, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
	if err != nil || sha == "" {
		return "", "", uimsg.Errorf(uimsg.Make("mission.ci.noHead", "folder", checkout), "%s has no commit checked out yet", checkout)
	}
	branch, _ := c.git(ctx, checkout, "symbolic-ref", "--quiet", "--short", "HEAD")
	return sha, branch, nil
}

// resolveTarget is what a run tests: the branch named, else the HEAD of the caller's checkout, labelled with its
// branch, or as detached with the local branches at that commit.
func (c *Ci) resolveTarget(ctx context.Context, project string, branch string, from string) (ciTarget, error) {
	if branch != "" {
		return c.resolveBranch(ctx, project, branch)
	}
	sha, head, err := c.checkoutHead(ctx, project, from)
	if err != nil {
		return ciTarget{}, err
	}
	sha, tree, err := c.resolveRev(ctx, project, sha)
	if err != nil {
		return ciTarget{}, err
	}
	target := ciTarget{sha: sha, tree: tree, branch: head}
	if head != "" {
		return target, nil
	}
	target.detached = true
	if out, err := c.git(ctx, project, "for-each-ref", "--points-at", sha, "--format=%(refname:short)", "refs/heads"); err == nil && out != "" {
		target.heads = strings.Split(out, "\n")
	}
	return target, nil
}

// StatusFrom is `molten ci status`: Status on the HEAD of the caller's checkout when no revision is named, and for a
// code not run yet, why (#1713).
func (c *Ci) StatusFrom(dir string, rev string, from string) (CiCodeVerdict, error) {
	verdict, err := c.statusFrom(dir, rev, from)
	if err != nil {
		return verdict, err
	}
	if pipeline, perr := readCiPipeline(filepath.Clean(dir)); perr == nil {
		c.explainNotRun(filepath.Clean(dir), pipeline, &verdict)
	}
	return verdict, nil
}

func (c *Ci) statusFrom(dir string, rev string, from string) (CiCodeVerdict, error) {
	if rev != "" || from == "" {
		return c.Status(dir, rev)
	}
	if err := checkDir(dir); err != nil {
		return CiCodeVerdict{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), ciCommandTimeout)
	defer cancel()
	sha, _, err := c.checkoutHead(ctx, canonicalRunDir(dir), from)
	if err != nil {
		return CiCodeVerdict{}, err
	}
	return c.Status(dir, sha)
}

// Status is the CI's say on a revision's code.
func (c *Ci) Status(dir string, rev string) (CiCodeVerdict, error) {
	if err := checkDir(dir); err != nil {
		return CiCodeVerdict{}, err
	}
	dir = filepath.Clean(dir)
	pipeline, err := readCiPipeline(dir)
	if err != nil {
		return CiCodeVerdict{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), ciCommandTimeout)
	defer cancel()
	sha, tree, err := c.resolveRev(ctx, dir, rev)
	if err != nil {
		return CiCodeVerdict{}, err
	}
	branch := ""
	if usesBranch(pipeline.Ci) {
		branch = c.revBranch(ctx, dir, rev, sha)
	}
	verdicts := c.readVerdictsOf(dir, tree, sha, pipeline.Ci, branch)
	status, failed, missing := codeVerdict(pipeline.Ci.Jobs, verdicts)
	if active := c.activeRun(dir); active != nil {
		// #2762: a run whose record is over still holds the project while it gives back its places; it no longer runs.
		if rec, err := c.readRecord(dir, active.runId); err == nil && rec.Tree == tree && rec.Status == CiStateRunning && status != CiStateFailure {
			status = CiStateRunning
		}
	}
	return CiCodeVerdict{Sha: sha, Tree: tree, Status: status, Failed: failed, Missing: missing, Jobs: verdicts}, nil
}

// revBranch is the {branch} a run on rev would fill in, as branchOf does for a run: the branch rev names, else the one
// branch whose tip is sha, else the project's checked-out branch for HEAD.
func (c *Ci) revBranch(ctx context.Context, dir string, rev string, sha string) string {
	if rev == "" || rev == "HEAD" {
		return currentBranch(c.run, dir)
	}
	if _, err := c.git(ctx, dir, "show-ref", "--verify", "--quiet", "refs/heads/"+rev); err == nil {
		return rev
	}
	out, err := c.git(ctx, dir, "for-each-ref", "--points-at", sha, "--format=%(refname:short)", "refs/heads")
	if err != nil || out == "" || strings.Contains(out, "\n") {
		return ""
	}
	return out
}

// State lists the runs and the local branches with the CI's say on their code.
func (c *Ci) State(dir string) (CiState, error) {
	if err := checkDir(dir); err != nil {
		return CiState{}, err
	}
	dir = filepath.Clean(dir)
	state := CiState{Runs: c.runs(dir), Branches: []CiBranch{}}
	if active := c.activeRun(dir); active != nil {
		state.Running = active.runId
	}
	ctx, cancel := context.WithTimeout(context.Background(), ciCommandTimeout)
	defer cancel()
	state.Current, _ = c.git(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD")
	pipeline, _ := readCiPipeline(dir)
	out, err := c.git(ctx, dir, "for-each-ref", "--sort=-committerdate", "--count="+strconv.Itoa(maxCiBranches),
		"--format=%(refname:short)%09%(objectname)%09%(tree)%09%(committerdate:unix)", "refs/heads")
	if err != nil {
		return state, nil
	}
	var runningTree string
	if state.Running != "" {
		if rec, err := c.readRecord(dir, state.Running); err == nil {
			runningTree = rec.Tree
		}
	}
	for _, line := range strings.Split(out, "\n") {
		parts := strings.Split(line, "\t")
		if len(parts) != 4 {
			continue
		}
		date, _ := strconv.ParseInt(parts[3], 10, 64)
		branch := CiBranch{Name: parts[0], Sha: parts[1], Date: date * 1000, Verdict: CiVerdictMissing}
		if pipeline != nil {
			branch.Verdict, _, _ = codeVerdict(pipeline.Ci.Jobs, c.readVerdictsOf(dir, parts[2], parts[1], pipeline.Ci, parts[0]))
		}
		if parts[2] == runningTree && branch.Verdict != CiStateFailure {
			branch.Verdict = CiStateRunning
		}
		state.Branches = append(state.Branches, branch)
	}
	return state, nil
}

// Start begins a local CI run, after the trust rule; untrusted commands are returned for the user to review.
func (c *Ci) Start(req CiRunRequest) (CiRunResult, error) {
	return c.startAt(req, canonicalRunDir(req.Dir))
}

// A build has already captured its project before preparation. Keep that identity for nested CI without
// transferring its requested-path trust grant or changing where its CI records can be listed/cancelled.
func (c *Ci) startAt(req CiRunRequest, project string) (CiRunResult, error) {
	if err := checkDir(req.Dir); err != nil {
		return CiRunResult{}, err
	}
	dir := filepath.Clean(req.Dir)
	pipeline, err := readCiPipeline(project)
	if err != nil {
		return CiRunResult{}, err
	}
	overflow := projectOverflow(project, pipeline, c.gitQuery(project))
	if untrusted := untrustedCommands(c.trust, dir, pipeline, overflow); untrusted != nil {
		return CiRunResult{Untrusted: untrusted}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), ciCommandTimeout)
	defer cancel()
	target, err := c.resolveTarget(ctx, project, req.Branch, req.From)
	if err != nil {
		return CiRunResult{}, err
	}
	branch := ""
	if usesBranch(pipeline.Ci) {
		branch = c.branchOf(CiRunRecord{project: project, Dir: dir, Branch: target.branch, Detached: target.detached, Heads: target.heads})
	}
	verdicts := c.readVerdictsOf(dir, target.tree, target.sha, pipeline.Ci, branch)
	jobs := selectCiJobs(pipeline.Ci.Jobs, verdicts, req.Force, req.Only)
	if len(jobs) == 0 {
		return c.nothingToRun(req, project, pipeline, target, verdicts)
	}
	now := c.now()
	rec := CiRunRecord{
		project:   project,
		Id:        newRunId(now),
		Dir:       dir,
		Sha:       target.sha,
		Tree:      target.tree,
		Branch:    target.branch,
		Detached:  target.detached,
		Heads:     target.heads,
		Remote:    target.remote,
		LocalSha:  target.local,
		StartedAt: now.UnixMilli(),
		Status:    CiStateRunning,
		Force:     req.Force,
		Only:      req.Only,
	}
	if err := c.claim(dir, rec.Id); err != nil {
		// #2988: a run of the same branch on the same code is not stale: whoever asks to wait waits for it, then asks again
		// and reuses its verdicts.
		if wait := c.sameTreeRun(dir, target); wait != nil && req.WaitSameTree {
			return CiRunResult{Wait: wait}, nil
		}
		// #2989: a run whose branch moved on gives the project to the run of the new head.
		if !c.cancelStale(ctx, dir) {
			return CiRunResult{}, err
		}
		if err := c.claim(dir, rec.Id); err != nil {
			return CiRunResult{}, err
		}
	}
	if hook := c.claimedHook(); hook != nil {
		hook(rec.Id)
	}
	// #2988: read once the run holds the project, since the run it replaced or one that ended meanwhile may have left
	// verdicts on this tree: what is green now is reused, not run again. The places are chosen for that list.
	verdicts = c.readVerdictsOf(dir, target.tree, target.sha, pipeline.Ci, branch)
	jobs = selectCiJobs(pipeline.Ci.Jobs, verdicts, req.Force, req.Only)
	if len(jobs) == 0 {
		c.release(dir, rec.Id)
		return c.nothingToRun(req, project, pipeline, target, verdicts)
	}
	ask := slotAsk{developer: req.Developer, ask: req.Ask, answer: req.Place, nested: req.Nested, carried: req.carried}
	// #2980: a job that overflows while this computer is loaded waits for no place, so a run made only of them asks nothing.
	places := c.placeJobs(ctx, ciPlaceAsk{project: project, overflow: overflow, sha: target.sha, ask: ask, here: req.Here, build: req.build,
		runners: runnerLabels(molten.DeclaredRunners(project, pipeline))}, jobs)
	if countRemote(places) < len(jobs) {
		if busy := askBusy(c.slots, ask); busy != nil {
			c.release(dir, rec.Id)
			return CiRunResult{Busy: busy}, nil
		}
	}
	rec.Jobs = runJobRecords(pipeline.Ci.Jobs, req.Only, jobs, verdicts)
	for i := range rec.Jobs {
		if place, ok := places[rec.Jobs[i].Name]; ok && !rec.Jobs[i].Reused {
			rec.Jobs[i].Place, rec.Jobs[i].Why, rec.Jobs[i].WhyText = place.place, place.why, place.text
		}
	}
	// Posted once the run holds the project, and waited for as carryOver does: the run's record tells what GitHub refused.
	// #2980: only the jobs that publish their status, the manifest's required ones included. #2988: none for a run that
	// was cancelled before it started (its branch moved on, or the developer stopped it).
	if notes := reusedNotes(rec, publishingJobs(project, pipeline, pipeline.Ci.Jobs), verdicts); len(notes) > 0 && !c.checkCancelled(dir) {
		_, rec.Unposted, rec.UnpostedError = c.postGreen(project, rec.Sha, notes)
	}
	if err := c.writeRecord(rec); err != nil {
		c.release(dir, rec.Id)
		return CiRunResult{}, err
	}
	c.prune(dir)
	c.emit(rec)
	go c.execute(rec, pipeline, jobs, ask)
	return CiRunResult{Run: &rec}, nil
}

func (c *Ci) claimedHook() func(string) {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.claimed
}

func (c *Ci) setClaimedHook(hook func(string)) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.claimed = hook
}

// sameTreeRun is the project's run in progress when it tests the target's branch on the target's code tree (#2988): a
// rebase or a re-push that changed no file, which does not make that run stale. Nil otherwise.
func (c *Ci) sameTreeRun(dir string, target ciTarget) *CiWait {
	active := c.activeRun(dir)
	if active == nil {
		return nil
	}
	rec, err := c.readRecord(dir, active.runId)
	// Whatever its record says: a run that ended still holds the project while it gives back its places.
	if err != nil || rec.Tree != target.tree || rec.Detached || target.detached || rec.Branch == "" || rec.Branch != target.branch {
		return nil
	}
	return &CiWait{
		RunId:    rec.Id,
		Sha:      rec.Sha,
		Line:     fmt.Sprintf("waiting for local CI %s on %s, same tree: its green jobs will be reused", rec.Id, shortSha(rec.Sha)),
		LineText: uimsg.Make("mission.ci.waitSameTree", "run", rec.Id, "commit", shortSha(rec.Sha)),
	}
}

// nothingToRun answers a run whose jobs are all green on its code already.
func (c *Ci) nothingToRun(req CiRunRequest, project string, pipeline *molten.Pipeline, target ciTarget, verdicts map[string]CiVerdict) (CiRunResult, error) {
	if len(req.Only) > 0 && !declaresAnyJob(pipeline.Ci.Jobs, req.Only) {
		only := strings.Join(req.Only, ", ")
		return CiRunResult{}, uimsg.Errorf(uimsg.Make("mission.ci.noneOfJobs", "jobs", only), "the pipeline declares none of the jobs %s", only)
	}
	// #2949: the code is green, so there is nothing to run; what a pipeline that posts statuses lacks is the
	// statuses on this commit, which a rebase that kept the code did not carry.
	// #2980: the statuses a first run publishes, the manifest's required ones included.
	if carried := publishingJobs(project, pipeline, onlyJobs(pipeline.Ci.Jobs, req.Only)); len(carried) > 0 {
		return CiRunResult{Carried: c.carryOver(project, target, carried, verdicts)}, nil
	}
	return CiRunResult{}, uimsg.Errorf(uimsg.Make("mission.ci.alreadyGreen"), "the local CI is already green on this code: choose Run all again to run it anyway")
}

// runJobRecords lists a run's jobs in pipeline order (#2988): those it runs, queued, and the jobs asked for that are green
// already on its tree, done and reused, so the run's summary and the panel's history say what was not redone. A reused
// job names the commit its verdict was made on when the verdict kept it.
func runJobRecords(pipelineJobs []molten.PipelineJob, only []string, run []molten.PipelineJob, verdicts map[string]CiVerdict) []CiJobRecord {
	var rtn []CiJobRecord
	for _, job := range pipelineJobs {
		record := CiJobRecord{Name: job.Name, Title: job.Title, Lane: job.Lane, Status: CiStateQueued}
		if !slices.ContainsFunc(run, func(j molten.PipelineJob) bool { return j.Name == job.Name }) {
			verdict := verdicts[job.Name]
			if (len(only) > 0 && !slices.Contains(only, job.Name)) || verdict.Status != CiStateSuccess {
				continue
			}
			record.Status, record.Reused, record.ReusedFrom = CiStateSuccess, true, verdict.Sha
		}
		rtn = append(rtn, record)
	}
	return rtn
}

// reusedNotes maps each reused job of a run that publishes its status to the description of that status: where its verdict
// was made, and on which commit when the verdict kept it.
func reusedNotes(rec CiRunRecord, publishing []molten.PipelineJob, verdicts map[string]CiVerdict) map[string]string {
	rtn := map[string]string{}
	for _, job := range rec.Jobs {
		if job.Reused && slices.ContainsFunc(publishing, func(p molten.PipelineJob) bool { return p.Name == job.Name }) {
			rtn[job.Name] = carriedNoteOf(verdicts[job.Name], job.ReusedFrom, rec.Sha)
		}
	}
	return rtn
}

// postGreen posts success as the local-<job> status of each job on sha, in parallel, and waits for GitHub's answers: whoever
// asked reads the statuses as there once it returns. notes maps each job to its status's description.
func (c *Ci) postGreen(project string, sha string, notes map[string]string) ([]string, []string, string) {
	posted, unposted := []string{}, []string(nil)
	lastErr := ""
	var lock sync.Mutex
	var wg sync.WaitGroup
	for name, note := range notes {
		wg.Add(1)
		go func(name string, note string) {
			defer func() {
				panichandler.PanicHandler("molten:mission:ci:carry", recover())
			}()
			defer wg.Done()
			err := c.postStatus(project, sha, name, "success", note)
			lock.Lock()
			defer lock.Unlock()
			if err != nil {
				unposted = append(unposted, name)
				lastErr = err.Error()
				return
			}
			posted = append(posted, name)
		}(name, note)
	}
	wg.Wait()
	slices.Sort(posted)
	slices.Sort(unposted)
	return posted, unposted, lastErr
}

func (c *Ci) claim(dir string, runId string) error {
	c.lock.Lock()
	defer c.lock.Unlock()
	key := projectKey(dir)
	if running := c.active[key]; running != nil {
		return uimsg.Errorf(uimsg.Make("mission.ci.inProgress", "run", running.runId), "a local CI run is in progress (%s)", running.runId)
	}
	ctx, stop := context.WithCancel(context.Background())
	c.active[key] = &ciActive{runId: runId, pids: map[string]int{}, ctx: ctx, stop: stop, done: make(chan struct{})}
	return nil
}

func (c *Ci) release(dir string, runId string) {
	c.lock.Lock()
	defer c.lock.Unlock()
	key := projectKey(dir)
	if running := c.active[key]; running != nil && running.runId == runId {
		running.stop()
		delete(c.active, key)
		close(running.done)
	}
}

// runContext ends when the project's run is cancelled or over.
func (c *Ci) runContext(dir string) context.Context {
	c.lock.Lock()
	defer c.lock.Unlock()
	if running := c.active[projectKey(dir)]; running != nil {
		return running.ctx
	}
	ctx, stop := context.WithCancel(context.Background())
	stop()
	return ctx
}

func (c *Ci) setPid(dir string, job string, pid int) bool {
	c.lock.Lock()
	defer c.lock.Unlock()
	running := c.active[projectKey(dir)]
	if running == nil || running.cancelled {
		return false
	}
	running.pids[job] = pid
	return true
}

func (c *Ci) checkCancelled(dir string) bool {
	c.lock.Lock()
	defer c.lock.Unlock()
	running := c.active[projectKey(dir)]
	return running != nil && running.cancelled
}

// Cancel stops the project's running local CI: the developer's cancel.
func (c *Ci) Cancel(dir string, runId string) error {
	return c.cancelWith(dir, runId, cancelledByDeveloper())
}

// cancelWith stops the project's running local CI for a reason; a run cancelled already keeps its first one.
func (c *Ci) cancelWith(dir string, runId string, reason ciCancelReason) error {
	if err := checkCiRunId(runId); err != nil {
		return err
	}
	dir = filepath.Clean(dir)
	var pids []int
	err := func() error {
		c.lock.Lock()
		defer c.lock.Unlock()
		running := c.active[projectKey(dir)]
		if running == nil || running.runId != runId {
			return uimsg.Errorf(uimsg.Make("mission.ci.notRunning"), "this local CI run is not running")
		}
		if !running.cancelled {
			running.reason = reason
		}
		running.cancelled = true
		running.stop()
		for _, pid := range running.pids {
			pids = append(pids, pid)
		}
		return nil
	}()
	if err != nil {
		return err
	}
	for _, pid := range pids {
		stopRunGroup(pid)
	}
	return nil
}

func (c *Ci) emit(rec CiRunRecord) {
	if c.publish != nil {
		c.publish(rec)
	}
}

// One record shared by the lanes, written whole after every change. rec is read and written under lock only: what leaves it
// is a copy with jobs of its own (#3099).
type ciRunProgress struct {
	lock sync.Mutex
	rec  CiRunRecord
	ci   *Ci
}

// withOwnJobs is rec with a jobs array of its own. A change writes the progress's jobs in place, so a record that shares
// them (the run's own rec, one returned or emitted, which the event keeps) is read while a lane writes it. Within a job,
// Remote and the pointers are replaced by a change, never written through, so they may be shared.
func (rec CiRunRecord) withOwnJobs() CiRunRecord {
	rec.Jobs = slices.Clone(rec.Jobs)
	return rec
}

func makeCiRunProgress(c *Ci, rec CiRunRecord) *ciRunProgress {
	return &ciRunProgress{rec: rec.withOwnJobs(), ci: c}
}

func (p *ciRunProgress) update(change func(rec *CiRunRecord)) CiRunRecord {
	p.lock.Lock()
	defer p.lock.Unlock()
	change(&p.rec)
	rec := p.rec.withOwnJobs()
	p.ci.writeRecord(rec)
	p.ci.emit(rec)
	return rec
}

func (p *ciRunProgress) setJob(name string, change func(job *CiJobRecord)) CiRunRecord {
	return p.setJobs([]string{name}, change)
}

// setJobs changes several jobs of the run in one write.
func (p *ciRunProgress) setJobs(names []string, change func(job *CiJobRecord)) CiRunRecord {
	return p.update(func(rec *CiRunRecord) {
		for i := range rec.Jobs {
			if slices.Contains(names, rec.Jobs[i].Name) {
				change(&rec.Jobs[i])
			}
		}
	})
}

// job is the run's record of one job as it is now.
func (p *ciRunProgress) job(name string) CiJobRecord {
	p.lock.Lock()
	defer p.lock.Unlock()
	return jobRecordOf(p.rec, name)
}

// failLane: the worktree a job given back from the remote CI needs could not be prepared (#2980). Its jobs are red, and
// the run says why.
func (c *Ci) failLane(progress *ciRunProgress, dir string, lane []molten.PipelineJob, err error) {
	names := make([]string, 0, len(lane))
	for _, job := range lane {
		names = append(names, job.Name)
	}
	finished := c.now().UnixMilli()
	status := CiStateFailure
	if c.checkCancelled(dir) {
		status = CiStateCancelled
	}
	progress.update(func(r *CiRunRecord) {
		r.Error = err.Error()
		r.ErrorText = uimsg.TextOf(err)
		for i := range r.Jobs {
			if slices.Contains(names, r.Jobs[i].Name) {
				r.Jobs[i].Status = status
				r.Jobs[i].FinishedAt = finished
			}
		}
	})
}

// heartbeat writes the run's record every ciHeartbeat until stopped, so a long job still leaves a recent sign of life.
func (c *Ci) heartbeat(progress *ciRunProgress) func() {
	done := make(chan struct{})
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		defer func() {
			panichandler.PanicHandler("molten:mission:ci:heartbeat", recover())
		}()
		ticker := time.NewTicker(ciHeartbeat)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				progress.update(func(r *CiRunRecord) { r.SeenAt = c.now().UnixMilli() })
			}
		}
	}()
	var once sync.Once
	// Waits for the beat to end: the run's release must come after its last write.
	return func() {
		once.Do(func() { close(done) })
		<-stopped
	}
}

func (c *Ci) execute(rec CiRunRecord, pipeline *molten.Pipeline, jobs []molten.PipelineJob, ask slotAsk) {
	defer func() {
		panichandler.PanicHandler("molten:mission:ci", recover())
	}()
	defer c.release(rec.Dir, rec.Id)
	progress := makeCiRunProgress(c, rec)
	stopBeat := c.heartbeat(progress)
	defer stopBeat()
	stopWatch := c.watchHead(rec)
	defer stopWatch()
	// Registered after the release: the run's places go back before it reads as over, so that whoever waits for the end of
	// the run finds them free.
	slots := c.openLaneSlots(c.runContext(rec.Dir), rec, ask)
	if slots != nil {
		defer slots.close()
	}
	load := c.watchLoad()
	// #2980: the jobs that start remote need no worktree; one that comes back here prepares it then, once.
	local, remote := splitByPlace(rec, jobs)
	tree := sync.OnceValues(func() (string, error) { return c.prepare(rec, pipeline) })
	if len(local) > 0 {
		if _, err := tree(); err != nil {
			progress.update(func(r *CiRunRecord) {
				r.Status = CiStateFailure
				if c.checkCancelled(rec.Dir) {
					r.Status = CiStateCancelled
					c.cancelReason(rec.Dir).fill(r)
				}
				r.Error = err.Error()
				r.ErrorText = uimsg.TextOf(err)
				r.FinishedAt = c.now().UnixMilli()
				// #2988: a reused job did not run here, so its verdict stands.
				for i := range r.Jobs {
					if !r.Jobs[i].Reused {
						r.Jobs[i].Status = CiStateCancelled
					}
				}
			})
			return
		}
	}
	statuses := ciStatusJobs(rec.executionProject(), pipeline)
	var wg sync.WaitGroup
	var gates ciLaneGates
	runLane := func(lane []molten.PipelineJob) {
		gate := gates.of(ciLaneKey(lane[0]))
		waited := false
		stopped := gate.enter(lane[0].Name, func(running string) {
			waited = true
			line := "waiting for " + running + ", which runs in its lane"
			for _, job := range lane {
				progress.setJob(job.Name, func(j *CiJobRecord) {
					j.Wait, j.WaitText = line, uimsg.Make("mission.ci.overflow.waitLane", "job", running)
				})
			}
		})
		defer func() { gate.leave(stopped) }()
		if waited {
			for _, job := range lane {
				progress.setJob(job.Name, func(j *CiJobRecord) { j.Wait, j.WaitText = "", nil })
			}
		}
		if stopped {
			for _, job := range lane {
				progress.setJob(job.Name, func(j *CiJobRecord) { j.Status = CiStateCancelled })
			}
			return
		}
		place, err := c.takeLane(progress, slots, lane)
		if err != nil {
			for _, job := range lane {
				progress.setJob(job.Name, func(j *CiJobRecord) { j.Status = CiStateCancelled })
			}
			return
		}
		defer slots.give(place)
		dir, err := tree()
		if err != nil {
			c.failLane(progress, rec.Dir, lane, err)
			stopped = true
			return
		}
		for _, job := range lane {
			if stopped || c.checkCancelled(rec.Dir) {
				progress.setJob(job.Name, func(j *CiJobRecord) { j.Status = CiStateCancelled })
				continue
			}
			gate.runs(job.Name)
			status := c.runJob(progress, rec, dir, job, pipeline.Ci.Prepare, statuses(job.Name), place.run())
			load.look()
			stopped = status != CiStateSuccess
		}
	}
	startLane := func(lane []molten.PipelineJob) {
		wg.Add(1)
		go func() {
			defer func() {
				panichandler.PanicHandler("molten:mission:ci:lane", recover())
			}()
			defer wg.Done()
			runLane(lane)
		}()
	}
	for _, lane := range ciLanes(local) {
		startLane(lane)
	}
	if len(remote) > 0 {
		wg.Add(1)
		go func() {
			defer func() {
				panichandler.PanicHandler("molten:mission:ci:remote", recover())
			}()
			defer wg.Done()
			// The jobs given back to this computer together run by lane: a lane's jobs still run in order and stop at the
			// first that fails.
			c.followRemote(progress, rec, pipeline.Ci.Prepare, remote, statuses, runnerLabels(molten.DeclaredRunners(rec.executionProject(), pipeline)), func(back []molten.PipelineJob) {
				for _, lane := range ciLanes(back) {
					startLane(lane)
				}
			})
		}()
	}
	wg.Wait()
	load.finish(progress)
	progress.update(func(r *CiRunRecord) {
		r.FinishedAt = c.now().UnixMilli()
		r.Status = runOutcome(r.Jobs, c.checkCancelled(rec.Dir))
		if r.Status == CiStateCancelled {
			c.cancelReason(rec.Dir).fill(r)
		}
	})
}

// runOutcome is a finished run's state: green only when every job is green (#2980: a job left without a verdict is not),
// red when one failed or one never ended, cancelled when the run was.
func runOutcome(jobs []CiJobRecord, cancelled bool) string {
	green, failed := true, false
	for _, job := range jobs {
		green = green && job.Status == CiStateSuccess
		failed = failed || job.Status == CiStateFailure
	}
	switch {
	case failed:
		return CiStateFailure
	case cancelled:
		return CiStateCancelled
	case green:
		return CiStateSuccess
	}
	return CiStateFailure
}

// prepare moves the CI's worktree to the run's commit (created once; ignored files are kept so builds stay
// incremental), then runs ci.prepare.
func (c *Ci) prepare(rec CiRunRecord, pipeline *molten.Pipeline) (string, error) {
	logFile, err := os.OpenFile(filepath.Join(c.runDir(rec.Dir, rec.Id), ciPrepareLog+".log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		return "", err
	}
	defer logFile.Close()
	ctx, cancel := context.WithTimeout(context.Background(), ciCommandTimeout)
	defer cancel()
	tree := c.worktreeDir(rec.Dir)
	step := func(dir string, args ...string) error {
		fmt.Fprintf(logFile, "$ git %s\n", strings.Join(args, " "))
		out, err := c.run(ctx, dir, "git", args...)
		logFile.Write(out)
		if err != nil {
			fmt.Fprintf(logFile, "%v\n", err)
		}
		return err
	}
	// A .git file whose .git/worktrees/<name> was pruned still stats fine, but every checkout in it fails.
	_, statErr := os.Stat(filepath.Join(tree, ".git"))
	if statErr == nil {
		_, statErr = c.run(ctx, tree, "git", "rev-parse", "--git-dir")
	}
	if statErr != nil {
		os.RemoveAll(tree)
		step(rec.executionProject(), "worktree", "prune")
		if err := os.MkdirAll(filepath.Dir(tree), 0700); err != nil {
			return "", err
		}
		if err := step(rec.executionProject(), "worktree", "add", "--detach", "--force", tree, rec.Sha); err != nil {
			return "", uimsg.Errorf(uimsg.Make("mission.ci.worktreeCreate", "detail", err.Error()), "the CI worktree could not be created: %w", err)
		}
	} else {
		if err := step(tree, "checkout", "--detach", "--force", rec.Sha); err != nil {
			return "", uimsg.Errorf(uimsg.Make("mission.ci.worktreeMove", "commit", shortSha(rec.Sha), "detail", err.Error()), "the CI worktree could not move to %s: %w", shortSha(rec.Sha), err)
		}
		if err := step(tree, "clean", "-fdq"); err != nil {
			return "", uimsg.Errorf(uimsg.Make("mission.ci.worktreeClean", "detail", err.Error()), "the CI worktree could not be cleaned: %w", err)
		}
	}
	if pipeline.Ci.Prepare == nil {
		return tree, nil
	}
	prepare := *pipeline.Ci.Prepare
	prepare.Run, err = expandCommand(prepare.Run, CommandVars{Branch: c.branchOf(rec)})
	if err != nil {
		fmt.Fprintf(logFile, "%v\n", err)
		return "", err
	}
	fmt.Fprintf(logFile, "$ %s\n", prepare.Run)
	exit, err := c.runCommand(rec.Dir, ciPrepareLog, filepath.Join(tree, prepare.Cwd), prepare.Run, prepare.Env, logFile, jobRun{})
	if err != nil {
		return "", err
	}
	if exit != 0 {
		return "", uimsg.Errorf(uimsg.Make("mission.ci.prepareFailed", "exit", strconv.Itoa(exit)), "ci.prepare failed (exit %d): the end of prepare.log says why", exit)
	}
	return tree, nil
}

func checkCiRunId(runId string) error {
	if runId == "" || strings.ContainsAny(runId, `/\`) || strings.Contains(runId, "..") {
		return fmt.Errorf("invalid run id %q", runId)
	}
	return nil
}

func shortSha(sha string) string {
	if len(sha) > 7 {
		return sha[:7]
	}
	return sha
}

func ciJobEnv(extra map[string]string) []string {
	var env []string
	for _, kv := range stepEnv() {
		if strings.HasPrefix(kv, "NO_COLOR=") || strings.HasPrefix(kv, "CI=") {
			continue
		}
		env = append(env, kv)
	}
	env = append(env, "FORCE_COLOR=1", "CLICOLOR_FORCE=1", "CARGO_TERM_COLOR=always")
	for k, v := range extra {
		env = append(env, k+"="+v)
	}
	return env
}

// runCommand runs one command in its own process group, so cancelling stops everything it started. A command that runs in a
// heavy-work place (#2768) gets its width, runs politer than the developer's own apps and stops with wavesrv where the system
// can.
func (c *Ci) runCommand(projectDir string, name string, cwd string, run string, env map[string]string, out *os.File, in jobRun) (int, error) {
	cmd := exec.Command("/bin/sh", "-c", run)
	cmd.Dir = cwd
	cmd.Stdout = out
	cmd.Stderr = out
	cmd.Stdin = nil
	detachRun(cmd)
	in.prepare(cmd, ciJobEnv(env))
	defer in.pinThread()()
	if err := cmd.Start(); err != nil {
		return -1, fmt.Errorf("starting %s: %w", name, err)
	}
	in.started(cmd.Process.Pid)
	if !c.setPid(projectDir, name, cmd.Process.Pid) {
		stopRunGroup(cmd.Process.Pid)
	}
	err := cmd.Wait()
	if err == nil {
		return 0, nil
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return exitErr.ExitCode(), nil
	}
	return -1, err
}

// runJob reads the run's fixed fields from rec, never from the shared progress record the lanes write.
func (c *Ci) runJob(progress *ciRunProgress, rec CiRunRecord, tree string, job molten.PipelineJob, prepare *molten.PipelineCommand, statuses bool, in jobRun) string {
	branch := c.branchOf(rec)
	started := c.now()
	progress.setJob(job.Name, func(j *CiJobRecord) {
		j.Status = CiStateRunning
		j.StartedAt = started.UnixMilli()
	})
	if statuses {
		go c.publishStatus(rec.executionProject(), rec.Sha, job.Name, "pending", "running "+ciPublishScopeNote+"…")
	}
	status := CiStateFailure
	var exitCode *int
	logFile, err := os.OpenFile(filepath.Join(c.runDir(rec.Dir, rec.Id), job.Name+".log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err == nil {
		exit := 1
		command, runErr := expandCommand(job.Run, CommandVars{Branch: branch})
		if runErr == nil {
			fmt.Fprintf(logFile, "$ %s\n", command)
			exit, runErr = c.runCommand(rec.Dir, job.Name, filepath.Join(tree, job.Cwd), command, job.Env, logFile, in)
		}
		if runErr != nil {
			fmt.Fprintf(logFile, "%v\n", runErr)
		}
		logFile.Close()
		exitCode = &exit
		if runErr == nil && exit == 0 {
			status = CiStateSuccess
		}
	}
	if c.checkCancelled(rec.Dir) && status != CiStateSuccess {
		status = CiStateCancelled
	}
	finished := c.now()
	after := progress.setJob(job.Name, func(j *CiJobRecord) {
		j.Status = status
		j.FinishedAt = finished.UnixMilli()
		j.Exit = exitCode
	})
	if status != CiStateCancelled {
		done := jobRecordOf(after, job.Name)
		c.writeVerdict(rec.Dir, rec.Sha, rec.Tree, job.Name, CiVerdict{Status: status, RunId: rec.Id, FinishedAt: finished.UnixMilli(), Hash: jobHash(job, prepare, branch),
			Sha: rec.Sha, Place: CiPlaceLocal, Why: done.Why, WhyText: done.WhyText})
	}
	// #2989: a cancelled run posts no status on its commit, not even for a job that ended green just as it stopped (its
	// verdict is still kept for the code): its branch may have moved on, and nobody merges the old head.
	if statuses && status != CiStateCancelled && !c.checkCancelled(rec.Dir) {
		took := finished.Sub(started).Round(time.Second)
		state, description := "success", fmt.Sprintf("%s %s", took, ciPublishScopeNote)
		if status == CiStateFailure {
			state, description = "failure", fmt.Sprintf("failed after %s %s", took, ciPublishScopeNote)
		}
		go c.publishStatus(rec.executionProject(), rec.Sha, job.Name, state, description)
	}
	return status
}

// publishStatus sets the commit status local-<job> through the user's gh; a commit not on GitHub yet is skipped.
func (c *Ci) publishStatus(dir string, sha string, job string, state string, description string) {
	defer func() {
		panichandler.PanicHandler("molten:mission:ci:status", recover())
	}()
	c.postStatus(dir, sha, job, state, description)
}

func (c *Ci) postStatus(dir string, sha string, job string, state string, description string) error {
	ctx, cancel := context.WithTimeout(context.Background(), ciStatusesTimeout)
	defer cancel()
	// #2980: the repository written to is origin's in the repository's own configuration, and the note fits GitHub's limit.
	args := []string{"api", "-X", "POST", "repos/{owner}/{repo}/statuses/" + sha,
		"-f", "state=" + state, "-f", "context=local-" + job, "-f", "description=" + statusNote(description)}
	_, err := c.run(ctx, dir, "gh", ghRepoArgs(c.pinnedRepo(ctx, dir), args)...)
	if err != nil {
		log.Printf("molten: local CI status local-%s for %s not published: %v\n", job, shortSha(sha), err)
	}
	return err
}

// carriedNote is the description of a status carried over to sha from the commit the code passed on (#2988): that
// commit when the verdict kept it, else the tree alone, never a commit that may be another job's.
func carriedNote(from string, sha string) string {
	switch from {
	case "":
		return "green on the same tree " + ciPublishScopeNote
	case sha:
		return "already green on this commit " + ciPublishScopeNote
	}
	return fmt.Sprintf("reused from %s, same tree, %s", shortSha(from), ciPublishScopeNote)
}

// greenFrom maps each job green in verdicts to the commit its verdict was made on.
func greenFrom(jobs []molten.PipelineJob, verdicts map[string]CiVerdict) map[string]string {
	rtn := map[string]string{}
	for _, job := range jobs {
		if verdicts[job.Name].Status == CiStateSuccess {
			rtn[job.Name] = verdicts[job.Name].Sha
		}
	}
	return rtn
}

// sameSource is the one commit every job's verdict was made on, "" when they differ or one is unknown.
func sameSource(from map[string]string) string {
	source, first := "", true
	for _, sha := range from {
		if sha == "" || (!first && sha != source) {
			return ""
		}
		source, first = sha, false
	}
	return source
}

// carryOver publishes every job green on the target's code as its local-<job> status on the target's commit, and waits
// for GitHub's answers: whoever asked (`molten ci run`, the merge queue) reads the statuses as there once it returns.
func (c *Ci) carryOver(project string, target ciTarget, jobs []molten.PipelineJob, verdicts map[string]CiVerdict) *CiCarried {
	from := greenFrom(jobs, verdicts)
	carried := &CiCarried{Sha: target.sha, From: sameSource(from), Remote: target.remote, LocalSha: target.local}
	notes := map[string]string{}
	for name, source := range from {
		notes[name] = carriedNoteOf(verdicts[name], source, target.sha)
	}
	carried.Jobs, carried.Unposted, carried.Error = c.postGreen(project, target.sha, notes)
	return carried
}

// ReadLog returns a job's log (or the preparation's, job "prepare") from a byte offset.
func (c *Ci) ReadLog(dir string, runId string, job string, from int64) (LogChunk, error) {
	if err := checkCiRunId(runId); err != nil {
		return LogChunk{}, err
	}
	if job == "" || strings.ContainsAny(job, `/\`) || strings.Contains(job, "..") {
		return LogChunk{}, fmt.Errorf("invalid job %q", job)
	}
	file, err := os.Open(filepath.Join(c.runDir(filepath.Clean(dir), runId), job+".log"))
	if err != nil {
		if os.IsNotExist(err) {
			return LogChunk{Text: "", Size: 0}, nil
		}
		return LogChunk{}, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return LogChunk{}, err
	}
	size := info.Size()
	if from < 0 || from > size {
		from = 0
	}
	if size-from > maxLogRead {
		size = from + maxLogRead
	}
	buf := make([]byte, size-from)
	n, _ := file.ReadAt(buf, from)
	return LogChunk{Text: string(buf[:n]), Size: from + int64(n)}, nil
}

var commitIdRegex = regexp.MustCompile(`^[0-9a-f]{7,64}$`)

// branchOf is the branch a CI run tests, for {branch}: the one asked for, or else the project's checked-out branch
// (a build verifies a bare commit).
func (c *Ci) branchOf(rec CiRunRecord) string {
	if rec.Branch != "" && rec.Branch != "HEAD" && !commitIdRegex.MatchString(rec.Branch) {
		return rec.Branch
	}
	if rec.Detached {
		if len(rec.Heads) == 1 {
			return rec.Heads[0]
		}
		return ""
	}
	return currentBranch(c.run, rec.executionProject())
}

func (rec CiRunRecord) executionProject() string {
	if rec.project != "" {
		return rec.project
	}
	return canonicalRunDir(rec.Dir)
}
