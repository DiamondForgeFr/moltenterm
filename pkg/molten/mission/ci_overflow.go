// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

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
// cannot come or cannot be trusted, runs here as before and says why: no job is ever green without a run of its commands
// (NFR-MC-010).
//
// What a remote run is trusted for: the switch is read from the working branch on origin, never from the checkout; the
// remote jobs are pinned by their workflow file; the commit's workflow files must be the working branch's; and the
// switch and the remote jobs are part of the commands the developer trusted.

const (
	CiPlaceLocal  = "local"
	CiPlaceRemote = "remote"

	// How often a job that runs remote looks at GitHub again: one read of the commit's runs and one per run, for all the
	// remote jobs of the run.
	ciRemotePoll = 30 * time.Second
	// How long a job waits for its remote jobs to end: past it, one still going makes it red with the reason, and a job no
	// remote job ran runs here.
	ciRemoteLimit = 60 * time.Minute
	// How long a pushed commit may have no run before the job runs here: no workflow runs on that branch.
	ciRemoteNoRun = 5 * time.Minute
	// How long a commit of a branch may wait for its push before the job runs here.
	ciRemotePush = 10 * time.Minute
	// GitHub out of reach this many times in a row: the jobs whose remote job was not seen going run here rather than wait.
	ciRemoteErrors = 3
	ciRemoteTarget = "github-actions"
	// What a status says of a job the project's own machine ran: "ran on self-hosted vps-atelier run 42" (#2982).
	ciRunnerTarget = "self-hosted"
	// The longest description GitHub keeps on a commit status.
	ciStatusNoteMax = 140
	// Where the remote CI's workflows and their local actions live: a commit whose files there differ from the working
	// branch's has runs nobody trusted.
	ciGithubDir = ".github"
	// How long one git query of the switch or of a workflow may take before the jobs run here.
	ciGitQueryTimeout = 30 * time.Second
)

// localActionRe finds a step's or a job's `uses: ./…`: an action or a reusable workflow of the repository itself.
var localActionRe = regexp.MustCompile(`(?m)^[\t -]*uses:[\t ]*["']?(\./[^"'\s#]*)`)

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

// ciOverflow is where the project lets its local CI overflow, and the working branch that says so; zero when it does not.
// err: the switch on the working branch could not be read, so nothing overflows and every job that could says why.
type ciOverflow struct {
	to    string
	trunk string
	err   error
	// sf: a SaaSFoundryAI project, whose ci.overflow alone says whether its jobs may go remote and when (FR-MC-050, AC-3).
	// In any other project the repository's visibility is the default, and a job's own placement is the only other say.
	sf bool
}

// mayMoveRemote: nothing about the job keeps it here, so a run may give it to the remote CI.
func mayMoveRemote(job molten.PipelineJob) bool {
	return len(job.RemoteJobs) > 0 && !job.NeedsComputer && job.Placement != molten.PipelinePlacementLocal
}

// projectOverflow reads the switch for a pipeline: only a pipeline with a job that may go remote can overflow. In a
// SaaSFoundryAI project the working branch on origin lets it (ci.overflow, read there and never in the checkout); in any
// other the repository's visibility and the jobs' own placements decide (ci_placement.go), and the project is trusted for
// it as a whole.
func projectOverflow(project string, p *molten.Pipeline, git molten.GitQuery) ciOverflow {
	if p == nil || p.Ci == nil || !slices.ContainsFunc(p.Ci.Jobs, mayMoveRemote) {
		return ciOverflow{}
	}
	on, err := molten.SaaSFoundryCiOnTrunk(git)
	sf := on.Manifest || molten.UsesSaaSFoundry(project)
	if err != nil {
		return ciOverflow{trunk: on.Trunk, err: err, sf: sf}
	}
	if sf {
		if on.Overflow.To != molten.SfCiOverflowGithub {
			return ciOverflow{sf: true, trunk: on.Trunk}
		}
		return ciOverflow{to: on.Overflow.To, trunk: on.Trunk, sf: true}
	}
	if on.Trunk == "" {
		return ciOverflow{}
	}
	return ciOverflow{to: molten.SfCiOverflowGithub, trunk: on.Trunk}
}

