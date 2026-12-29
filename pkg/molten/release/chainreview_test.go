// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

// The findings of the independent review of #3008, each with the scenario that failed before its fix. Whether a version is
// on a release line is the freeze's record on origin and nothing else (freezeRef): the branch and the tags of a version
// that was never frozen look like a line's after a candidate, and a project that never froze takes every step as it always
// did.

// recordedPushes makes an environment that notes each git push it runs.
func recordedPushes(e *Env) *[]string {
	pushes := &[]string{}
	plain := e.Run
	e.Run = func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if name == "git" && len(args) > 0 && args[0] == "push" {
			*pushes = append(*pushes, strings.Join(args, " "))
		}
		return plain(ctx, dir, name, args...)
	}
	return pushes
}

// makeUnfrozenPrProject is a project of the pull-request flow, released with rc-{version} branches, that never froze.
func makeUnfrozenPrProject(t *testing.T) (*fixture, *fakePrGitHub, *Env) {
	t.Helper()
	f := makeFixture(t)
	writeFile(t, filepath.Join(f.checkout, ".saasfoundry.json"), `{"workflow":{"branchNaming":{"release":"rc-{version}"}}}`)
	gitIn(t, f.checkout, "add", ".saasfoundry.json")
	gitIn(t, f.checkout, "commit", "--quiet", "-m", "chore(#4): the harness")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"}
	return f, pr, f.lineEnv(pr)
}

// commitOnBranchAt is commitOnBranch with the author date given, so that two commits can say the same thing at the same
// moment.
func (f *fixture) commitOnBranchAt(t *testing.T, branch string, file string, text string, subject string, date string) string {
	t.Helper()
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "scratch", "origin/"+branch)
	writeFile(t, filepath.Join(f.checkout, file), text)
	gitIn(t, f.checkout, "add", file)
	gitIn(t, f.checkout, "commit", "--quiet", "-m", subject, "--date", date)
	gitIn(t, f.checkout, "push", "--quiet", "origin", "HEAD:refs/heads/"+branch)
	sha := gitIn(t, f.checkout, "rev-parse", "HEAD")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")
	return sha
}

// C1: a candidate of the pull-request flow merged into the release branch and tagged leaves the line strictly behind its
// tag. The line is still the line: the next candidate goes on from its head and its push names the commit it read, never a
// plain lease that replaces the branch with one made from the trunk.
func TestThePullRequestFlowKeepsTheLineThroughAMergedCandidate(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN", rc: lineName}
	e := f.lineEnv(pr)
	pushes := recordedPushes(e)
	develop := f.originRef(t, "develop")

	mustRun(t, f, "prepare the first candidate", e.PreparePr(ctx, "v1.1.0-1"))
	mustRun(t, f, "open its pull request", e.OpenPr(ctx, "v1.1.0-1"))
	mustRun(t, f, "merge it", e.MergePr(ctx, "v1.1.0-1", MergePrOptions{}))
	mustRun(t, f, "tag its merge commit", e.Tag(ctx, "v1.1.0-1"))
	first, tagged := f.originRef(t, lineName), f.originRef(t, "v1.1.0-1^{commit}")
	if first == tagged || !f.isAncestorOnOrigin(t, first, tagged) {
		t.Fatalf("the line %s must sit strictly behind the merge commit %s the candidate is tagged on", first[:7], tagged[:7])
	}

	fix := f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): a crash on the line")
	f.out.Reset()
	mustRun(t, f, "prepare the second candidate", e.PreparePr(ctx, "v1.1.0-2"))
	wantOutput(t, f, "goes on from its head on origin")
	gitIn(t, f.worktree(), "merge-base", "--is-ancestor", fix, "HEAD")
	if got := readFile(t, filepath.Join(f.worktree(), "app.txt")); strings.Contains(got, "next milestone's work") {
		t.Fatalf("the second candidate was made from the trunk:\n%s", got)
	}
	mustRun(t, f, "open the second pull request", e.OpenPr(ctx, "v1.1.0-2"))
	if last := (*pushes)[len(*pushes)-1]; !strings.Contains(last, "--force-with-lease=refs/heads/"+lineName+":"+fix) {
		t.Fatalf("the second candidate's push is %q, want a lease on the line's head %s", last, fix)
	}
	for _, push := range *pushes {
		if strings.HasSuffix(push, " --force") || strings.Contains(push, " --force ") {
			t.Fatalf("a push forced: %s", push)
		}
	}
	gitIn(t, f.origin, "merge-base", "--is-ancestor", fix, lineName)
	gitIn(t, f.origin, "merge-base", "--is-ancestor", first, lineName)
	if f.originRef(t, "develop") != develop {
		t.Fatalf("a candidate moved the trunk")
	}

	// The release line is what other versions are refused for, as long as the freeze is.
	mustFail(t, f, "ready of another version", e.Ready(ctx, "v1.2.0-1", false), "the release line rc-1.1.0 is open")
}

