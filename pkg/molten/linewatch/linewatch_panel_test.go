// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package linewatch

import (
	"context"
	"slices"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/release"
)

// What the Project panel learns from the watch (FR-REL-010): the carry that conflicts, with what handing it to the
// project's coding agent needs, and nothing once it no longer conflicts or the line is gone. The conflicts live in a table
// of the process keyed by the project's folder, so each of these tests watches a folder of its own.

func makePanelApp(t *testing.T, name string) (*fakeApp, *Watcher, string) {
	t.Helper()
	dir := "/work/panel-" + name
	a, _ := makeApp()
	env := a.env()
	env.Projects = func(ctx context.Context) ([]Project, error) {
		return []Project{{Dir: dir, WorkspaceId: "ws-1"}}, nil
	}
	t.Cleanup(func() { release.ForgetCarryConflicts(dir) })
	return a, MakeWatcher(env), dir
}

func TestAConflictIsKeptForThePanelWithWhatHandsItToTheAgent(t *testing.T) {
	t.Parallel()
	a, w, dir := makePanelApp(t, "conflict")
	a.carrier.pending = []fakePending{
		{key: "pr:50", pr: 50, ticket: 2, conflict: []string{"app.txt", "lib/x.go"}},
		{key: "pr:51", pr: 51, ticket: 3, carryPr: 102},
	}
	w.Tick(context.Background())

	got := release.CarryConflictOf(dir, "pr:50")
	if got == nil || !slices.Equal(got.Files, []string{"app.txt", "lib/x.go"}) || got.Branch != "fix/2-carry-to-develop" {
		t.Fatalf("the conflict the panel hands to the agent: %+v", got)
	}
	if other := release.CarryConflictOf(dir, "pr:51"); other != nil {
		t.Fatalf("a carry that opened its pull request conflicts no more: %+v", other)
	}
	if elsewhere := release.CarryConflictOf("/work/panel-elsewhere", "pr:50"); elsewhere != nil {
		t.Fatalf("a conflict belongs to its project: %+v", elsewhere)
	}
}

func TestAConflictThatIsOverIsForgottenByThePanel(t *testing.T) {
	t.Parallel()
	a, w, dir := makePanelApp(t, "over")
	a.carrier.pending = []fakePending{{key: "pr:50", pr: 50, ticket: 2, conflict: []string{"app.txt"}}}
	ctx := context.Background()
	w.Tick(ctx)
	if release.CarryConflictOf(dir, "pr:50") == nil {
		t.Fatalf("the conflict was not kept")
	}

	// The agent opened the carry pull request, or the developer did: the source is no longer pending.
	a.carrier.pending = nil
	a.moveTrunk(sha2)
	w.Tick(ctx)
	if got := release.CarryConflictOf(dir, "pr:50"); got != nil {
		t.Fatalf("a conflict that is over is kept: %+v", got)
	}
}

func TestAConflictResolvedByACarryIsForgottenByThePanel(t *testing.T) {
	t.Parallel()
	a, w, dir := makePanelApp(t, "carried")
	a.carrier.pending = []fakePending{{key: "pr:50", pr: 50, ticket: 2, conflict: []string{"app.txt"}}}
	ctx := context.Background()
	w.Tick(ctx)

	a.carrier.pending = []fakePending{{key: "pr:50", pr: 50, ticket: 2, carryPr: 101}}
	a.moveTrunk(sha2)
	w.Tick(ctx)
	if got := release.CarryConflictOf(dir, "pr:50"); got != nil {
		t.Fatalf("the carry went through, the conflict is over: %+v", got)
	}
}

func TestTheConflictsOfALineThatClosesAreForgottenByThePanel(t *testing.T) {
	t.Parallel()
	a, w, dir := makePanelApp(t, "closes")
	a.carrier.pending = []fakePending{{key: "pr:50", pr: 50, ticket: 2, conflict: []string{"app.txt"}}}
	ctx := context.Background()
	w.Tick(ctx)
	if release.CarryConflictOf(dir, "pr:50") == nil {
		t.Fatalf("the conflict was not kept")
	}

	a.carrier.heads.Line = nil
	w.Tick(ctx)
	if got := release.CarryConflictOf(dir, "pr:50"); got != nil {
		t.Fatalf("a closed line keeps a conflict for the panel: %+v", got)
	}
}
