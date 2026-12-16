// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"errors"
	"strings"
	"testing"
)

// `molten release carry` (FR-REL-008) against a throwaway project and a fake GitHub that keeps its pull requests.

func noForcePush(t *testing.T, log *gitLog) {
	t.Helper()
	pushes := 0
	for _, line := range log.lines {
		if !strings.Contains(" "+line, " push ") {
			continue
		}
		pushes++
		if strings.Contains(line, "--force") || strings.Contains(line, " -f ") || strings.Contains(line, "+refs") || strings.Contains(line, " +") {
			t.Fatalf("a push forced: %s", line)
		}
	}
	if pushes == 0 {
		t.Fatalf("no push was logged, the check proves nothing:\n%s", strings.Join(log.lines, "\n"))
	}
}

func TestCarryOpensThePrIntoTheTrunk(t *testing.T) {
	t.Parallel()
	f, h, e, log, _ := makeLineFixture(t)
	lineSha := h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "fix2.txt", "fixed\n")
	developBefore, lineBefore, checkoutBefore := f.originRef(t, "develop"), f.originRef(t, hubLine), checkoutState(t, f)

	result, err := e.Carry(context.Background(), "50", CarryOptions{})
	mustRun(t, f, "carry 50", err)
	if result.State != CarryStateOpened || result.Branch != "fix/2-carry-to-develop" || result.Pr != 101 || result.Ticket != 2 || result.From != hubLine || result.To != "develop" {
		t.Fatalf("the result: %+v", result)
	}
	if branchOnOrigin(t, f, "fix/2-carry-to-develop") == "" {
		t.Fatalf("the carry branch is not on origin\n%s", f.out.String())
	}
	if got := f.originFile(t, "fix/2-carry-to-develop", "fix2.txt"); got != "fixed" {
		t.Fatalf("the carry branch holds %q", got)
	}
	gitIn(t, f.origin, "merge-base", "--is-ancestor", developBefore, "fix/2-carry-to-develop")
	if msg := gitIn(t, f.origin, "log", "-1", "--format=%B", "fix/2-carry-to-develop"); !strings.Contains(msg, "(cherry picked from commit "+lineSha+")") {
		t.Fatalf("the carried commit does not name its original: %q", msg)
	}
	pr := h.pr(101)
	if pr == nil || pr.BaseRefName != "develop" || pr.HeadRefName != "fix/2-carry-to-develop" || pr.State != "OPEN" {
		t.Fatalf("the carry pull request: %+v", pr)
	}
	if !strings.Contains(pr.Title, "fix(#2): carry to develop") {
		t.Fatalf("the title names neither the ticket nor the carry: %q", pr.Title)
	}
	for _, want := range []string{prUrl(50), "#50", carryMarker("pr:50", 2, hubLine, "develop")} {
		if !strings.Contains(pr.Body, want) {
			t.Fatalf("the body lacks %q:\n%s", want, pr.Body)
		}
	}
	if f.originRef(t, "develop") != developBefore || f.originRef(t, hubLine) != lineBefore {
		t.Fatalf("a carry moved the trunk or the line")
	}
	if checkoutState(t, f) != checkoutBefore {
		t.Fatalf("a carry touched the developer's checkout")
	}
	noForcePush(t, log)
}

func TestCarryRunAgainOpensNoSecondPr(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "fix2.txt", "fixed\n")
	ctx := context.Background()
	first, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "first carry", err)
	head := branchOnOrigin(t, f, first.Branch)
	again, err := e.Carry(ctx, "#50", CarryOptions{})
	mustRun(t, f, "second carry", err)
	if again.State != CarryStateUpToDate || again.Pr != first.Pr {
		t.Fatalf("a second run: %+v, want the open one reported", again)
	}
	if created := h.called("pr create"); len(created) != 1 {
		t.Fatalf("pull requests opened: %v, want one", created)
	}
	if branchOnOrigin(t, f, first.Branch) != head {
		t.Fatalf("a second run moved the carry branch")
	}
}