// C1 as the review reproduced it: right after the merge and the tag, before anything else lands on the line, the line sits
// strictly behind its candidate's tag, which made it look spent. Another version was then let through, the next candidate
// was made again from the trunk and its push replaced the line with a lease that named no commit, and the public release
// would have shipped the trunk.
func TestTheLineIsStillTheLineRightAfterAMergedCandidate(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN", rc: lineName}
	e := f.lineEnv(pr)
	pushes := recordedPushes(e)
	mustRun(t, f, "prepare the first candidate", e.PreparePr(ctx, "v1.1.0-1"))
	mustRun(t, f, "open its pull request", e.OpenPr(ctx, "v1.1.0-1"))
	mustRun(t, f, "merge it", e.MergePr(ctx, "v1.1.0-1", MergePrOptions{}))
	mustRun(t, f, "tag its merge commit", e.Tag(ctx, "v1.1.0-1"))
	first, tagged := f.originRef(t, lineName), f.originRef(t, "v1.1.0-1^{commit}")
	if first == tagged || !f.isAncestorOnOrigin(t, first, tagged) {
		t.Fatalf("the line %s must sit strictly behind the merge commit %s the candidate is tagged on", first[:7], tagged[:7])
	}

	mustFail(t, f, "ready of another version", e.Ready(ctx, "v1.2.0-1", false), "the release line rc-1.1.0 is open")

	f.out.Reset()
	_ = e.Ready(ctx, "v1.1.0", true)
	wantOutput(t, f, "v1.1.0 is released from its line rc-1.1.0", "rc-1.1.0 is where its last candidate v1.1.0-1 left it")

	f.out.Reset()
	mustRun(t, f, "prepare the second candidate", e.PreparePr(ctx, "v1.1.0-2"))
	wantOutput(t, f, "goes on from its head on origin")
	if got := readFile(t, filepath.Join(f.worktree(), "app.txt")); strings.Contains(got, "next milestone's work") {
		t.Fatalf("the second candidate was made from the trunk:\n%s", got)
	}
	mustRun(t, f, "open the second pull request", e.OpenPr(ctx, "v1.1.0-2"))
	if last := (*pushes)[len(*pushes)-1]; !strings.Contains(last, "--force-with-lease=refs/heads/"+lineName+":"+first) {
		t.Fatalf("the second candidate's push is %q, want a lease on the line's head %s", last, first)
	}
	gitIn(t, f.origin, "merge-base", "--is-ancestor", first, lineName)
}

