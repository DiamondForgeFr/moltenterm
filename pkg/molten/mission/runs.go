// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// Runs of a project's declared commands (DS-MC-005): MoltenTerm starts them in the project folder, in a session of
// their own (a build goes on if MoltenTerm restarts), keeps each run's log and state under
// <data>/molten/runs/<project>/<run>/, and follows the log for the phases a step announces (`▶ phase: <name>`, as in
// Notulia). A separate supervisor record supplies the exit code.

const (
	RunKindBuild = "build"
	// A project-specific adapter step (FR-MC-007), shown in its panel section.
	RunKindStep = "step"
	// The sync of a stale dependency (FR-MC-030), run by Groups.Sync.
	RunKindSync = "sync"

	RunStateRunning   = "running"
	RunStateSuccess   = "success"
	RunStateFailure   = "failure"
	RunStateCancelled = "cancelled"
	// The run's process is gone without an exit code (the machine slept or restarted, the log was cut).
	RunStateLost = "lost"

	RunFileName = "run.json"
	LogFileName = "output.log"

	maxRunsPerProject = 20
	maxLogRead        = 256 << 10
	runPollInterval   = 700 * time.Millisecond
)

type RunRecord struct {
	// Runtime storage identity stays stable if the requested symlink is retargeted. The folder's project.json
	// persists it across restarts; Dir remains the user's requested path in the API and work listings.
	project    string
	Id         string   `json:"id"`
	Dir        string   `json:"dir"`
	Kind       string   `json:"kind"`
	StepId     string   `json:"stepid"`
	Title      string   `json:"title,omitempty"`
	Command    string   `json:"command"`
	Cwd        string   `json:"cwd,omitempty"`
	Artifact   string   `json:"artifact,omitempty"`
	Pid        int      `json:"pid,omitempty"`
	StartedAt  int64    `json:"startedat"`
	FinishedAt int64    `json:"finishedat,omitempty"`
	State      string   `json:"state"`
	Exit       *int     `json:"exit,omitempty"`
	Phases     []string `json:"phases"`
	// When each phase marker was first seen (Unix ms), in step with Phases: the overview's band measures the phase a
	// build is in against the same phase of the build before (#2188).
	PhaseAt   []int64 `json:"phaseat,omitempty"`
	Cancelled bool    `json:"cancelled,omitempty"`
	// A build's commit, built in a worktree of its own, and its kind (gold, rc).
	Commit    string `json:"commit,omitempty"`
	BuildKind string `json:"buildkind,omitempty"`
	// The release a release step belongs to.
	Tag string `json:"tag,omitempty"`
	// A sync's source, its watched branch (Commit is that branch's tip), and once it ended with exit 0 whether its
	// output changed, with the files.
	Source  string   `json:"source,omitempty"`
	Branch  string   `json:"branch,omitempty"`
	Outcome string   `json:"outcome,omitempty"`
	Changed []string `json:"changed,omitempty"`
	// Still fetching, verifying or preparing in wavesrv: there is no process to follow yet.
	Preparing bool `json:"preparing,omitempty"`
	// Why a build stopped when a time limit or the developer stopped it (#2273), for its log, its row and its
	// notification; empty when its log alone says why.
	Stopped     string      `json:"stopped,omitempty"`
	StoppedText *uimsg.Text `json:"stoppedtext,omitempty"`
	// How a build's commit is verified (#2277), for its row; nil until the Verify phase starts.
	Verify *BuildVerify `json:"verify,omitempty"`
	// Its end was told in the notification center (FR-MC-014).
	Told bool `json:"told,omitempty"`
	// Closed by the user once it no longer runs: a build's card leaves the Project tab, a step's log stays hidden, until
	// the next run.
	Closed  bool  `json:"closed,omitempty"`
	LogSize int64 `json:"logsize"`
}