// gitQuery runs the CI's git queries through its runner, each within ciGitQueryTimeout.
func (c *Ci) gitQuery(dir string) molten.GitQuery {
	return func(args ...string) (string, bool) {
		ctx, cancel := context.WithTimeout(context.Background(), ciGitQueryTimeout)
		defer cancel()
		out, err := c.git(ctx, dir, args...)
		return out, err == nil
	}
}

// ProjectCommands are the commands a project's pipeline declares, as the developer trusts them: with the overflow when the
// project lets its local CI overflow, since it changes what counts as a run of a job.
func ProjectCommands(project string, p *molten.Pipeline) []TrustedCommand {
	return commandsWithOverflow(PipelineCommands(p), projectOverflow(project, p, molten.ExecGitQuery(project)))
}

// ProjectUntrusted is nil when the developer trusts the project's commands in dir, else the commands to review.
func ProjectUntrusted(trust *TrustStore, dir string, project string, p *molten.Pipeline) *UntrustedInfo {
	return untrustedCommands(trust, dir, p, projectOverflow(project, p, molten.ExecGitQuery(project)))
}

// untrustedCommands is nil when the developer trusts the pipeline's commands with the overflow as read, else what to
// review. When the switch could not be read, the commands trusted with the overflow or without it both pass: a read
// that failed for a moment asks for no trust again, and every job runs here meanwhile.
func untrustedCommands(trust *TrustStore, dir string, p *molten.Pipeline, overflow ciOverflow) *UntrustedInfo {
	base := PipelineCommands(p)
	commands := commandsWithOverflow(base, overflow)
	hash := CommandsHash(commands)
	if trust.IsTrusted(dir, hash) {
		return nil
	}
	if overflow.err != nil && overflow.trunk != "" {
		on := commandsWithOverflow(base, ciOverflow{to: molten.SfCiOverflowGithub, trunk: overflow.trunk, sf: overflow.sf})
		if trust.IsTrusted(dir, CommandsHash(on)) {
			return nil
		}
	}
	return &UntrustedInfo{Hash: hash, Commands: commands}
}

// commandsWithOverflow adds what lets a job go remote to the commands the developer trusts: in a SaaSFoundryAI project the
// switch on its working branch, in any other the default by the repository's visibility (FR-MC-050). Trusting it is
// trusting that a remote run of the job's remote jobs stands for its run.
func commandsWithOverflow(commands []TrustedCommand, overflow ciOverflow) []TrustedCommand {
	commands = slices.Clone(commands)
	for i := range commands {
		commands[i].Where, commands[i].WhereText = sheetWhere(commands[i], overflow)
	}
	if overflow.to == "" {
		return commands
	}
	if !overflow.sf {
		return append(slices.Clone(commands), TrustedCommand{Kind: "cioverflow", Id: "overflow", Title: "Let the local CI run jobs on the remote CI by the repository's visibility",
			Run: ciRemoteTarget + ", workflows of origin/" + overflow.trunk + ", by repository visibility"})
	}
	return append(slices.Clone(commands), TrustedCommand{Kind: "cioverflow", Id: "overflow", Title: "Let the local CI overflow to the remote CI when this computer is loaded",
		Run: ciRemoteTarget + ", workflows of origin/" + overflow.trunk})
}

// computerLoaded: no heavy-work place is open for a new heavy run now (FR-SHELL-161), because every one is taken or the
// computer is busy (loaded, a critical memory pressure, or a warning with no room for one more run). A CI with no places is
// never loaded.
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

// remoteWhyOf is why a job of the run started remote, as its record says it ("remote: computer loaded"): what its log and
// its pending status repeat.
func remoteWhyOf(rec CiRunRecord, name string) string {
	for _, job := range rec.Jobs {
		if job.Name == name && strings.HasPrefix(job.Why, "remote: ") {
			return job.Why
		}
	}
	return "remote: computer loaded"
}

// ciPlaceAsk is what decides where the jobs of a run start: the switch, the commit, the developer's choice (here: `molten
// ci run --here`), and whether a build's verification starts the run.
type ciPlaceAsk struct {
	project  string
	overflow ciOverflow
	sha      string
	ask      slotAsk
	here     bool
	build    bool
	// runners: the labels of the project's own machines (#2982). A job whose remote jobs run on one that is not up runs here.
	runners []string
}