// C1, the public release: after a candidate merged into the release branch, the stable version is refused only for what
// the line gained since that candidate, wherever the candidate's tag sits.
func TestAMergedCandidateAnswersForTheLineUpToItsMerge(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN", rc: lineName}
	e := f.lineEnv(pr)
	mustRun(t, f, "prepare", e.PreparePr(ctx, "v1.1.0-1"))
	mustRun(t, f, "open-pr", e.OpenPr(ctx, "v1.1.0-1"))
	mustRun(t, f, "merge-pr", e.MergePr(ctx, "v1.1.0-1", MergePrOptions{}))
	mustRun(t, f, "tag", e.Tag(ctx, "v1.1.0-1"))

	f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): a crash on the line")
	err := e.Ready(ctx, "v1.1.0", true)
	mustFail(t, f, "a public release after a fix the merged candidate lacks", err, "rc-1.1.0 moved past its last candidate v1.1.0-1 by 1 commit(s)")
	mustFail(t, f, "a public release after a fix the merged candidate lacks", err, "fix(#10): a crash on the line")
}

// H1: a project that never froze takes the pull-request flow as it always did, whatever the branch the flow left on origin
// and the tags on it. Two candidates cut on their rc branch with `tag --rc-branch` leave it at its tag: each next
// preparation is made again from the trunk, its push replaces the branch with a lease that names no commit, the promotion
// needs no tag, another version is not refused, and the public release is not held back by "the line moved".
func TestAProjectThatNeverFrozeKeepsItsPullRequestFlow(t *testing.T) {
	t.Parallel()
	f, _, e := makeUnfrozenPrProject(t)
	ctx := context.Background()
	pushes := recordedPushes(e)

	mustRun(t, f, "prepare the first candidate", e.PreparePr(ctx, "v1.0.0-1"))
	mustRun(t, f, "tag the first candidate", e.TagRcBranch(ctx, "v1.0.0-1"))
	if f.originRef(t, "v1.0.0-1^{commit}") != f.originRef(t, "rc-1.0.0") {
		t.Fatalf("the first candidate is not at its rc branch")
	}
	f.commitOnDevelop(t, "feat(#8): work after the first candidate")

	f.out.Reset()
	mustRun(t, f, "prepare the second candidate", e.PreparePr(ctx, "v1.0.0-2"))
	wantOutput(t, f, "on rc-1.0.0 made from origin/develop")
	if got := readFile(t, filepath.Join(f.worktree(), "app.txt")); !strings.Contains(got, "work after the first candidate") {
		t.Fatalf("the second candidate lacks the trunk's work:\n%s", got)
	}
	mustRun(t, f, "tag the second candidate", e.TagRcBranch(ctx, "v1.0.0-2"))
	if last := (*pushes)[len(*pushes)-1]; !strings.Contains(last, " --force-with-lease=refs/heads/rc-1.0.0 ") {
		t.Fatalf("the second candidate's push is %q, want the lease of the flow, which names no commit", last)
	}

	mustRun(t, f, "promote without a tag", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	if f.originRef(t, "main") != f.originRef(t, "develop") {
		t.Fatalf("the promotion did not bring the trunk onto the release branch")
	}
	if err := e.Ready(ctx, "v1.1.0-1", false); err != nil && strings.Contains(err.Error(), "release line") {
		t.Fatalf("another version is held back by a line that was never frozen: %v", err)
	}
	mustRun(t, f, "prepare the public release", e.PreparePr(ctx, "v1.0.0"))
	if strings.Contains(f.out.String(), "release line") {
		t.Fatalf("a project that never froze talks of a release line:\n%s", f.out.String())
	}
	// Its own rc branch is expected after each candidate: no warning of a missing freeze either (the second review's L3 is
	// for the direct flow).
	if strings.Contains(f.out.String(), "no freeze of") {
		t.Fatalf("the pull-request flow is warned of its own branch:\n%s", f.out.String())
	}
}

// milestoneReads is how many times a fake gh was asked for the open milestones.
func milestoneReads(g *fakeGh) int {
	g.lock.Lock()
	defer g.lock.Unlock()
	n := 0
	for _, call := range g.calls {
		if strings.Contains(strings.Join(call, " "), "/milestones?state=open") {
			n++
		}
	}
	return n
}

// M4: a promotion without a tag in a project that never froze reads no milestone, whatever the rc branches of origin are,
// and two of them do not fail it.
func TestAPromotionWithoutATagReadsNoMilestoneWhenNothingWasFrozen(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.commitOnDevelop(t, "feat(#2): a feature")
	pushBranch(t, f, f.originRef(t, "develop"), "rc-1.0.0")
	pushBranch(t, f, f.originRef(t, "develop"), "rc-1.1.0")
	f.gh.milestonesFail = errors.New("gh: the milestones cannot be read")

	mustRun(t, f, "promote without a tag", f.env().Promote(context.Background(), PromoteOptions{Workflows: []string{"ci.yml"}}))
	if f.originRef(t, "main") != f.originRef(t, "develop") {
		t.Fatalf("the trunk was not promoted")
	}
	if got := milestoneReads(f.gh); got != 0 {
		t.Fatalf("the promotion read the milestones %d time(s)", got)
	}
}

// H1: closing a version's line closes a line the freeze recorded, and nothing else: the rc branch of a version that was
// never frozen stays.
func TestClosingALineLeavesTheBranchOfAVersionThatWasNeverFrozen(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	sha := f.originRef(t, "develop")
	pushBranch(t, f, sha, "rc-1.0.0")
	pushTag(t, f, "v1.0.0", "origin/develop")
	e := f.env()
	p, err := e.LoadProject(ctx)
	mustRun(t, f, "load", err)

	mustRun(t, f, "close", e.closeLine(ctx, p, mustBase("1.0.0")))
	if got := branchOnOrigin(t, f, "rc-1.0.0"); got != sha {
		t.Fatalf("the branch of a version that never froze is at %q, want it kept at %s", got, sha)
	}
}

// The freeze's record is deleted with the line, by the unfreeze and by the close; a record whose line is gone is no line
// to rebuild from the trunk, and the unfreeze clears it.
func TestTheFreezeRecordLivesAndDiesWithTheLine(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	ctx := context.Background()
	e := f.env()
	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))
	if got := gitIn(t, f.origin, "for-each-ref", "--format=%(objectname)", "refs/molten/freeze/1.1.0"); got != s.third {
		t.Fatalf("the record of the freeze is %q, want the cut %s", got, s.third)
	}
	mustRun(t, f, "unfreeze", e.Unfreeze(ctx, "1.1.0"))
	if got := gitIn(t, f.origin, "for-each-ref", "refs/molten/freeze"); got != "" {
		t.Fatalf("the unfreeze left %q", got)
	}
	wantNotOnOrigin(t, f, lineName)

	// The line deleted by hand: the record stays, the chain refuses to make it again from the trunk, the unfreeze clears it.
	mustRun(t, f, "freeze again", e.Freeze(ctx, "1.1.0", FreezeOptions{}))
	gitIn(t, f.checkout, "push", "--quiet", "origin", "--delete", "refs/heads/"+lineName)
	err := e.PreparePr(ctx, "v1.1.0-1")
	mustFail(t, f, "prepare of a frozen version whose line is gone", err, "1.1.0 was frozen but its release line is gone from origin")
	f.out.Reset()
	mustRun(t, f, "unfreeze a line that is gone", e.Unfreeze(ctx, "1.1.0"))
	wantOutput(t, f, "its line rc-1.1.0 was gone; the record is deleted")
	if got := gitIn(t, f.origin, "for-each-ref", "refs/molten/freeze"); got != "" {
		t.Fatalf("the unfreeze left %q", got)
	}
}

