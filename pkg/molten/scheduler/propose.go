// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"sort"
)

// Move is a task that a proposed list of priorities puts elsewhere in the one list.
type Move struct {
	Id         string `json:"id"`
	Kind       string `json:"kind"`
	Dir        string `json:"dir"`
	Ticket     int    `json:"ticket,omitempty"`
	From       int    `json:"from"`
	To         int    `json:"to"`
	FromClass  int    `json:"fromclass"`
	ToClass    int    `json:"toclass"`
	ClassLabel string `json:"classlabel"`
}

// Proposal is what a list of priorities would give, worked out and written nowhere: the order that tasks would take and the
// tasks that move, so that Brokk shows the effect before the developer confirms.
type Proposal struct {
	Priorities Priorities `json:"priorities"`
	Order      []Ranked   `json:"order"`
	Moves      []Move     `json:"moves"`
}

// Propose ranks the waiting tasks under proposed and says which of them move against the current priorities. The shares'
// memory is the one of now. It refuses a list the store would refuse.
func Propose(tasks []Task, current Priorities, proposed Priorities, mem Memory, known func(dir string) bool) (Proposal, error) {
	if err := proposed.Validate(known); err != nil {
		return Proposal{}, err
	}
	before := Rank(tasks, current, mem)
	after := Rank(tasks, proposed, mem)
	was := map[string]Ranked{}
	for _, r := range before {
		was[r.Task.Id] = r
	}
	var moves []Move
	for _, r := range after {
		old, ok := was[r.Task.Id]
		if !ok || (old.Merged == r.Merged && old.Class == r.Class) {
			continue
		}
		moves = append(moves, Move{Id: r.Task.Id, Kind: r.Task.Kind, Dir: r.Task.Dir, Ticket: r.Task.Ticket, From: old.Merged, To: r.Merged,
			FromClass: old.Class, ToClass: r.Class, ClassLabel: r.ClassLabel})
	}
	sort.SliceStable(moves, func(i, j int) bool { return moves[i].To < moves[j].To })
	return Proposal{Priorities: proposed, Order: after, Moves: moves}, nil
}
