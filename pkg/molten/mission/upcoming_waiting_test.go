// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// #3095: the panel tells a sub-agent whose turn ended and that waits only on its own background commands from one in its
// turn, and from one that waits on a sub-agent of its own, which works.
func TestSubagentWaitingOnItsCommandsOnlyReachesThePanel(t *testing.T) {
	t.Parallel()
	trees := []treeEntry{
		{path: "/p", branch: "develop"},
		{path: "/p/.claude/worktrees/a", branch: "fix/31-a"},
		{path: "/p/.claude/worktrees/b", branch: "fix/32-b"},
		{path: "/p/.claude/worktrees/c", branch: "fix/33-c"},
		{path: "/p/.claude/worktrees/d", branch: "fix/34-d"},
	}
	sub := func(worktree string, id companion.SubagentIdentity) PaneSubagent {
		id.Worktree, id.Description = worktree, worktree
		return PaneSubagent{ParentBlockId: "lead", ParentFirstName: "Iris", Agent: "claude", SubagentIdentity: id}
	}
	subs := []PaneSubagent{
		sub("/p/.claude/worktrees/a", companion.SubagentIdentity{AgentId: "a1", State: companion.SubagentRunning, Waiting: true}),
		sub("/p/.claude/worktrees/b", companion.SubagentIdentity{AgentId: "b1", State: companion.SubagentRunning}),
		sub("/p/.claude/worktrees/c", companion.SubagentIdentity{AgentId: "c1", State: companion.SubagentRunning, Waiting: true, Awaiting: true}),
		sub("/p/.claude/worktrees/d", companion.SubagentIdentity{AgentId: "d1", State: companion.SubagentQuiet, Waiting: true}),
		sub("/p", companion.SubagentIdentity{AgentId: "e1", State: companion.SubagentRunning, Waiting: true}),
	}
	want := map[string]bool{"fix/31-a": true, "fix/32-b": false, "fix/33-c": false, "fix/34-d": false}
	placed := SubagentBranchAgents(trees, nil, subs)
	if len(placed) != len(want) {
		t.Fatalf("one sub-agent per linked worktree: %+v", placed)
	}
	for _, a := range placed {
		if a.Waiting != want[a.Branch] {
			t.Errorf("%s: waiting %v, want %v (%+v)", a.Branch, a.Waiting, want[a.Branch], a)
		}
	}
	unplaced := UnplacedSubagents(trees, nil, subs)
	if len(unplaced) != 1 || !unplaced[0].Waiting {
		t.Fatalf("an unplaced sub-agent carries it too: %+v", unplaced)
	}
}