func TestCarryReportsAMergedCarryAsCarried(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "fix2.txt", "fixed\n")
	ctx := context.Background()
	opened, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry", err)
	h.mergeCarry(t, opened.Pr)

	result, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry again", err)
	if result.State != CarryStateCarried || !strings.Contains(result.Via, "carry pull request #101") {
		t.Fatalf("the merged carry is not recognised: %+v", result)
	}

	// Forget the pull request: the patch alone says it is on the trunk.
	h.prs = h.prs[:1]
	result, err = e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry once more", err)
	if result.State != CarryStateCarried || result.Via != "an equivalent patch" {
		t.Fatalf("the equivalent patch is not recognised: %+v", result)
	}
	if created := h.called("pr create"); len(created) != 1 {
		t.Fatalf("pull requests opened: %v, want the first only", created)
	}
}

// A carry whose conflicts were resolved by hand holds another patch than its source: only its pull request, which names
// its source, tells it is the same change.
func TestCarryRecognisesAMergedCarryByItsMarker(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "shared.txt", "the line's text\n")
	developSha := h.landPush(t, "develop", "fix(#2): the crash on start (#101)", "shared.txt", "the resolved text\n")
	pr := h.addMerged(101, 2, "fix(#2): carry to develop", "develop", developSha, nil)
	pr.Body = carryMarker("pr:50", 2, hubLine, "develop")

	result, err := e.Carry(context.Background(), "50", CarryOptions{})
	mustRun(t, f, "carry", err)
	if result.State != CarryStateCarried || !strings.Contains(result.Via, "#101") {
		t.Fatalf("a carry merged with other content is not recognised by its marker: %+v", result)
	}
	if created := h.called("pr create"); len(created) != 0 {
		t.Fatalf("opened %v for a change the trunk holds", created)
	}
}

func TestCarryRecognisesACherryPickByItsReference(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	lineSha := h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "shared.txt", "the line's text\n")
	h.landPush(t, "develop", "fix(#2): the crash on start\n\nresolved by hand\n\n(cherry picked from commit "+lineSha+")", "shared.txt", "the resolved text\n")

	result, err := e.Carry(context.Background(), "50", CarryOptions{})
	mustRun(t, f, "carry", err)
	if result.State != CarryStateCarried || !strings.Contains(result.Via, "cherry-picked") {
		t.Fatalf("a cherry-pick's own reference is not recognised: %+v", result)
	}
}

func TestCarryAddsASecondPrOfTheTicketToTheOpenOne(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	h.landSquash(t, hubLine, 51, 2, "fix(#2): the crash on stop", "b.txt", "b\n")
	ctx := context.Background()
	first, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry 50", err)
	second, err := e.Carry(ctx, "51", CarryOptions{})
	mustRun(t, f, "carry 51", err)
	if second.State != CarryStateUpdated || second.Pr != first.Pr || second.Branch != first.Branch {
		t.Fatalf("the second pull request of a ticket opened another: %+v after %+v", second, first)
	}
	if created := h.called("pr create"); len(created) != 1 {
		t.Fatalf("pull requests opened: %v, want one", created)
	}
	if edited := h.called("pr edit"); len(edited) != 1 {
		t.Fatalf("pull requests edited: %v, want one", edited)
	}
	body := h.pr(first.Pr).Body
	for _, want := range []string{prUrl(50), prUrl(51), carryMarker("pr:50", 2, hubLine, "develop"), carryMarker("pr:51", 2, hubLine, "develop")} {
		if !strings.Contains(body, want) {
			t.Fatalf("the body lacks %q:\n%s", want, body)
		}
	}
	if got := gitIn(t, f.origin, "rev-list", "--count", "develop.."+first.Branch); got != "2" {
		t.Fatalf("the carry branch is %s commit(s) ahead of the trunk, want 2", got)
	}
	for _, path := range []string{"a.txt", "b.txt"} {
		f.originFile(t, first.Branch, path)
	}
}

