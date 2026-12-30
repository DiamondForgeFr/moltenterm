// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Heavy-work slots (#2767, FR-SHELL-161). A full test suite, a build or a browser test takes every core it is given, so
// two at once fill a 10-core computer. `molten slot run -- <command>` asks wavesrv for a place, waits its turn in a queue,
// runs the command narrower (GOMAXPROCS, VITEST_MAX_WORKERS) and at a lower priority, and gives the place back when the
// command ends or its holder dies. Nothing is ever refused for good and nothing is ever stopped: a command that has to
// wait says so and why.
//
// The broker (broker.go) holds the places; this file is what the wrapper and wavesrv say to each other, and the words the
// waiting wrapper prints. The words stay English: an agent reads them.

const (
	// SlotLeaseTTL is how long a place lives without being renewed, and SlotRenewEvery how often its wrapper renews it. A
	// lease alone releases a holder on a system that cannot tell whether a process still runs; where it can, the process is
	// the proof and the lease only frees a waiter or a grant that nobody claimed.
	SlotLeaseTTL   = 45 * time.Second
	SlotRenewEvery = 15 * time.Second
	// SlotPollWait is the longest one request waits for a change of its place before it answers again: the wrapper asks again
	// at once, which renews its lease.
	SlotPollWait = 15 * time.Second
	// SlotSweepEvery is how rarely a request looks for holders that ended: the sweep reads the process table.
	SlotSweepEvery = 5 * time.Second

	// SlotNice is the priority a heavy command runs at: the developer's own apps keep the cores first.
	SlotNice = 10

	// ExitNoSlot is what `molten slot run --no-wait` exits with when no place is free (EX_TEMPFAIL of sysexits.h).
	ExitNoSlot = 75

	// The states of a request. A request that waits is SlotWaiting, one that has a place SlotGranted. SlotJoined: it runs
	// inside the place its environment names (MOLTEN_SLOT) and holds nothing of its own. SlotBusy: it did not want to wait
	// and no place is free. SlotGone: the place it names is unknown (its wrapper took too long to renew it, or wavesrv
	// started again). SlotRefused: the system cannot hold what was asked.
	SlotGranted = "granted"
	SlotWaiting = "waiting"
	SlotJoined  = "joined"
	SlotBusy    = "busy"
	SlotGone    = "gone"
	SlotRefused = "refused"

	// SlotEnvVar names the place a command runs in: a wrapper sets it for its command, and a nested `molten slot run` that
	// sees it runs in the same place and never waits. SlotOwnerEnvVar names the process that holds that place (the wrapper:
	// "<pid>:<start in ms>"): wavesrv that started again does not know the place, and joins the nested run when its owner runs.
	SlotEnvVar      = "MOLTEN_SLOT"
	SlotOwnerEnvVar = "MOLTEN_SLOT_OWNER"
)

// FormatSlotOwner is the value of SlotOwnerEnvVar for the wrapper process pid, started at startMs.
func FormatSlotOwner(pid int32, startMs int64) string {
	return strconv.Itoa(int(pid)) + ":" + strconv.FormatInt(startMs, 10)
}

// ParseSlotOwner reads a SlotOwnerEnvVar: 0 and 0 for one that is not a pid, a colon and a start time.
func ParseSlotOwner(value string) (int32, int64) {
	pidText, startText, ok := strings.Cut(strings.TrimSpace(value), ":")
	if !ok {
		return 0, 0
	}
	pid, err := strconv.ParseInt(pidText, 10, 32)
	start, startErr := strconv.ParseInt(startText, 10, 64)
	if err != nil || startErr != nil || pid <= 0 || start < 0 {
		return 0, 0
	}
	return int32(pid), start
}