// H3: a candidate cut on the line is gated by the line's CI, as each candidate was by its promotion: a red run refuses, one
// dispatch on the line starts the run when none qualifies.
func TestACandidateOnTheLineNeedsTheLinesCi(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	e := f.env()

	f.gh.ciRuns["ci.yml"] = "red"
	mustFail(t, f, "promote of a candidate on a red line", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0-1"}), "failed on rc-1.1.0")

	f.gh.ciRuns["ci.yml"] = "green"
	f.gh.ciBranch = "develop"
	f.gh.dispatch = func() { f.gh.ciBranch = lineName }
	mustRun(t, f, "promote of a candidate with only a run of the trunk", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0-1"}))
	if got := f.gh.called("workflow", "run", "ci.yml", "--ref", lineName); len(got) != 1 {
		t.Fatalf("the CI was not started once on the line: %v", f.gh.calls)
	}
	wantOutput(t, f, "v1.1.0-1 is a release candidate of 1.1.0: it is cut on rc-1.1.0, nothing is promoted.")
}

// H3: the cut that follows goes on only from the commit the promotion verified. A fix merged on the line since has no CI
// behind it: finalize refuses, nothing reaches origin, and promoting again lets it through.
func TestACandidateIsCutOnTheCommitItsCiWasCheckedOn(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	e := f.env()
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0-1"}))
	fix := f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): merged after the CI was checked")
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.1.0-1"))

	err := e.Finalize(ctx, "v1.1.0-1")
	mustFail(t, f, "finalize on a commit whose CI was never checked", err, "rc-1.1.0 moved since its CI was checked for v1.1.0-1")
	if f.originRef(t, lineName) != fix || f.tagOnOrigin(t, "v1.1.0-1") {
		t.Fatalf("a refused cut reached origin")
	}

	mustRun(t, f, "promote again", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0-1"}))
	mustRun(t, f, "prepare again", e.Prepare(ctx, "v1.1.0-1"))
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.1.0-1"))
	if !f.tagOnOrigin(t, "v1.1.0-1") {
		t.Fatalf("the candidate was not cut once its CI was checked on its commit")
	}
}

// H3, the pull-request flow's candidate that nothing publishes is cut on the same terms.
func TestAPullRequestFlowCandidateIsCutOnTheCommitItsCiWasCheckedOn(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	e := f.env()
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0-1"}))
	fix := f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): merged after the CI was checked")
	mustRun(t, f, "prepare", e.PreparePr(ctx, "v1.1.0-1"))

	err := e.TagRcBranch(ctx, "v1.1.0-1")
	mustFail(t, f, "tag on a commit whose CI was never checked", err, "rc-1.1.0 moved since its CI was checked for v1.1.0-1")
	if f.originRef(t, lineName) != fix || f.tagOnOrigin(t, "v1.1.0-1") {
		t.Fatalf("a refused cut reached origin")
	}
}

// M1: the plain sync-back of a public release on a line opens the pull request into the trunk and leaves it to the
// developer, like every other sync-back: it merges nothing and keeps the line. Once the developer merged it, the step run
// again closes the line; `sync-back --merge` is the consent to merge.
func TestSyncBackOfALineLeavesItsPullRequestToTheDeveloper(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"}
	e := f.lineEnv(pr)
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.1.0"))
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.1.0"))
	develop := f.originRef(t, "develop")

	f.out.Reset()
	mustRun(t, f, "sync-back", e.SyncBack(ctx, "v1.1.0"))
	if pr.called("pr create") != 1 || pr.called("pr merge") != 0 {
		t.Fatalf("the plain sync-back must open the pull request and merge nothing: %v", pr.calls)
	}
	if f.originRef(t, "develop") != develop {
		t.Fatalf("the plain sync-back moved the trunk")
	}
	if branchOnOrigin(t, f, lineName) == "" || gitIn(t, f.origin, "for-each-ref", "refs/molten/freeze/1.1.0") == "" {
		t.Fatalf("the plain sync-back closed the line before the pull request was merged")
	}
	wantOutput(t, f, "molten release sync-back v1.1.0 --merge")

	pr.merge(10, "develop", pr.backBranch, pr.backTitle)
	f.out.Reset()
	mustRun(t, f, "sync-back once merged", e.SyncBack(ctx, "v1.1.0"))
	wantNotOnOrigin(t, f, lineName)
	if got := gitIn(t, f.origin, "for-each-ref", "refs/molten/freeze"); got != "" {
		t.Fatalf("closing the line left %q", got)
	}
	wantOutput(t, f, "The release line rc-1.1.0 is closed")
}

// M2: the line is deleted when its head is in the trunk's history or every commit of it has its patch there, never on what
// looks like it. A commit the line gained after the release, that the trunk's commit of the same subject and date does not
// carry (another change), keeps the line, and the commit is listed.
func TestTheLineIsNotDeletedOnWhatOnlyLooksLikeItsCommit(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"}
	e := f.lineEnv(pr)
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.1.0"))
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.1.0"))
	const date = "2026-12-01T10:00:00Z"
	late := f.commitOnBranchAt(t, lineName, "late.txt", "the line's change\n", "fix(#16): a late fix", date)
	f.commitOnBranchAt(t, "develop", "late.txt", "another change entirely\n", "fix(#16): a late fix", date)

	f.out.Reset()
	mustRun(t, f, "sync-back", e.SyncBackMerge(ctx, "v1.1.0"))
	if got := branchOnOrigin(t, f, lineName); got != late {
		t.Fatalf("the line is at %q, want it kept at %s: a commit of it has no patch on the trunk", got, late)
	}
	wantOutput(t, f, "rc-1.1.0 is kept: it holds 1 commit(s) develop has no equivalent of yet", "fix(#16): a late fix")
	if gitIn(t, f.origin, "for-each-ref", "refs/molten/freeze/1.1.0") == "" {
		t.Fatalf("the freeze's record went with a line that was kept")
	}
}

// M3: the pull-request flow pushes the release commit of a candidate to the line itself, before its pull request is
// merged. A pull request abandoned leaves that commit on the line; the line goes on from it, the next candidate bumps over
// it, and the release branch is not touched by it. (A candidate merged by its pull request does reach the release branch:
// that is how this flow publishes it, and a candidate cut with `tag --rc-branch` does not.)
func TestAnAbandonedPullRequestLeavesItsReleaseCommitOnTheLine(t *testing.T) {
	t.Parallel()
	f, s := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN", rc: lineName}
	e := f.lineEnv(pr)
	main := f.originRef(t, "main")
	mustRun(t, f, "prepare", e.PreparePr(ctx, "v1.1.0-1"))
	mustRun(t, f, "open its pull request", e.OpenPr(ctx, "v1.1.0-1"))
	stale := f.originRef(t, lineName)
	if f.originRef(t, lineName+"^") != s.third || f.tagOnOrigin(t, "v1.1.0-1") {
		t.Fatalf("the line holds the release commit of the open pull request, untagged")
	}
	fix := f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): a crash on the line")

	// The pull request is abandoned: the candidate is cut again under the same number, on what the line holds now.
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0-1"}))
	mustRun(t, f, "prepare the candidate again", e.PreparePr(ctx, "v1.1.0-1"))
	gitIn(t, f.worktree(), "merge-base", "--is-ancestor", stale, "HEAD")
	gitIn(t, f.worktree(), "merge-base", "--is-ancestor", fix, "HEAD")
	mustRun(t, f, "tag the candidate", e.TagRcBranch(ctx, "v1.1.0-1"))
	if got := f.originFile(t, lineName, "package.json"); !strings.Contains(got, `"1.1.0-1"`) {
		t.Fatalf("the candidate does not carry its own version:\n%s", got)
	}
	if got := f.originRef(t, "v1.1.0-1^{commit}"); got != f.originRef(t, lineName) {
		t.Fatalf("the candidate's tag is not at the line's head")
	}
	gitIn(t, f.origin, "merge-base", "--is-ancestor", fix, lineName)
	if f.originRef(t, "main") != main {
		t.Fatalf("an abandoned pull request and a candidate cut on the line moved the release branch")
	}
}

