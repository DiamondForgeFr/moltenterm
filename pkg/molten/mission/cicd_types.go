// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import "github.com/wavetermdev/waveterm/pkg/molten/uimsg"

// The CI/CD panel's live answer (#2695, epic #2693): everything the project's CI/CD runs, on this computer and on
// GitHub, merged in one answer of wavesrv so that every panel shows the same queue. The panel asks it (which tells
// wavesrv a panel shows the project) and takes the next ones from the event. It needs git, gh and .molten/project.json
// only: no ticket tool is read, a run's ticket comes from its pull request's linked issues.
//
// The names below are the panels' (frontend/moltenterm-shell/mission/cicd-live-client.ts).
const (
	CicdLiveCommand    = "moltenmissioncicdlive"
	CicdDismissCommand = "moltenmissioncicddismiss"
	CicdPlanCommand    = "moltenmissioncicdplan"
	CicdEvent          = "molten:mission:cicd"

	// Where a run comes from; the run row names itself from it.
	CicdSourceCi      = "ci"
	CicdSourceBuild   = "build"
	CicdSourceStep    = "step"
	CicdSourceSync    = "sync"
	CicdSourceRelease = "release"
	CicdSourceGithub  = "github"

	CicdPlaceLocal  = "local"
	CicdPlaceGithub = "github"

	// A run's state, the same words for every source: a local run is never queued or waiting (one local CI run per
	// project at a time, 1.1.0 queues them).
	CicdStateRunning     = "running"
	CicdStateQueued      = "queued"
	CicdStateWaiting     = "waiting"
	CicdStateSuccess     = "success"
	CicdStateFailure     = "failure"
	CicdStateCancelled   = "cancelled"
	CicdStateInterrupted = "interrupted"
	// A GitHub run that ended with no verdict: skipped, neutral, stale.
	CicdStateNeutral = "neutral"

	// A step's status, the words of the run row's phases (frontend PhaseStatus).
	CicdStepTodo    = "todo"
	CicdStepRunning = "running"
	CicdStepWaiting = "waiting"
	CicdStepDone    = "done"
	CicdStepFailed  = "failed"

	// A local CI job done without running: its green verdict on the same tree was reused (#2988).
	CicdConclusionReused = "reused"

	// The actions of the plan: their ids are these words, then ":" and the build's, step's or sync's own id (a workflow's
	// file), and "ci" and "release" alone.
	CicdActionCi      = "ci"
	CicdActionBuild   = "build"
	CicdActionRelease = "release"
	CicdActionStep    = "step"
	CicdActionDeploy  = "deploy"
	CicdActionSync    = "sync"
	CicdActionFlow    = "workflow"

	// How a job starts: the one place the Jobs tab files it under (schedule first, then events, then by hand).
	CicdTriggerSchedule = "schedule"
	CicdTriggerEvent    = "event"
	CicdTriggerManual   = "manual"

	CicdJobWorkflow = "workflow"
	CicdJobLocal    = "local"
	CicdJobBuild    = "build"
	CicdJobRelease  = "release"
	CicdJobStep     = "step"
	CicdJobDeploy   = "deploy"
	CicdJobSync     = "sync"

	// What a run has: ids are stable for the life of the run, so a panel keeps its unfolded rows.
	cicdIdCi     = "ci:"
	cicdIdGithub = "gh:"
	cicdIdRun    = "run:"
)

// CicdStep is a segment of a run's bar: a job of the local CI, a phase of a build or a release step, a job of a
// GitHub run.
type CicdStep struct {
	Id     string `json:"id"`
	Name   string `json:"name"`
	Status string `json:"status"`
	// The job's own result when it says more than the status: cancelled, skipped, timed_out.
	Conclusion string `json:"conclusion,omitempty"`
	// With the reused conclusion, the commit whose verdict on the same tree was kept, when the verdict named it.
	ReusedFrom string `json:"reusedfrom,omitempty"`
	Lane       string `json:"lane,omitempty"`
	StartedAt  int64  `json:"startedat,omitempty"`
	FinishedAt int64  `json:"finishedat,omitempty"`
	// How long the step usually takes (the median of its last green runs), 0 when it was not seen to end yet.
	UsualMs int64 `json:"usualms,omitempty"`
	// What a build's phase does, as the pipeline declares it.
	Text string `json:"text,omitempty"`
	Url  string `json:"url,omitempty"`
	// A GitHub job's own steps, in order.
	Substeps []CicdSubstep `json:"substeps,omitempty"`
	// Where a job of the local CI runs (#2984, FR-MC-053): CiPlaceLocal or CiPlaceRemote, why when it could have run
	// elsewhere, and for a remote one the run that runs it, what it waits for and the remote jobs that stand for it. Back: it
	// started remote and runs here now. Runner is the label of the project's own machine that ran it (#2982), when one did.
	Place    string       `json:"place,omitempty"`
	Why      string       `json:"why,omitempty"`
	WhyText  *uimsg.Text  `json:"whytext,omitempty"`
	Where    string       `json:"where,omitempty"`
	Runner   string       `json:"runner,omitempty"`
	Wait     string       `json:"wait,omitempty"`
	WaitText *uimsg.Text  `json:"waittext,omitempty"`
	Back     bool         `json:"back,omitempty"`
	Remote   []CicdRemote `json:"remote,omitempty"`
}

