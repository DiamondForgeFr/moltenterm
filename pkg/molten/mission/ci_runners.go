// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/remoteci"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// A machine of the project's own as a runner of its remote CI (#2982, FR-MC-051, DS-MC-034). The project names it by a
// label (ci.runner of its pipeline, or a machine of its SaaSFoundryAI manifest); its workflows ask for it with `runs-on`;
// GitHub says whether it is online, busy or offline, to the developer's own gh. MoltenTerm reads that state, here and only
// here, and never holds a token, a key or an address of the machine: the machine is registered on itself.
//
// What the state does: a job whose remote jobs run on a machine that is offline, or whose state is not known, is not handed
// to the remote CI: it runs here and says why (ci_placement.go). Nothing waits for a machine.

const (
	// How long a read of the runners stands, for the panel and for a run's placement alike: the state moves in minutes, and
	// each read is one call to GitHub's API (more with many runners).
	ciRunnersTTL = 30 * time.Second
	// How long a read that GitHub refused stands: the same refusal comes back until the developer's account or gh changes,
	// and asking again every half minute would only spend the rate limit. The panel's refresh asks again once it is past
	// ciRunnersMinGap.
	ciRunnersRefusedTTL = 5 * time.Minute
	// The shortest time between two reads of one repository, a refresh the developer asks for included.
	ciRunnersMinGap = 5 * time.Second
	// The largest workflow file read for where its jobs run.
	maxWorkflowBytes = 1 << 20
	// CiVisibilityUnknown is the visibility of a repository that gh could not read (CiRunners.Visibility).
	CiVisibilityUnknown = "unknown"
)

// ciRunnerRead is what GitHub listed of a repository's runners at a time, or why it did not.
type ciRunnerRead struct {
	at      time.Time
	runners []remoteci.Runner
	reason  *remoteci.Reason
}

// ciRunnerSeen is a label's state as last read, and since when this computer reads it so: GitHub gives no date of a
// runner going offline, so "since" is the first time this computer saw it.
type ciRunnerSeen struct {
	state string
	since time.Time
}

// ciRunnerState is the state of one label.
type ciRunnerState struct {
	state      string
	registered int
	reason     *remoteci.Reason
	at         time.Time
	since      time.Time
}

func (c *Ci) cachedRunners(repo string) (ciRunnerRead, bool) {
	c.lock.Lock()
	defer c.lock.Unlock()
	known, ok := c.runnerReads[repo]
	return known, ok
}

// readRunners lists the runners of the repository: from the last read while it stands, and from GitHub when it does not.
// maxAge is how long a read stands for this caller; force asks for a new one, which the shortest gap between reads still
// holds back. Concurrent callers share one call.
func (c *Ci) readRunners(project string, repo string, maxAge time.Duration, force bool) ciRunnerRead {
	if known, ok := c.cachedRunners(repo); ok {
		age := c.now().Sub(known.at)
		ttl := maxAge
		if known.reason != nil {
			ttl = max(maxAge, ciRunnersRefusedTTL)
		}
		if age < ciRunnersMinGap || (!force && age < ttl) {
			return known
		}
	}
	value, _, _ := c.runnerFlight.Do(repo, func() (any, error) { return c.fetchRunners(project, repo), nil })
	return value.(ciRunnerRead)
}

// fetchRunners asks GitHub for the repository's runners, and keeps the answer. A caller that saw a read gone stale and then
// waited for another caller's flight to end would otherwise start a flight of its own at once: the cache is looked at again
// here, inside the flight, so two reads are never closer than ciRunnersMinGap.
func (c *Ci) fetchRunners(project string, repo string) ciRunnerRead {
	if known, ok := c.cachedRunners(repo); ok && c.now().Sub(known.at) < ciRunnersMinGap {
		return known
	}
	runners, reason := remoteci.RepoRunners(context.Background(), c.remoteGh(project, repo), repo)
	read := ciRunnerRead{at: c.now(), runners: runners, reason: reason}
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.runnerReads == nil {
		c.runnerReads = map[string]ciRunnerRead{}
	}
	c.runnerReads[repo] = read
	return read
}