type RunRequest struct {
	Dir     string `json:"dir"`
	Kind    string `json:"kind"`
	Id      string `json:"id"`
	Version string `json:"version,omitempty"`
	// Ask: the window asks the developer before a build that would wait for a heavy-work place (#2768), instead of queuing
	// it; Place is the answer (SlotFirst or SlotAnyway).
	Ask   bool   `json:"ask,omitempty"`
	Place string `json:"place,omitempty"`
	// A build's source (FR-REL-009): BuildSourceLine, BuildSourceTrunk, or empty for the one kept for the project (the line
	// while one is open).
	Source string `json:"source,omitempty"`
	// A gold for a release: the version (X.Y.Z) whose milestone is frozen at the commit the build verified, and builds from
	// the line the freeze creates; Commit is the trunk's head the developer confirmed. The route refuses it from a terminal.
	Freeze string `json:"freeze,omitempty"`
	Commit string `json:"commit,omitempty"`
	// Developer: a window started the run. The route sets it, never the request: a terminal's build is an agent's.
	Developer bool `json:"-"`
}

type RunResult struct {
	Run       *RunRecord     `json:"run,omitempty"`
	Untrusted *UntrustedInfo `json:"untrusted,omitempty"`
	// A manual release step's check failed (#1095): nothing is recorded until it is confirmed anyway.
	Unproved *ManualCheckFailure `json:"unproved,omitempty"`
	// Busy: every place is taken and the window asks the developer what to do, nothing started (#2768).
	Busy *SlotBusy `json:"busy,omitempty"`
}

type LogChunk struct {
	Text string `json:"text"`
	Size int64  `json:"size"`
}

type Runs struct {
	recordLocks    sync.Map
	lock           sync.Mutex
	admitting      map[admissionKey]*runAdmission
	projectStorage map[string][]string
	baseDir        string
	trust          *TrustStore
	publish        func(RunRecord)
	now            func() time.Time
	watching       map[string]bool
	preparing      map[string]bool
	// Cancels asked while a build is being prepared; the preparation alone writes its record meanwhile.
	cancelAsked map[string]bool
	// Builds whose developer chose to verify here instead of waiting for GitHub's CI (#2277).
	verifyHere map[string]bool
	// The system builds are made for, as Go names it; empty is the running one. Tests set it.
	goos   string
	git    Runner
	ci     *Ci
	notify func(RunRecord, molten.NotificationInput)
	told   map[string]bool
	// agentEnv tells a step the project's coding agent (agentchoice.EnvVar), for the release notes (#845).
	agentEnv func(dir string) []string
	// Branch cleaning removes MoltenTerm's worktrees of merged pull requests (#906) through the close-worktree path; the
	// data folder tells which worktrees are MoltenTerm's.
	worktrees *Worktrees
	dataDir   string
	// treeCwds reads the live processes' current folders (#1028): a worktree one works in stays. nil reads the real
	// process table; tests replace it.
	treeCwds func() []procCwd
	// How long after the tag a run of a workflow it starts may take to appear (#1040); zero is releaseTagRunGrace.
	tagRunGrace time.Duration
	// How often a followed run is read again, and a build reads its local CI run; zero is runPollInterval and
	// buildCiPoll. Tests shorten it (#2019).
	pollEvery time.Duration
	// How long a build's git step or prepare command may take; zero is buildStepTimeout. Tests shorten it.
	stepTimeout time.Duration
	// slots: the heavy-work places a build takes (#2768); nil, a build never waits. places is the place each build holds, by
	// run id, from the first heavy step of its verify to its end.
	slots  resources.Places
	places map[string]*buildPlace
	// The sources of a project's builds as last read (FR-REL-009), by folder: the panels ask often, origin is not asked
	// again within lineFactsTTL.
	linesSeen map[string]lineSeen
	// The cursor that follows each running command's log, by run id (#819), and the log bytes they read.
	logCursors sync.Map
	logRead    atomic.Int64
}

func (r *Runs) pollInterval() time.Duration {
	if r.pollEvery > 0 {
		return r.pollEvery
	}
	return runPollInterval
}

