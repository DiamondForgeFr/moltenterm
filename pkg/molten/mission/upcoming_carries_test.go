// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
)

// FR-REV-037, AC-5: whether the branch of a sub-agent at work carries the work of an open pull request of its ticket,
// as local git tells it, on real repositories.

const carryPart = "feature/9301-part-one"

type carryRepo struct {
	dir   string
	aHead string
	a1    string
	a2    string
}

// makeCarryRepo: develop, a pull request's branch with two commits (part one), and a trunk that moved on after it.
func makeCarryRepo(t *testing.T) carryRepo {
	t.Helper()
	dir := makeGitFlowRepo(t)
	sf := `{"workflow":{"prTargetBranch":"develop","branchNaming":{"feature":"feature/{N}-{description}","fix":"fix/{N}-{description}"}}}`
	if err := os.WriteFile(filepath.Join(dir, ".saasfoundry.json"), []byte(sf), 0644); err != nil {
		t.Fatal(err)
	}
	gitRun(t, dir, "checkout", "-q", "-b", carryPart, "develop")
	commit(t, dir, "one.txt", "feat(#9301): one")
	a1 := revParse(t, dir, "HEAD")
	commit(t, dir, "two.txt", "feat(#9301): two")
	a2 := revParse(t, dir, "HEAD")
	gitRun(t, dir, "checkout", "-q", "develop")
	commit(t, dir, "trunk.txt", "feat(#8): the trunk moves")
	return carryRepo{dir: dir, aHead: a2, a1: a1, a2: a2}
}

func (r carryRepo) tree(t *testing.T, branch string, from string) string {
	t.Helper()
	wt := filepath.Join(t.TempDir(), "tree")
	gitRun(t, r.dir, "worktree", "add", "-q", "-b", branch, wt, from)
	return realPath(wt)
}

func carrySnapshot(dir string, prs ...map[string]any) Snapshot {
	data, _ := json.Marshal(prs)
	return Snapshot{Dir: dir, Github: &GithubSnapshot{State: GithubStateOk, Repo: "o/r", Url: "https://github.com/o/r", Prs: data}}
}

func carryPr(number int, branch string, head string, base string) map[string]any {
	return map[string]any{"number": number, "headRefName": branch, "headRefOid": head, "baseRefName": base, "body": "Part of #9301"}
}

func carryAgent(branch string, worktree string, description string) BranchAgent {
	return BranchAgent{
		Kind: UpcomingAgentSubagent, State: companion.SubagentRunning, Branch: branch, Worktree: worktree, Description: description,
	}
}

func carriesRun(t *testing.T, u *Upcoming, r carryRepo, snap Snapshot, agents []BranchAgent) map[string]bool {
	t.Helper()
	g := &gitReader{ctx: context.Background(), run: u.env.Run, dir: r.dir}
	refs := parseBranchRefs(g.lines("for-each-ref", "--format=%(refname)%00%(committerdate:unix)%00%(objectname)", "refs/heads", "refs/remotes/origin"))
	got := u.carriesOf(g, u.stateOf(r.dir), snap, ticketref.For(r.dir), agents, refShas(refs))
	rtn := map[string]bool{}
	for _, c := range got {
		rtn[fmt.Sprintf("%d %s", c.Pr, c.Branch)] = c.Carries
	}
	return rtn
}

func TestUpcomingCarriesSaysWhatABranchCarries(t *testing.T) {
	t.Parallel()
	r := makeCarryRepo(t)
	fromTrunk := r.tree(t, "feature/9301-part-three", "develop")
	commit(t, fromTrunk, "three.txt", "feat(#9301): three")
	fromA := r.tree(t, "feature/9301-built-on-one", carryPart)
	commit(t, fromA, "built.txt", "feat(#9301): built on one")
	// A retry that rebased: part one's commits again, on the moved trunk, with other ids and the same patches.
	rebased := r.tree(t, "feature/9301-retry", "develop")
	gitRun(t, rebased, "cherry-pick", r.a1, r.a2)
	commit(t, rebased, "fix.txt", "fix(#9301): the review")
	// The same retry with only its first commit rebased: one equivalent commit is enough.
	half := r.tree(t, "feature/9301-half", "develop")
	gitRun(t, half, "cherry-pick", r.a1)
	u := MakeUpcoming(UpcomingEnv{Run: plainRunner})
	snap := carrySnapshot(r.dir, carryPr(301, carryPart, r.aHead, "develop"))
	got := carriesRun(t, u, r, snap, []BranchAgent{
		carryAgent("feature/9301-part-three", fromTrunk, "#9301 the next part"),
		carryAgent("feature/9301-built-on-one", fromA, "#9301 on top of part one"),
		carryAgent("feature/9301-retry", rebased, "#9301 fix the review (retry)"),
		carryAgent("feature/9301-half", half, "#9301 the review"),
	})
	want := map[string]bool{
		"301 feature/9301-part-three":   false,
		"301 feature/9301-built-on-one": true,
		"301 feature/9301-retry":        true,
		"301 feature/9301-half":         true,
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("what each branch carries:\n got %v\nwant %v", got, want)
	}
}