// CicdRemote is a job of the remote CI that gives a job of the local CI its verdict, with the step it is at while it runs
// (the GitHub run of the same answer says it).
type CicdRemote struct {
	File       string `json:"file,omitempty"`
	Name       string `json:"name"`
	RunId      int64  `json:"runid"`
	Url        string `json:"url,omitempty"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion,omitempty"`
	Sub        string `json:"sub,omitempty"`
	SubIndex   int    `json:"subindex,omitempty"`
	SubTotal   int    `json:"subtotal,omitempty"`
}

type CicdSubstep struct {
	Number     int    `json:"number"`
	Name       string `json:"name"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion,omitempty"`
	StartedAt  int64  `json:"startedat,omitempty"`
	FinishedAt int64  `json:"finishedat,omitempty"`
}

// CicdNow is where a running run is: its running step and, on GitHub, the running step of that job.
type CicdNow struct {
	Index int    `json:"index"`
	Step  string `json:"step"`
	// The step of the job that runs (GitHub), with its place among the job's steps.
	Sub      string `json:"sub,omitempty"`
	SubIndex int    `json:"subindex,omitempty"`
	SubTotal int    `json:"subtotal,omitempty"`
	Since    int64  `json:"since,omitempty"`
}

// CicdFailure says why a red run is red: the failed step and, on GitHub, the failed step of that job.
type CicdFailure struct {
	Step string `json:"step,omitempty"`
	Sub  string `json:"sub,omitempty"`
	// What the run itself said: a build's reason for stopping, the local CI's error.
	Detail     string      `json:"detail,omitempty"`
	DetailText *uimsg.Text `json:"detailtext,omitempty"`
}

type CicdPr struct {
	Number int    `json:"number"`
	Title  string `json:"title,omitempty"`
	Url    string `json:"url,omitempty"`
}

type CicdRun struct {
	// "ci:<run id>", "run:<run id>" or "gh:<run id>:<attempt>": one per run, the key of the mask.
	Id     string `json:"id"`
	Source string `json:"source"`
	Place  string `json:"place"`
	// The source's own id: the local run's, a GitHub run's number.
	Ref string `json:"ref"`
	// What the run is named: a build's or step's title, a workflow's name; empty for the local CI.
	Name string `json:"name,omitempty"`
	// The action that starts it again, as the plan names it ("ci", "build:gold", "release", "step:deploy-prod").
	ActionId string `json:"actionid,omitempty"`
	State    string `json:"state"`
	// A red run held in the queue until it is dismissed or the same run passes.
	Pinned bool `json:"pinned,omitempty"`
	// Still being prepared by wavesrv: a build fetching, verifying or preparing has no phase yet.
	Preparing bool   `json:"preparing,omitempty"`
	Branch    string `json:"branch,omitempty"`
	Detached  bool   `json:"detached,omitempty"`
	Sha       string `json:"sha,omitempty"`
	// The GitHub event that started the run (push, pull_request, schedule, workflow_dispatch, a tag).
	Event   string `json:"event,omitempty"`
	Attempt int    `json:"attempt,omitempty"`
	// The release the run belongs to, when it is the release followed's own.
	Tag string `json:"tag,omitempty"`
	// When the run was asked for, started and ended (Unix ms): a GitHub run waits between the first two.
	CreatedAt  int64 `json:"createdat,omitempty"`
	StartedAt  int64 `json:"startedat,omitempty"`
	FinishedAt int64 `json:"finishedat,omitempty"`
	// How long the run usually takes, 0 when there is no earlier green run to measure against.
	UsualMs int64        `json:"usualms,omitempty"`
	Steps   []CicdStep   `json:"steps"`
	Now     *CicdNow     `json:"now,omitempty"`
	Failure *CicdFailure `json:"failure,omitempty"`
	// The pull request the run is of and its ticket: the PR's linked issue, else the number its branch names.
	Pr     *CicdPr `json:"pr,omitempty"`
	Ticket int     `json:"ticket,omitempty"`
	// The run's page on GitHub.
	Url string `json:"url,omitempty"`
	// What a GitHub run shows as its title: the pull request's or the commit's.
	Title string `json:"title,omitempty"`
	// How a build's commit was verified (#2277).
	Verify    *BuildVerify `json:"verify,omitempty"`
	Error     string       `json:"error,omitempty"`
	ErrorText *uimsg.Text  `json:"errortext,omitempty"`
	// Why a local CI run's jobs wait: their lane has no heavy-work place yet (#2768). Absent once every lane has one.
	Wait     string      `json:"wait,omitempty"`
	WaitText *uimsg.Text `json:"waittext,omitempty"`
	// A local run still going: stopped by moltenmissioncancel (a build, a step) or moltenmissioncicancel (the CI).
	Cancel bool `json:"cancel,omitempty"`
	// A GitHub run that failed: its jobs can be run again.
	Rerun *CicdRerunKey `json:"rerun,omitempty"`
	// A GitHub run that gives verdicts to jobs of the local CI (#2984): the jobs' names, for "gives 3 verdicts to the local CI".
	Serves []string `json:"serves,omitempty"`
}