// Holder says who a heavy run belongs to. Pid and PidStartMs name the process whose end gives the place back (the
// wrapper's; for `molten slot acquire` the script's shell); the rest is what the companion shows. A command line is never
// kept, only its Kind.
type Holder struct {
	Pid        int32  `json:"pid,omitempty"`
	PidStartMs int64  `json:"pidstart,omitempty"`
	BlockId    string `json:"blockid,omitempty"`
	// WorkspaceId is the block's workspace, set by wavesrv from the caller's token.
	WorkspaceId string `json:"workspaceid,omitempty"`
	// AgentPid is the coding agent whose shell tool runs the command (found by walking the wrapper's parents), Agent its
	// first name (set by wavesrv, which knows the agents' states).
	AgentPid int32  `json:"agentpid,omitempty"`
	Agent    string `json:"agent,omitempty"`
	// Subagent is the id of the sub-agent that runs the command (`molten slot run --subagent`, which the agent's PreToolUse
	// hook adds, #2772): a sub-agent's shell is its lead's, so only the hook can tell them apart. "" for the lead's.
	Subagent string `json:"subagent,omitempty"`
	Ticket   int    `json:"ticket,omitempty"`
	Branch   string `json:"branch,omitempty"`
	Kind     string `json:"kind,omitempty"`
	// Wide: the command keeps its own width (`--wide`), so its run time says nothing of the width a place gives (#2773).
	Wide bool `json:"wide,omitempty"`
	// Dir is the project's main checkout the run belongs to, "" when it belongs to none MoltenTerm knows: the priorities
	// name projects, so the place goes by it (#2986, FR-MC-055). A terminal says it from its folder and wavesrv cleans it.
	Dir string `json:"dir,omitempty"`
	// Finishing: the run finishes work started before (the local CI of a branch with an open pull request, an agent's own
	// tests), so it goes before a new agent of its priority. Only wavesrv sets it: a terminal's request has it cleared.
	Finishing bool `json:"finishing,omitempty"`
}

// SlotRequest is what `molten slot run` and `molten slot acquire` ask wavesrv, and ask again while they wait or hold a
// place.
type SlotRequest struct {
	Holder
	// Id continues a request already made: its place in the queue, or the place it holds. Empty for a new one.
	Id string `json:"id,omitempty"`
	// Seen is the stamp of the answer the caller printed last: the answer comes when it changed, or after SlotPollWait.
	Seen string `json:"seen,omitempty"`
	// NoWait: answer SlotBusy at once when no place is free.
	NoWait bool `json:"nowait,omitempty"`
	// Held: the caller runs under the place Id, and asks again for it after wavesrv started again and lost its table. A
	// place that runs is never taken back, so it is granted even when the ceiling dropped since.
	Held bool `json:"held,omitempty"`
	// Detached: no wrapper renews the place (`molten slot acquire`): it lasts as long as the process Pid, so the system
	// must be able to tell whether that process runs (SlotRefused otherwise).
	Detached bool `json:"detached,omitempty"`
	// Nested is the MOLTEN_SLOT the caller was started with, and NestedPid and NestedStartMs the process that owns that
	// place (the wrapper that started the caller's parents, MOLTEN_SLOT_OWNER). When wavesrv lost the place (it started again)
	// and its owner still runs, the caller joins it all the same: it would otherwise wait behind its own parent.
	Nested        string `json:"nested,omitempty"`
	NestedPid     int32  `json:"nestedpid,omitempty"`
	NestedStartMs int64  `json:"nestedstart,omitempty"`
	// Developer: the request is the developer's own (a run started from a window, #2768). It is queued ahead of the agents'
	// and in the order the developer's were asked. Only wavesrv's own work sets it: a terminal's request has it cleared.
	Developer bool `json:"developer,omitempty"`
	// Over: the developer chose to run anyway (#2768). The place is granted at once, over the ceiling and while the computer
	// is busy, and listed as over it. Cleared on a terminal's request like Developer.
	Over bool `json:"over,omitempty"`
	// Small: a test run on one or two files (jobline.SmallTest, #3178), which takes a small place beside the queue. A wavesrv
	// that does not know the field gives it a turn in the queue.
	Small bool `json:"small,omitempty"`
}