// What git cannot say has no entry, so the panel keeps its hold.
func TestUpcomingCarriesLeavesWhatGitCannotSayUnknown(t *testing.T) {
	t.Parallel()
	r := makeCarryRepo(t)
	fromTrunk := r.tree(t, "feature/9301-part-three", "develop")
	commit(t, fromTrunk, "three.txt", "feat(#9301): three")
	u := MakeUpcoming(UpcomingEnv{Run: plainRunner})
	snap := carrySnapshot(r.dir,
		carryPr(301, carryPart, r.aHead, "develop"),
		// A head this repository does not have (the branch was never fetched).
		carryPr(302, "feature/9301-elsewhere", "0123456789abcdef0123456789abcdef01234567", "develop"),
		// A base this repository does not have.
		carryPr(303, "feature/9301-other-base", r.aHead, "no-such-base"),
	)
	got := carriesRun(t, u, r, snap, []BranchAgent{carryAgent("feature/9301-part-three", fromTrunk, "#9301 the next part")})
	want := map[string]bool{"301 feature/9301-part-three": false}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("only the pair git could answer is listed:\n got %v\nwant %v", got, want)
	}
	// A sub-agent whose worktree git cannot read and whose branch is not here has nothing to compare.
	gone := carryAgent("feature/9301-not-here", filepath.Join(t.TempDir(), "missing"), "#9301 the next part")
	if got := carriesRun(t, u, r, snap, []BranchAgent{gone}); len(got) != 0 {
		t.Fatalf("a branch nothing of which is here is unknown: %v", got)
	}
}

// Only the pairs that may matter are compared: one of the branch's ticket or one the task names, and a sub-agent at work.
func TestUpcomingCarriesComparesOnlyThePairsThatMatter(t *testing.T) {
	t.Parallel()
	r := makeCarryRepo(t)
	other := r.tree(t, "feature/9400-another-ticket", "develop")
	commit(t, other, "other.txt", "feat(#9400): other")
	ticketless := r.tree(t, "worktree-agent-4f2a", "develop")
	commit(t, ticketless, "t.txt", "feat: ticketless")
	own := r.tree(t, "feature/9302-its-own-pr", "develop")
	commit(t, own, "own.txt", "feat(#9302): own")
	u := MakeUpcoming(UpcomingEnv{Run: plainRunner})
	snap := carrySnapshot(r.dir,
		carryPr(301, carryPart, r.aHead, "develop"),
		carryPr(302, "feature/9302-its-own-pr", revParse(t, own, "HEAD"), "develop"),
	)
	quiet := carryAgent("feature/9301-quiet", ticketless, "#9301 gone quiet")
	quiet.State = companion.SubagentQuiet
	got := carriesRun(t, u, r, snap, []BranchAgent{
		carryAgent("feature/9400-another-ticket", other, "#9400 work of another ticket"),
		carryAgent("worktree-agent-4f2a", ticketless, "#9301 the next part, before it has its branch"),
		carryAgent("feature/9302-its-own-pr", own, "#9301 on the branch of a pull request of its own"),
		quiet,
	})
	want := map[string]bool{"301 worktree-agent-4f2a": false}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("pairs:\n got %v\nwant %v", got, want)
	}
}