// placeRun is where the jobs of a run that go remote while this computer is loaded start, the same for all of them. A
// build's verification, a run that holds a heavy-work place already (`molten slot run -- molten ci run`) and a run the
// developer chose to run here never overflow.
func (c *Ci) placeRun(ctx context.Context, req ciPlaceAsk) ciPlace {
	switch {
	case req.build:
		return ciPlace{place: CiPlaceLocal, why: "local: a build's verification runs on this computer", text: uimsg.Make("mission.ci.overflow.build")}
	case req.ask.carried != nil || req.ask.nested != "":
		return ciPlace{place: CiPlaceLocal, why: "local: this run holds a heavy-work place already", text: uimsg.Make("mission.ci.overflow.inPlace")}
	case req.here || (req.ask.developer && (req.ask.answer == SlotAnyway || req.ask.answer == SlotFirst)):
		return ciPlace{place: CiPlaceLocal, why: "local: you chose to run here", text: uimsg.Make("mission.ci.overflow.chosenHere")}
	case !c.computerLoaded():
		return ciPlace{place: CiPlaceLocal, why: "local: a heavy-work slot is open", text: uimsg.Make("mission.ci.overflow.slotOpen")}
	}
	return c.placeRemote(ctx, req, "remote: computer loaded", uimsg.Make("mission.ci.overflow.loaded"))
}

// placeAlways is where the jobs of a run that go remote whether or not this computer is loaded start: no slot, no place
// held and no answer to the question of a place matters to them, but a build's verification and `--here` still keep a run
// on this computer.
func (c *Ci) placeAlways(ctx context.Context, req ciPlaceAsk, why string, text *uimsg.Text) ciPlace {
	switch {
	case req.build:
		return ciPlace{place: CiPlaceLocal, why: "local: a build's verification runs on this computer", text: uimsg.Make("mission.ci.overflow.build")}
	case req.here:
		return ciPlace{place: CiPlaceLocal, why: "local: you chose to run here", text: uimsg.Make("mission.ci.overflow.chosenHere")}
	}
	return c.placeRemote(ctx, req, why, text)
}

// placeRemote gives a run to the remote CI unless its commit's GitHub files are not the working branch's, since the remote
// runs of such a commit nobody trusted.
func (c *Ci) placeRemote(ctx context.Context, req ciPlaceAsk, why string, text *uimsg.Text) ciPlace {
	sha, trunk := shortSha(req.sha), req.overflow.trunk
	// :(top): the repository's .github, also when the project is a subfolder of the repository.
	changed, err := c.git(ctx, req.project, "diff", "--name-only", "refs/remotes/origin/"+trunk, req.sha, "--", ":(top)"+ciGithubDir)
	switch {
	case err != nil:
		return ciPlace{place: CiPlaceLocal, why: fmt.Sprintf("local: the GitHub files of %s could not be compared with origin/%s", sha, trunk),
			text: uimsg.Make("mission.ci.overflow.workflowsUnknown", "sha", sha, "trunk", trunk)}
	case changed != "":
		return ciPlace{place: CiPlaceLocal, why: fmt.Sprintf("local: the GitHub files of %s differ from origin/%s, so its remote runs do not count", sha, trunk),
			text: uimsg.Make("mission.ci.overflow.workflowsChanged", "sha", sha, "trunk", trunk)}
	}
	return ciPlace{place: CiPlaceRemote, why: why, text: text}
}