// runnerStateOf is the state of a label in the project's repository. A repository GitHub does not list to the developer, a
// gh that cannot answer and a repository that is not GitHub's all give RunnerUnknown, which counts as offline.
func (c *Ci) runnerStateOf(ctx context.Context, project string, label string, maxAge time.Duration, force bool) ciRunnerState {
	repo := c.pinnedRepo(ctx, project)
	read := ciRunnerRead{at: c.now(), reason: &remoteci.Reason{Code: remoteci.ReasonNoRepo, Vars: map[string]string{}}}
	if repo != "" {
		read = c.readRunners(project, repo, maxAge, force)
	}
	rtn := ciRunnerState{state: remoteci.RunnerUnknown, reason: read.reason, at: read.at}
	if read.reason == nil {
		got := remoteci.StateOfLabel(read.runners, label)
		rtn.state, rtn.registered = got.State, got.Registered
	}
	rtn.since = c.noteRunnerState(repo, label, rtn.state, read.at)
	return rtn
}

// noteRunnerState keeps when the label's state last changed as this computer saw it, and returns it.
func (c *Ci) noteRunnerState(repo string, label string, state string, at time.Time) time.Time {
	key := repo + "\x00" + strings.ToLower(label)
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.runnerSeen == nil {
		c.runnerSeen = map[string]ciRunnerSeen{}
	}
	seen, ok := c.runnerSeen[key]
	if !ok || seen.state != state {
		seen = ciRunnerSeen{state: state, since: at}
		c.runnerSeen[key] = seen
	}
	return seen.since
}

// runnerLabels are the labels of the machines a project names.
func runnerLabels(runners []molten.DeclaredRunner) []string {
	rtn := make([]string, 0, len(runners))
	for _, runner := range runners {
		rtn = append(rtn, runner.Label)
	}
	return rtn
}

// workflowRunsOf reads a workflow file of the checkout for where its jobs run, only when the project names a machine: a
// project that names none reads nothing. nil when the file cannot be read as a workflow.
func workflowRunsOf(path string, labels []string) *molten.WorkflowRuns {
	if len(labels) == 0 || path == "" {
		return nil
	}
	data, err := os.ReadFile(path)
	if err != nil || len(data) > maxWorkflowBytes {
		return nil
	}
	runs, err := molten.ParseWorkflowRuns(data)
	if err != nil {
		return nil
	}
	return &runs
}

// runnerOfWorkflowJob is the label of the project's machine that the workflow's job asks for with runs-on, "" when it runs
// on GitHub's runners.
func runnerOfWorkflowJob(runs *molten.WorkflowRuns, key string, labels []string) string {
	if runs == nil {
		return ""
	}
	for _, job := range runs.Jobs {
		if job.Key != key {
			continue
		}
		for _, label := range labels {
			if job.RunsOnLabel(label) {
				return label
			}
		}
	}
	return ""
}

// ciWorkflows reads the workflow files of the commit a run tests, once each: `git show` of the commit, never the checkout,
// since the commit's workflow files are the ones that run, and the ones its trust was given for (ci_overflow.go).
type ciWorkflows struct {
	c       *Ci
	project string
	sha     string
	files   map[string]ciWorkflowFile
}

type ciWorkflowFile struct {
	text string
	err  error
	runs *molten.WorkflowRuns
}

func (w *ciWorkflows) file(ctx context.Context, path string) ciWorkflowFile {
	if known, ok := w.files[path]; ok {
		return known
	}
	text, err := w.c.git(ctx, w.project, "show", w.sha+":"+path)
	read := ciWorkflowFile{text: text, err: err}
	if w.files == nil {
		w.files = map[string]ciWorkflowFile{}
	}
	w.files[path] = read
	return read
}

// runsOf is the workflow file read for where its jobs run; nil when it cannot be read as a workflow.
func (w *ciWorkflows) runsOf(ctx context.Context, path string) *molten.WorkflowRuns {
	read := w.file(ctx, path)
	if read.err != nil {
		return nil
	}
	if read.runs == nil {
		parsed, err := molten.ParseWorkflowRuns([]byte(read.text))
		if err != nil {
			return nil
		}
		read.runs = &parsed
		w.files[path] = read
	}
	return read.runs
}

// remoteJobsRunOn tells whether one of the job's remote jobs runs on a runner with the label, in the workflow files the
// reader gives.
func remoteJobsRunOn(files func(path string) *molten.WorkflowRuns, job molten.PipelineJob, label string) bool {
	for _, name := range job.RemoteJobs {
		path, jobName, ok := molten.SplitRemoteJob(name)
		if !ok {
			continue
		}
		workflow := files(path)
		if workflow == nil {
			continue
		}
		if slices.ContainsFunc(workflow.JobsNamed(jobName), func(found molten.WorkflowJob) bool { return found.RunsOnLabel(label) }) {
			return true
		}
	}
	return false
}

