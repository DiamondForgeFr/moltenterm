// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"slices"
	"testing"
)

// What the Project panel reads of the open release line (FR-REL-010): the fixes with the state of each carry, what waits on
// the trunk since the fork, and nothing at all when no line is open. The projects are the line report's: a bare origin in a
// temporary folder and a fake GitHub that keeps its pull requests.

// recordFreeze writes the freeze's record on origin for the fixture's line, as `molten release freeze` does with the branch.
func recordFreeze(t *testing.T, f *fixture, sha string) {
	t.Helper()
	gitIn(t, f.checkout, "push", "--quiet", "origin", sha+":refs/molten/freeze/"+hubMilestone)
}

func TestLineFactsListEachFixWithTheStateOfItsCarry(t *testing.T) {
	t.Parallel()
	f, h, e, _, s := makeLineFixture(t)
	recordFreeze(t, f, s.third)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	h.landMerge(t, hubLine, 51, 3, "fix(#3): a leak", "leak.txt", "fixed\n")
	h.landSquash(t, hubLine, 52, 4, "fix(#4): a flicker", "flicker.txt", "steady\n")
	pushed := h.landPush(t, hubLine, "fix(#5): a hotfix pushed straight", "hot.txt", "hot\n")
	ctx := context.Background()
	first, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry 50", err)
	h.mergeCarry(t, first.Pr)
	second, err := e.Carry(ctx, "51", CarryOptions{})
	mustRun(t, f, "carry 51", err)
	NoteCarryConflict(f.checkout, CarrySourceKey(52), &CarryConflictFacts{Files: []string{"flicker.txt"}, Branch: "fix/4-carry-to-develop", Commits: []string{"abc"}})
	t.Cleanup(func() { ForgetCarryConflicts(f.checkout) })

	facts, err := e.LineFacts(ctx)
	mustRun(t, f, "line facts", err)
	if facts == nil || facts.Name != hubLine || facts.Version != hubMilestone || facts.Trunk != "develop" || facts.Cut != s.third || facts.Commit != f.originRef(t, hubLine) {
		t.Fatalf("the line: %+v", facts)
	}
	if facts.CutDate == "" {
		t.Fatalf("the cut commit has a date: %+v", facts)
	}
	if facts.CommitDate == "" || facts.CommitSubject != "fix(#5): a hotfix pushed straight" {
		t.Fatalf("the head of the line has its date and subject, for the build that was made from it: %+v", facts)
	}
	if len(facts.Fixes) != 4 {
		t.Fatalf("four fixes since the freeze: %+v", facts.Fixes)
	}
	for i, want := range []struct {
		state  string
		pr     int
		ticket int
		carry  int
		source string
	}{
		{LineFixCarried, 50, 2, first.Pr, LineSourcePr},
		{LineFixCarrying, 51, 3, second.Pr, LineSourcePr},
		{LineFixConflict, 52, 4, 0, LineSourcePr},
		{LineFixPending, 0, 5, 0, LineSourcePush},
	} {
		got := facts.Fixes[i]
		carry := 0
		if got.Carry != nil {
			carry = got.Carry.Number
		}
		if got.State != want.state || got.Pr != want.pr || got.Ticket != want.ticket || carry != want.carry || got.Source != want.source || got.At == "" || got.Sha == "" {
			t.Fatalf("fix %d: %+v (carry %d), want %+v", i, got, carry, want)
		}
	}
	if c := facts.Fixes[2].Conflict; c == nil || len(c.Files) != 1 || c.Files[0] != "flicker.txt" || c.Branch != "fix/4-carry-to-develop" {
		t.Fatalf("a conflict says what hands it to the agent: %+v", facts.Fixes[2].Conflict)
	}
	if facts.Fixes[3].Ref != pushed || facts.Fixes[3].Pr != 0 {
		t.Fatalf("a push is carried by its commit: %+v", facts.Fixes[3])
	}
	if facts.NotOnTrunk != 3 {
		t.Fatalf("three fixes are not on the trunk yet (open carry, conflict, push): %d", facts.NotOnTrunk)
	}
	if facts.Fixes[0].Carry.State != "MERGED" || facts.Fixes[1].Carry.State != "OPEN" {
		t.Fatalf("the carry says whether it merged: %+v %+v", facts.Fixes[0].Carry, facts.Fixes[1].Carry)
	}
	if facts.Waiting != 0 || facts.WaitingKinds != (WaitingKinds{}) || len(facts.WaitingShas) != 0 {
		t.Fatalf("the fix carried to the trunk is a fix of the line, not a change waiting on the trunk: %+v", facts)
	}
}

