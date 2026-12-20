// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package scheduler is the one rule that orders everything which asks this computer for room (#2986, FR-MC-055): the agent
// launches the agent queue holds (FR-MC-054, pkg/molten/agentqueue) and the heavy runs waiting for a slot of the broker
// (FR-SHELL-161, pkg/molten/resources). Both take their next task from the same priorities, which only the developer
// writes.
//
// The rules are pure: no file, no goroutine, no clock of their own (the time is given), so they are table-tested (task.go,
// priorities.go, rank.go, gate.go, estimate.go, explain.go, propose.go, draft.go). What touches the world is thin and sits
// around them: the priorities' file (store.go), the route and the CLI's commands (route.go), the live state with the
// adapters of the two queues and the debounced event (live.go) and the queue's snapshot (build.go, snapshot.go).
//
// The rule, in order (rank.go):
//
//  1. The developer's own runs from a window go ahead of everything (#2768, slot queue).
//  2. A task's class is the best priority that names it: its ticket, the milestone of its ticket, its project. None: the
//     rest, which is last.
//  3. An entry with a share gets that part of the starts of each resource while it has waiting work; without shares the
//     classes go in strict order.
//  4. Inside a class, what the developer placed by hand goes first, then the work that finishes (a local CI of a pull
//     request, a running agent's tests) before a new agent, then the projects take turns, then arrival.
//  5. A task that waits for another ticket keeps its place and is skipped by the picker.
//
// With no priorities set the order is exactly what it was before this package: the agent queue's round-robin and the
// broker's first come first served. Nothing that runs is ever stopped: the rule only orders what waits.
package scheduler

import (
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
)

const (
	KindProject   = "project"
	KindMilestone = "milestone"
	KindTicket    = "ticket"

	// FileVersion is the layout of priorities.json; a file of another version is set aside.
	FileVersion = 1

	// MaxEntries bounds the list; MaxSharePercent bounds the shares' sum, so that the rest always keeps a part.
	MaxEntries      = 20
	MaxSharePercent = 90
	maxMilestone    = 100

	// AskedRest: the developer answered "with the rest" for this project, so Brokk does not ask again.
	AskedRest = "rest"

	// ByRest says a task is named by no priority.
	ByRest = "rest"
)

// Entry is one priority. A project names every task of the folder, a milestone every task of a ticket in it, a ticket one.
type Entry struct {
	Kind string `json:"kind"`
	// Dir is the project's main checkout.
	Dir       string `json:"dir"`
	Milestone string `json:"milestone,omitempty"`
	Ticket    int    `json:"ticket,omitempty"`
	// Share is the part, in percent of the starts, this priority gets while it has work waiting; 0 is none: strict order.
	Share int `json:"share,omitempty"`
}

// Priorities is the developer's short ranked list. The rest, which holds what no entry names, is implicit and last.
type Priorities struct {
	Version int     `json:"version"`
	Entries []Entry `json:"entries"`
	// Asked remembers the projects the developer answered "with the rest", so that Brokk asks once per project.
	Asked map[string]string `json:"asked,omitempty"`
	// UpdatedAt is when the list last changed (unix ms): the stamp a window sends back to say which list it edited.
	UpdatedAt int64 `json:"updatedat"`
}

