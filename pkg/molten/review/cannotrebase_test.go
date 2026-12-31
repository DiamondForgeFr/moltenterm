// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

// #3188: GitHub refuses to rebase a pull request whose merge is clean and whose branch holds no merge commit.

func TestThePlanNamesAMergeCommitOnlyWhenItReadOne(t *testing.T) {
	t.Parallel()
	for name, gh := range map[string]*fakeGh{
		"none in the branch": {rebaseable: "false"},
		"commits not read":   {rebaseable: "false", commitsErr: errors.New("HTTP 502")},
	} {
		gh.views, gh.repo = []fakePr{cleanPr()}, allMethodsRepo
		m, dir, _ := testMerger(t, gh)
		plan, err := m.Plan(context.Background(), planReq(dir))
		if err != nil {
			t.Fatal(err)
		}
		check := checkOf(plan, CheckIdRebase)
		if !plan.CannotRebase || plan.MergeCommit || check.Code != CheckCodeCannotReplay || check.Base != "develop" {
			t.Errorf("%s: cannotrebase %v mergecommit %v check %+v", name, plan.CannotRebase, plan.MergeCommit, check)
		}
		if !plan.CanMerge || !hasMethod(plan.Methods, MergeMethodSquash) {
			t.Errorf("%s: another method stays open: %+v", name, plan)
		}
	}
}

func TestTheCommitsAreReadOnlyOnceTheRebaseIsRefused(t *testing.T) {
	t.Parallel()
	gh := &fakeGh{views: []fakePr{cleanPr()}, repo: allMethodsRepo, rebaseable: "true"}
	m, dir, _ := testMerger(t, gh)
	if _, err := m.Plan(context.Background(), planReq(dir)); err != nil {
		t.Fatal(err)
	}
	if gh.commitReads != 0 {
		t.Errorf("a PR GitHub can rebase costs no read of its commits: %d", gh.commitReads)
	}
}

func TestARefusedRebaseMergeRecordsItsCause(t *testing.T) {
	t.Parallel()
	for _, commits := range []string{"", "abc\n"} {
		gh := &fakeGh{views: []fakePr{cleanPr()}, repo: allMethodsRepo, mergeCommits: commits,
			mergeErr: errors.New("GraphQL: This branch can't be rebased (mergePullRequest)")}
		m, dir, _ := testMerger(t, gh)
		plan, err := m.Plan(context.Background(), planReq(dir))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := m.Merge(MergeRequest{PrKey: testKey, PlanId: plan.Id, Method: MergeMethodRebase}); err != nil {
			t.Fatal(err)
		}
		m.wait(testKey)
		state, _ := m.store.Get(testKey)
		if state.Merge == nil || state.Merge.Code != MergeCodeCannotRebase || state.Merge.MergeCommit != (commits != "") {
			t.Errorf("commits %q: %+v", commits, state.Merge)
		}
	}
}

func TestTheListKnowsTheMethodOfTheSheet(t *testing.T) {
	t.Parallel()
	gh := &fakeGh{views: []fakePr{cleanPr()}, repo: onlyMethod(MergeMethodRebase)}
	m, dir, _ := testMerger(t, gh)
	m.releaseKind = func(dir string, head string, base string) string {
		if head == "rc-1.0.0" {
			return "release"
		}
		return ""
	}
	source := m.mergeMethodSource()
	if _, known := source.Rebases(dir, testRepo, "develop", "feature/9-x"); known {
		t.Fatal("nothing was read yet")
	}
	source.Read(dir, testRepo, "develop")
	if rebases, known := source.Rebases(dir, testRepo, "develop", "feature/9-x"); !rebases || !known {
		t.Fatalf("a repository that allows only the rebase: rebases %v known %v", rebases, known)
	}
	if rebases, known := source.Rebases(dir, testRepo, "develop", "rc-1.0.0"); rebases || !known {
		t.Errorf("a release pull request does not merge by rebase: rebases %v known %v", rebases, known)
	}
	// A refused merge drops what GitHub said: the card must not turn ready until it is read again.
	m.forgetMethods(testRepo)
	if rebases, known := source.Rebases(dir, testRepo, "develop", "feature/9-x"); !rebases || known {
		t.Errorf("after a refused merge: rebases %v known %v, want the last answer, to be read again", rebases, known)
	}
}