// actionsOutside: a workflow of the job's remote jobs runs an action of the repository (`uses: ./…`) outside .github, so
// code nobody compared with the working branch would give the job's verdict; the job runs here, and so it does when a
// workflow cannot be read.
func (c *Ci) actionsOutside(ctx context.Context, req ciPlaceAsk, job molten.PipelineJob, workflows *ciWorkflows) (ciPlace, bool) {
	sha := shortSha(req.sha)
	var seen []string
	for _, name := range job.RemoteJobs {
		workflow, _, ok := molten.SplitRemoteJob(name)
		if !ok || slices.Contains(seen, workflow) {
			continue
		}
		seen = append(seen, workflow)
		read := workflows.file(ctx, workflow)
		if read.err != nil {
			return ciPlace{place: CiPlaceLocal, why: fmt.Sprintf("local: %s could not be read on %s", workflow, sha),
				text: uimsg.Make("mission.ci.overflow.workflowUnreadable", "workflow", workflow, "sha", sha)}, true
		}
		for _, match := range localActionRe.FindAllStringSubmatch(read.text, -1) {
			target := path.Clean(strings.TrimPrefix(match[1], "./"))
			if target == ciGithubDir || strings.HasPrefix(target, ciGithubDir+"/") {
				continue
			}
			return ciPlace{place: CiPlaceLocal, why: fmt.Sprintf("local: %s uses the action %s, outside %s, whose code nobody compared with the working branch", workflow, match[1], ciGithubDir),
				text: uimsg.Make("mission.ci.overflow.actionOutside", "workflow", workflow, "action", match[1])}, true
		}
	}
	return ciPlace{}, false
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

// publishingJobs are the jobs among jobs that publish their status (ciStatusJobs).
func publishingJobs(project string, pipeline *molten.Pipeline, jobs []molten.PipelineJob) []molten.PipelineJob {
	statuses := ciStatusJobs(project, pipeline)
	return slices.DeleteFunc(slices.Clone(jobs), func(job molten.PipelineJob) bool { return !statuses(job.Name) })
}

// statusNote keeps a status's description within what GitHub keeps.
func statusNote(note string) string {
	if utf8.RuneCountInString(note) <= ciStatusNoteMax {
		return note
	}
	runes := []rune(note)
	return string(runes[:ciStatusNoteMax-1]) + "…"
}

// remoteWhere names the runs that ran a job, as its status says it: "github-actions run 42", or "self-hosted vps-atelier run
// 42" when runner is the project's own machine that ran all of them (#2982).
func remoteWhere(jobs []remoteci.CommitJob, runner string) string {
	target := ciRemoteTarget
	if runner != "" {
		target = ciRunnerTarget + " " + runner
	}
	ids := remoteci.RunIds(jobs)
	if len(ids) == 0 {
		return target
	}
	words := make([]string, 0, len(ids))
	for _, id := range ids {
		words = append(words, strconv.FormatInt(id, 10))
	}
	if len(words) == 1 {
		return target + " run " + words[0]
	}
	return target + " runs " + strings.Join(words, ", ")
}

// ranOnNote is the description of a status published from a remote run: SaaSFoundryAI's gate reads "ran on <where>".
func ranOnNote(where string) string {
	return "ran on " + where
}

// pinnedRepo is the project's GitHub repository as origin says in the repository's own configuration, the one every
// worktree shares: a worktree's configuration of its own cannot point the reads and the statuses at another repository.
func (c *Ci) pinnedRepo(ctx context.Context, project string) string {
	common, err := c.git(ctx, project, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil || common == "" {
		return ""
	}
	out, err := c.git(ctx, project, "config", "--file", filepath.Join(common, "config"), "--get", "remote.origin.url")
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

// ciRemoteFollow is the jobs of a run that wait for the remote CI, and what is known of the commit's runs: last holds
// each job's coverage at the last read GitHub answered.
type ciRemoteFollow struct {
	c        *Ci
	progress *ciRunProgress
	rec      CiRunRecord
	// The pipeline's ci.prepare, which a job's verdict is hashed with (#2988).
	prepare  *molten.PipelineCommand
	statuses func(string) bool
	// runners: the labels of the project's own machines, which name where a job ran when all of it ran there (#2982).
	runners []string
	runHere func([]molten.PipelineJob)
	timing  ciRemoteTiming
	started time.Time
	pending []molten.PipelineJob
	back    []molten.PipelineJob
	last    map[string]remoteci.Coverage
	errors  int
	noRunAt time.Time
}

// followRemote follows the jobs of a run that start remote until each one has a verdict, or runs here (runHere, by lane)
// when its remote run cannot give one. It returns when none is left, or when the run is cancelled. A panic fails the
// jobs it still followed: none is left running, and the run is not green.
func (c *Ci) followRemote(progress *ciRunProgress, rec CiRunRecord, prepare *molten.PipelineCommand, jobs []molten.PipelineJob, statuses func(string) bool,
	runners []string, runHere func([]molten.PipelineJob)) {
	f := &ciRemoteFollow{c: c, progress: progress, rec: rec, prepare: prepare, statuses: statuses, runners: runners, runHere: runHere, timing: c.remoteTiming(), started: c.now(),
		pending: slices.Clone(jobs), last: map[string]remoteci.Coverage{}}
	defer func() {
		if err := panichandler.PanicHandler("molten:mission:ci:remote", recover()); err != nil {
			f.failPending(err)
		}
	}()
	ctx := c.runContext(rec.Dir)
	project := rec.executionProject()
	repo := c.pinnedRepo(ctx, project)
	gh := c.remoteGh(project, repo)
	names := make([]string, 0, len(jobs))
	whys := map[string]string{}
	for _, job := range jobs {
		names = append(names, job.Name)
		whys[job.Name] = remoteWhyOf(rec, job.Name)
		f.say(job.Name, fmt.Sprintf("%s: %s on %s gives this job's verdict (%s)", whys[job.Name], strings.Join(job.RemoteJobs, ", "), shortSha(rec.Sha), ciRemoteTarget))
	}
	progress.setJobs(names, func(j *CiJobRecord) {
		j.Status = CiStateRunning
		j.StartedAt = f.started.UnixMilli()
	})
	for _, job := range jobs {
		f.seed(job)
	}
	// Posted before the first read and waited for: a pending status never lands after the verdict's.
	for _, job := range jobs {
		if statuses(job.Name) {
			c.postStatus(project, rec.Sha, job.Name, "pending", strings.TrimPrefix(whys[job.Name], "remote: ")+": waiting for the remote CI ("+ciRemoteTarget+")")
		}
	}
	for len(f.pending) > 0 {
		if c.checkCancelled(rec.Dir) || ctx.Err() != nil {
			f.cancelAll()
			return
		}
		f.look(ctx, gh, repo)
		f.expire()
		f.giveBack()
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
	sha := shortSha(f.rec.Sha)
	for _, job := range slices.Clone(f.pending) {
		cover := remoteci.Cover(runs, job.RemoteJobs)
		f.last[job.Name] = cover
		f.remember(job.Name, cover)
		switch cover.State {
		case remoteci.CoverGreen:
			f.finish(job, CiStateSuccess, cover, "", "", nil)
		case remoteci.CoverRed:
			failed := *cover.Failed
			conclusion := failed.Conclusion
			failedOnly := []remoteci.CommitJob{failed}
			why := fmt.Sprintf("the remote job %s ended in %s in %s", failed.Name, conclusion, remoteWhere(failedOnly, remoteci.RunnerOf(failedOnly, f.runners)))
			cover.Jobs = []remoteci.CommitJob{failed}
			f.finish(job, CiStateFailure, cover, failed.Url, why,
				uimsg.Make("mission.ci.overflow.remoteRed", "job", failed.Name, "conclusion", conclusion, "run", strconv.FormatInt(failed.RunId, 10)))
		case remoteci.CoverAmbiguous:
			f.here(job, fmt.Sprintf("local: %s matches jobs of more than one workflow on %s", cover.Ambiguous, sha),
				uimsg.Make("mission.ci.overflow.ambiguous", "job", cover.Ambiguous, "sha", sha))
		case remoteci.CoverGoing:
			if label, lost := f.machineGoneOffline(ctx, cover.All); lost {
				f.here(job, "local: the project's runner "+label+" went offline before it started the job", uimsg.Make("mission.ci.overflow.runnerLost", "runner", label))
				continue
			}
			runner := remoteci.RunnerOf(cover.Jobs, f.runners)
			where := remoteWhere(cover.Jobs, runner)
			f.progress.setJob(job.Name, func(j *CiJobRecord) { j.Where, j.Runner = where, runner })
			f.wait(job.Name, "waiting for "+where, uimsg.Make("mission.ci.overflow.waitRun", "where", where), cover.Jobs[0].Url)
		case remoteci.CoverMissing:
			// Only a run of the missing job's own workflow can still run it: another workflow's run is not waited for.
			if runs.GoingFor(cover.Missing) {
				f.wait(job.Name, "waiting for the remote runs of "+sha, uimsg.Make("mission.ci.overflow.waitRuns", "sha", sha), "")
				continue
			}
			missing := strings.Join(cover.Missing, ", ")
			f.here(job, fmt.Sprintf("local: no remote run ran %s on %s", missing, sha), uimsg.Make("mission.ci.overflow.notCovered", "jobs", missing, "sha", sha))
		}
	}
}

// ciRemoteWaiting: the statuses GitHub gives a job that no runner has picked up yet. Any other status, a job in progress or
// one that is over, is a job a runner had.
func ciRemoteWaiting(status string) bool {
	switch status {
	case "queued", "waiting", "pending", "requested":
		return true
	}
	return false
}

// machineGoneOffline: the project's machine that a job's remote jobs wait for, and that GitHub now lists offline. Only a job
// that no machine has started is taken back (every remote job of it that asks for the label is still queued): GitHub keeps
// such a job queued for a runner that is not there until its own timeout, which would hold the run for the whole limit and
// end it red. A job the machine has started stays remote, and so does one waiting for a machine whose state is not known,
// which says nothing about the job. A leg of a matrix that the machine ran to its end counts as started too, and so the
// legs still queued stay remote with it: jobs are all of the job's remote jobs, the ones that are over included. The state
// comes from the same read the panel and the placement use, so a poll of the jobs asks GitHub for the runners no more often
// than ciRunnersTTL.
func (f *ciRemoteFollow) machineGoneOffline(ctx context.Context, jobs []remoteci.CommitJob) (string, bool) {
	project := f.rec.executionProject()
	for _, label := range f.runners {
		queued, started := false, false
		for _, job := range jobs {
			if !job.RanOn(label) {
				continue
			}
			if ciRemoteWaiting(job.Status) {
				queued = true
			} else {
				started = true
			}
		}
		if !queued || started {
			continue
		}
		if f.c.runnerStateOf(ctx, project, label, ciRunnersTTL, false).state == remoteci.RunnerOffline {
			return label, true
		}
	}
	return "", false
}

// unreachable: GitHub could not answer. A project it can never answer for runs here at once. One out of reach for a moment
// is asked again; after ciRemoteErrors failures in a row, the jobs whose remote job was seen going keep waiting for it, up
// to the limit, and the others run here.
func (f *ciRemoteFollow) unreachable(reason remoteci.Reason) {
	f.errors++
	if !hardReason(reason) && f.errors < ciRemoteErrors {
		return
	}
	detail, _ := reason.Describe()
	why, text := "local: the remote CI cannot be read: "+detail, uimsg.Make("mission.ci.overflow.unreadable", "detail", detail)
	for _, job := range slices.Clone(f.pending) {
		if !hardReason(reason) && f.last[job.Name].Going {
			continue
		}
		f.here(job, why, text)
	}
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

// expire settles the jobs still pending at the timing's limit: one whose remote job was still going at the last read is
// red, with the reason; one no remote job ran runs here, since nothing gave it a verdict.
func (f *ciRemoteFollow) expire() {
	if f.c.now().Sub(f.started) < f.timing.limit {
		return
	}
	minutes := minutesOf(f.timing.limit)
	sha := shortSha(f.rec.Sha)
	for _, job := range slices.Clone(f.pending) {
		if last := f.last[job.Name]; !last.Going {
			missing := strings.Join(job.RemoteJobs, ", ")
			if len(last.Missing) > 0 {
				missing = strings.Join(last.Missing, ", ")
			}
			f.here(job, fmt.Sprintf("local: no remote run ran %s on %s within %s min", missing, sha, minutes),
				uimsg.Make("mission.ci.overflow.notCoveredInTime", "jobs", missing, "sha", sha, "minutes", minutes))
			continue
		}
		rec := f.progress.job(job.Name)
		where := rec.Where
		if where == "" {
			where = ciRemoteTarget
		}
		why := fmt.Sprintf("%s did not finish within %s min", where, minutes)
		f.finishWhere(job, CiStateFailure, where, rec.Runner, rec.Url, "remote: "+why, why, uimsg.Make("mission.ci.overflow.timeout", "where", where, "minutes", minutes), true)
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

// here gives a job back to this computer, with why: it queues again, and giveBack runs it with the others given back at
// the same read, by lane.
func (f *ciRemoteFollow) here(job molten.PipelineJob, why string, text *uimsg.Text) {
	f.drop(job)
	f.say(job.Name, why)
	f.cameBack(job.Name)
	f.progress.setJob(job.Name, func(j *CiJobRecord) {
		j.Status, j.StartedAt = CiStateQueued, 0
		j.Place, j.Why, j.WhyText = CiPlaceLocal, why, text
		j.Where, j.Runner, j.Url, j.Wait, j.WaitText = "", "", "", "", nil
	})
	f.back = append(f.back, job)
}

// giveBack runs here the jobs given back since the last time, in the order the pipeline declares them, so that the jobs
// of one lane still run one after the other and stop at the first that fails.
func (f *ciRemoteFollow) giveBack() {
	if len(f.back) == 0 {
		return
	}
	back := f.back
	f.back = nil
	f.runHere(back)
}

func (f *ciRemoteFollow) cancelAll() {
	names := make([]string, 0, len(f.pending))
	for _, job := range f.pending {
		names = append(names, job.Name)
	}
	f.pending = nil
	f.progress.setJobs(names, func(j *CiJobRecord) {
		j.Status, j.Wait, j.WaitText = CiStateCancelled, "", nil
		j.Remote = stopRemote(j.Remote)
	})
}

// failPending: the follower stopped on a panic. The jobs it still followed are red with the reason, the ones given back
// still run here.
func (f *ciRemoteFollow) failPending(err error) {
	names := make([]string, 0, len(f.pending))
	for _, job := range f.pending {
		names = append(names, job.Name)
	}
	f.pending = nil
	finished := f.c.now().UnixMilli()
	why := "the remote CI could not be followed: " + err.Error()
	f.progress.setJobs(names, func(j *CiJobRecord) {
		j.Status, j.FinishedAt, j.Wait, j.WaitText = CiStateFailure, finished, "", nil
		j.Remote = stopRemote(j.Remote)
		j.Why, j.WhyText = why, uimsg.Make("mission.ci.overflow.followFailed", "detail", err.Error())
	})
	// Their pending statuses are settled too: none stays pending on the commit.
	for _, name := range names {
		if f.statuses(name) {
			go f.c.publishStatus(f.rec.executionProject(), f.rec.Sha, name, "failure", "remote: "+why)
		}
	}
	f.giveBack()
}

// finish records what the remote jobs that ran a job's commands concluded: green, or red with the one that failed.
func (f *ciRemoteFollow) finish(job molten.PipelineJob, status string, cover remoteci.Coverage, url string, why string, text *uimsg.Text) {
	if url == "" && len(cover.Jobs) > 0 {
		url = cover.Jobs[0].Url
	}
	runner := remoteci.RunnerOf(cover.Jobs, f.runners)
	where := remoteWhere(cover.Jobs, runner)
	note := ranOnNote(where)
	if status == CiStateFailure {
		note += ": failed"
	}
	f.finishWhere(job, status, where, runner, url, note, why, text, cover.PullRequest)
}

// finishWhere records a remote verdict as the job's own on this code, and publishes it, with note, where the job
// publishes statuses. thisCommit: the verdict holds for this commit only, never for another with the same code (a pull
// request's run tested a merge of it; a run past its limit said nothing of the code).
func (f *ciRemoteFollow) finishWhere(job molten.PipelineJob, status string, where string, runner string, url string, note string, why string, text *uimsg.Text, thisCommit bool) {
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
		j.Remote = stopRemote(j.Remote)
		j.Where, j.Runner, j.Url, j.Wait, j.WaitText = where, runner, url, "", nil
		if why != "" {
			j.Why, j.WhyText = why, text
		}
	})
	place := jobRecordOf(rec, job.Name)
	verdict := CiVerdict{
		Status: status, RunId: f.rec.Id, FinishedAt: finished.UnixMilli(), Hash: jobHash(job, f.prepare, f.c.branchOf(f.rec)),
		Sha: f.rec.Sha, Place: CiPlaceRemote, Where: where, Runner: runner, Url: url, Why: place.Why, WhyText: place.WhyText,
	}
	if thisCommit {
		verdict.OnlySha = f.rec.Sha
	}
	f.c.writeVerdict(f.rec.Dir, f.rec.Sha, f.rec.Tree, job.Name, verdict)
	// #2989: a cancelled run posts no status on its commit, as a local job's (runJob).
	if !f.statuses(job.Name) || f.c.checkCancelled(f.rec.Dir) {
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
	return fmt.Sprintf("%s, reused from %s, same tree", ranOnNote(verdict.Where), shortSha(from))
}