// Low: the last candidate of a line is read among the tags origin holds: a tag only this checkout has (an interrupted
// step) is no candidate.
func TestALocalOnlyTagIsNoCandidateOfTheLine(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	e := f.env()
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "tag", "v1.1.0-3", "origin/"+lineName)
	p, err := e.LoadProject(ctx)
	mustRun(t, f, "load", err)
	line, err := e.liveLine(ctx, p, mustBase("1.1.0"))
	mustRun(t, f, "line", err)
	if tag, _ := e.lastCandidateOn(ctx, p, line); tag != "" {
		t.Fatalf("a tag origin does not hold is read as the last candidate: %s", tag)
	}
}

// Low: a trial merge that fails with no conflict says what failed instead of an empty list of files.
func TestATrialMergeThatFailsWithoutAConflictSaysSo(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	e := f.env()
	p, err := e.LoadProject(ctx)
	mustRun(t, f, "load", err)
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	unrelated := gitIn(t, f.checkout, "commit-tree", "HEAD^{tree}", "-m", "a history of its own")

	err = e.tryBringingBack(ctx, p, "v1.1.0", unrelated)
	mustFail(t, f, "a trial merge of unrelated histories", err, "failed without a conflict")
	if strings.Contains(err.Error(), "conflicts in") {
		t.Fatalf("a merge with no conflict is said to conflict: %v", err)
	}
}