// CicdRerunKey is what starts a finished run again with the commands that exist: a GitHub run's id (failed jobs only
// when Failed), asked from the window through moltenmissionghrunrerun.
type CicdRerunKey struct {
	RunId  int64 `json:"runid"`
	Failed bool  `json:"failed,omitempty"`
}

type CicdSummary struct {
	Running int `json:"running"`
	// Red runs held in the queue, not dismissed.
	Failed int `json:"failed"`
	Queued int `json:"queued"`
	// The last run that ended, dismissed or not, for "at rest, last one 3 h ago".
	LastEndAt    int64  `json:"lastendat,omitempty"`
	LastEndState string `json:"lastendstate,omitempty"`
}

// CicdLast is the last run of an action.
type CicdLast struct {
	State      string `json:"state"`
	RunId      string `json:"runid,omitempty"`
	Source     string `json:"source,omitempty"`
	StartedAt  int64  `json:"startedat,omitempty"`
	FinishedAt int64  `json:"finishedat,omitempty"`
	Tag        string `json:"tag,omitempty"`
	// Where it stands while it runs: the step's name.
	Step string `json:"step,omitempty"`
	// How long the run usually takes, 0 when it is not known.
	UsualMs int64 `json:"usualms,omitempty"`
	// The share of the usual time at the moment the answer was built, -1 when it is not known. It is not what changes an
	// answer: a panel computes it again from startedat and usualms (cicdProgress in the client) as time goes by.
	Progress float64 `json:"progress"`
}

type CicdLive struct {
	Dir string `json:"dir"`
	// Grows with each change of the answer: a panel keeps the highest it saw.
	Rev int64 `json:"rev"`
	At  int64 `json:"at"`
	// What the GitHub side says: GithubStateOk, or why it cannot be read; empty before the collector read it.
	GithubState string `json:"githubstate,omitempty"`
	// gh's own error output, as GithubSnapshot.Message: data the panel shows beside the state, never a sentence of ours,
	// which is why it has no code of its own.
	GithubMessage string `json:"githubmessage,omitempty"`
	Repo          string `json:"repo,omitempty"`
	// GitHub's active runs are read every 20 s, with their jobs and steps: false when they come from the collector's
	// minute-long read.
	GithubLive bool  `json:"githublive"`
	GithubAt   int64 `json:"githubat,omitempty"`
	// What goes on now: red runs held first (newest first), then the runs going, the oldest start first.
	Runs []CicdRun `json:"runs"`
	// GitHub's runs queued or waiting, oldest first.
	Queued []CicdRun `json:"queued"`
	// The last four ends, newest first; a red run held or dismissed is not among them.
	Recent  []CicdRun   `json:"recent"`
	Summary CicdSummary `json:"summary"`
	// The release launched from the Project tab, when one is on its way: its row reads the release's own facts.
	Release *ReleaseSession `json:"release,omitempty"`
	// The last run of each action of the plan, by the action's id.
	Lasts map[string]CicdLast `json:"lasts"`
}

type CicdLiveRequest struct {
	Dir string `json:"dir"`
	// A caller that only reads (an agent, a script): the project is not marked as shown, no GitHub read starts.
	Passive bool `json:"passive,omitempty"`
}

type CicdDismissRequest struct {
	Dir string `json:"dir"`
	Id  string `json:"id"`
}

type CicdPlanRequest struct {
	Dir string `json:"dir"`
}

