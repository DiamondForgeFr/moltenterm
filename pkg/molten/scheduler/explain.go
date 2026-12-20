// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"fmt"
	"path/filepath"
	"strings"
)

// Explanation is what Brokk reads to say why a task is where it is: the priority that named it, the shares, the gate, its
// dependency and its estimate. Words are English sentences an agent can relay; the window words its own text from the codes.
type Explanation struct {
	Id       string `json:"id"`
	Resource string `json:"resource"`
	Kind     string `json:"kind"`
	Dir      string `json:"dir"`
	Ticket   int    `json:"ticket,omitempty"`
	Position int    `json:"position"`
	Merged   int    `json:"merged"`
	Class    int    `json:"class"`
	// By is what named the task: ticket, milestone, project or rest. Entry is that priority, absent for the rest.
	By         string `json:"by"`
	ClassLabel string `json:"classlabel"`
	Entry      *Entry `json:"entry,omitempty"`
	Why        string `json:"why"`
	Developer  bool   `json:"developer,omitempty"`
	Finishing  bool   `json:"finishing,omitempty"`
	// Share is the entry's share and how many of the last starts of the resource it took.
	Share     int `json:"share,omitempty"`
	ShareHave int `json:"sharehave,omitempty"`
	ShareOf   int `json:"shareof,omitempty"`
	// Gate: a finishing heavy run of an equal or higher priority waits for a place, so no new agent starts; GateBy is it.
	Gate   bool   `json:"gate,omitempty"`
	GateBy string `json:"gateby,omitempty"`
	// After is the ticket the task waits for.
	After int `json:"after,omitempty"`
	// EtaMs is the expected start in milliseconds from now, -1 when it is not known.
	EtaMs int64    `json:"etams"`
	Words []string `json:"words"`
}

// Explain says why the task id is where it is in order. slotsWaiting are the heavy runs that wait (the gate reads them).
func Explain(id string, order []Ranked, prio Priorities, mem Memory, etaMs map[string]int64) (Explanation, bool) {
	var found *Ranked
	var slots []Task
	for i := range order {
		if order[i].Task.Id == id {
			found = &order[i]
		}
		if order[i].Task.Resource == ResourceSlot {
			slots = append(slots, order[i].Task)
		}
	}
	if found == nil {
		return Explanation{}, false
	}
	t := found.Task
	e := Explanation{Id: t.Id, Resource: t.Resource, Kind: t.Kind, Dir: t.Dir, Ticket: t.Ticket, Position: found.Position, Merged: found.Merged,
		Class: found.Class, By: found.By, ClassLabel: found.ClassLabel, Why: found.Why, Developer: t.Developer, Finishing: t.Finishing,
		After: t.After, EtaMs: Unknown}
	if eta, ok := etaMs[t.Id]; ok {
		e.EtaMs = eta
	}
	if found.Class < len(prio.Entries) {
		entry := prio.Entries[found.Class]
		e.Entry = &entry
		e.Share = entry.Share
		if entry.Share > 0 {
			hist := mem.of(t.Resource)
			e.ShareOf = len(hist.Starts)
			for _, s := range hist.Starts {
				if prio.Match(Task{Dir: s.Dir, Ticket: s.Ticket, Milestone: s.Milestone}).Class == found.Class {
					e.ShareHave++
				}
			}
		}
	}
	if held, by := HoldsAgents(prio, slots, t); held {
		e.Gate, e.GateBy = true, by.Id
	}
	e.Words = e.words(t)
	return e, true
}

func (e Explanation) words(t Task) []string {
	var lines []string
	name := fmt.Sprintf("%s %s", kindWord(t), subject(t))
	lines = append(lines, fmt.Sprintf("%s is number %d of its resource's line and number %d of the whole queue.", name, e.Position, e.Merged))
	switch {
	case t.Developer:
		lines = append(lines, "The developer started it from a window, so it goes ahead of everything that waits.")
	case e.By == ByRest:
		lines = append(lines, "No priority names its ticket, its milestone or its project, so it is in the rest: the rest comes last, and the projects take turns in it by who started least recently.")
	default:
		lines = append(lines, fmt.Sprintf("It comes under the priority number %d, %s (named through its %s).", e.Class+1, e.Entry.Label(), e.By))
	}
	if e.Share > 0 {
		lines = append(lines, fmt.Sprintf("That priority has a %d %% share of the starts: it took %d of the last %d starts of this resource.", e.Share, e.ShareHave, e.ShareOf))
	}
	switch e.Why {
	case WhyShare:
		lines = append(lines, "Its priority is owed a start by its share, so it goes before the strict order.")
	case WhyPin:
		lines = append(lines, "The developer put it there by hand inside its priority.")
	case WhyFinishing:
		lines = append(lines, "It finishes work already started, so it goes before a new agent of the same priority.")
	case WhyTurn:
		lines = append(lines, "Several projects share its priority and it is this project's turn.")
	}
	if e.Gate {
		lines = append(lines, fmt.Sprintf("No new agent of its priority starts while %s, which finishes work, waits for a heavy-work place.", e.GateBy))
	}
	if e.After > 0 {
		lines = append(lines, fmt.Sprintf("It keeps its place but waits for #%d to be merged.", e.After))
	}
	if e.EtaMs == Unknown {
		lines = append(lines, "Nobody can say yet when it starts.")
	} else if e.EtaMs == 0 {
		lines = append(lines, "It starts as soon as the queue looks again.")
	} else {
		lines = append(lines, fmt.Sprintf("It is expected to start in about %d minutes.", max(e.EtaMs/60000, 1)))
	}
	lines = append(lines, "What already runs is never stopped to make room.")
	return lines
}

func kindWord(t Task) string {
	switch t.Kind {
	case KindAgent:
		return "The agent launch"
	case "moltenci":
		return "The local CI run"
	case "build", "buildfrontend", "buildbackend":
		return "The build"
	}
	return "The heavy run"
}

func subject(t Task) string {
	var parts []string
	if t.Ticket > 0 {
		parts = append(parts, fmt.Sprintf("of #%d", t.Ticket))
	}
	if t.Dir != "" {
		parts = append(parts, "in "+filepath.Base(t.Dir))
	}
	return strings.Join(parts, " ")
}