// Refusal codes: why a list or a write was refused, as a code a window words under queue.answer.refused.<code> with the
// arguments listed beside each (#2986). A sentence of ours never travels to a window: it gets the code and the numbers.
const (
	// RefusedEntries: the list is longer than MaxEntries (count, max).
	RefusedEntries = "entries"
	// RefusedFolder: an entry names a folder that is not a clean absolute path (number).
	RefusedFolder = "folder"
	// RefusedUnknown: an entry names a folder that is no project MoltenTerm knows (number, project).
	RefusedUnknown = "unknown"
	// RefusedShare: a share is out of bounds (number, max).
	RefusedShare = "share"
	// RefusedProjectEntry, RefusedMilestoneEntry and RefusedTicketEntry: an entry does not name what its kind needs (number, and
	// max for a milestone's title).
	RefusedProjectEntry   = "projectEntry"
	RefusedMilestoneEntry = "milestoneEntry"
	RefusedTicketEntry    = "ticketEntry"
	// RefusedKind: an entry is neither a project, a milestone nor a ticket (number).
	RefusedKind = "kind"
	// RefusedDuplicate: an entry names what an earlier one names (number).
	RefusedDuplicate = "duplicate"
	// RefusedShares: the shares add up to more than MaxSharePercent (total, max).
	RefusedShares = "shares"
	// RefusedAsked: an answer is kept for something that is not a project's folder.
	RefusedAsked = "asked"
	// RefusedNoFile and RefusedUnreadable: the file of the priorities cannot be written or read here.
	RefusedNoFile     = "nofile"
	RefusedUnreadable = "unreadable"
)

// InvalidError says why a list is refused. Message is English, for an agent and the logs; Code and Args say the same for a
// window, which words them in the interface language.
type InvalidError struct {
	Message string
	Code    string
	Args    map[string]string
}

func (e *InvalidError) Error() string {
	return e.Message
}

func invalid(code string, args map[string]string, format string, a ...any) *InvalidError {
	return &InvalidError{Message: fmt.Sprintf(format, a...), Code: code, Args: args}
}

// atEntry is the refusal of entry number n (counted from 1): the English names it and the arguments carry its number.
func (e *InvalidError) atEntry(n int) *InvalidError {
	args := map[string]string{"number": strconv.Itoa(n)}
	for name, value := range e.Args {
		args[name] = value
	}
	return &InvalidError{Message: fmt.Sprintf("priority %d: %s", n, e.Message), Code: e.Code, Args: args}
}

// Empty tells whether no priority is set: the order is then what it was before the priorities existed.
func (p Priorities) Empty() bool {
	return len(p.Entries) == 0
}

// Clone is a copy that shares nothing with p.
func (p Priorities) Clone() Priorities {
	rtn := Priorities{Version: p.Version, UpdatedAt: p.UpdatedAt, Entries: append([]Entry{}, p.Entries...)}
	if len(p.Asked) > 0 {
		rtn.Asked = make(map[string]string, len(p.Asked))
		for dir, answer := range p.Asked {
			rtn.Asked[dir] = answer
		}
	}
	return rtn
}

// NamesMilestone tells whether an entry is a milestone: only then does a task's milestone change its place.
func (p Priorities) NamesMilestone() bool {
	for _, e := range p.Entries {
		if e.Kind == KindMilestone {
			return true
		}
	}
	return false
}

// SharesTotal is the part of the starts the shares take.
func (p Priorities) SharesTotal() int {
	total := 0
	for _, e := range p.Entries {
		total += e.Share
	}
	return total
}

func (e Entry) key() string {
	return fmt.Sprintf("%s|%s|%s|%d", e.Kind, e.Dir, e.Milestone, e.Ticket)
}

// Label words an entry in English, for the CLI and the explanations.
func (e Entry) Label() string {
	project := filepath.Base(e.Dir)
	switch e.Kind {
	case KindTicket:
		return fmt.Sprintf("ticket #%d of %s", e.Ticket, project)
	case KindMilestone:
		return fmt.Sprintf("milestone %s of %s", e.Milestone, project)
	}
	return "project " + project
}

// Validate says whether the list may be kept. known, when given, tells which folders are projects MoltenTerm knows.
func (p Priorities) Validate(known func(dir string) bool) error {
	if len(p.Entries) > MaxEntries {
		return invalid(RefusedEntries, map[string]string{"count": strconv.Itoa(len(p.Entries)), "max": strconv.Itoa(MaxEntries)},
			"the priorities hold %d entries, the most is %d", len(p.Entries), MaxEntries)
	}
	seen := map[string]bool{}
	total := 0
	for i, e := range p.Entries {
		if bad := e.validate(known); bad != nil {
			return bad.atEntry(i + 1)
		}
		if seen[e.key()] {
			return invalid(RefusedDuplicate, map[string]string{"number": strconv.Itoa(i + 1)},
				"priority %d names %s a second time", i+1, e.Label())
		}
		seen[e.key()] = true
		total += e.Share
	}
	if total > MaxSharePercent {
		return invalid(RefusedShares, map[string]string{"total": strconv.Itoa(total), "max": strconv.Itoa(MaxSharePercent)},
			"the shares add up to %d %%, the most is %d %%: the rest keeps the difference", total, MaxSharePercent)
	}
	for dir, answer := range p.Asked {
		if answer != AskedRest || !cleanAbs(dir) {
			return invalid(RefusedAsked, nil, "an answer is kept for %q that is not a project's folder with the rest", dir)
		}
	}
	return nil
}