// CicdAction is something the pipeline lets the developer start from the panel. The actions start through the commands
// that exist (the local CI, a build, a release, a pipeline step, a dependency sync): the plan only names them.
type CicdAction struct {
	Id    string `json:"id"`
	Kind  string `json:"kind"`
	Place string `json:"place"`
	// The id the launching command takes: a build's or a step's id, the workflow's file.
	TargetId    string `json:"targetid,omitempty"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	// The build kind (gold, rc) or the adapter step's section.
	Variant string `json:"variant,omitempty"`
	// A deploy's environment; the window asks first when it is production-like or Confirm.
	Environment string `json:"environment,omitempty"`
	Confirm     bool   `json:"confirm,omitempty"`
	// A release's channels the pipeline declares steps for: "rc", "public".
	Channels []string `json:"channels,omitempty"`
	// A GitHub workflow: started by hand (workflow_dispatch), or only by events (nothing to launch).
	Dispatch  bool      `json:"dispatch,omitempty"`
	Automatic bool      `json:"automatic,omitempty"`
	File      string    `json:"file,omitempty"`
	Line      int       `json:"line,omitempty"`
	Last      *CicdLast `json:"last,omitempty"`
}

// CicdJob is one row of the Jobs tab: a job of a GitHub workflow, of the local CI, or something the pipeline starts by
// hand. The facts are the files' (the catalogue of cijobs.go and the pipeline); the words are the panel's.
type CicdJob struct {
	Id    string `json:"id"`
	Kind  string `json:"kind"`
	Place string `json:"place"`
	// The workflow's file, or the pipeline's.
	File string `json:"file,omitempty"`
	// The job's key in its file: a workflow's job id, a local job's name, a build's or step's id.
	Key         string `json:"key"`
	Name        string `json:"name,omitempty"`
	Group       string `json:"group,omitempty"`
	Workflow    string `json:"workflow,omitempty"`
	Description string `json:"description,omitempty"`
	Line        int    `json:"line,omitempty"`
	// The command of a local job, a build or a step.
	Run         string   `json:"run,omitempty"`
	Lane        string   `json:"lane,omitempty"`
	Order       int      `json:"order,omitempty"`
	Environment string   `json:"environment,omitempty"`
	If          string   `json:"if,omitempty"`
	Needs       []string `json:"needs,omitempty"`
	Uses        string   `json:"uses,omitempty"`
	// Runner is the label of the project's own machine that a workflow's job asks for with `runs-on` (#2982): the Jobs tab
	// says it where it says GitHub.
	Runner string `json:"runner,omitempty"`
	// Where the Jobs tab files it, and every event that starts it (a workflow's `on:`); a job started by hand has none.
	Trigger  string            `json:"trigger"`
	Triggers []WorkflowTrigger `json:"triggers"`
	// The job's soonest scheduled run (Unix ms), 0 when none is.
	NextAt int64 `json:"nextat,omitempty"`
	// The median of the job's last green runs this computer knows (the local CI's records, a build's runs), 0 when none.
	UsualMs int64 `json:"usualms,omitempty"`
	// A build that waits for the CI before it is built says how: "ci" (a green GitHub run of the commit, else the local
	// CI) or "ci-local" (always the local CI).
	Verifies string `json:"verifies,omitempty"`
	// A release's channels the pipeline declares steps for: "rc", "public".
	Channels []string `json:"channels,omitempty"`
	// The action that starts it, empty for a GitHub workflow's job: the workflow is the action.
	ActionId string `json:"actionid,omitempty"`
	// The last run of what starts it: the local CI's for a local job, the workflow's for a workflow's job.
	Last *CicdLast `json:"last,omitempty"`
}

type CicdNext struct {
	At       int64  `json:"at"`
	Workflow string `json:"workflow"`
	File     string `json:"file"`
	Cron     string `json:"cron"`
}

// CicdPlan is what the Actions and the Jobs tabs read: what can be started, and every job with when it runs.
type CicdPlan struct {
	Dir     string `json:"dir"`
	At      int64  `json:"at"`
	Valid   bool   `json:"valid"`
	Present bool   `json:"present"`
	// The pipeline file's errors, when it is not valid: no action is offered then.
	Errors  []string     `json:"errors,omitempty"`
	Actions []CicdAction `json:"actions"`
	Jobs    []CicdJob    `json:"jobs"`
	// The soonest scheduled run of any workflow, nil when none is scheduled.
	Next *CicdNext `json:"next,omitempty"`
	// The local CI's jobs publish their verdicts as commit statuses (ci.statuses).
	Statuses string `json:"statuses,omitempty"`
	// GitHub could not be read (gh missing, signed out, not a GitHub repository): the workflows' last runs are unknown.
	GithubState string `json:"githubstate,omitempty"`
}
