// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"fmt"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/paralleltest"
)

// Every test of this package runs in parallel: each one has its own priorities, tasks, folder, clock and broker, and the
// package keeps no state of its own.
func TestEveryTestChoosesParallelism(t *testing.T) {
	t.Parallel()
	paralleltest.EveryTestChoosesParallelism(t, nil, nil)
}

// Projects of the tests: synthetic folders that name no real project.
const (
	projA = "/work/alpha"
	projB = "/work/bravo"
	projC = "/work/charlie"
)

func slotTask(id string, dir string, ticket int, mods ...func(*Task)) Task {
	t := Task{Id: id, Source: SourceSlot, Resource: ResourceSlot, Kind: "moltenci", Dir: dir, Ticket: ticket, Arrival: int64(len(id))}
	for _, mod := range mods {
		mod(&t)
	}
	return t
}

func agentT(id string, dir string, ticket int, arrival int64, mods ...func(*Task)) Task {
	t := Task{Id: id, Source: SourceAgentQueue, Resource: ResourceAgents, Kind: KindAgent, Dir: dir, Ticket: ticket, Arrival: arrival}
	for _, mod := range mods {
		mod(&t)
	}
	return t
}

func arriving(n int64) func(*Task)         { return func(t *Task) { t.Arrival = n } }
func developers() func(*Task)              { return func(t *Task) { t.Developer = true } }
func finishing() func(*Task)               { return func(t *Task) { t.Finishing = true } }
func pinned(n int64) func(*Task)           { return func(t *Task) { t.Pin = n } }
func held() func(*Task)                    { return func(t *Task) { t.Held = true } }
func biased(n int) func(*Task)             { return func(t *Task) { t.Bias = n } }
func inMilestone(m string) func(*Task)     { return func(t *Task) { t.Milestone = m } }
func kinded(kind string) func(*Task)       { return func(t *Task) { t.Kind = kind } }
func waitingFor(n int) func(*Task)         { return func(t *Task) { t.After = n } }
func inProject(project string) func(*Task) { return func(t *Task) { t.Dir = project } }

func project(dir string, share int) Entry {
	return Entry{Kind: KindProject, Dir: dir, Share: share}
}

func milestone(dir string, title string, share int) Entry {
	return Entry{Kind: KindMilestone, Dir: dir, Milestone: title, Share: share}
}

func ticketEntry(dir string, n int, share int) Entry {
	return Entry{Kind: KindTicket, Dir: dir, Ticket: n, Share: share}
}

func listOf(entries ...Entry) Priorities {
	return Priorities{Version: FileVersion, Entries: entries}
}

func ids(order []Ranked) []string {
	rtn := make([]string, 0, len(order))
	for _, r := range order {
		rtn = append(rtn, r.Task.Id)
	}
	return rtn
}

func sameIds(t *testing.T, got []Ranked, want ...string) {
	t.Helper()
	have := ids(got)
	if fmt.Sprint(have) != fmt.Sprint(want) {
		t.Fatalf("order = %v, want %v", have, want)
	}
}

func priorityFile(t *testing.T) string {
	t.Helper()
	return filepath.Join(t.TempDir(), "molten", FileName)
}