// The second review of #3008.

// M-new: in the direct flow, a public release must not ship commits no candidate carried. A fix merged on the line after its
// last candidate has been through no candidate's cut and no gold: promoting the line would put it on the release branch,
// and the release that follows would ship it. The promotion and the readiness refuse it as the pull-request flow does, and
// a candidate cut since lets the release go on.
func TestADirectPublicReleaseIsRefusedWhileTheLineHoldsAFixNoCandidateCarried(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"}
	e := f.lineEnv(pr)
	mustRun(t, f, "prepare the candidate", e.Prepare(ctx, "v1.1.0-1"))
	mustRun(t, f, "finalize the candidate", e.Finalize(ctx, "v1.1.0-1"))
	f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): a crash on the line")
	main := f.originRef(t, "main")

	err := e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"})
	mustFail(t, f, "the public promotion after an untested fix", err, "rc-1.1.0 moved past its last candidate v1.1.0-1 by 1 commit(s)")
	mustFail(t, f, "the public promotion after an untested fix", err, "fix(#10): a crash on the line")
	mustFail(t, f, "the public promotion after an untested fix", err, "cut another release candidate first")
	mustFail(t, f, "the public promotion after an untested fix", err, "nothing was pushed")
	if f.originRef(t, "main") != main {
		t.Fatalf("main moved on a refused promotion")
	}
	mustFail(t, f, "ready of the public release", e.Ready(ctx, "v1.1.0", false), "rc-1.1.0 moved past its last candidate v1.1.0-1")

	mustRun(t, f, "prepare the second candidate", e.Prepare(ctx, "v1.1.0-2"))
	mustRun(t, f, "finalize the second candidate", e.Finalize(ctx, "v1.1.0-2"))
	f.out.Reset()
	mustRun(t, f, "ready of the public release", e.Ready(ctx, "v1.1.0", false))
	wantOutput(t, f, "rc-1.1.0 is where its last candidate v1.1.0-2 left it")
	mustRun(t, f, "promote the public release", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	if got := f.originRef(t, "main"); got != f.originRef(t, lineName) {
		t.Fatalf("main is at %s, want the line's head after its last candidate", got)
	}
}