// runnerIdle is the place of a job that would go remote but whose remote jobs run on a project's machine that GitHub does
// not say is online or busy: it runs here, and says why. Nothing waits for the machine. ok is false when no machine of the
// project is where the job's remote jobs run, or when each one that is, is up.
func (c *Ci) runnerIdle(ctx context.Context, req ciPlaceAsk, job molten.PipelineJob, workflows *ciWorkflows) (ciPlace, bool) {
	for _, label := range req.runners {
		if !remoteJobsRunOn(func(path string) *molten.WorkflowRuns { return workflows.runsOf(ctx, path) }, job, label) {
			continue
		}
		state := c.runnerStateOf(ctx, req.project, label, ciRunnersTTL, false)
		if remoteci.Ready(state.state) {
			continue
		}
		if state.state == remoteci.RunnerUnknown {
			detail, detailText := describeReason(state.reason)
			return ciPlace{place: CiPlaceLocal, why: "local: the state of the project's runner " + label + " is not known (" + detail + ")",
				text: uimsg.Make("mission.ci.overflow.runnerUnknown", "runner", label).With("detail", detailText)}, true
		}
		return ciPlace{place: CiPlaceLocal, why: "local: the project's runner " + label + " is offline",
			text: uimsg.Make("mission.ci.overflow.runnerOffline", "runner", label)}, true
	}
	return ciPlace{}, false
}

// describeReason says why a state could not be read, in English and as a text a window words, so a sentence can carry it.
// A state that is unknown with no reason cannot be told apart from GitHub being unreachable.
func describeReason(reason *remoteci.Reason) (string, *uimsg.Text) {
	if reason == nil {
		reason = &remoteci.Reason{Code: remoteci.ReasonUnreachable, Vars: map[string]string{}}
	}
	return reason.Describe()
}

// CiRunnersRequest asks for the state of the project's machines. Refresh asks GitHub again, once the shortest gap between
// two reads has passed; without it a read that stands is answered.
type CiRunnersRequest struct {
	Dir     string `json:"dir"`
	Refresh bool   `json:"refresh,omitempty"`
}

// CiRunnerJob is a job of the local CI whose remote jobs run on the machine.
type CiRunnerJob struct {
	Name  string `json:"name"`
	Title string `json:"title,omitempty"`
}

// CiRunnerFile is a workflow file that runs jobs on the machine, and the line of its first such job.
type CiRunnerFile struct {
	File string `json:"file"`
	Line int    `json:"line,omitempty"`
}

// CiRunnerHanded is a job of this computer's run that the machine has now: the panel shows it beside "busy". Page is the
// job's page on GitHub, the run's, never the machine's address: the field is not named like one, which the type guard of the
// answer refuses (ci_runners_test.go).
type CiRunnerHanded struct {
	Run   string `json:"run"`
	Job   string `json:"job"`
	Title string `json:"title,omitempty"`
	Page  string `json:"page,omitempty"`
}

// CiRunner is a machine of the project: its label, where the label is named, and what GitHub says of it. It holds no
// address, no user, no key and no token: the machine is registered on itself and named by its label alone.
type CiRunner struct {
	Label string `json:"label"`
	// From is molten.RunnerFromPipeline or molten.RunnerFromManifest; File is the file that names it, relative to the
	// project, Key the field in it ("field" on the wire: "key" is a word the refusal of credentials keeps out of a project's
	// files) and Line where that is in the file (0 when it is not found).
	From string `json:"from"`
	File string `json:"file"`
	Key  string `json:"field"`
	Line int    `json:"line,omitempty"`
	// State is remoteci.RunnerOnline, RunnerBusy, RunnerOffline or RunnerUnknown. Registered counts the runners GitHub lists
	// with the label: none, and the label is offline because nothing is registered under it.
	State      string `json:"state"`
	Registered int    `json:"registered"`
	// Since is when this computer first read this state (Unix ms); GitHub gives no date of its own.
	Since int64 `json:"since,omitempty"`
	// Why the state is not known: a code, in English and as a text a window words.
	Reason     string      `json:"reason,omitempty"`
	ReasonText *uimsg.Text `json:"reasontext,omitempty"`
	// Jobs are the jobs of the local CI whose remote jobs run on the machine, Files the workflow files that do.
	Jobs  []CiRunnerJob  `json:"jobs"`
	Files []CiRunnerFile `json:"files"`
	// Unused: no workflow of the repository runs on the label, so its remote jobs still run on GitHub's runners. Open is the
	// workflow file to look at then, when the project's remote jobs name one.
	Unused bool   `json:"unused,omitempty"`
	Open   string `json:"open,omitempty"`
	// Exposed: jobs on the machine that a pull request can start, which a fork's pull request would run there: those with no
	// condition keeping your own workflows from sending a fork to the machine and, on a repository that is not read as private
	// or internal (a public one, or one whose visibility could not be read), those with one too, since a fork's pull request
	// runs its own copy of the workflow file and can drop the condition (the validator's warning).
	Exposed []string `json:"exposed,omitempty"`
	// Handed: the jobs of this computer's run in progress that run on the machine.
	Handed []CiRunnerHanded `json:"handed"`
}

