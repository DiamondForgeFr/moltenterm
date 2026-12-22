// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package tune re-reads what changed and proposes new placements of the local CI's jobs and a new budget of heavy work
// (#2983, FR-MC-052). One engine computes the proposals; `molten resources tune`, the CI/CD panel and the companion's
// Resources block all show its answer. It reads what MoltenTerm already recorded (the last runs of the local CI, the
// repository's visibility, the project's own runners, the budget of this computer) and invents nothing: a proposal rests on
// at least MinRuns runs, a gain is a figure of those runs or says it is not measured, and nothing here applies anything.
//
// The package is pure: its input is a value, its answer is a value, the clock is a parameter. Applying a proposal is the
// mission route's, in a window, one proposal at a time (pkg/molten/mission/ci_tune.go).
package tune

import (
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

const (
	// WindowRuns is how many of the latest runs of the local CI are read: the runs MoltenTerm keeps (maxCiRunsPerProj).
	WindowRuns = 20
	// MinRuns is how many runs a job or a setting needs before it is proposed anything: fewer say nothing.
	MinRuns = 5

	// A job, a setting or a pane is proposed in one band. The bands come in this order.
	BandPlacement = "placement"
	BandBudget    = "budget"
	BandSystem    = "system"

	// What a proposal changes.
	KindPlace    = "place"
	KindSlots    = "slots"
	KindCores    = "cores"
	KindAgents   = "agents"
	KindDevTools = "devtools"
	KindIndexing = "indexing"

	// The ids of the proposals that are not a job's: a job's is IdPlace + its name.
	IdPlace    = "place:"
	IdSlots    = "slots"
	IdCores    = "cores"
	IdAgents   = "agents"
	IdDevTools = "devtools"
	IdIndexing = "indexing"

	// The states a developer's answer leaves a proposal in.
	StateApplied   = "applied"
	StateDismissed = "dismissed"
	StateDone      = "done"

	// The places a job runs (molten.PipelinePlacement*), as the pipeline file says them.
	PlaceLocal  = "local"
	PlaceRemote = "remote"
	PlaceLoaded = "loaded"

	// The visibility of the repository (remoteci.Visibility*); empty when it could not be read.
	VisibilityPublic   = "public"
	VisibilityPrivate  = "private"
	VisibilityInternal = "internal"

	// The runner states of GitHub (remoteci.Runner*).
	RunnerOnline  = "online"
	RunnerBusy    = "busy"
	RunnerOffline = "offline"
	RunnerUnknown = "unknown"

	// What a pane of the system's settings is: the ids of the fixed list (panes.go).
	PaneDevTools = "devtools"
	PaneIndexing = "indexing"

	// The classes of system scanner that were among the heaviest processes of a run (scan.go).
	ScanMalware  = "malware"
	ScanIndexing = "indexing"

	// The system that has the two settings of the system's band.
	SystemDarwin = "darwin"

	// "Most" of the runs is strictly more than half of them.
	MostShare = 0.5
	// A wait for a heavy-work place shorter than this is not a wait.
	WaitFloorMs = int64(5 * 1000)
	// A job whose runs average this long is heavy: a public repository's remote CI takes it for nothing, always.
	HeavyJobMs = int64(5 * 60 * 1000)
	// A job shorter than this is not worth moving.
	MinJobMs = int64(60 * 1000)
	// How long a developer's answer stays listed under the proposals, with its Undo.
	SettledKeepMs = int64(24 * 60 * 60 * 1000)
)

// JobRun is one run of one job on this computer, from the run's own record.
type JobRun struct {
	Name       string
	DurationMs int64
	// WaitedMs is how long its lane waited for a heavy-work place; -1: that run did not record it.
	WaitedMs int64
}

// Load is what a run read of this computer while it ran (CiRunLoad of the run's record).
type Load struct {
	// Pressure is the worst memory pressure of its looks (resources.Pressure*); empty or unknown: none could be read.
	Pressure string
	Loaded   bool
	PerCore  float64
	// Held is the most heavy-work places held at once during the run.
	Held int
	// Slowed are the classes of system scanner (Scan*) among the ten heaviest processes of the run.
	Slowed []string
	// Scanned: the run took the process looks the classes come from (a system that gives none leaves it false).
	Scanned bool
}

// Run is a finished run of the local CI.
type Run struct {
	At   int64
	Jobs []JobRun
	// Load is nil when the run did not record one (a run from before it did).
	Load *Load
}

// Job is a job of the project's pipeline, with where a run places it.
type Job struct {
	Name  string
	Title string
	// NeedsComputer: the job always runs here. RemoteJobs counts the remote jobs that run its commands; none, and it cannot
	// go.
	NeedsComputer bool
	RemoteJobs    int
	// Placement is what the pipeline file says of the job (PlaceLocal, PlaceRemote, PlaceLoaded or empty), Effective where a
	// run places it when nothing keeps it here.
	Placement string
	Effective string
	// Unread: the job stays here only because the repository's visibility could not be read, which a placement of its own
	// overrides. Any other reason that keeps a job here (no ci.overflow, a branch that is not known) is not one a placement
	// changes, so a job kept here for it is never proposed a move.
	Unread bool
	// Runner is the label of the project's own machine its remote jobs run on, empty when they run on GitHub's. Ready: that
	// machine is online or busy. Exposed: a fork's pull request can start jobs on it (the fork guard of #2982).
	Runner  string
	Ready   bool
	Exposed bool
	// Gone: GitHub lists no runner under the label any more, so the job runs here each time whatever its placement says.
	Gone bool
}

// Runner is a machine of the project as GitHub lists it.
type Runner struct {
	Label      string
	State      string
	Registered int
}

// Mark is what the developer answered to a proposal, kept with the figures it was proposed on and with what the proposal
// said, so that the answer can be listed and taken back without working the proposal out again.
type Mark struct {
	State   string `json:"state"`
	Figures string `json:"figures,omitempty"`
	At      int64  `json:"at"`
	Band    string `json:"band,omitempty"`
	Kind    string `json:"kind,omitempty"`
	Job     string `json:"job,omitempty"`
	To      string `json:"to,omitempty"`
	Setting string `json:"setting,omitempty"`
	Pane    string `json:"pane,omitempty"`
	// Title and Note are what the answer is listed under: the proposal's own title, and what the answer did.
	Title     string      `json:"title,omitempty"`
	TitleText *uimsg.Text `json:"titletext,omitempty"`
	Note      string      `json:"note,omitempty"`
	NoteText  *uimsg.Text `json:"notetext,omitempty"`
	// What a change replaced, so that Undo puts it back: a placement word (empty: the job had none) or a number of the
	// budget (HadPrevious false: the setting was automatic). Undoable says the change remembers it.
	PreviousPlacement string `json:"previousplacement,omitempty"`
	PreviousValue     int64  `json:"previousvalue,omitempty"`
	HadPrevious       bool   `json:"hadprevious,omitempty"`
	Undoable          bool   `json:"undoable,omitempty"`
	// What a change wrote (a placement is To), so that Undo puts the previous value back only while this is still the value:
	// AppliedSet false says the change left the setting automatic, as the agents' number is.
	AppliedValue int64 `json:"appliedvalue,omitempty"`
	AppliedSet   bool  `json:"appliedset,omitempty"`
}

// Inputs is everything a proposal is worked out from, read at one moment.
type Inputs struct {
	Now int64
	Dir string
	// Runs are the finished runs of the local CI, newest first, at most WindowRuns.
	Runs []Run
	// Jobs are the jobs of the pipeline; none when it declares none.
	Jobs []Job
	// Visibility is the repository's, empty when it could not be read.
	Visibility string
	Runners    []Runner
	// RunnersKnown: the project's machines were read (a project that names none knows them: there are none).
	RunnersKnown bool
	Budget       resources.View
	// Folders are the folders of the agents' worktrees that exist in the project, and Copies how many worktrees they hold.
	Folders []string
	Copies  int
	Marks   map[string]Mark
}

// Read is what the engine read, in the summary line of the block and the first line of the CLI.
type Read struct {
	Runs       int    `json:"runs"`
	Days       int    `json:"days"`
	Visibility string `json:"visibility,omitempty"`
	// Runners are the project's machines with their state; RunnersKnown tells whether they were read.
	Runners      []RunnerRead `json:"runners"`
	RunnersKnown bool         `json:"runnersknown"`
	Slots        int          `json:"slots"`
	Agents       int          `json:"agents"`
	// KeptCores and KeptMem (bytes) are what is kept for the developer's own apps.
	KeptCores int   `json:"keptcores"`
	KeptMem   int64 `json:"keptmem"`
	// AgentMem is what an agent takes with its tools (bytes) and where that comes from (resources.From*).
	AgentMem     int64  `json:"agentmem"`
	AgentMemFrom string `json:"agentmemfrom"`
}

// RunnerRead is a machine as the summary says it.
type RunnerRead struct {
	Label string `json:"label"`
	State string `json:"state"`
}

// Proposal is one change, with why, what it gains and what it costs.
type Proposal struct {
	Id   string `json:"id"`
	Band string `json:"band"`
	Kind string `json:"kind"`
	// Title is the change in a sentence. Why, Gain and Cost say the figures behind it; an empty Cost says there is none.
	Title     string      `json:"title"`
	TitleText *uimsg.Text `json:"titletext,omitempty"`
	Why       string      `json:"why"`
	WhyText   *uimsg.Text `json:"whytext,omitempty"`
	Gain      string      `json:"gain"`
	GainText  *uimsg.Text `json:"gaintext,omitempty"`
	Cost      string      `json:"cost,omitempty"`
	CostText  *uimsg.Text `json:"costtext,omitempty"`
	// Key is the one figure the row shows at its right ("-23 min a run"); empty when the gain is not a figure.
	Key     string      `json:"key,omitempty"`
	KeyText *uimsg.Text `json:"keytext,omitempty"`
	// Job, From and To are a placement's: the job, where it goes now and where it is proposed.
	Job  string `json:"job,omitempty"`
	From string `json:"from,omitempty"`
	To   string `json:"to,omitempty"`
	// Runner is the project's own machine the job would run on, when it is not GitHub's.
	Runner string `json:"runner,omitempty"`
	// Setting is a budget proposal's number: the key it writes to (resources.Setting*), what it is now and what it becomes.
	// After 0 on a setting stands for automatic.
	Setting string `json:"setting,omitempty"`
	Before  int64  `json:"before,omitempty"`
	After   int64  `json:"after,omitempty"`
	// Pane is the system pane a system proposal opens (Pane*); Folders are the folders it is about.
	Pane    string   `json:"pane,omitempty"`
	Folders []string `json:"folders,omitempty"`
	// Figures says what the proposal rests on, rounded: the same figures and a proposal the developer answered "not now" stays
	// away; other figures bring it back. A system proposal has none: once answered, it is not proposed again.
	Figures string `json:"figures,omitempty"`
	// GainMs orders a band, biggest first; it is the time a placement frees on this computer, or a share of the runs.
	GainMs int64 `json:"gainms,omitempty"`
}

// Settled is a proposal the developer answered, listed under the others for a day with what Undo does.
type Settled struct {
	Id        string      `json:"id"`
	Band      string      `json:"band"`
	Kind      string      `json:"kind"`
	State     string      `json:"state"`
	At        int64       `json:"at"`
	Title     string      `json:"title"`
	TitleText *uimsg.Text `json:"titletext,omitempty"`
	// Note says what the answer did, for an applied proposal: where it was written and what happens next.
	Note     string      `json:"note,omitempty"`
	NoteText *uimsg.Text `json:"notetext,omitempty"`
	Job      string      `json:"job,omitempty"`
	To       string      `json:"to,omitempty"`
	Setting  string      `json:"setting,omitempty"`
	Pane     string      `json:"pane,omitempty"`
	// Undo: the answer can be taken back (an applied change that remembers what it replaced, a "not now").
	Undo bool `json:"undo"`
}

// Result is the engine's answer: what it read, the proposals in their bands, and the answers still listed.
type Result struct {
	Dir  string `json:"dir"`
	At   int64  `json:"at"`
	Read Read   `json:"read"`
	// Proposals are never null.
	Proposals []Proposal `json:"proposals"`
	Settled   []Settled  `json:"settled"`
	// Nothing: there is nothing to improve (no proposal, and none waiting under Settled that a window should show first).
	Nothing bool `json:"nothing"`
	// Unreadable: the runs could not be read (their records are unreadable), so nothing is proposed.
	Unreadable bool `json:"unreadable,omitempty"`
}

// Bands are the bands in the order a block shows them.
var Bands = []string{BandPlacement, BandBudget, BandSystem}