// L1: the last candidate of a line is the commit origin's tag points to. A local tag of the same name that points elsewhere
// (a stale one, or one moved by hand) decides nothing.
func TestAStaleLocalTagDoesNotDecideTheLastCandidate(t *testing.T) {
	t.Parallel()
	f, s := makeChainFixture(t)
	ctx := context.Background()
	e := f.lineEnv(&fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"})
	mustRun(t, f, "prepare the candidate", e.Prepare(ctx, "v1.1.0-1"))
	mustRun(t, f, "finalize the candidate", e.Finalize(ctx, "v1.1.0-1"))
	gitIn(t, f.checkout, "tag", "-f", "v1.1.0-1", s.third)

	p, err := e.LoadProject(ctx)
	mustRun(t, f, "load", err)
	line, err := e.liveLine(ctx, p, mustBase("1.1.0"))
	mustRun(t, f, "line", err)
	tag, after, err := e.movedPastLastCandidate(ctx, p, line)
	mustRun(t, f, "moved past", err)
	if tag != "v1.1.0-1" || len(after) != 0 {
		t.Fatalf("the stale local tag decided: the line is read as %d commit(s) past %s, origin's tag is at the line's head", len(after), tag)
	}
}

// L3: a line `molten release freeze` cut before the freeze was recorded looks like the pull-request flow's own branch. `ready`
// says so and how to record its freeze in place, without touching the line; once recorded, the chain reads it as a line.
// A frozen line, and a version with no branch at all, get no such warning.
func TestAPreRecordLineIsWarnedOfAndAdoptedInPlace(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	e := f.lineEnv(&fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"})
	const warning = "no freeze of 1.1.0 is recorded there"

	f.out.Reset()
	mustRun(t, f, "ready of a frozen line", e.Ready(ctx, "v1.1.0-1", false))
	if strings.Contains(f.out.String(), warning) {
		t.Fatalf("a recorded freeze is warned of:\n%s", f.out.String())
	}

	line := f.originRef(t, lineName)
	cut := f.originRef(t, "refs/molten/freeze/1.1.0")
	gitIn(t, f.origin, "update-ref", "-d", "refs/molten/freeze/1.1.0")
	f.out.Reset()
	_ = e.Ready(ctx, "v1.1.0-1", false)
	wantOutput(t, f, "warning", warning, "git merge-base origin/rc-1.1.0 origin/develop", ":refs/molten/freeze/1.1.0")
	if strings.Contains(f.out.String(), "is released from its line") {
		t.Fatalf("a branch with no record is read as a line:\n%s", f.out.String())
	}

	// In the pull-request flow the branch is the flow's own, expected after each candidate: no warning.
	f.out.Reset()
	_ = e.Ready(ctx, "v1.1.0-1", true)
	if strings.Contains(f.out.String(), "no freeze of") {
		t.Fatalf("the pull-request flow is warned of its own branch:\n%s", f.out.String())
	}

	// A version with no branch on origin has no line that predates anything.
	f.out.Reset()
	_ = e.Ready(ctx, "v1.3.0-1", false)
	if strings.Contains(f.out.String(), "no freeze of") {
		t.Fatalf("a version with no branch is warned of:\n%s", f.out.String())
	}

	// The advice: the commit the line was cut from, pushed as the record.
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	base := gitIn(t, f.checkout, "merge-base", "origin/rc-1.1.0", "origin/develop")
	if base != cut {
		t.Fatalf("the merge base %s is not the commit the freeze cut the line at, %s", base, cut)
	}
	gitIn(t, f.checkout, "push", "--quiet", "origin", base+":refs/molten/freeze/1.1.0")
	f.out.Reset()
	mustRun(t, f, "ready once the freeze is recorded", e.Ready(ctx, "v1.1.0-1", false))
	wantOutput(t, f, "v1.1.0-1 is released from its line rc-1.1.0")
	if strings.Contains(f.out.String(), warning) || f.originRef(t, lineName) != line {
		t.Fatalf("recording the freeze in place warned again or touched the line:\n%s", f.out.String())
	}
}
