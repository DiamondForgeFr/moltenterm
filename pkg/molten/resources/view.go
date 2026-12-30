// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package resources measures this computer when somebody asks and works out a budget from it (#2766, FR-SHELL-161):
// how many heavy commands (full test suites, builds, browser tests) may run at once, how wide each one may be, and how
// many agents may work at once. Several delegated agents once ran their suites together and loaded a 10-core computer to
// 187: nothing told the orchestrating session what this computer can take.
//
// Nothing here polls. A Reader reads when it is asked (`molten resources`, the companion's block, a launch that waits
// for a place) and keeps only the last processor sample, to tell the busy share from two looks.
//
// The answer is a View, and its JSON is the contract of `molten resources --json` (every field name is lowercase, with no
// underscore). The tickets after A build on it and add rows to its lists, never fields to its meaning:
//
//	{
//	  "at": 1764673200000,                         unix ms of the look
//	  "machine": {
//	    "system": "darwin",                        the system's name (runtime.GOOS), for a debugging reader only
//	    "known": true,                             false: the system tells too little, the safe default budget applies
//	    "cores": 10, "perfcores": 8,               logical cores; cores meant for heavy work (cores when the system has no such notion)
//	    "load1": 7.8, "load5": 6.1, "percore": 0.78,   load averages and the 1-minute one per core (absent: unknown)
//	    "cpubusy": 0.71,                           share of the processors busy over the last look, 0 to 1 (absent: unknown)
//	    "cpupressure": 12.5,                       percent of the last 10 s in which a task waited for a processor (Linux with pressure-stall data only)
//	    "memtotal": 68719476736, "memavailable": 30064771072, "swapused": 0,   bytes (absent: unknown)
//	    "pressure": "normal",                      normal | warn | critical | unknown (never "normal" when it could not be read)
//	    "loaded": false                            the load is judged heavy: no heavy run starts beside another
//	  },
//	  "reserve": { "cores": 3, "mem": 13743895347 },   what is kept for the developer's own apps
//	  "slots": {
//	    "max": 2, "ceiling": 2, "inuse": 0,        heavy-work places; how many may run at once now; how many run
//	    "threads": 3,                              the width of one heavy run (GOMAXPROCS, VITEST_MAX_WORKERS)
//	    "open": true, "reason": "",                false with "machinebusy": no heavy run starts beside another (the first still does)
//	    "holders": [], "queued": [], "outside": [],   rows (HeavyRun): who holds a place, who waits for one, who runs with none (#2771);
//	                                                  a holder that did nothing for long has "idlesince" (unix ms, #3063), a command whose
//	                                                  place was freed while it runs is an outside row with "freed": true
//	    "outsideunavailable": true,                   only when the process table cannot be read here: "outside" is empty for lack of looking
//	    "small": { "max": 2, "running": [], "queued": [] },   test runs on one or two files (#3178): beside the places, "inuse" never counts them
//	    "width": []                                   kinds of heavy command run at two widths, with whether the wider one was faster (#2773)
//	  },
//	  "agents": {
//	    "working": 4, "max": 6, "available": 2,    agents at work (sub-agents included); the most the computer takes; what may start
//	    "reason": "", "cause": "",                 "machinebusy" or "agentlimit" when available is 0; with "machinebusy", "cause" is "memory" or "load"
//	    "perslot": 3, "permem": 1610612736,        agents per heavy place; the memory one agent is reckoned at
//	    "permemfrom": "default", "perslotfrom": "default",   where those two come from: default, measured (memory only) or learned (#2773)
//	    "permemsince": 0, "perslotsince": 0,       since when what was learned was taken, unix ms (absent unless learned)
//	    "measured": 0, "mem": 8589934592           agents whose process tree was measured; the memory those trees take
//	  },
//	  "settings": {                                the developer's numbers (#2773): each says whether it is in force, what is in use, and what automatic gives
//	    "reservecores": { "set": false, "value": 3, "auto": 3 },    cores kept for the developer's own apps
//	    "reservemem":   { "set": false, "value": 13743895347, "auto": 13743895347 },   bytes
//	    "slots":        { "set": true, "value": 4, "auto": 2 },     heavy-work places
//	    "agents":       { "set": false, "value": 6, "auto": 6 },    agents at work at once
//	    "freeidle":     { "set": false, "value": true, "auto": true }   an idle slot is freed by itself when another run waits (#3063)
//	  },
//	  "disk": { "data": { "free": 412316860416, "total": 994662584320 }, "low": false },   the volume the data lives on (absent: unreadable)
//	  "advice": "..."                              one sentence for a session to act on
//	}
//
// Every system-specific piece sits behind the small platform interface: one file per system (resources_darwin.go,
// resources_linux.go, resources_unix.go for what both share, resources_other.go for any other system). Windows is one
// more file, never a rewrite.
package resources