func TestCarryOfAMergeCommitAndOfARebaseMerge(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landMerge(t, hubLine, 52, 3, "fix(#3): a leak", "leak.txt", "fixed\n")
	h.landRebase(t, hubLine, 53, 4, "a slow start", "slow1.txt", "slow2.txt")
	ctx := context.Background()

	merged, err := e.Carry(ctx, "52", CarryOptions{})
	mustRun(t, f, "carry the merge commit", err)
	if got := gitIn(t, f.origin, "rev-list", "--count", "develop.."+merged.Branch); got != "1" {
		t.Fatalf("a merge commit is carried as one commit, got %s", got)
	}
	if got := f.originFile(t, merged.Branch, "leak.txt"); got != "fixed" {
		t.Fatalf("the merge's change is not carried: %q", got)
	}

	rebased, err := e.Carry(ctx, "53", CarryOptions{})
	mustRun(t, f, "carry the rebase merge", err)
	if got := gitIn(t, f.origin, "rev-list", "--count", "develop.."+rebased.Branch); got != "2" {
		t.Fatalf("a rebase merge is carried commit by commit, got %s", got)
	}
	for _, path := range []string{"slow1.txt", "slow2.txt"} {
		f.originFile(t, rebased.Branch, path)
	}
}

func TestCarryOfASquashedPullRequestOfSeveralCommitsIsOneCommit(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	sha := h.landSquash(t, hubLine, 54, 5, "fix(#5): a squashed fix", "sq.txt", "squashed\n")
	h.pr(54).Commits = []hubCommit{{Oid: "x", MessageHeadline: "wip"}, {Oid: "y", MessageHeadline: "more wip"}, {Oid: sha, MessageHeadline: "done"}}

	result, err := e.Carry(context.Background(), "54", CarryOptions{})
	mustRun(t, f, "carry", err)
	if got := gitIn(t, f.origin, "rev-list", "--count", "develop.."+result.Branch); got != "1" {
		t.Fatalf("a squash is one commit on the line and is carried as one, got %s", got)
	}
}

func TestCarryThatConflictsOpensNothing(t *testing.T) {
	t.Parallel()
	f, h, e, log, _ := makeLineFixture(t)
	f.commitOnDevelop(t, "fix(#9): a change on develop")
	lineApp := gitIn(t, f.origin, "show", hubLine+":app.txt")
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "app.txt", lineApp+"\nthe line's own edit\n")
	checkoutBefore := checkoutState(t, f)

	_, err := e.Carry(context.Background(), "50", CarryOptions{})
	var conflict *CarryConflict
	if !errors.As(err, &conflict) {
		t.Fatalf("a conflicting carry: %v, want a *CarryConflict\n%s", err, f.out.String())
	}
	if len(conflict.Files) != 1 || conflict.Files[0] != "app.txt" || conflict.Ticket != 2 || conflict.SourcePr != 50 || conflict.To != "develop" {
		t.Fatalf("the conflict: %+v", conflict)
	}
	if !strings.Contains(err.Error(), "app.txt") || !strings.Contains(err.Error(), "no pull request was opened") {
		t.Fatalf("the message: %v", err)
	}
	if branchOnOrigin(t, f, "fix/2-carry-to-develop") != "" {
		t.Fatalf("a conflicting carry pushed its branch")
	}
	if created := h.called("pr create"); len(created) != 0 {
		t.Fatalf("a conflicting carry opened %v", created)
	}
	if checkoutState(t, f) != checkoutBefore {
		t.Fatalf("a conflict touched the developer's checkout")
	}
	for _, line := range log.lines {
		if strings.Contains(" "+line, " push ") {
			t.Fatalf("a conflicting carry pushed: %s", line)
		}
	}
	// The carry's worktree is left clean: a later carry starts from nothing.
	wt, err := e.carryTree(context.Background(), f.checkout, "origin/develop")
	mustRun(t, f, "the carry worktree", err)
	if status := gitIn(t, wt, "status", "--porcelain"); status != "" {
		t.Fatalf("the carry worktree is not clean after a conflict: %q", status)
	}
}

