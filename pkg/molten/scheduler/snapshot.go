// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"sort"
	"time"
)

// The Snapshot is the contract of `molten queue list --json`, of the moltenqueuelist command and of the molten:queue
// event (every field name lowercase, with no underscore):
//
//	{
//	  "at": 1764673200000,
//	  "priorities": { "version": 1, "entries": [ ... ], "updatedat": 0 },
//	  "room": {
//	    "slots":  { "max": 2, "ceiling": 2, "inuse": 1, "open": true, "reason": "" },        heavy-work places
//	    "agents": { "working": 4, "max": 6, "available": 2, "reason": "" }                  room for one more agent
//	  },
//	  "running": [ ... ],       the heavy runs that hold a place now
//	  "waiting": [ ... ],       every waiting task of every project in the order it runs: agent launches and heavy runs
//	  "yours": [ ... ],         the launches that wait for the developer (failed to start)
//	  "ask": "none",            what Brokk still has to ask: none | priorities | project:<folder>
//	  "longwait": []            ids of the tasks of the rest that wait more than LongWait
//	}
const (
	AskNone       = "none"
	AskPriorities = "priorities"
	AskProject    = "project:"

	// LongWait is how long a task of the rest may wait before Brokk says so, once.
	LongWait = 2 * time.Hour
)

// RoomPlaces are the heavy-work places.
type RoomPlaces struct {
	Max     int    `json:"max"`
	Ceiling int    `json:"ceiling"`
	InUse   int    `json:"inuse"`
	Open    bool   `json:"open"`
	Reason  string `json:"reason,omitempty"`
}

// RoomAgents is the room for agents.
type RoomAgents struct {
	Working   int    `json:"working"`
	Max       int    `json:"max"`
	Available int    `json:"available"`
	Reason    string `json:"reason,omitempty"`
}

// Room is what this computer gives now.
type Room struct {
	Slots  RoomPlaces `json:"slots"`
	Agents RoomAgents `json:"agents"`
}

// Row is a task of the queue. Only the fields that mean something for it are set.
type Row struct {
	Id       string `json:"id"`
	Source   string `json:"source"`
	Resource string `json:"resource"`
	// Kind is agent for a launch, else the heavy run's kind (moltenci, build, vitest, gotest...).
	Kind      string `json:"kind"`
	Dir       string `json:"dir,omitempty"`
	Ticket    int    `json:"ticket,omitempty"`
	Title     string `json:"title,omitempty"`
	TicketUrl string `json:"ticketurl,omitempty"`
	Milestone string `json:"milestone,omitempty"`
	// Provider is the coding agent of a launch; Agent the first name of the agent whose terminal runs a heavy run.
	Provider string `json:"provider,omitempty"`
	Agent    string `json:"agent,omitempty"`
	Branch   string `json:"branch,omitempty"`
	// Position is the place in the one list (1 is next); ResourcePosition the place among the tasks that wait for the same
	// thing (a place of heavy work, or room for an agent).
	Position         int `json:"position,omitempty"`
	ResourcePosition int `json:"resourceposition,omitempty"`
	// Class is the index of the priority that names the task, len(entries) for the rest; By what named it: ticket,
	// milestone, project or rest.
	Class      int    `json:"class"`
	By         string `json:"by"`
	ClassLabel string `json:"classlabel,omitempty"`
	// Why is what put it there: developer, share, pin, finishing, turn or order.
	Why       string `json:"why,omitempty"`
	Developer bool   `json:"developer,omitempty"`
	Finishing bool   `json:"finishing,omitempty"`
	Pinned    bool   `json:"pinned,omitempty"`
	// Wait is what it waits for besides its turn, as a code: loaded, memory, agentlimit (the computer has no room), after (a
	// ticket to merge), ticket, retry, finishing (a heavy run that finishes work waits first), or "".
	Wait       string `json:"wait,omitempty"`
	WaitingFor int    `json:"waitingfor,omitempty"`
	// EtaMs is the expected start in milliseconds from now, -1 when nobody can say.
	EtaMs int64 `json:"etams"`
	Since int64 `json:"since,omitempty"`
	// State is the launch's state in the agent queue (waiting, starting, held); "" for a heavy run.
	State     string `json:"state,omitempty"`
	Error     string `json:"error,omitempty"`
	ErrorCode string `json:"errorcode,omitempty"`
	Tries     int    `json:"tries,omitempty"`
	// Locked: the task cannot be dragged (it is starting now).
	Locked bool `json:"locked,omitempty"`
}

// RunningRow is a heavy run that holds a place, a small test run beside the places (Small, #3178), or an agent launch being
// started now (Kind agent, State starting).
type RunningRow struct {
	Id        string `json:"id"`
	Kind      string `json:"kind"`
	State     string `json:"state,omitempty"`
	Dir       string `json:"dir,omitempty"`
	Ticket    int    `json:"ticket,omitempty"`
	Agent     string `json:"agent,omitempty"`
	Branch    string `json:"branch,omitempty"`
	Since     int64  `json:"since,omitempty"`
	Over      bool   `json:"over,omitempty"`
	Developer bool   `json:"developer,omitempty"`
	Finishing bool   `json:"finishing,omitempty"`
	Small     bool   `json:"small,omitempty"`
}

// Snapshot is the queue at one look.
type Snapshot struct {
	At         int64        `json:"at"`
	Priorities Priorities   `json:"priorities"`
	Room       Room         `json:"room"`
	Running    []RunningRow `json:"running"`
	Waiting    []Row        `json:"waiting"`
	Yours      []Row        `json:"yours"`
	Ask        string       `json:"ask"`
	LongWait   []string     `json:"longwait"`
	// Proposed is the proposal an agent put before the developer and he has not answered (show.go).
	Proposed *Shown `json:"proposed,omitempty"`
}

// AskOf says what Brokk has still to ask: the priorities when the queue holds the work of two projects or more and none is
// set (or answered), and a project when work of one enters the queue that no priority names and the developer did not
// answer "with the rest" for. The decision is made here, so that a window only reads a field.
func AskOf(prio Priorities, waiting []Row) string {
	dirs := map[string]bool{}
	for _, row := range waiting {
		if row.Dir != "" {
			dirs[row.Dir] = true
		}
	}
	sorted := make([]string, 0, len(dirs))
	for dir := range dirs {
		sorted = append(sorted, dir)
	}
	sort.Strings(sorted)
	if prio.Empty() {
		if len(sorted) < 2 {
			return AskNone
		}
		for _, dir := range sorted {
			if prio.Asked[dir] != AskedRest {
				return AskPriorities
			}
		}
		return AskNone
	}
	for _, dir := range sorted {
		if !prio.KnowsProject(dir) {
			return AskProject + dir
		}
	}
	return AskNone
}

// LongWaiting are the ids of the tasks of the rest that have waited more than LongWait at the time now.
func LongWaiting(rows []Row, now time.Time) []string {
	rtn := []string{}
	for _, row := range rows {
		if row.By == ByRest && row.Since > 0 && now.Sub(time.UnixMilli(row.Since)) > LongWait && row.Wait == "" {
			rtn = append(rtn, row.Id)
		}
	}
	return rtn
}