func TestTheListFollowsTheRememberedMethodAndTheQueue(t *testing.T) {
	t.Parallel()
	gh := &fakeGh{views: []fakePr{cleanPr()}, repo: allMethodsRepo}
	m, dir, _ := testMerger(t, gh)
	source := m.mergeMethodSource()
	source.Read(dir, testRepo, "develop")
	for method, want := range map[string]bool{MergeMethodSquash: false, MergeMethodRebase: true} {
		if err := m.store.SetLastMergeMethod(testRepo, method); err != nil {
			t.Fatal(err)
		}
		if rebases, _ := source.Rebases(dir, testRepo, "develop", "feature/9-x"); rebases != want {
			t.Errorf("remembered %s: rebases %v", method, rebases)
		}
	}
	queue := &fakeGh{views: []fakePr{cleanPr()}, repo: onlyMethod(MergeMethodRebase), rules: `[{"type":"merge_queue","parameters":{"merge_method":"REBASE"}}]`}
	m, dir, _ = testMerger(t, queue)
	if m.mergesByRebase(context.Background(), dir, testRepo, "develop", "feature/9-x") {
		t.Error("a merge queue rebases the PRs itself")
	}
}

// refusedRebase is the PR as GitHub has it: mergeable, clean, its checks green, and not rebaseable.
func refusedRebase(rebaseable string) guardState {
	return guardState{state: "OPEN", head: rebaseHead, mergeable: "MERGEABLE", mergeState: "CLEAN", rollup: guardOkRoll, rebaseable: rebaseable}
}

func TestARebaseIsSentWhileGithubRefusesItAndDroppedOnceItAccepts(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		rebaseable string
		status     string
	}{
		{"false", RestartSent},
		{"true", RestartStale},
		// Still computed, or not read: no proof that the refusal is gone.
		{"null", RestartSent},
		{"", RestartSent},
	} {
		f := makeGuardFixture(t, refusedRebase(c.rebaseable))
		req := f.rebaseRequest(false)
		req.CannotRebase = true
		res, err := f.r.AskRebase(context.Background(), req)
		if err != nil || res.Status != c.status {
			t.Fatalf("rebaseable %q: %+v %v", c.rebaseable, res, err)
		}
		if c.status == RestartStale {
			if res.Reason != RestartReasonProblemGone || len(f.typedLines()) != 0 {
				t.Errorf("rebaseable %q: %+v typed %v", c.rebaseable, res, f.typedLines())
			}
			continue
		}
		line := f.typedLines()["agent-term"]
		if !strings.Contains(line, "cannot replay its commits on develop") || strings.Contains(line, "conflicts with") || len(line) > 600 {
			t.Errorf("the prompt (%d characters): %s", len(line), line)
		}
		brief := readText(t, res.BriefPath)
		for _, part := range []string{"GitHub cannot replay its commits on develop", "git rebase --onto origin/develop", "old copies", "git push --force-with-lease"} {
			if !strings.Contains(brief, part) {
				t.Errorf("the brief misses %q:\n%s", part, brief)
			}
		}
	}
}

// A card drawn before the refusal was known, or the sheet, asks for a plain rebase: GitHub's refusal is what it is for.
func TestAPlainRebaseIsSentWhenThePrMergesByRebaseAndGithubRefusesIt(t *testing.T) {
	t.Parallel()
	for _, rebases := range []bool{true, false} {
		f := makeGuardFixture(t, refusedRebase("false"))
		f.r.env.MergesByRebase = func(ctx context.Context, dir string, repo string, base string, head string) bool { return rebases }
		res := f.askRebase(false)
		if rebases && (res.Status != RestartSent || !strings.Contains(f.typedLines()["agent-term"], "cannot replay")) {
			t.Errorf("merges by rebase: %+v typed %v", res, f.typedLines())
		}
		if !rebases && (res.Status != RestartStale || res.Reason != RestartReasonProblemGone) {
			t.Errorf("another method: %+v", res)
		}
	}
}