func TestCarryOffGithubPushesTheBranchAndSaysWhereToOpenIt(t *testing.T) {
	t.Parallel()
	f, h, e, log, _ := makeLineFixture(t)
	f.github = false
	sha := h.landPush(t, hubLine, "fix(#2): the crash on start", "fix2.txt", "fixed\n")

	result, err := e.Carry(context.Background(), sha[:10], CarryOptions{})
	mustRun(t, f, "carry", err)
	if result.State != CarryStatePushed || result.Branch != "fix/2-carry-to-develop" || result.Pr != 0 {
		t.Fatalf("the result off GitHub: %+v", result)
	}
	if got := f.originFile(t, result.Branch, "fix2.txt"); got != "fixed" {
		t.Fatalf("the branch holds %q", got)
	}
	out := f.out.String()
	if !strings.Contains(out, "origin is not on GitHub") || !strings.Contains(out, "open the pull request of fix/2-carry-to-develop into develop there") {
		t.Fatalf("the log does not say to open the pull request:\n%s", out)
	}
	if len(h.calls) != 0 || len(f.gh.calls) != 0 {
		t.Fatalf("gh was called off GitHub: %v %v", h.calls, f.gh.calls)
	}
	noForcePush(t, log)
}

func TestCarryOfACommitOfTheTrunkToTheLine(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	f.commitOnDevelop(t, "fix(#2): a late fix on develop")
	sha := f.originRef(t, "develop")

	result, err := e.Carry(context.Background(), sha, CarryOptions{})
	mustRun(t, f, "carry", err)
	if result.State != CarryStateOpened || result.To != hubLine || result.Branch != "fix/2-carry-to-"+hubLine {
		t.Fatalf("the carry to the line: %+v", result)
	}
	pr := h.pr(result.Pr)
	if pr == nil || pr.BaseRefName != hubLine {
		t.Fatalf("the pull request must target the line: %+v", pr)
	}
	if _, err := e.Carry(context.Background(), sha, CarryOptions{To: "develop"}); err == nil || !strings.Contains(err.Error(), "is carried to "+hubLine) {
		t.Fatalf("a commit of the trunk carried to the trunk: %v", err)
	}
}

func TestCarryRefusesWhatIsNotCarriable(t *testing.T) {
	t.Parallel()
	f, h, e, _, s := makeLineFixture(t)
	ctx := context.Background()
	h.prs = append(h.prs, &hubPr{Number: 60, Title: "open", State: "OPEN", BaseRefName: hubLine, Url: prUrl(60)})
	h.prs = append(h.prs, &hubPr{Number: 61, Title: "main", State: "MERGED", BaseRefName: "main", Url: prUrl(61), MergeCommit: &hubOid{Oid: s.third}})
	h.f.commitOnDevelop(t, "fix(#2): a late fix on develop")
	for _, c := range []struct{ ref, want string }{
		{"60", "only a merged pull request is carried"},
		{"61", "neither the release line"},
		{s.second, "on both"},
		{"zzz", "neither a merged pull request"},
		{"", "name what to carry"},
		{"999", "Could not resolve"},
	} {
		_, err := e.Carry(ctx, c.ref, CarryOptions{})
		mustFail(t, f, "carry "+c.ref, err, c.want)
	}
	_, err := e.Carry(ctx, "60", CarryOptions{To: "elsewhere"})
	mustFail(t, f, "carry --to elsewhere", err, "--to is develop or "+hubLine)
}

func TestCarryNeedsAnOpenLine(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	h := makeCarryHub(f)
	e, _ := f.loggedEnv(h.answer)
	f.gh.milestones = oneOpenMilestone
	_, err := e.Carry(context.Background(), "50", CarryOptions{})
	mustFail(t, f, "carry without a line", err, "no release line is open")
}

func TestCarryRefusesASecondCarryAtOnce(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "fix2.txt", "fixed\n")
	unlock, err := e.lockNamed(context.Background(), f.checkout, carryLockName, "a carry is already running")
	mustRun(t, f, "taking the lock", err)
	defer unlock()
	_, err = e.Carry(context.Background(), "50", CarryOptions{})
	mustFail(t, f, "a carry while another runs", err, "a carry is already running")
}