// ciPollInterval is how often a build looks at the local CI run it waits for.
func (r *Runs) ciPollInterval() time.Duration {
	if r.pollEvery > 0 {
		return r.pollEvery
	}
	return buildCiPoll
}

// UseWorktrees lets branch cleaning remove MoltenTerm's own worktrees of merged pull requests, under dataDir.
func (r *Runs) UseWorktrees(w *Worktrees, dataDir string) {
	r.worktrees, r.dataDir = w, dataDir
}

func MakeRuns(baseDir string, trust *TrustStore, publish func(RunRecord)) *Runs {
	return &Runs{baseDir: baseDir, trust: trust, publish: publish, now: time.Now, watching: map[string]bool{},
		preparing: map[string]bool{}, cancelAsked: map[string]bool{}, verifyHere: map[string]bool{}, git: ExecRunner, told: map[string]bool{}}
}

// UseCi lets builds verify their commit with the local CI first.
func (r *Runs) UseCi(ci *Ci) {
	r.ci = ci
}

// UseAgentEnv gives every step the project's coding agent in its environment.
func (r *Runs) UseAgentEnv(agentEnv func(dir string) []string) {
	r.agentEnv = agentEnv
}

func RunsDir(dataDir string) string {
	return filepath.Join(dataDir, "molten", "runs")
}

func (r *Runs) projectDir(dir string) string {
	return r.projectDirs(dir)[0]
}

func projectKey(dir string) string {
	return cacheKey(dir)
}

func newRunId(now time.Time) string {
	suffix := make([]byte, 3)
	rand.Read(suffix)
	return now.Format("20060102-150405") + "-" + hex.EncodeToString(suffix)
}

func expandHome(path string) string {
	if path == "~" || strings.HasPrefix(path, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, strings.TrimPrefix(path, "~"))
		}
	}
	return path
}

// An artifact is declared with ~ or relative to the project folder.
func artifactPath(dir string, artifact string) string {
	if artifact == "" {
		return ""
	}
	path := expandHome(artifact)
	if !filepath.IsAbs(path) {
		path = filepath.Join(dir, path)
	}
	return filepath.Clean(path)
}

// CommandVars are the variables a declared command may use (pipeline-format.md): {version}, {tag} and {branch}. An
// empty value leaves its variable as written.
type CommandVars struct {
	Version string
	Tag     string
	Branch  string
}

var (
	commandVersionRegex = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(-[0-9]+)?$`)
	commandRefRegex     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]*$`)
)

// checkRefShape applies git's ref rules on top of the safe alphabet: no "..", no empty or dotted component, no
// ".lock" suffix. The alphabet holds no shell metacharacter and no leading "-", so a checked value is safe to
// substitute as written, inside or outside quotes.
func checkRefShape(value string) bool {
	if !commandRefRegex.MatchString(value) || strings.Contains(value, "..") || strings.Contains(value, "//") ||
		strings.HasSuffix(value, "/") || strings.HasSuffix(value, ".") {
		return false
	}
	for _, part := range strings.Split(value, "/") {
		if strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}

// validateCommandVars refuses a value that is not of the shape of its variable, before any shell sees it.
func validateCommandVars(vars CommandVars) error {
	if vars.Version != "" && !commandVersionRegex.MatchString(vars.Version) {
		return fmt.Errorf("the version %q is not X.Y.Z: refusing to put it in a command", vars.Version)
	}
	if vars.Tag != "" && !checkRefShape(vars.Tag) {
		return fmt.Errorf("the tag %q is not a plain tag name: refusing to put it in a command", vars.Tag)
	}
	if vars.Branch != "" && !checkRefShape(vars.Branch) {
		return fmt.Errorf("the branch %q is not a plain branch name: refusing to put it in a command", vars.Branch)
	}
	return nil
}

func expandCommand(run string, vars CommandVars) (string, error) {
	if err := validateCommandVars(vars); err != nil {
		return "", err
	}
	var pairs []string
	for _, kv := range [][2]string{{"{version}", vars.Version}, {"{tag}", vars.Tag}, {"{branch}", vars.Branch}} {
		if kv[1] != "" {
			pairs = append(pairs, kv[0], kv[1])
		}
	}
	if len(pairs) == 0 {
		return run, nil
	}
	return strings.NewReplacer(pairs...).Replace(run), nil
}

// versionVars names a version's tag with the project's tag prefix.
func versionVars(dir string, version string) CommandVars {
	if version == "" {
		return CommandVars{}
	}
	prefix, _ := ConfiguredVersions(dir)
	return CommandVars{Version: version, Tag: prefix + version}
}

// currentBranch is the branch checked out in the project folder; empty when detached.
func currentBranch(run Runner, dir string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := run(ctx, dir, "git", "symbolic-ref", "--short", "-q", "HEAD")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func (r *Runs) writeRecord(rec RunRecord) error {
	dir := r.recordDir(rec.storageProject(), rec.Id)
	if err := r.identifyStorage(filepath.Dir(dir), rec.storageProject()); err != nil {
		return err
	}
	data, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, RunFileName+".tmp")
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, RunFileName))
}