// A fix the trunk holds by a carry is counted once, as a fix of the line; what else landed on the trunk still waits.
func TestLineFactsDoNotCountACarriedFixAsWaitingOnTheTrunk(t *testing.T) {
	t.Parallel()
	f, h, e, _, s := makeLineFixture(t)
	recordFreeze(t, f, s.third)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	ctx := context.Background()
	carry, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry 50", err)
	h.mergeCarry(t, carry.Pr)
	f.commitOnDevelop(t, "feat(#10): after the cut")

	facts, err := e.LineFacts(ctx)
	mustRun(t, f, "line facts", err)
	if len(facts.Fixes) != 1 || facts.Fixes[0].State != LineFixCarried {
		t.Fatalf("the fix is carried: %+v", facts.Fixes)
	}
	if facts.Waiting != 1 || facts.WaitingKinds != (WaitingKinds{Feat: 1}) || len(facts.WaitingShas) != 1 || facts.WaitingShas[0] != f.originRef(t, "develop") {
		t.Fatalf("only the feature that landed on the trunk after the cut waits on it: %+v", facts)
	}
	sources, err := e.GoldSources(ctx, false)
	mustRun(t, f, "gold sources", err)
	if sources.TrunkChanges != facts.Waiting {
		t.Fatalf("the build menu and the panel count the same: %d and %d", sources.TrunkChanges, facts.Waiting)
	}
}

// A fix pushed straight to the line has no pull request to name its carry: the watch notes a conflict under its commit.
func TestLineFactsFindTheConflictOfAFixPushedStraightToTheLineByItsCommit(t *testing.T) {
	t.Parallel()
	f, h, e, _, s := makeLineFixture(t)
	recordFreeze(t, f, s.third)
	pushed := h.landPush(t, hubLine, "fix(#5): a hotfix pushed straight", "hot.txt", "hot\n")
	NoteCarryConflict(f.checkout, carryCommitKey(pushed), &CarryConflictFacts{Files: []string{"hot.txt"}, Branch: "fix/5-carry-to-develop", Commits: []string{pushed}})
	t.Cleanup(func() { ForgetCarryConflicts(f.checkout) })

	facts, err := e.LineFacts(context.Background())
	mustRun(t, f, "line facts", err)
	if len(facts.Fixes) != 1 {
		t.Fatalf("one fix since the freeze: %+v", facts.Fixes)
	}
	fix := facts.Fixes[0]
	if fix.Source != LineSourcePush || fix.State != LineFixConflict || fix.Conflict == nil || fix.Conflict.Branch != "fix/5-carry-to-develop" || len(fix.Conflict.Files) != 1 {
		t.Fatalf("a push whose carry conflicts says so, with what hands it to the agent: %+v", fix)
	}
}