// CiRunners is the state of the machines a project names, as the Remote CI block of the Jobs tab shows it.
type CiRunners struct {
	Dir string `json:"dir"`
	// At is when GitHub was last asked (Unix ms), 0 when nothing was read: no machine is named, or no repository.
	At int64 `json:"at,omitempty"`
	// SaaSFoundry: the project's harness is SaaSFoundryAI. Its jobs overflow to GitHub's runners only until SaaSFoundryAI
	// sends them to its machines (SaasFoundryAI#1415).
	SaaSFoundry bool `json:"saasfoundry"`
	// Problems counts what the validator would fix: a label no workflow runs on, a job a fork can start.
	Problems int `json:"problems"`
	// Visibility is the repository's (remoteci.VisibilityPublic, VisibilityPrivate or VisibilityInternal), or
	// CiVisibilityUnknown when gh could not say; empty when it was not read, which it is only when a pull request can start a
	// job on a machine. The block's warning is the strong one on a public repository, where anyone can open a pull request,
	// and on one whose visibility is not known, which counts as public (and the warning says it could not be read); only a
	// private or internal repository keeps the softer one.
	Visibility string     `json:"visibility,omitempty"`
	Runners    []CiRunner `json:"runners"`
}

// lineOfIn is the 1-based line of the first line of the file that matches, 0 when there is none.
func lineOfIn(file string, matches func(line string) bool) int {
	data, err := os.ReadFile(file)
	if err != nil {
		return 0
	}
	for i, line := range strings.Split(string(data), "\n") {
		if matches(line) {
			return i + 1
		}
	}
	return 0
}

// runnerLine is where the file names the label: the line of `"runner": "<label>"` in the pipeline, of `"label": "<label>"` in the
// manifest. A compact file has it on its first line.
func runnerLine(project string, runner molten.DeclaredRunner) int {
	file := filepath.Join(project, filepath.FromSlash(runner.File))
	field := "label"
	if runner.From == molten.RunnerFromPipeline {
		field = "runner"
	}
	named := regexp.MustCompile(`"` + field + `"\s*:\s*"` + regexp.QuoteMeta(runner.Label) + `"`)
	return lineOfIn(file, named.MatchString)
}