// SlotStatus is wavesrv's answer: where a request stands, and what the places are now. Stamp changes when the request's
// state or its place in the queue does, and nothing else: it is what a waiting wrapper compares to print a line only when
// its place changed.
type SlotStatus struct {
	Id       string `json:"id,omitempty"`
	State    string `json:"state"`
	Position int    `json:"position,omitempty"`
	Stamp    string `json:"stamp"`
	// Threads is the width of a heavy run (the value of GOMAXPROCS and VITEST_MAX_WORKERS) while the request holds a place.
	Threads int    `json:"threads,omitempty"`
	InUse   int    `json:"inuse"`
	Ceiling int    `json:"ceiling"`
	Max     int    `json:"max"`
	Open    bool   `json:"open"`
	Reason  string `json:"reason,omitempty"`
	// Small: the request holds or waits for a small place (#3178): the numbers above and the holders are the small ones'.
	Small bool `json:"small,omitempty"`
	// Holders are the places held now, for the waiting line.
	Holders []HeavyRun `json:"holders"`
}

// SlotRetryDelays is how long a wrapper that is queued waits before it asks again after an answer failed, one delay for each
// try: together they run about as long as a lease (SlotLeaseTTL), after which its place in the queue is gone anyway and the
// command runs without one.
var SlotRetryDelays = []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second, 16 * time.Second, 16 * time.Second}

// SlotReleaseRequest gives a place back, or leaves the queue.
type SlotReleaseRequest struct {
	Id string `json:"id"`
}

// SlotReleased says whether the place was held (or the request queued).
type SlotReleased struct {
	Released bool `json:"released"`
}

// SlotFreeRequest asks to free the place of an idle command (#3063): the developer's, from a window. The answer is a
// FreeResult.
type SlotFreeRequest struct {
	Id string `json:"id"`
}

func slotStamp(state string, position int) string {
	return state + ":" + strconv.Itoa(position)
}

// kindWords says a job kind in plain words. A kind nobody worded stays as it is.
func kindWords(kind string) string {
	switch kind {
	case "gotest":
		return "go test"
	case "buildfrontend":
		return "frontend build"
	case "buildbackend":
		return "backend build"
	case "moltenci":
		return "local CI"
	case "npmrun":
		return "npm script"
	case "e2e":
		return "browser tests"
	case "affected":
		return "affected tests"
	case "check":
		return "checks"
	}
	return kind
}

// RunWords names a heavy run for the waiting line: "Hilda #2758 vitest", "Hilda sub-agent a4e95569 #2758 vitest" when a
// sub-agent of Hilda's runs it.
func RunWords(run HeavyRun) string {
	var parts []string
	if run.Agent != "" {
		parts = append(parts, run.Agent)
	}
	if run.Subagent != "" {
		parts = append(parts, "sub-agent "+shortSubagent(run.Subagent))
	}
	if run.Ticket > 0 {
		parts = append(parts, "#"+strconv.Itoa(run.Ticket))
	}
	if run.Kind != "" {
		parts = append(parts, kindWords(run.Kind))
	}
	if len(parts) == 0 {
		return "a heavy run"
	}
	return strings.Join(parts, " ")
}

// shortSubagent is the start of a sub-agent's id, enough to tell the sub-agents of one session apart in a line.
func shortSubagent(id string) string {
	const shown = 8
	if len(id) <= shown {
		return id
	}
	return id[:shown]
}