const (
	PressureNormal   = "normal"
	PressureWarn     = "warn"
	PressureCritical = "critical"
	// PressureUnknown: the system does not say, or could not be read. It never stands for "normal".
	PressureUnknown = "unknown"

	// ReasonMachineBusy: the state of the computer refuses what asks. For an agent that is a real risk only (a critical
	// memory pressure, the memory available under its floor, an extreme load: AgentCause says which, #3066); for a heavy run
	// beside another it is a load, a critical pressure or a warning with no room for one more run (HeavyOpen). The word is
	// the security fix's own (secfix.ReasonMachineBusy), so a launch that waits tells the same thing everywhere.
	ReasonMachineBusy = "machinebusy"
	// ReasonAgentLimit: the agents at work fill the places the computer has (secfix.ReasonAgentLimit).
	ReasonAgentLimit = "agentlimit"
)

// Machine is one look at this computer. A number the system did not give is nil (or 0 for the two that cannot be 0, the
// cores and the memory): a value is never guessed.
type Machine struct {
	System string `json:"system"`
	// Known: the cores and the memory were read on a system whose other readings are trusted. False sizes the budget at
	// SafeSlots and SafeAgents.
	Known bool `json:"known"`
	// Cores are the logical cores; PerfCores those meant for heavy work, the logical cores when the system has no such
	// notion (an Intel Mac, Linux).
	Cores     int `json:"cores"`
	PerfCores int `json:"perfcores"`
	// Load1 and Load5 are the load averages, PerCore the 1-minute one divided by Cores.
	Load1   *float64 `json:"load1,omitempty"`
	Load5   *float64 `json:"load5,omitempty"`
	PerCore *float64 `json:"percore,omitempty"`
	// CpuBusy is the share of every processor's time spent busy between two looks, 0 to 1.
	CpuBusy *float64 `json:"cpubusy,omitempty"`
	// CpuPressure is the share, 0 to 100, of the last 10 seconds in which some task waited for a processor.
	CpuPressure *float64 `json:"cpupressure,omitempty"`
	// Memory, in bytes.
	MemTotal     int64  `json:"memtotal,omitempty"`
	MemAvailable *int64 `json:"memavailable,omitempty"`
	SwapUsed     *int64 `json:"swapused,omitempty"`
	// Pressure is the system's own memory pressure: PressureNormal, Warn, Critical or Unknown.
	Pressure string `json:"pressure"`
	// Loaded is the verdict "heavy work would make everything slower": the load average per core over the hysteresis of
	// pkg/molten/machineload, or a processor pressure of CpuPressureLoaded and more.
	Loaded bool `json:"loaded"`
}

// Reserve is what the budget keeps for the developer's own apps.
type Reserve struct {
	Cores int   `json:"cores"`
	Mem   int64 `json:"mem"`
}

// HeavyRun is a heavy command: one that holds a place, waits for one or runs outside the queue. Only the fields that
// mean something for its list are set.
type HeavyRun struct {
	// Id names a held place or a queued request (the id its wrapper asks with); a run outside the queue has none.
	Id string `json:"id,omitempty"`
	// Agent is the first name of the agent that runs it, Ticket the ticket of its worktree, Kind what it is (the job
	// classifier's words: vitest, gotest, build, e2e...), Branch the branch of its worktree.
	Agent  string `json:"agent,omitempty"`
	Ticket int    `json:"ticket,omitempty"`
	Kind   string `json:"kind,omitempty"`
	Branch string `json:"branch,omitempty"`
	// Subagent is the id of the sub-agent of Agent that runs it (#2772), "" for the agent's own: a window names it from the
	// sub-agents it knows.
	Subagent string `json:"subagent,omitempty"`
	// WorkspaceId is the workspace of the terminal the command runs in, read from the caller's own token (#2767): a
	// window names the holders of its workspace exactly, and counts the others.
	WorkspaceId string `json:"workspaceid,omitempty"`
	// Since is when it started or began to wait, in unix milliseconds.
	Since int64 `json:"since,omitempty"`
	// Position is its place in the queue, 1 for the next (queued only).
	Position int `json:"position,omitempty"`
	// Cores and Mem are what its process tree takes now: cores busy, bytes resident.
	Cores float64 `json:"cores,omitempty"`
	Mem   int64   `json:"mem,omitempty"`
	// Over: the developer chose to run it anyway (#2768), so it holds a place over the ceiling (holders only).
	Over bool `json:"over,omitempty"`
	// Dir is the project's main checkout, "" when none is known; Finishing: it finishes work started before; Developer: the
	// developer started it from a window (#2986, FR-MC-055).
	Dir       string `json:"dir,omitempty"`
	Finishing bool   `json:"finishing,omitempty"`
	Developer bool   `json:"developer,omitempty"`
	// IdleSince is since when the process tree of a place did almost nothing, in unix milliseconds: the place is idle (#3063,
	// FR-MC-058). Absent while it works, and for a place that could not be read over the whole period (holders only).
	IdleSince int64 `json:"idlesince,omitempty"`
	// Freed: the place of this command was given back while it runs, so it runs with none (outside only).
	Freed bool `json:"freed,omitempty"`
	// Small: a test run on one or two files (#3178): beside the queue in Slots.Small, or outside it like any other.
	Small bool `json:"small,omitempty"`
}