func (e Entry) validate(known func(dir string) bool) *InvalidError {
	if !cleanAbs(e.Dir) {
		return invalid(RefusedFolder, nil, "%q is not a clean absolute project folder", e.Dir)
	}
	if known != nil && !known(e.Dir) {
		return invalid(RefusedUnknown, map[string]string{"project": filepath.Base(e.Dir)}, "%s is not a project MoltenTerm knows", e.Dir)
	}
	if e.Share < 0 || e.Share > MaxSharePercent {
		return invalid(RefusedShare, map[string]string{"max": strconv.Itoa(MaxSharePercent)}, "a share is between 0 and %d %%", MaxSharePercent)
	}
	switch e.Kind {
	case KindProject:
		if e.Milestone != "" || e.Ticket != 0 {
			return invalid(RefusedProjectEntry, nil, "a project priority names no milestone nor ticket")
		}
	case KindMilestone:
		if strings.TrimSpace(e.Milestone) == "" || len(e.Milestone) > maxMilestone || e.Ticket != 0 {
			return invalid(RefusedMilestoneEntry, map[string]string{"max": strconv.Itoa(maxMilestone)},
				"a milestone priority names a milestone (at most %d characters) and no ticket", maxMilestone)
		}
	case KindTicket:
		if e.Ticket <= 0 || e.Milestone != "" {
			return invalid(RefusedTicketEntry, nil, "a ticket priority names a ticket's number")
		}
	default:
		return invalid(RefusedKind, nil, "a priority is a project, a milestone or a ticket, not %q", e.Kind)
	}
	return nil
}

func cleanAbs(dir string) bool {
	return dir != "" && filepath.IsAbs(dir) && filepath.Clean(dir) == dir
}

// Match is the priority that names a task.
type Match struct {
	// Class is the entry's index; len(Entries) is the rest.
	Class int
	// By is what named the task: KindTicket, KindMilestone, KindProject or ByRest.
	By string
}

// Match finds the best (first) priority that names t.
func (p Priorities) Match(t Task) Match {
	for i, e := range p.Entries {
		if e.Dir != t.Dir {
			continue
		}
		switch {
		case e.Kind == KindTicket && t.Ticket > 0 && e.Ticket == t.Ticket:
			return Match{Class: i, By: KindTicket}
		case e.Kind == KindMilestone && t.Milestone != "" && e.Milestone == t.Milestone:
			return Match{Class: i, By: KindMilestone}
		case e.Kind == KindProject:
			return Match{Class: i, By: KindProject}
		}
	}
	return Match{Class: len(p.Entries), By: ByRest}
}

// classShare is the share of a class: 0 for the rest and for an entry without one.
func (p Priorities) classShare(class int) int {
	if class < 0 || class >= len(p.Entries) {
		return 0
	}
	return p.Entries[class].Share
}

// ClassLabel words a class in English.
func (p Priorities) ClassLabel(class int) string {
	if class < 0 || class >= len(p.Entries) {
		return "the rest"
	}
	return p.Entries[class].Label()
}

// KnowsProject tells whether an entry names the project, whatever its kind: Brokk asks about a project no entry names.
func (p Priorities) KnowsProject(dir string) bool {
	for _, e := range p.Entries {
		if e.Dir == dir {
			return true
		}
	}
	return p.Asked[dir] == AskedRest
}
