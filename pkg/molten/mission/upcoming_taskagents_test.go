// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"fmt"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// #3169: a sub-agent that reviewed a ticket's code from another folder ended, and no card could show it: the answer
// left it out. It comes apart from the agents of the branches, only when its task names a ticket or a pull request.
func TestTaskSubagents(t *testing.T) {
	t.Parallel()
	trees := []treeEntry{
		{path: "/p", branch: "develop"},
		{path: "/p/.claude/worktrees/a", branch: "fix/41-a"},
		{path: "/p/.claude/worktrees/d", detached: true},
		{path: "/x/d", branch: "fix/42-d"},
	}
	panels := []BranchAgent{{Branch: "fix/42-d", Worktree: "/x/d", Kind: UpcomingAgentPanel, BlockId: "lead"}}
	at := int64(100)
	sub := func(parent string, worktree string, state string, desc string) PaneSubagent {
		at--
		return PaneSubagent{ParentBlockId: parent, ParentFirstName: "Nadia", Agent: "claude", SubagentIdentity: companion.SubagentIdentity{
			Worktree: worktree, State: state, LastWrite: at, Description: desc,
		}}
	}
	subs := []PaneSubagent{
		sub("other", "/p/.claude/worktrees/a", companion.SubagentDone, "#41 build, its worktree's own"),
		sub("other", "/p", companion.SubagentDone, "#41 independent review of PR #7"),
		sub("other", "/p/.claude/worktrees/gone", companion.SubagentDone, "#41 review, its worktree removed"),
		sub("other", "/p/.claude/worktrees/d", companion.SubagentDone, "Review PR 7, detached"),
		sub("lead", "/elsewhere", companion.SubagentDone, "#42 review, only its lead is here"),
		sub("other", "/elsewhere", companion.SubagentDone, "#41 another project's"),
		sub("other", "/p", companion.SubagentDone, "Tidy the notes"),
		sub("other", "/p", companion.SubagentRunning, "#41 still at work"),
		sub("other", "/p", companion.SubagentQuiet, "#41 gone quiet"),
	}
	var got []string
	for _, a := range TaskSubagents(trees, panels, subs) {
		if a.Kind != UpcomingAgentSubagent || a.State != companion.SubagentDone || a.ParentFirstName != "Nadia" {
			t.Errorf("%+v", a)
		}
		got = append(got, fmt.Sprintf("%s|%s|%s", a.Description, a.Branch, a.Worktree))
	}
	want := []string{
		"#41 independent review of PR #7||/p",
		"#41 review, its worktree removed||/p",
		"Review PR 7, detached||/p/.claude/worktrees/d",
		"#42 review, only its lead is here||",
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("got %q\nwant %q", got, want)
	}
}

func TestTaskSubagentsKeepsTheNewest(t *testing.T) {
	t.Parallel()
	var subs []PaneSubagent
	for i := range upcomingMaxTaskAgents + 5 {
		subs = append(subs, PaneSubagent{SubagentIdentity: companion.SubagentIdentity{Worktree: "/p", State: companion.SubagentDone, LastWrite: int64(i + 1), Description: "#41 review"}})
	}
	got := TaskSubagents([]treeEntry{{path: "/p", branch: "develop"}}, nil, subs)
	if len(got) != upcomingMaxTaskAgents || got[0].ActiveAt != int64(len(subs)) {
		t.Fatalf("%d listed, the first at %d", len(got), got[0].ActiveAt)
	}
}

func TestStoppedSubagentCountsFromItsStop(t *testing.T) {
	t.Parallel()
	id := companion.SubagentIdentity{State: companion.SubagentDone, LastWrite: 10, Ended: 50, Stopped: true}
	if a := subagentAgent(PaneSubagent{SubagentIdentity: id}, "b", "/w"); !a.Stopped || a.ActiveAt != 50 {
		t.Errorf("stopped long after it last wrote: %+v", a)
	}
	id.Ended = 0
	if a := subagentAgent(PaneSubagent{SubagentIdentity: id}, "b", "/w"); !a.Stopped || a.ActiveAt != 10 {
		t.Errorf("no recorded time: its last write: %+v", a)
	}
	id.Stopped, id.Ended = false, 50
	if a := subagentAgent(PaneSubagent{SubagentIdentity: id}, "b", "/w"); a.Stopped || a.ActiveAt != 10 {
		t.Errorf("finished: %+v", a)
	}
	id.Stopped, id.State = true, companion.SubagentQuiet
	if a := subagentAgent(PaneSubagent{SubagentIdentity: id}, "b", "/w"); a.Stopped {
		t.Errorf("a quiet agent is not said stopped: %+v", a)
	}
}