// SmallRuns are the small test runs (#3178): they take no heavy-work place. Max is how many go at once on the whole computer,
// every MoltenTerm that runs counted; the rows are this one's.
type SmallRuns struct {
	Max     int        `json:"max"`
	Running []HeavyRun `json:"running"`
	Queued  []HeavyRun `json:"queued"`
}

// Slots are the heavy-work places.
type Slots struct {
	// Max is how many heavy commands may run at once, Ceiling how many may run at once now (Max, lowered while the
	// computer is busy with work that is not MoltenTerm's own, never below 1; Open says whether another may start), InUse
	// how many run.
	Max     int `json:"max"`
	Ceiling int `json:"ceiling"`
	InUse   int `json:"inuse"`
	// Threads is the width of one heavy run: the value of GOMAXPROCS and VITEST_MAX_WORKERS for a run that takes a place.
	Threads int `json:"threads"`
	// Open: a heavy run may start beside another (the first one always starts). False while the computer is loaded, its
	// memory pressure is critical, or it is under warning with no memory for one more run (Reason says ReasonMachineBusy,
	// HeavyOpen); a place already held is never taken back. It says nothing of agents, which Agents.Available does.
	Open   bool   `json:"open"`
	Reason string `json:"reason,omitempty"`
	// The rows are never null.
	Holders []HeavyRun `json:"holders"`
	Queued  []HeavyRun `json:"queued"`
	// Outside are the heavy commands that run with no place (an agent that typed `go test ./...`, a command whose wrapper
	// was killed, a build that ran when wavesrv started again): named, counted in the ceiling, never stopped (#2771).
	Outside []HeavyRun `json:"outside"`
	// OutsideUnavailable is told, as true, when the process table cannot be read here (a system that gives none): Outside
	// is then empty for lack of looking. It is absent otherwise.
	OutsideUnavailable bool `json:"outsideunavailable,omitempty"`
	// Small are the small test runs, which go beside the places and the queue.
	Small SmallRuns `json:"small"`
	// Width says, for each kind of heavy command run at two widths often enough, whether the wider one was clearly faster
	// (#2773): advice only, the formula does not change with it. Never null.
	Width []WidthNote `json:"width"`
}

// Agents are how many agents work and how many the computer takes.
type Agents struct {
	// Working counts the agents at work and their live sub-agents, Max what the computer takes, Available what may start
	// now: 0 while the computer's state is a real risk (Reason ReasonMachineBusy, and Cause says which limit) or the agents
	// fill their places (ReasonAgentLimit). A `warn` memory pressure or a loaded computer alone refuse nothing (#3066).
	Working   int    `json:"working"`
	Max       int    `json:"max"`
	Available int    `json:"available"`
	Reason    string `json:"reason,omitempty"`
	// Cause is the limit that refuses an agent, with Reason ReasonMachineBusy: CauseMemory (a critical pressure, or the memory
	// available under its floor) or CauseLoad (the load over 5 minutes at 10 per core or more). Absent otherwise.
	Cause string `json:"cause,omitempty"`
	// PerSlot is the agents one heavy place serves (an agent in delivery spends about a third of its time in tests and
	// builds, until this computer's own agents say how much); PerMem the memory one agent is reckoned at, in bytes
	// (DefaultPerAgentMem until two were measured, or learned).
	PerSlot int   `json:"perslot"`
	PerMem  int64 `json:"permem"`
	// PerMemFrom and PerSlotFrom say where those two come from: FromDefault, FromMeasured (the agents at work now, memory
	// only) or FromLearned (this computer's own use, #2773), and PerMemSince and PerSlotSince since when the learned one was
	// taken, in unix milliseconds (absent otherwise).
	PerMemFrom   string `json:"permemfrom"`
	PerMemSince  int64  `json:"permemsince,omitempty"`
	PerSlotFrom  string `json:"perslotfrom"`
	PerSlotSince int64  `json:"perslotsince,omitempty"`
	// Measured is how many agents' process trees were measured, Mem the memory they take (absent when none was).
	Measured int    `json:"measured"`
	Mem      *int64 `json:"mem,omitempty"`
}

// View is the budget of this computer at one look: the answer of `molten resources --json`.
type View struct {
	At      int64   `json:"at"`
	Machine Machine `json:"machine"`
	Reserve Reserve `json:"reserve"`
	Slots   Slots   `json:"slots"`
	Agents  Agents  `json:"agents"`
	// Settings says, for each of the developer's numbers, whether it is in force, what is in use and what automatic gives.
	Settings SettingsView `json:"settings"`
	// Disk is the free space of the volume the data lives on.
	Disk   Disk   `json:"disk"`
	Advice string `json:"advice"`
}