func TestInvestigateAndFinishCarryTheRefusedRebase(t *testing.T) {
	t.Parallel()
	for _, rebaseable := range []string{"false", "true"} {
		f := makeGuardFixture(t, refusedRebase(rebaseable))
		req := f.investigateRequest(false)
		req.Checks, req.Merge = nil, InvestigateMergeCannotRebase
		res, err := f.r.AskInvestigate(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		finishFixture := makeGuardFixture(t, refusedRebase(rebaseable))
		finishFixture.arthurRuns()
		finish := finishFixture.leadRequest()
		finish.Conflicts, finish.FailedChecks, finish.ChangesRequested, finish.MarkReady = false, nil, false, false
		finish.CannotRebase = true
		finished := finishFixture.askFinish(finish)
		sent := finishFixture.sentRequests()
		if rebaseable == "true" {
			if res.Reason != RestartReasonProblemGone || finished.Reason != RestartReasonProblemGone || len(sent) != 0 {
				t.Errorf("accepted: investigate %+v finish %+v", res, finished)
			}
			continue
		}
		if res.Status != RestartSent || finished.Status != RestartSent || len(sent) != 1 {
			t.Fatalf("refused: investigate %+v finish %+v", res, finished)
		}
		if brief := readText(t, res.BriefPath); !strings.Contains(brief, "git rebase --onto origin/develop") {
			t.Errorf("the investigation brief:\n%s", brief)
		}
		if !strings.Contains(sent[0].Context, "git rebase --onto origin/develop") {
			t.Errorf("the lead's brief:\n%s", sent[0].Context)
		}
	}
	about := aboutInvestigate(InvestigateRequest{PrKey: testKey, BaseRef: "develop"}, blockers{rebase: InvestigateMergeCannotRebase})
	if len(about.Whole.Left) != 1 || about.Whole.Left[0].Kind != agentrequest.LeftCannotRebase {
		t.Errorf("the conversation names what is left: %+v", about.Whole.Left)
	}
}

// A request waiting for its agent is read again before it is typed, with the same fact.
func TestAWaitingRebaseIsDroppedOnceGithubAcceptsIt(t *testing.T) {
	t.Parallel()
	f := makeGuardFixture(t, refusedRebase("false"))
	req := f.rebaseRequest(false)
	task := &handoffTask{kind: HandoffRebase, req: req.restartRequest(), head: rebaseHead, rebase: true,
		remains: func(now prNow) bool { return now.rebaseNeed(InvestigateMergeCannotRebase) != "" }}
	if !f.r.taskApplies(context.Background(), task) {
		t.Fatal("GitHub still refuses it")
	}
	f.gh.set(refusedRebase("true"))
	if f.r.taskApplies(context.Background(), task) {
		t.Fatal("GitHub accepts it now")
	}
}

func TestAConflictCostsNoReadOfTheRebase(t *testing.T) {
	t.Parallel()
	pr := conflicting()
	pr.rebaseable = "false"
	f := makeGuardFixture(t, pr)
	req := f.rebaseRequest(false)
	req.CannotRebase = true
	res, err := f.r.AskRebase(context.Background(), req)
	if err != nil || res.Status != RestartSent {
		t.Fatalf("%+v %v", res, err)
	}
	if f.gh.rebaseReads != 0 || !strings.Contains(f.typedLines()["agent-term"], "conflicts with develop") {
		t.Errorf("reads %d typed %v", f.gh.rebaseReads, f.typedLines())
	}
}

// stackOverRebased is the stack of the report: PR 4 is built on PR 1, whose commit was merged by rebase (another commit,
// with other lines around it) and changed again by a second one. The old copies still in PR 4's branch conflict with the
// new ones when they are replayed, while the merge of the whole branch is clean. It answers the last old commit.
func (f *batchFixture) stackOverRebased() string {
	f.t.Helper()
	f.hub.lock.Lock()
	defer f.hub.lock.Unlock()
	work := filepath.Join(filepath.Dir(f.hub.origin), "seed")
	first := fgit(f.t, work, "rev-parse", "develop")
	// top is within the context of middle's change, so git does not take the old and the new copy for the same patch.
	lines := func(top string, middle string) string { return top + "\n1\n2\n" + middle + "\n5\n6\n7\n8\n" }
	seeded := fcommit(f.t, work, "seeded", first, "stack.txt", lines("0", "4"))
	fcommit(f.t, work, "lower", seeded, "stack.txt", lines("0", "draft"))
	lower := fcommit(f.t, work, "lower", "lower", "stack.txt", lines("0", "final"))
	upper := fcommit(f.t, work, "upper", lower, "upper.txt", "upper\n")
	fcommit(f.t, work, "trunk", seeded, "stack.txt", lines("zero", "4"))
	fcommit(f.t, work, "trunk", "trunk", "stack.txt", lines("zero", "draft"))
	fcommit(f.t, work, "trunk", "trunk", "stack.txt", lines("zero", "final"))
	fgit(f.t, work, "push", "-q", "--force", f.hub.origin, "trunk:develop", "upper:refs/heads/"+f.hub.prs[4].branch)
	f.hub.initial[upper] = true
	pr := f.prs[4]
	pr.HeadOid = upper
	f.prs[4] = pr
	return lower
}

func TestAStackWhoseLowerPrWasRebasedIsRefusedThenMergesWithItsOwnCommitsOnly(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, func(prs map[int]*hubPr) { prs[4].tellsRebaseable = true })
	f.hub.repo = allMethodsRepo
	lastOld := f.stackOverRebased()
	f.startRebase(f.prs[4])
	four := itemOf(f.waitEnd(), 4)
	if four.State != BatchItemStopped || four.Reason != BatchReasonCannotRebase || four.MergeCommit {
		t.Fatalf("#4 ended %s (%s, merge commit %v), want stopped on commits GitHub cannot replay", four.State, four.Reason, four.MergeCommit)
	}
	english, msg := batchReasonText(four, "develop")
	if strings.Contains(english, "merge commit") || msg.Code != "notif.review.batch.why.cannotreplay" {
		t.Errorf("the notification names no merge commit: %q %+v", english, msg)
	}
	f.agent.oldCopies = map[int]string{4: lastOld}
	pr := f.prs[4]
	pr.Linear = true
	f.startRebase(pr)
	four = itemOf(f.waitEnd(), 4)
	if four.State != BatchItemMerged || f.hub.methods[4] != MergeMethodRebase {
		t.Fatalf("#4 ended %s (%s) with %q, want merged by rebase", four.State, four.Reason, f.hub.methods[4])
	}
}