// What git said is kept by the commits it was read for: no git call again until one of them moves.
func TestUpcomingCarriesAreKeptByTheirCommits(t *testing.T) {
	t.Parallel()
	r := makeCarryRepo(t)
	fromTrunk := r.tree(t, "feature/9301-part-three", "develop")
	commit(t, fromTrunk, "three.txt", "feat(#9301): three")
	calls := &gitCalls{}
	u := MakeUpcoming(UpcomingEnv{Run: calls.runner(plainRunner)})
	snap := carrySnapshot(r.dir, carryPr(301, carryPart, r.aHead, "develop"))
	agents := []BranchAgent{carryAgent("feature/9301-part-three", fromTrunk, "#9301 the next part")}
	if got := carriesRun(t, u, r, snap, agents); len(got) != 1 || got["301 feature/9301-part-three"] {
		t.Fatalf("first answer: %v", got)
	}
	cherries := func() int { return len(calls.matching("cherry")) }
	first := cherries()
	if first == 0 {
		t.Fatalf("the first answer asks git: %s", calls.describe())
	}
	carriesRun(t, u, r, snap, agents)
	if cherries() != first {
		t.Fatalf("nothing moved, nothing asked again: %s", calls.describe())
	}
	// The sub-agent builds on part one: the branch moves, so git is asked again, and the answer follows.
	gitRun(t, fromTrunk, "merge", "-q", "--no-edit", carryPart)
	if got := carriesRun(t, u, r, snap, agents); !got["301 feature/9301-part-three"] || cherries() == first {
		t.Fatalf("a moved branch is asked again: %v %s", got, calls.describe())
	}
}

// The answer of the project carries the facts, for the sub-agents the panel places on a branch.
func TestUpcomingAnswerListsWhatTheSubagentsBranchesCarry(t *testing.T) {
	t.Parallel()
	r := makeCarryRepo(t)
	fromTrunk := r.tree(t, "feature/9301-part-three", "develop")
	commit(t, fromTrunk, "three.txt", "feat(#9301): three")
	retry := r.tree(t, "feature/9301-retry", "develop")
	gitRun(t, retry, "cherry-pick", r.a1, r.a2)
	snap := carrySnapshot(r.dir, carryPr(301, carryPart, r.aHead, "develop"))
	run := func(ctx context.Context, d string, name string, args ...string) ([]byte, error) {
		if name == "gh" {
			return []byte(`{"data":{"repository":{}}}`), nil
		}
		return plainRunner(ctx, d, name, args...)
	}
	places := []AgentPlace{{BlockId: "lead", Agent: "claude", FirstName: "Valentin", Cwd: realPath(r.dir)}}
	sub := func(id string, worktree string, description string) PaneSubagent {
		return PaneSubagent{
			ParentBlockId: "lead", ParentFirstName: "Valentin", Agent: "claude",
			SubagentIdentity: companion.SubagentIdentity{AgentId: id, Description: description, Worktree: worktree, State: companion.SubagentRunning},
		}
	}
	u := MakeUpcoming(UpcomingEnv{
		Run:      run,
		Snapshot: func(string) (Snapshot, bool) { return snap, true },
		Agents:   func(context.Context) []AgentPlace { return places },
		Subagents: func([]AgentPlace) []PaneSubagent {
			return []PaneSubagent{
				sub("n1", fromTrunk, "#9301 the next part"),
				sub("r1", retry, "#9301 fix the review (retry)"),
			}
		},
	})
	answer, err := u.Get(UpcomingRequest{Dir: r.dir})
	if err != nil || answer.Error != "" {
		t.Fatalf("get: %v %s", err, answer.Error)
	}
	got := map[string]bool{}
	for _, c := range answer.Carries {
		if c.Head != r.aHead {
			t.Errorf("the fact says which head it was read for: %+v", c)
		}
		got[fmt.Sprintf("%d %s", c.Pr, c.Branch)] = c.Carries
	}
	want := map[string]bool{"301 feature/9301-part-three": false, "301 feature/9301-retry": true}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("the answer's facts:\n got %v\nwant %v (agents %+v)", got, want, answer.Agents)
	}
}

func TestNamesWorkOfReadsTheTicketAndThePrAsThePanelDoes(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		text string
		want bool
	}{
		{"#9301 fix the review", true},
		{"fix #9301", true},
		{"PR 9301", true},
		{"pr #9301 retry", true},
		{"#93010 other", false},
		{"ticket 9301", false},
		{"", false},
	} {
		if got := namesWorkOf(c.text, 9301); got != c.want {
			t.Errorf("%q: %v, want %v", c.text, got, c.want)
		}
	}
	if namesWorkOf("#0 nothing", 0) {
		t.Errorf("a missing number names nothing")
	}
}