func (r *Runs) readRecord(dir string, runId string) (RunRecord, error) {
	var rec RunRecord
	data, err := os.ReadFile(filepath.Join(r.recordDir(dir, runId), RunFileName))
	if err != nil {
		return rec, err
	}
	err = json.Unmarshal(data, &rec)
	if err == nil {
		rec.project = canonicalRunDir(dir)
	}
	return rec, err
}

func (r *Runs) logFile(dir string, runId string) string {
	return filepath.Join(r.recordDir(dir, runId), LogFileName)
}

// findCommand resolves what a request asks to run from the project's valid pipeline.
func findCommand(p *molten.Pipeline, kind string, id string) (TrustedCommand, string, error) {
	switch kind {
	case RunKindBuild:
		for _, build := range p.Builds {
			if build.Id == id {
				return TrustedCommand{Kind: kind, Id: id, Title: build.Title, Run: build.Run, Cwd: build.Cwd, Env: build.Env}, build.Artifact, nil
			}
		}
		return TrustedCommand{}, "", uimsg.Errorf(uimsg.Make("mission.run.noBuild", "id", id), "the pipeline declares no build %q", id)
	case RunKindStep:
		for _, step := range p.Steps {
			if step.Id == id {
				return TrustedCommand{Kind: kind, Id: id, Title: step.Title, Run: step.Run, Cwd: step.Cwd, Env: step.Env}, "", nil
			}
		}
		return TrustedCommand{}, "", uimsg.Errorf(uimsg.Make("mission.run.noStep", "id", id), "the pipeline declares no step %q", id)
	}
	return TrustedCommand{}, "", fmt.Errorf("running %q steps from MoltenTerm is not available yet", kind)
}