func TestCarryPendingCarriesTheMergedPrsOfTheLineOnly(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	h.landPush(t, hubLine, "fix(#4): a hotfix pushed straight", "hot.txt", "hot\n")
	h.landSquash(t, hubLine, 51, 3, "fix(#3): a leak", "b.txt", "b\n")
	ctx := context.Background()

	run, err := e.CarryPending(ctx, PendingOptions{})
	mustRun(t, f, "carry pending", err)
	if run.Line == nil || run.Line.Name != hubLine || len(run.Outcomes) != 2 {
		t.Fatalf("the run: %+v", run)
	}
	for i, want := range []struct {
		pr     int
		branch string
	}{{50, "fix/2-carry-to-develop"}, {51, "fix/3-carry-to-develop"}} {
		o := run.Outcomes[i]
		if o.Pr != want.pr || o.State != CarryStateOpened || o.Branch != want.branch || o.CarryPr == 0 {
			t.Fatalf("outcome %d: %+v", i, o)
		}
	}
	if branchOnOrigin(t, f, "fix/4-carry-to-develop") != "" {
		t.Fatalf("a commit pushed straight to the line was carried by itself")
	}

	// Run again: nothing more, no second pull request.
	again, err := e.CarryPending(ctx, PendingOptions{})
	mustRun(t, f, "carry pending again", err)
	if len(again.Outcomes) != 0 {
		t.Fatalf("the second pass carried %+v", again.Outcomes)
	}
	if created := h.called("pr create"); len(created) != 2 {
		t.Fatalf("pull requests opened: %v, want two", created)
	}
}

func TestCarryPendingTellsAConflictOnTheTicketOnce(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	f.commitOnDevelop(t, "fix(#9): a change on develop")
	lineApp := gitIn(t, f.origin, "show", hubLine+":app.txt")
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "app.txt", lineApp+"\nthe line's own edit\n")
	ctx := context.Background()

	run, err := e.CarryPending(ctx, PendingOptions{})
	mustRun(t, f, "carry pending", err)
	if len(run.Outcomes) != 1 || run.Outcomes[0].ConflictOf == nil || run.Outcomes[0].Conflict[0] != "app.txt" || run.Outcomes[0].State != "" {
		t.Fatalf("the run: %+v", run.Outcomes)
	}
	conflicts := []*CarryConflict{run.Outcomes[0].ConflictOf}
	told, err := e.CommentConflict(ctx, conflicts[0])
	mustRun(t, f, "the comment", err)
	if !told {
		t.Fatalf("the conflict was not told on the ticket")
	}
	if got := h.comments[2]; len(got) != 1 || !strings.Contains(got[0], "`app.txt`") || !strings.Contains(got[0], "conflicts") {
		t.Fatalf("the ticket's comments: %v", got)
	}
	told, err = e.CommentConflict(ctx, conflicts[0])
	mustRun(t, f, "the comment again", err)
	if told || len(h.comments[2]) != 1 {
		t.Fatalf("the conflict was told twice: %v", h.comments[2])
	}

	var seen []string
	again, err := e.CarryPending(ctx, PendingOptions{Skip: func(key string, trunk string, line string) bool {
		seen = append(seen, key+" "+trunk[:7]+" "+line[:7])
		return true
	}})
	mustRun(t, f, "carry pending again", err)
	if len(again.Outcomes) != 0 || len(seen) != 1 || !strings.HasPrefix(seen[0], "pr:50 ") {
		t.Fatalf("a skipped source was tried again: %+v, asked %v", again.Outcomes, seen)
	}
}

func TestCarryPendingDoesNothingOffGithub(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	f.github = false
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	run, err := e.CarryPending(context.Background(), PendingOptions{})
	mustRun(t, f, "carry pending off GitHub", err)
	if len(run.Outcomes) != 0 || run.Line != nil {
		t.Fatalf("a pass off GitHub carried %+v", run)
	}
	if branchOnOrigin(t, f, "fix/2-carry-to-develop") != "" {
		t.Fatalf("a branch was pushed off GitHub by the automatic pass")
	}
}