// The trunk's changes since the line forked from it, never the frozen ones nor merges, by kind.
func TestLineFactsCountWhatWaitsOnTheTrunkSinceTheFork(t *testing.T) {
	t.Parallel()
	f, _, e, _, s := makeLineFixture(t)
	recordFreeze(t, f, s.third)
	ctx := context.Background()

	facts, err := e.LineFacts(ctx)
	mustRun(t, f, "line facts", err)
	if facts == nil || facts.Waiting != 0 || len(facts.WaitingShas) != 0 {
		t.Fatalf("nothing waits on the trunk right after the freeze, the two tickets it froze do not count: %+v", facts)
	}

	f.commitOnDevelop(t, "feat(#10): after the cut")
	f.commitOnDevelop(t, "feat(#11): after the cut too")
	f.commitOnDevelop(t, "fix(#12): a fix after the cut")
	newest := f.originRef(t, "develop")
	f.commitOnDevelop(t, "chore(#13): tidy")
	facts, err = e.LineFacts(ctx)
	mustRun(t, f, "line facts", err)
	if facts.Waiting != 4 || facts.WaitingKinds != (WaitingKinds{Feat: 2, Fix: 1, Other: 1}) {
		t.Fatalf("four changes since the fork, two features, a fix and another: %+v", facts)
	}
	if len(facts.WaitingShas) != 4 || facts.WaitingShas[0] != f.originRef(t, "develop") || !slices.Contains(facts.WaitingShas, newest) || slices.Contains(facts.WaitingShas, s.third) {
		t.Fatalf("the waiting commits are those after the cut, newest first: %v", facts.WaitingShas)
	}
	sources, err := e.GoldSources(ctx, false)
	mustRun(t, f, "gold sources", err)
	if sources.TrunkChanges != facts.Waiting {
		t.Fatalf("the build menu and the panel count the same: %d and %d", sources.TrunkChanges, facts.Waiting)
	}
}

// A line cut earlier than the trunk's head counts the trunk from the cut, as the freeze's record has it.
func TestLineFactsCountFromTheCommitTheFreezeCutTheLineAt(t *testing.T) {
	t.Parallel()
	f, _, e, _, s := makeLineFixture(t)
	gitIn(t, f.checkout, "push", "--quiet", "--force", "origin", s.second+":refs/heads/"+hubLine)
	recordFreeze(t, f, s.second)

	facts, err := e.LineFacts(context.Background())
	mustRun(t, f, "line facts", err)
	if facts == nil || facts.Cut != s.second || facts.Waiting != 1 || facts.WaitingKinds.Fix != 1 {
		t.Fatalf("the commit after the cut waits on the trunk, the one the line was cut at does not: %+v", facts)
	}
	if facts.Tickets < 1 {
		t.Fatalf("the line holds the ticket of its cut: %d", facts.Tickets)
	}
}

func TestLineFactsWithNoLineAreNothing(t *testing.T) {
	t.Parallel()
	f, _, e, _, s := makeLineFixture(t)

	facts, err := e.LineFacts(context.Background())
	mustRun(t, f, "line facts without a freeze record", err)
	if facts != nil {
		t.Fatalf("a branch the pull-request flow left, with no freeze record, is no line: %+v", facts)
	}
	recordFreeze(t, f, s.third)
	pushTag(t, f, "v1.1.0", s.third)
	facts, err = e.LineFacts(context.Background())
	mustRun(t, f, "line facts of a released line", err)
	if facts != nil {
		t.Fatalf("a line whose release is out is closed: %+v", facts)
	}
}

// Off GitHub the line is read from git alone: the fixes are commits, the milestone is not read, and it says so.
func TestLineFactsOffGithubSayWhatTheyCouldNotRead(t *testing.T) {
	t.Parallel()
	f, h, e, _, s := makeLineFixture(t)
	recordFreeze(t, f, s.third)
	h.landPush(t, hubLine, "fix(#2): the crash on start", "a.txt", "a\n")
	f.github = false

	facts, err := e.LineFacts(context.Background())
	mustRun(t, f, "line facts off GitHub", err)
	if facts == nil || len(facts.Fixes) != 1 || facts.Fixes[0].State != LineFixPending || facts.Fixes[0].Source != LineSourcePush {
		t.Fatalf("a commit pushed to the line: %+v", facts)
	}
	if len(facts.Warnings) != len(facts.WarningsText) {
		t.Fatalf("each warning has its code: %+v", facts)
	}
}