// Start runs a declared command, after the trust rule; untrusted commands are returned for the user to review.
func (r *Runs) Start(req RunRequest) (RunResult, error) {
	if err := checkDir(req.Dir); err != nil {
		return RunResult{}, err
	}
	dir := filepath.Clean(req.Dir)
	project := canonicalRunDir(dir)
	report := molten.ValidatePipeline(project)
	if !report.Valid {
		return RunResult{}, pipelineError(report)
	}
	if untrusted := ProjectUntrusted(r.trust, dir, project, report.Pipeline); untrusted != nil {
		return RunResult{Untrusted: untrusted}, nil
	}
	command, artifact, err := findCommand(report.Pipeline, req.Kind, req.Id)
	if err != nil {
		return RunResult{}, err
	}
	title := command.Title
	if title == "" {
		title = command.Id
	}
	release, held := r.reserveAdmission(project, req.Kind, title)
	if release == nil {
		return RunResult{}, errAlreadyRunning(held)
	}
	defer release()
	r.projectDirsAt(dir, project)
	if running := r.runningOf(project, req.Kind); running != nil {
		return RunResult{}, errAlreadyRunning(running.Title)
	}
	if req.Kind == RunKindBuild {
		opts := buildOptions{Source: req.Source, Freeze: req.Freeze, Commit: req.Commit}
		if err := checkBuildOptions(findBuild(report.Pipeline, req.Id), opts); err != nil {
			return RunResult{}, err
		}
		if opts.Freeze != "" && !req.Developer {
			return RunResult{}, fmt.Errorf("a milestone is frozen from a MoltenTerm window, by the developer's click")
		}
		ask := slotAsk{developer: req.Developer, ask: req.Ask, answer: req.Place}
		if busy := askBusy(r.slots, ask); busy != nil {
			return RunResult{Busy: busy}, nil
		}
		rec, err := r.startBuildAt(dir, project, findBuild(report.Pipeline, req.Id), req.Version, ask, opts)
		if err != nil {
			return RunResult{}, err
		}
		return RunResult{Run: &rec}, nil
	}
	rec, err := r.launchAt(dir, project, command, artifact, req.Version, "")
	if err != nil {
		return RunResult{}, err
	}
	return RunResult{Run: &rec}, nil
}

func (r *Runs) runningOf(dir string, kind string) *RunRecord {
	for _, rec := range r.List(dir) {
		if rec.Kind == kind && rec.State == RunStateRunning {
			return &rec
		}
	}
	return nil
}

func (r *Runs) launch(dir string, command TrustedCommand, artifact string, version string, tag string) (RunRecord, error) {
	project := canonicalRunDir(dir)
	r.projectDirsAt(dir, project)
	return r.launchAt(dir, project, command, artifact, version, tag)
}

func (r *Runs) launchAt(dir, project string, command TrustedCommand, artifact string, version string, tag string) (RunRecord, error) {
	now := r.now()
	expanded, err := expandCommand(command.Run, withBranch(versionVars(project, version), currentBranch(r.git, project)))
	if err != nil {
		return RunRecord{}, err
	}
	rec := RunRecord{
		project:   project,
		Id:        newRunId(now),
		Dir:       dir,
		Kind:      command.Kind,
		StepId:    command.Id,
		Title:     command.Title,
		Command:   expanded,
		Cwd:       command.Cwd,
		Artifact:  artifactPath(project, artifact),
		StartedAt: now.UnixMilli(),
		State:     RunStateRunning,
		Phases:    []string{},
		Tag:       tag,
	}
	if rec.Title == "" {
		rec.Title = command.Id
	}
	runDir := filepath.Join(r.projectDir(project), rec.Id)
	if err := r.identifyProject(project); err != nil {
		return rec, err
	}
	if err := os.MkdirAll(runDir, 0700); err != nil {
		return rec, err
	}
	logFile, err := os.OpenFile(filepath.Join(runDir, LogFileName), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		return rec, err
	}
	defer logFile.Close()
	// The supervisor records the run's end separately, even after a MoltenTerm restart.
	cmd := r.supervisedCommand(rec)
	cmd.Dir = filepath.Join(project, rec.Cwd)
	cmd.Env = stepEnv()
	for k, v := range command.Env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	if r.agentEnv != nil {
		cmd.Env = append(cmd.Env, r.agentEnv(project)...)
	}
	cmd.Env = append(cmd.Env, "MOLTEN_RUN_ID="+rec.Id)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	cmd.Stdin = nil
	detachRun(cmd)
	if err := cmd.Start(); err != nil {
		return rec, uimsg.Errorf(uimsg.Make("mission.run.startFailed", "title", rec.Title, "detail", err.Error()), "starting %s: %w", rec.Title, err)
	}
	rec.Pid = cmd.Process.Pid
	go cmd.Wait()
	if err := r.writeRecord(rec); err != nil {
		stopRunGroup(rec.Pid)
		return rec, err
	}
	r.prune(project)
	r.watch(rec)
	if r.publish != nil {
		r.publish(rec)
	}
	return rec, nil
}