// Runners tells the state of the machines the project names (AC-2): what GitHub says of each, read on a slow cadence
// and on demand, never more than a read per ciRunnersMinGap for a repository. A project that names no machine reads nothing.
func (c *Ci) Runners(req CiRunnersRequest) (CiRunners, error) {
	if err := checkDir(req.Dir); err != nil {
		return CiRunners{}, err
	}
	project := canonicalRunDir(req.Dir)
	report := molten.ValidatePipeline(project)
	rtn := CiRunners{Dir: req.Dir, SaaSFoundry: molten.UsesSaaSFoundry(project), Runners: []CiRunner{}}
	declared := molten.DeclaredRunners(project, report.Pipeline)
	if len(declared) == 0 {
		return rtn, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), ciGitQueryTimeout)
	defer cancel()
	root := molten.FindGitRoot(project)
	if root == "" {
		root = project
	}
	var jobs []molten.PipelineJob
	if report.Pipeline != nil && report.Pipeline.Ci != nil {
		jobs = report.Pipeline.Ci.Jobs
	}
	workflows := map[string]*molten.WorkflowRuns{}
	files := func(path string) *molten.WorkflowRuns {
		if known, ok := workflows[path]; ok {
			return known
		}
		var found *molten.WorkflowRuns
		if data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(path))); err == nil && len(data) <= maxWorkflowBytes {
			if parsed, err := molten.ParseWorkflowRuns(data); err == nil {
				found = &parsed
			}
		}
		workflows[path] = found
		return found
	}
	handed := c.handedJobs(req.Dir)
	repo := c.pinnedRepo(ctx, project)
	// A condition on a job is no protection against a fork on a public repository, so the visibility decides what is
	// exposed. It is read once, and only when a pull request can start a job on a machine. A visibility that cannot be read
	// is CiVisibilityUnknown and is treated as public: the warning must not be missing on a public repository because gh
	// could not say.
	visibilityRead := false
	visibility := func() string {
		if !visibilityRead {
			visibilityRead = true
			value, reason := c.polledVisibility(ctx, project, req.Refresh)
			if reason != nil {
				value = CiVisibilityUnknown
			}
			rtn.Visibility = value
		}
		return rtn.Visibility
	}
	for _, runner := range declared {
		state := c.runnerStateOf(ctx, project, runner.Label, ciRunnersTTL, req.Refresh)
		if !state.at.IsZero() && state.at.UnixMilli() > rtn.At {
			rtn.At = state.at.UnixMilli()
		}
		entry := CiRunner{Label: runner.Label, From: runner.From, File: runner.File, Key: runner.Key, Line: runnerLine(project, runner),
			State: state.state, Registered: state.registered, Since: state.since.UnixMilli(), Jobs: []CiRunnerJob{}, Files: []CiRunnerFile{}, Handed: []CiRunnerHanded{}}
		if state.reason != nil {
			entry.Reason, entry.ReasonText = describeReason(state.reason)
		}
		for _, job := range jobs {
			if remoteJobsRunOn(files, job, runner.Label) {
				entry.Jobs = append(entry.Jobs, CiRunnerJob{Name: job.Name, Title: job.Title})
			}
		}
		scan := molten.ScanRunnerUseIn(root, runner.Label, repo)
		for _, use := range scan.Uses {
			if !slices.ContainsFunc(entry.Files, func(file CiRunnerFile) bool { return file.File == use.File }) {
				entry.Files = append(entry.Files, CiRunnerFile{File: use.File, Line: use.Line})
			}
			if !use.OnPullRequest {
				continue
			}
			closed := visibility() == remoteci.VisibilityPrivate || rtn.Visibility == remoteci.VisibilityInternal
			if !use.Guarded || !closed {
				entry.Exposed = append(entry.Exposed, use.File+" › "+use.Name)
			}
		}
		if len(scan.Uses) == 0 {
			entry.Unused = true
			entry.Open = firstWorkflowOf(jobs, scan.Files)
			rtn.Problems++
		}
		if len(entry.Exposed) > 0 {
			rtn.Problems++
		}
		for _, one := range handed {
			if one.runner == runner.Label {
				entry.Handed = append(entry.Handed, one.CiRunnerHanded)
			}
		}
		rtn.Runners = append(rtn.Runners, entry)
	}
	return rtn, nil
}

// firstWorkflowOf is the workflow file to open when no workflow runs on a project's label: the first one a job's remote jobs
// name, else the first workflow of the repository.
func firstWorkflowOf(jobs []molten.PipelineJob, workflows []string) string {
	for _, job := range jobs {
		for _, name := range job.RemoteJobs {
			if path, _, ok := molten.SplitRemoteJob(name); ok {
				return path
			}
		}
	}
	if len(workflows) > 0 {
		return workflows[0]
	}
	return ""
}

type ciHandedJob struct {
	CiRunnerHanded
	runner string
}

// handedJobs are the jobs of the project's run in progress that run on a project's machine now, from the run's own record:
// GitHub is not asked, which would be a read for each panel.
func (c *Ci) handedJobs(dir string) []ciHandedJob {
	active := c.activeRun(dir)
	if active == nil {
		return nil
	}
	rec, err := c.readRecord(dir, active.runId)
	if err != nil || rec.Status != CiStateRunning {
		return nil
	}
	var rtn []ciHandedJob
	for _, job := range rec.Jobs {
		if job.Runner == "" || job.Place != CiPlaceRemote || job.Status != CiStateRunning {
			continue
		}
		rtn = append(rtn, ciHandedJob{CiRunnerHanded: CiRunnerHanded{Run: rec.Id, Job: job.Name, Title: job.Title, Page: job.Url}, runner: job.Runner})
	}
	return rtn
}