// WaitLine is the one line a waiting wrapper prints when its place changed: who holds the places, and where it stands.
func WaitLine(st SlotStatus) string {
	var places []string
	for _, run := range st.Holders {
		places = append(places, RunWords(run))
	}
	held := ""
	if len(places) > 0 {
		held = " (" + strings.Join(places, ", ") + ")"
	}
	turn := "you are next"
	if st.Position > 1 {
		turn = fmt.Sprintf("%d ahead of you", st.Position-1)
	}
	if st.Small {
		return fmt.Sprintf("waiting to run beside the heavy-work queue: %s%s, %s", smallWords(st), held, turn)
	}
	if !st.Open {
		return fmt.Sprintf("waiting for a heavy-work slot: this computer is busy, so no heavy run starts beside another until it calms down%s, %s", held, turn)
	}
	return fmt.Sprintf("waiting for a heavy-work slot: %d of %d in use%s, %s", st.InUse, max(st.Ceiling, 1), held, turn)
}

// BusyLine is what `molten slot run --no-wait` says before it exits ExitNoSlot.
func BusyLine(st SlotStatus) string {
	var places []string
	for _, run := range st.Holders {
		places = append(places, RunWords(run))
	}
	held := ""
	if len(places) > 0 {
		held = " (" + strings.Join(places, ", ") + ")"
	}
	if st.Small {
		return "no small run starts now: " + smallWords(st) + held
	}
	if !st.Open {
		return "no heavy-work slot now: this computer is busy, so no heavy run starts beside another until it calms down" + held
	}
	return fmt.Sprintf("no heavy-work slot is free: %d of %d in use%s", st.InUse, max(st.Ceiling, 1), held)
}

// smallWords says in a clause why a small run does not start.
func smallWords(st SlotStatus) string {
	switch {
	case !st.Open:
		return "this computer's memory is at a critical level, so no small run starts beside heavy work until it eases"
	case st.InUse < st.Max:
		return "another MoltenTerm on this computer runs the small runs it takes at once"
	}
	return fmt.Sprintf("%d of %d small runs at once", st.InUse, st.Max)
}

// SlotLines is the human answer of `molten slot status`: one fact a line.
func SlotLines(s Slots) []string {
	lines := []string{
		fmt.Sprintf("places: %d, ceiling %d now, %d in use, %d threads each, %s", s.Max, s.Ceiling, s.InUse, s.Threads, openWords(s)),
	}
	lines = append(lines, slotRows(s)...)
	if len(s.Holders)+len(s.Queued)+len(s.Outside)+len(s.Small.Running)+len(s.Small.Queued) == 0 && !s.OutsideUnavailable {
		lines = append(lines, "no heavy command holds a place, waits or runs outside the queue")
	}
	return lines
}

// slotRows names each heavy command that holds a place, waits or runs outside the queue, a line each: `molten resources`
// and `molten slot status` say it the same way.
func slotRows(s Slots) []string {
	var lines []string
	for _, run := range s.Holders {
		lines = append(lines, "holds: "+heldWords(run))
	}
	for _, run := range s.Queued {
		lines = append(lines, fmt.Sprintf("waits: %s, place %d", RunWords(run), run.Position))
	}
	for _, run := range s.Small.Running {
		lines = append(lines, "small run, no slot taken: "+heldWords(run))
	}
	for _, run := range s.Small.Queued {
		lines = append(lines, fmt.Sprintf("small run, waits for a small place: %s, place %d", RunWords(run), run.Position))
	}
	for _, run := range s.Outside {
		words := RunWords(run)
		if run.Small {
			words += ", a small run"
		}
		if run.Freed {
			words += ", its slot was freed while it runs"
		}
		lines = append(lines, "outside the queue: "+words)
	}
	if s.OutsideUnavailable {
		lines = append(lines, "outside the queue: not looked for, this system gives no process table")
	}
	return lines
}

func heldWords(run HeavyRun) string {
	words := RunWords(run)
	if run.Id != "" {
		words += " [" + run.Id + "]"
	}
	if run.Branch != "" {
		words += " on " + run.Branch
	}
	if run.Over {
		words += ", over the ceiling"
	}
	if run.IdleSince > 0 {
		words += ", idle since " + time.UnixMilli(run.IdleSince).UTC().Format(time.RFC3339)
	}
	return words
}