// readOutput takes the log's size and the phase markers it holds onto the record; true when either changed. It reads
// only what was appended since the run's last update (run_log.go).
func (r *Runs) readOutput(rec *RunRecord) bool {
	size, phases := r.logCursor(rec.Id).follow(r.logFile(rec.storageProject(), rec.Id), rec.Phases, &r.logRead)
	changed := size != rec.LogSize
	rec.LogSize = size
	if phases == nil {
		return changed
	}
	// A phase keeps the time it was first seen at its place, the provisional last line's included once complete.
	if len(rec.PhaseAt) > len(phases) {
		rec.PhaseAt = rec.PhaseAt[:len(phases)]
	}
	seen := r.now().UnixMilli()
	for len(rec.PhaseAt) < len(phases) {
		rec.PhaseAt = append(rec.PhaseAt, seen)
	}
	rec.Phases = phases
	return true
}

// update follows output and authoritative completion independently; even a missing log cannot hide completion.
func (r *Runs) update(rec *RunRecord) bool {
	if rec.State != RunStateRunning {
		return false
	}
	// Completion is read before the log, never after: the supervisor publishes it once the command has exited, so a
	// log read after it holds the whole output. Read the other way round, a run that ended between the two reads was
	// recorded as finished with the phases of the earlier read, and a finished record is never read again (#2568).
	code, done := r.completion(*rec)
	changed := r.readOutput(rec)
	if rec.Preparing {
		return changed
	}
	if done {
		r.complete(rec, code)
		return true
	}
	if !processAlive(rec.Pid) {
		// The supervisor may have published between the first read and its process exiting.
		if code, ok := r.completion(*rec); ok {
			r.readOutput(rec)
			r.complete(rec, code)
			return true
		}
		rec.FinishedAt = r.now().UnixMilli()
		rec.State = RunStateLost
		if rec.Cancelled {
			rec.State = RunStateCancelled
		}
		r.dropLogCursor(rec.Id)
		return true
	}
	return changed
}

func (r *Runs) startWatching(runId string) bool {
	r.lock.Lock()
	defer r.lock.Unlock()
	if r.watching[runId] {
		return false
	}
	r.watching[runId] = true
	return true
}

func (r *Runs) stopWatching(runId string) {
	r.lock.Lock()
	defer r.lock.Unlock()
	delete(r.watching, runId)
}

func (r *Runs) watch(rec RunRecord) {
	if !r.startWatching(rec.Id) {
		return
	}
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:mission:run", recover())
		}()
		defer r.stopWatching(rec.Id)
		for rec.State == RunStateRunning {
			time.Sleep(r.pollInterval())
			current, changed, err := r.refreshRecord(rec.storageProject(), rec.Id)
			if err != nil {
				continue
			}
			rec = current
			if changed && r.publish != nil {
				r.publish(rec)
			}
		}
	}()
}

// List returns the project's runs, newest first; runs still going after a MoltenTerm restart are followed again.
func (r *Runs) List(dir string) []RunRecord {
	dir = filepath.Clean(dir)
	var entries []os.DirEntry
	for _, storage := range r.projectDirs(dir) {
		stored, _ := os.ReadDir(storage)
		entries = append(entries, stored...)
	}
	runs := []RunRecord{}
	seen := map[string]bool{}
	for _, entry := range entries {
		if !entry.IsDir() || seen[entry.Name()] {
			continue
		}
		seen[entry.Name()] = true
		rec, _, err := r.refreshRecord(dir, entry.Name())
		if err != nil {
			continue
		}
		if rec.State == RunStateRunning && !rec.Preparing {
			r.watch(rec)
		}
		runs = append(runs, rec)
	}
	sort.Slice(runs, func(i, j int) bool { return runs[i].StartedAt > runs[j].StartedAt })
	return runs
}

