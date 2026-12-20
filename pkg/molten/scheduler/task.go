// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

const (
	// SourceAgentQueue: a launch of the agent queue. SourceSlot: a request waiting for a heavy-work place.
	SourceAgentQueue = "agentqueue"
	SourceSlot       = "slot"

	// ResourceAgents: the room for one more agent. ResourceSlot: a heavy-work place. The two free separately, so each has
	// its own order, share accounting and turn between projects.
	ResourceAgents = "agentroom"
	ResourceSlot   = "slot"

	// KindAgent is the kind of an agent launch; a heavy run's kind is the job classifier's word (moltenci, build, vitest...).
	KindAgent = "agent"

	// MaxHistory is how many starts of a resource the shares are counted over.
	MaxHistory = 20
)

// Task is one thing that waits for this computer's room, as the two queues hand it over.
type Task struct {
	// Id is the launch's id or the slot request's id.
	Id       string `json:"id"`
	Source   string `json:"source"`
	Resource string `json:"resource"`
	Kind     string `json:"kind"`
	// Dir is the project's main checkout, "" when the task belongs to none MoltenTerm knows.
	Dir    string `json:"dir,omitempty"`
	Ticket int    `json:"ticket,omitempty"`
	// Milestone is the milestone of the task's ticket, "" when unknown.
	Milestone string `json:"milestone,omitempty"`
	// Developer: the developer started it from a window (#2768): it goes ahead of everything.
	Developer bool `json:"developer,omitempty"`
	// Finishing: it finishes work started before (a local CI of a branch with an open pull request, an agent's own tests),
	// so it goes before a new agent of the same class.
	Finishing bool `json:"finishing,omitempty"`
	// Arrival numbers the tasks of a resource in the order they asked: lower first.
	Arrival int64 `json:"arrival"`
	// Pin is the place the developer gave it by hand inside its class (1 first), 0 when none.
	Pin int64 `json:"pin,omitempty"`
	// Bias is the priority a launch was queued with (`molten agent queue add --priority`): -1 high, 0 normal, 1 low. It
	// orders the launches of a class before the turns of the projects.
	Bias int `json:"bias,omitempty"`
	// After is the ticket this task waits for; Held says the picker must skip it now (its ticket is not merged, it waits for
	// a retry...). A held task keeps its place in the order.
	After int  `json:"after,omitempty"`
	Held  bool `json:"held,omitempty"`
	// Since is when it began to wait, in unix milliseconds.
	Since int64 `json:"since,omitempty"`
}

// Ranked is a task in the order it will run.
type Ranked struct {
	Task Task `json:"task"`
	// Position is its place in the order of the tasks of its resource, 1 for the next; Merged is its place in the one list
	// that mixes both resources.
	Position int `json:"position"`
	Merged   int `json:"merged"`
	Class    int `json:"class"`
	// By is what named the task: ticket, milestone, project, or rest.
	By         string `json:"by"`
	ClassLabel string `json:"classlabel"`
	// Why says what put it there, as a code: developer, share, finishing, pin, turn or order.
	Why string `json:"why"`
}

// Start is a task a resource started: what the shares are counted from.
type Start struct {
	Dir       string
	Ticket    int
	Milestone string
}

// History is what a resource remembers of its starts: the last MaxHistory, for the shares, and when each project last had
// a start, for the turns between projects (unix ms for the agent queue's file, a counter for a resource in memory).
type History struct {
	Starts    []Start
	LastStart map[string]int64
}

// Clone is a copy of h.
func (h History) Clone() History {
	rtn := History{Starts: append([]Start{}, h.Starts...), LastStart: make(map[string]int64, len(h.LastStart))}
	for dir, at := range h.LastStart {
		rtn.LastStart[dir] = at
	}
	return rtn
}

// Note records a start at the time at (a counter works as well as a time: only the order matters).
func (h *History) Note(s Start, at int64) {
	h.Starts = append(h.Starts, s)
	if len(h.Starts) > MaxHistory {
		h.Starts = append([]Start{}, h.Starts[len(h.Starts)-MaxHistory:]...)
	}
	if h.LastStart == nil {
		h.LastStart = map[string]int64{}
	}
	h.LastStart[s.Dir] = at
}

// StartOf is the start of a task.
func StartOf(t Task) Start {
	return Start{Dir: t.Dir, Ticket: t.Ticket, Milestone: t.Milestone}
}

// Memory is the history of the two resources.
type Memory struct {
	Agents History
	Slots  History
}

func (m Memory) of(resource string) History {
	if resource == ResourceSlot {
		return m.Slots
	}
	return m.Agents
}