// The step the brief gives works on that stack, and a plain rebase does not.
func TestDroppingTheOldCopiesRebasesTheStack(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, nil)
	lastOld := f.stackOverRebased()
	fgit(t, f.dir, "fetch", "-q", "origin")
	fgit(t, f.dir, "checkout", "-q", "-B", "work", "origin/"+f.hub.prs[4].branch)
	want := strings.SplitN(fgit(t, f.dir, "merge-tree", "--write-tree", "origin/develop", "HEAD"), "\n", 2)[0]
	if _, err := batchTestGit(context.Background(), f.dir, "rebase", "origin/develop"); err == nil {
		t.Fatal("a plain rebase of the stack is expected to conflict")
	}
	fgit(t, f.dir, "rebase", "--abort")
	fgit(t, f.dir, "rebase", "-q", "--onto", "origin/develop", lastOld)
	if got := fgit(t, f.dir, "rev-parse", "HEAD^{tree}"); got != want {
		t.Errorf("the rebased tree %s is not the merge's %s", got, want)
	}
	if got := fgit(t, f.dir, "diff", "--name-only", "origin/develop...HEAD"); got != "upper.txt" {
		t.Errorf("the pull request's own change only: %q", got)
	}
}

func TestTheQueuesLinearBriefDropsTheOldCopies(t *testing.T) {
	t.Parallel()
	run := BatchRun{Dir: t.TempDir(), Repo: testRepo, Base: "develop"}
	brief := renderBatchBrief(run, BatchItem{BatchPr: BatchPr{Number: 4, HeadRef: "feature/4-four", Linear: true}}, "/tmp/tree", "/tmp/brief.result")
	for _, part := range []string{"git rebase --onto origin/develop", "cannot replay its commits on develop"} {
		if !strings.Contains(brief, part) {
			t.Errorf("the brief misses %q:\n%s", part, brief)
		}
	}
}