// prune keeps the last runs of a project; a run still going is never removed.
func (r *Runs) prune(dir string) {
	runs := r.List(dir)
	// The release on its way reads its steps from their runs: builds made meanwhile must not erase them (#230).
	session, _ := r.ReleaseSessionOf(dir)
	for i, rec := range runs {
		if i < maxRunsPerProject || rec.State == RunStateRunning {
			continue
		}
		if session != nil && rec.Kind == RunKindRelease && rec.Tag == session.Tag {
			continue
		}
		os.RemoveAll(r.recordDir(dir, rec.Id))
	}
}

func (r *Runs) Cancel(dir string, runId string) error {
	dir = filepath.Clean(dir)
	lock := r.recordLock(dir, runId)
	lock.Lock()
	defer lock.Unlock()
	rec, err := r.readRecord(dir, runId)
	if err != nil {
		return err
	}
	if rec.State != RunStateRunning {
		return uimsg.Errorf(uimsg.Make("mission.run.notRunning", "title", rec.Title), "%s is not running", rec.Title)
	}
	if r.askCancelWhilePreparing(rec.Id) {
		return nil
	}
	// A build whose preparation ended since the first read: its record now names the process to stop (#651).
	if rec, err = r.readRecord(dir, runId); err != nil {
		return err
	}
	if rec.State != RunStateRunning {
		return nil
	}
	rec.Cancelled = true
	if err := r.writeRecord(rec); err != nil {
		return err
	}
	if rec.Pid <= 0 {
		return nil
	}
	return stopRunGroup(rec.Pid)
}

func checkRunId(runId string) error {
	if runId == "" || strings.ContainsAny(runId, `/\`) || strings.Contains(runId, "..") {
		return fmt.Errorf("invalid run id %q", runId)
	}
	return nil
}

// Close hides a finished run's card; a run still going must be cancelled first.
func (r *Runs) Close(dir string, runId string) error {
	if err := checkRunId(runId); err != nil {
		return err
	}
	dir = filepath.Clean(dir)
	rec, err := r.closeRecord(dir, runId)
	if err == nil && r.publish != nil {
		r.publish(rec)
	}
	return err
}

func (r *Runs) closeRecord(dir, runId string) (RunRecord, error) {
	lock := r.recordLock(dir, runId)
	lock.Lock()
	defer lock.Unlock()
	rec, err := r.readRecord(dir, runId)
	if err != nil {
		return rec, err
	}
	if rec.State == RunStateRunning {
		return rec, uimsg.Errorf(uimsg.Make("mission.run.stillRunningCancel", "title", rec.Title), "%s is still running: cancel it first", rec.Title)
	}
	if rec.Closed {
		return rec, nil
	}
	rec.Closed = true
	return rec, r.writeRecord(rec)
}

// ReadLog returns the log from a byte offset, at most maxLogRead bytes, and the offset to ask next.
func (r *Runs) ReadLog(dir string, runId string, from int64) (LogChunk, error) {
	if err := checkRunId(runId); err != nil {
		return LogChunk{}, err
	}
	file, err := os.Open(r.logFile(filepath.Clean(dir), runId))
	if err != nil {
		return LogChunk{}, err
	}
	defer file.Close()
	if _, err := file.Seek(from, io.SeekStart); err != nil {
		return LogChunk{}, err
	}
	var buf bytes.Buffer
	n, err := io.CopyN(&buf, bufio.NewReader(file), maxLogRead)
	if err != nil && err != io.EOF {
		return LogChunk{}, err
	}
	return LogChunk{Text: buf.String(), Size: from + n}, nil
}

func (r *Runs) GrantTrust(dir string, hash string) error {
	if err := checkDir(dir); err != nil {
		return err
	}
	return r.trust.Trust(filepath.Clean(dir), hash)
}

func withBranch(vars CommandVars, branch string) CommandVars {
	vars.Branch = branch
	return vars
}
