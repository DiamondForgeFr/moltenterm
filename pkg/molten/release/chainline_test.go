// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The release chain on a release line (FR-REL-007) runs against a throwaway project whose origin is a bare repository in
// the test's temporary folder, with the fake gh of the rest of the chain: no branch, tag or pull request can reach a real
// remote. Every check reads trees and ancestry on origin, never a name, a date or a count, and nothing waits on a clock.

const lineName = "rc-1.1.0"

// makeChainFixture is a project whose version 1.1.0 is frozen on its line, with one commit on develop after the freeze:
// the line does not hold it, and no release of 1.1.0 may.
func makeChainFixture(t *testing.T) (*fixture, freezeShas) {
	t.Helper()
	f, s := makeFreezeFixture(t)
	f.gh.ciBranch = lineName
	mustRun(t, f, "freeze", f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{}))
	f.commitOnDevelop(t, "feat(#9): the next milestone's work")
	f.out.Reset()
	return f, s
}

// lineEnv answers the pull requests with the fake that merges them into the bare origin as GitHub does, and everything
// else with the fixture's fake gh.
func (f *fixture) lineEnv(pr *fakePrGitHub) *Env {
	e := f.env()
	plain := e.Run
	e.Run = func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if name == "gh" && len(args) > 0 && args[0] == "pr" {
			return pr.run(ctx, dir, name, args...)
		}
		return plain(ctx, dir, name, args...)
	}
	return e
}

// commitOnBranch writes a file on a branch of origin, as a merged pull request would, and leaves the checkout on develop.
func (f *fixture) commitOnBranch(t *testing.T, branch string, file string, text string, subject string) string {
	t.Helper()
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "scratch", "origin/"+branch)
	writeFile(t, filepath.Join(f.checkout, file), text)
	gitIn(t, f.checkout, "add", file)
	gitIn(t, f.checkout, "commit", "--quiet", "-m", subject)
	gitIn(t, f.checkout, "push", "--quiet", "origin", "HEAD:refs/heads/"+branch)
	sha := gitIn(t, f.checkout, "rev-parse", "HEAD")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")
	return sha
}

func filesChanged(t *testing.T, f *fixture, from string, to string) []string {
	t.Helper()
	out := gitIn(t, f.origin, "diff", "--name-only", from, to)
	if out == "" {
		return nil
	}
	return strings.Split(out, "\n")
}

// wantOnlyTheReleasesFiles: what a release changes is its version files and its notes, nothing else.
func wantOnlyTheReleasesFiles(t *testing.T, files []string) {
	t.Helper()
	if len(files) == 0 {
		t.Fatalf("the release changed nothing")
	}
	for _, file := range files {
		if file != "package.json" && file != "package-lock.json" && !strings.HasPrefix(file, "releases/") {
			t.Fatalf("the release changed %s, which is not one of its files: %v", file, files)
		}
	}
}

func wantNotOnOrigin(t *testing.T, f *fixture, branch string) {
	t.Helper()
	if got := branchOnOrigin(t, f, branch); got != "" {
		t.Fatalf("origin holds %s at %s", branch, got)
	}
}

func parentsOf(t *testing.T, f *fixture, ref string) []string {
	t.Helper()
	return strings.Fields(gitIn(t, f.origin, "log", "-1", "--format=%P", ref))
}

// The whole chain of a frozen version: the candidates are cut on the line and leave the release branch and the trunk
// alone, a fix merged on the line is in the next candidate, the public release takes the line onto the release branch as
// it is, and the sync-back brings it back to the trunk and closes the line. The trunk's commit after the freeze is in none
// of the releases (AC-1 to AC-3, AC-6, AC-7).
func TestTheLineShipsInsteadOfTheTrunk(t *testing.T) {
	t.Parallel()
	f, s := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"}
	e := f.lineEnv(pr)
	develop, main := f.originRef(t, "develop"), f.originRef(t, "main")

	mustRun(t, f, "promote of a candidate", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0-1"}))
	wantOutput(t, f, "v1.1.0-1 is a release candidate of 1.1.0: it is cut on rc-1.1.0, nothing is promoted.")
	mustRun(t, f, "prepare the first candidate", e.Prepare(ctx, "v1.1.0-1"))
	wantOutput(t, f, "on origin/rc-1.1.0, the release line", "develop is not in it")
	mustRun(t, f, "finalize the first candidate", e.Finalize(ctx, "v1.1.0-1"))

	rc1 := f.originRef(t, lineName)
	if got := f.originRef(t, "v1.1.0-1^{commit}"); got != rc1 {
		t.Fatalf("the candidate's tag is at %s, the line at %s", got, rc1)
	}
	if got := f.originRef(t, lineName+"^"); got != s.third {
		t.Fatalf("the candidate's commit sits on %s, want the freeze commit %s", got, s.third)
	}
	if f.originRef(t, "main") != main || f.originRef(t, "develop") != develop {
		t.Fatalf("a candidate cut on the line moved the release branch or the trunk")
	}
	if got := f.originFile(t, rc1, "app.txt"); strings.Contains(got, "next milestone's work") {
		t.Fatalf("the candidate carries the trunk's work after the freeze:\n%s", got)
	}
	if got := f.originFile(t, rc1, "package.json"); !strings.Contains(got, `"1.1.0-1"`) {
		t.Fatalf("the candidate does not carry its version:\n%s", got)
	}
	wantOnlyTheReleasesFiles(t, filesChanged(t, f, rc1+"^", rc1))
	wantOutput(t, f, "A release candidate cut on rc-1.1.0", "nothing to carry back")

	f.out.Reset()
	mustRun(t, f, "sync-back of a candidate", e.SyncBack(ctx, "v1.1.0-1"))
	wantOutput(t, f, "v1.1.0-1 was cut on rc-1.1.0 and never left it: nothing to carry back to develop.")
	wantNotOnOrigin(t, f, "chore/sync-back-v1.1.0-1")
	if pr.called("pr create") != 0 || f.originRef(t, "develop") != develop {
		t.Fatalf("the sync-back of a candidate of the line did something: %v", pr.calls)
	}

	// A fix merged on the line is in the next candidate, which goes on from the line's head.
	fix := f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): a crash on the line")
	mustRun(t, f, "prepare the second candidate", e.Prepare(ctx, "v1.1.0-2"))
	mustRun(t, f, "finalize the second candidate", e.Finalize(ctx, "v1.1.0-2"))
	rc2 := f.originRef(t, lineName)
	if got := f.originRef(t, lineName+"^"); got != fix {
		t.Fatalf("the second candidate sits on %s, want the fix %s", got, fix)
	}
	if f.originRef(t, "v1.1.0-2^{commit}") != rc2 || f.originRef(t, "v1.1.0-1^{commit}") != rc1 {
		t.Fatalf("the candidates' tags are not on the line")
	}
	if got := f.originFile(t, rc2, "fix-10.txt"); got != "fixed" {
		t.Fatalf("the second candidate lacks the fix: %q", got)
	}
	if f.originRef(t, "main") != main || f.originRef(t, "develop") != develop {
		t.Fatalf("the second candidate moved the release branch or the trunk")
	}

	// The public release promotes the line onto the release branch, then is cut there.
	f.out.Reset()
	mustRun(t, f, "promote the public release", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	wantOutput(t, f, "GitHub CI on rc-1.1.0", "(fast-forward)", "rc-1.1.0 promoted onto main")
	if got := f.originRef(t, "main"); got != rc2 {
		t.Fatalf("main is at %s after the promotion, want the line's head %s", got, rc2)
	}
	mustRun(t, f, "prepare the public release", e.Prepare(ctx, "v1.1.0"))
	mustRun(t, f, "finalize the public release", e.Finalize(ctx, "v1.1.0"))
	released := f.originRef(t, "main")
	if f.originRef(t, "v1.1.0^{commit}") != released || f.originRef(t, "main^") != rc2 {
		t.Fatalf("the public release is not the line plus its release commit: main %s, parent %s, line %s", released, f.originRef(t, "main^"), rc2)
	}
	wantOnlyTheReleasesFiles(t, filesChanged(t, f, rc2, released))
	if got := f.originFile(t, released, "app.txt"); strings.Contains(got, "next milestone's work") {
		t.Fatalf("the public release carries the trunk's work after the freeze:\n%s", got)
	}
	if got := f.originFile(t, released, "package.json"); !strings.Contains(got, `"1.1.0"`) || strings.Contains(got, "1.1.0-") {
		t.Fatalf("the public release does not carry its own version:\n%s", got)
	}
	if f.originRef(t, "develop") != develop {
		t.Fatalf("the public release moved the trunk before its sync-back")
	}

	// The sync-back brings the release back to the trunk by a merge commit, and closes the line.
	f.out.Reset()
	mustRun(t, f, "sync-back of the public release", e.SyncBackMerge(ctx, "v1.1.0"))
	if len(pr.merges) != 1 || !strings.HasPrefix(strings.Join(pr.merges[0], " "), "pr merge 10 --merge") {
		t.Fatalf("the sync-back must merge once, with a merge commit: %v", pr.merges)
	}
	gitIn(t, f.origin, "merge-base", "--is-ancestor", "v1.1.0", "develop")
	if got := f.originFile(t, "develop", "app.txt"); !strings.Contains(got, "next milestone's work") {
		t.Fatalf("the trunk lost its own work:\n%s", got)
	}
	if got := f.originFile(t, "develop", "fix-10.txt"); got != "fixed" {
		t.Fatalf("the line's fix did not reach the trunk: %q", got)
	}
	syncMerge := gitIn(t, f.origin, "log", "-1", "--merges", "--format=%H", "--grep", "Merge pull request #10", "develop")
	if parents := parentsOf(t, f, syncMerge); len(parents) != 2 || parents[1] != released {
		t.Fatalf("the trunk's merge commit has parents %v, the second must be the release %s", parents, released)
	}
	wantNotOnOrigin(t, f, lineName)
	for _, tag := range []string{"v1.1.0-1", "v1.1.0-2", "v1.1.0"} {
		if !f.tagOnOrigin(t, tag) {
			t.Fatalf("closing the line removed the tag %s", tag)
		}
	}
	wantOutput(t, f, "The release line rc-1.1.0 is closed", "its tags stay")
	if pr.called("pr create") != 1 {
		t.Fatalf("the sync-back opened %d pull requests, want one: %v", pr.called("pr create"), pr.calls)
	}
}

// The release branch must hold exactly the line: a change only it holds (a hotfix) is refused, nothing is pushed, and the
// message names what differs (AC-3).
func TestPromotingTheLineRefusesWhatTheReleaseBranchHolds(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	f.commitOnBranch(t, "main", "only-on-main.txt", "hotfix\n", "fix(#7): only on main")
	main := f.originRef(t, "main")

	err := f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"})
	mustFail(t, f, "promote with a hotfix on main", err, "the merge differs from rc-1.1.0 in only-on-main.txt")
	mustFail(t, f, "promote with a hotfix on main", err, "nothing was pushed")
	if f.originRef(t, "main") != main {
		t.Fatalf("main moved on a refused promotion")
	}

	// The same file changed on both sides conflicts: the commits main holds that the line lacks are listed.
	f.commitOnBranch(t, lineName, "shared.txt", "the line's text\n", "fix(#11): on the line")
	f.commitOnBranch(t, "main", "shared.txt", "main's text\n", "fix(#12): on main")
	main = f.originRef(t, "main")
	err = f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"})
	mustFail(t, f, "promote with a conflict", err, "merging rc-1.1.0 into main conflicts (shared.txt)")
	mustFail(t, f, "promote with a conflict", err, "fix(#12): on main")
	mustFail(t, f, "promote with a conflict", err, "nothing was pushed")
	if f.originRef(t, "main") != main {
		t.Fatalf("main moved on a refused promotion")
	}
}

// A release branch that holds the line's changes as equivalents (a fix cherry-picked on it) is promoted by a merge commit
// whose tree is exactly the line's (AC-3).
func TestPromotingTheLineMergesToTheLinesTree(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	fix := f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): a crash on the line")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "hotfix", "origin/main")
	gitIn(t, f.checkout, "cherry-pick", "-x", fix)
	gitIn(t, f.checkout, "push", "--quiet", "origin", "HEAD:main")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")
	before := f.originRef(t, "main")

	mustRun(t, f, "promote", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	wantOutput(t, f, "(merge commit)")
	merged, line := f.originRef(t, "main"), f.originRef(t, lineName)
	if parents := parentsOf(t, f, merged); len(parents) != 2 || parents[0] != before || parents[1] != line {
		t.Fatalf("main's new commit has parents %v, want main %s then the line %s", parents, before, line)
	}
	if f.originRef(t, "main^{tree}") != f.originRef(t, lineName+"^{tree}") {
		t.Fatalf("the merge commit's tree is not the line's")
	}

	f.out.Reset()
	mustRun(t, f, "promote again", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	wantOutput(t, f, "main already holds every commit of rc-1.1.0: nothing to promote.")
}

// The line's own CI answers for the promotion (#2277): a run on develop at the same commit is not it, a red run refuses,
// and one dispatch on the line starts the run when none qualifies (AC-3).
func TestPromotingTheLineNeedsTheLinesCi(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	main := f.originRef(t, "main")

	f.gh.ciRuns["ci.yml"] = "red"
	mustFail(t, f, "promote on a red line", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}), "failed on rc-1.1.0")
	if f.originRef(t, "main") != main {
		t.Fatalf("main moved on a red CI")
	}

	f.gh.ciRuns["ci.yml"] = "green"
	f.gh.ciBranch = "develop"
	f.gh.dispatch = func() { f.gh.ciBranch = lineName }
	mustRun(t, f, "promote with only a run of the trunk", f.env().Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	if got := f.gh.called("workflow", "run", "ci.yml", "--ref", lineName); len(got) != 1 {
		t.Fatalf("the CI was not started once on the line: %v", f.gh.calls)
	}
	if got := f.gh.called("workflow", "run", "ci.yml", "--ref", "develop"); len(got) != 0 {
		t.Fatalf("the CI was started on the trunk: %v", got)
	}
	if f.originRef(t, "main") != f.originRef(t, lineName) {
		t.Fatalf("main was not promoted to the line once its CI turned green")
	}
}

// While a line is open, a release of another version is refused, naming the line, by the step that starts the chain and by
// the promotion; a promotion without a tag would put the trunk's later work on the release branch, so it is refused too
// (AC-8).
func TestAnotherVersionIsRefusedWhileALineIsOpen(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	e := f.env()
	main := f.originRef(t, "main")

	for _, tag := range []string{"v1.2.0-1", "v1.2.0", "v2.0.0"} {
		mustFail(t, f, "ready of "+tag, e.Ready(ctx, tag, false), "the release line rc-1.1.0 is open: release 1.1.0 from it first")
		mustFail(t, f, "prepare of "+tag, e.Prepare(ctx, tag), "molten release unfreeze 1.1.0")
		mustFail(t, f, "promote of "+tag, e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: tag}), "the release line rc-1.1.0 is open")
	}
	mustFail(t, f, "promote without a tag", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}), "promote it with --tag v1.1.0")
	if f.originRef(t, "main") != main {
		t.Fatalf("main moved")
	}
	mustRun(t, f, "ready of the line's own version", e.Ready(ctx, "v1.1.0-1", false))
	wantOutput(t, f, "v1.1.0-1 is released from its line rc-1.1.0")
}

// `molten release plan` proposes the line's version for both channels, whatever the trunk's later commits call for
// (AC-8).
func TestPlanProposesTheLinesVersion(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	f.commitOnDevelop(t, "feat(#13)!: a breaking change after the freeze")
	reports, err := f.env().Plan(context.Background(), []string{versions.ChannelRc, versions.ChannelPublic}, "")
	mustRun(t, f, "plan", err)
	if len(reports) != 2 {
		t.Fatalf("the plan has %d reports", len(reports))
	}
	want := map[string]string{versions.ChannelRc: "v1.1.0-1", versions.ChannelPublic: "v1.1.0"}
	for _, r := range reports {
		if r.How != HowLine || r.Tag != want[r.Channel] || r.Base != "1.1.0" {
			t.Fatalf("the %s plan is %+v, want %s from the line", r.Channel, r.PlanResult, want[r.Channel])
		}
		if r.CommitsSuggest != "2.0.0" {
			t.Fatalf("the plan hides what the commits suggest (%q), want 2.0.0 beside the line's version", r.CommitsSuggest)
		}
		if r.Line == nil || r.Line.Line != lineName {
			t.Fatalf("the plan carries no line: %+v", r.Line)
		}
	}
	other, err := f.env().Plan(context.Background(), []string{versions.ChannelPublic}, "1.2.0")
	mustRun(t, f, "plan of another version", err)
	if other[0].How != versions.HowRefused || !strings.Contains(other[0].Reason, "release line rc-1.1.0 is open") {
		t.Fatalf("a plan of another version while the line is open is %+v", other[0].PlanResult)
	}
}

// A candidate is cut on the line from the commit it read: a fix merged on the line meanwhile refuses the push, nothing
// reaches origin, and the step says to prepare again (the line is only ever moved from the commit that was read).
func TestFinalizeStopsWhenTheLineMovedSincePreparation(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	e, git := f.loggedEnv(nil)
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.1.0-1"))
	prepared := f.originRef(t, lineName)
	fix := f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): a crash on the line")

	mustFail(t, f, "finalize after the line moved", e.Finalize(ctx, "v1.1.0-1"), "prepare v1.1.0-1 again")
	if f.originRef(t, lineName) != fix || f.tagOnOrigin(t, "v1.1.0-1") {
		t.Fatalf("a finalize on a line that moved pushed something")
	}
	for _, line := range git.with("push") {
		if strings.Contains(line, "--force ") || strings.HasSuffix(line, "--force") {
			t.Fatalf("a push forced: %s", line)
		}
	}

	mustRun(t, f, "prepare again", e.Prepare(ctx, "v1.1.0-1"))
	mustRun(t, f, "finalize again", e.Finalize(ctx, "v1.1.0-1"))
	pushes := git.with("push --quiet --atomic")
	if len(pushes) == 0 || !strings.Contains(pushes[len(pushes)-1], "--force-with-lease=refs/heads/"+lineName+":"+fix) {
		t.Fatalf("the candidate's push does not name the commit it read (%s): %v", fix, pushes)
	}
	if got := f.originRef(t, lineName+"^"); got != fix || got == prepared {
		t.Fatalf("the candidate sits on %s, want the fix %s", got, fix)
	}
}

// A public release is cut on the release branch only once it holds exactly the line: not before the promotion, and not
// when the line moved after it (AC-1).
func TestPublicReleaseNeedsTheLinePromoted(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	e := f.env()

	mustFail(t, f, "prepare before the promotion", e.Prepare(ctx, "v1.1.0"), "main does not hold exactly rc-1.1.0")
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.1.0"))
	f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): a crash on the line")
	mustFail(t, f, "finalize after the line moved", e.Finalize(ctx, "v1.1.0"), "promote the line first")
	if f.tagOnOrigin(t, "v1.1.0") {
		t.Fatalf("a public release was tagged on a release branch that is not the line")
	}
}

// The trunk's later commits are never in a release of the frozen version, even when the release branch is far behind the
// line: the tree of the public release is the line's, the files of the release aside (AC-1).
func TestTheTrunksLaterWorkIsInNoRelease(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	e := f.env()
	f.commitOnDevelop(t, "feat(#14): more work after the freeze")
	later := f.originRef(t, "develop")

	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.1.0-1"))
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.1.0-1"))
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.1.0"))
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.1.0"))
	for _, ref := range []string{"v1.1.0-1", "v1.1.0", lineName, "main"} {
		if f.isAncestorOnOrigin(t, later, ref) {
			t.Fatalf("%s holds develop's commit %s made after the freeze", ref, later[:7])
		}
		if got := f.originFile(t, ref, "app.txt"); strings.Contains(got, "more work after the freeze") || strings.Contains(got, "next milestone's work") {
			t.Fatalf("%s carries the trunk's later work:\n%s", ref, got)
		}
	}
}

func (f *fixture) isAncestorOnOrigin(t *testing.T, ancestor string, ref string) bool {
	t.Helper()
	cmd := gitIn(t, f.origin, "rev-list", ref)
	return strings.Contains(cmd, ancestor)
}

// A merge that would conflict stops the sync-back before any pull request is opened, naming the files; nothing is merged
// and the line stays (AC-6).
func TestSyncBackStopsOnAConflictNamingTheFiles(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"}
	e := f.lineEnv(pr)
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.1.0"))
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.1.0"))
	// The trunk changed a file the release changed too, differently.
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")
	writeFile(t, filepath.Join(f.checkout, "releases", "v1.1.0.md"), "the trunk's own notes\n")
	gitIn(t, f.checkout, "add", "releases/v1.1.0.md")
	gitIn(t, f.checkout, "commit", "--quiet", "-m", "docs(#15): notes on the trunk")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
	develop, line := f.originRef(t, "develop"), f.originRef(t, lineName)

	f.out.Reset()
	err := e.SyncBack(ctx, "v1.1.0")
	mustFail(t, f, "sync-back with a conflict", err, "conflicts in releases/v1.1.0.md")
	mustFail(t, f, "sync-back with a conflict", err, "nothing was merged")
	if pr.called("pr create") != 0 || pr.called("pr merge") != 0 {
		t.Fatalf("a conflicting sync-back opened or merged a pull request: %v", pr.calls)
	}
	if f.originRef(t, "develop") != develop || f.originRef(t, lineName) != line {
		t.Fatalf("a conflicting sync-back moved the trunk or the line")
	}
}

// A line that holds a commit the trunk has no equivalent of is kept after the sync-back, and the commit is listed: it
// would be lost with the line (AC-7).
func TestTheLineIsKeptWhileACommitIsNotOnTheTrunk(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"}
	e := f.lineEnv(pr)
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.1.0"))
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.1.0"))
	late := f.commitOnBranch(t, lineName, "late.txt", "late\n", "fix(#16): a fix merged on the line after the release")

	f.out.Reset()
	mustRun(t, f, "sync-back", e.SyncBackMerge(ctx, "v1.1.0"))
	if got := branchOnOrigin(t, f, lineName); got != late {
		t.Fatalf("the line is at %q, want it kept at %s", got, late)
	}
	wantOutput(t, f, "rc-1.1.0 is kept: it holds 1 commit(s) develop has no equivalent of yet", "fix(#16): a fix merged on the line after the release")
	gitIn(t, f.origin, "merge-base", "--is-ancestor", "v1.1.0", "develop")

	// Carried, the line closes the next time.
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")
	gitIn(t, f.checkout, "cherry-pick", late)
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
	f.out.Reset()
	mustRun(t, f, "sync-back again", e.SyncBack(ctx, "v1.1.0"))
	wantNotOnOrigin(t, f, lineName)
	wantOutput(t, f, "The release line rc-1.1.0 is closed")
}

// The release ticket follows the line (FR-REL-002, AC-10): In progress at the freeze, AI Testing once a candidate is on
// the line, and Done only once the public release is back on the trunk.
func TestTheReleaseTicketFollowsTheLine(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	f.gh.ciBranch = lineName
	w := installWorkflow(t, f, soloManifest(""))
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"}
	e := f.lineEnv(pr)
	e.Ticket = releaseTicketNumber
	ctx := context.Background()

	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))
	if got := w.at(releaseTicketNumber); got != "In Progress" {
		t.Fatalf("the ticket of a frozen release is in %q", got)
	}
	mustRun(t, f, "prepare the candidate", e.Prepare(ctx, "v1.1.0-1"))
	mustRun(t, f, "finalize the candidate", e.Finalize(ctx, "v1.1.0-1"))
	if got := w.at(releaseTicketNumber); got != "AI Testing" {
		t.Fatalf("the ticket of a candidate on the line is in %q", got)
	}
	mustRun(t, f, "sync-back of the candidate", e.SyncBack(ctx, "v1.1.0-1"))
	wantOutput(t, f, "Release ticket #1078 stays open: v1.1.0-1 is a release candidate")
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.1.0"}))
	mustRun(t, f, "prepare the public release", e.Prepare(ctx, "v1.1.0"))
	mustRun(t, f, "finalize the public release", e.Finalize(ctx, "v1.1.0"))
	if got := w.at(releaseTicketNumber); got != "AI Testing" {
		t.Fatalf("the ticket is in %q before the public release is back on the trunk", got)
	}
	mustRun(t, f, "sync-back of the public release", e.SyncBackMerge(ctx, "v1.1.0"))
	if got := w.at(releaseTicketNumber); got != "Done" {
		t.Fatalf("the ticket of a public release back on the trunk is in %q, want Done", got)
	}
	wantNotOnOrigin(t, f, lineName)
	if hatches := w.hatches(); len(hatches) != 0 {
		t.Fatalf("an escape hatch of the workflow was set: %v", hatches)
	}
}

// The pull-request flow continues the line: the candidate is made on rc-1.1.0 from its head on origin, never again from
// the trunk, its branch is moved forward with a lease on the commit that was read and never forced, and a public release
// is refused while the line holds commits its last candidate does not (AC-4).
func TestThePullRequestFlowContinuesTheLine(t *testing.T) {
	t.Parallel()
	f, s := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN", rc: lineName}
	e := f.lineEnv(pr)
	plain := e.Run
	var pushes []string
	e.Run = func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if name == "git" && len(args) > 0 && args[0] == "push" {
			pushes = append(pushes, strings.Join(args, " "))
		}
		return plain(ctx, dir, name, args...)
	}
	develop, main := f.originRef(t, "develop"), f.originRef(t, "main")

	mustRun(t, f, "prepare the first candidate", e.PreparePr(ctx, "v1.1.0-1"))
	wantOutput(t, f, "goes on from its head on origin")
	if head := gitIn(t, f.worktree(), "rev-parse", "HEAD"); head != s.third {
		t.Fatalf("the candidate is prepared on %s, want the line's head %s", head, s.third)
	}
	if got := readFile(t, filepath.Join(f.worktree(), "app.txt")); strings.Contains(got, "next milestone's work") {
		t.Fatalf("the candidate carries the trunk's work after the freeze:\n%s", got)
	}
	mustRun(t, f, "tag the first candidate on the line", e.TagRcBranch(ctx, "v1.1.0-1"))
	rc1 := f.originRef(t, lineName)
	if f.originRef(t, "v1.1.0-1^{commit}") != rc1 || f.originRef(t, lineName+"^") != s.third {
		t.Fatalf("the candidate is not the line plus its release commit")
	}
	if f.originRef(t, "main") != main || f.originRef(t, "develop") != develop {
		t.Fatalf("the candidate reached the release branch or the trunk")
	}
	if last := pushes[len(pushes)-1]; !strings.Contains(last, "--force-with-lease=refs/heads/"+lineName+":"+s.third) || strings.Contains(last, " --force ") {
		t.Fatalf("the candidate's push is %q, want a lease on the line's head %s", last, s.third)
	}

	fix := f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): a crash on the line")
	err := e.PreparePr(ctx, "v1.1.0")
	mustFail(t, f, "a public release after a fix with no candidate", err, "rc-1.1.0 moved past its last candidate v1.1.0-1 by 1 commit(s)")
	mustFail(t, f, "a public release after a fix with no candidate", err, "fix(#10): a crash on the line")
	mustFail(t, f, "ready of the same release", e.Ready(ctx, "v1.1.0", true), "cut another release candidate first")

	mustRun(t, f, "prepare the second candidate", e.PreparePr(ctx, "v1.1.0-2"))
	if head := gitIn(t, f.worktree(), "rev-parse", "HEAD"); head != fix {
		t.Fatalf("the second candidate is prepared on %s, want the line's head %s", head, fix)
	}
	mustRun(t, f, "tag the second candidate", e.TagRcBranch(ctx, "v1.1.0-2"))
	rc2 := f.originRef(t, lineName)

	mustRun(t, f, "prepare the public release", e.PreparePr(ctx, "v1.1.0"))
	mustRun(t, f, "open its pull request", e.OpenPr(ctx, "v1.1.0"))
	released := f.originRef(t, lineName)
	if got := f.originRef(t, lineName+"^"); got != rc2 {
		t.Fatalf("the pull request's branch carries %s under its release commit, want the line %s", got, rc2)
	}
	if got := gitIn(t, f.origin, "rev-list", "--count", rc2+".."+released); got != "1" {
		t.Fatalf("the pull request carries %s commit(s) beyond the line, want its release commit only", got)
	}
	wantOnlyTheReleasesFiles(t, filesChanged(t, f, rc2, released))
	if f.originRef(t, "main") != main || f.originRef(t, "develop") != develop {
		t.Fatalf("opening the pull request moved the release branch or the trunk")
	}
	for _, push := range pushes {
		if strings.Contains(push, " --force ") || strings.HasSuffix(push, " --force") {
			t.Fatalf("a push forced: %s", push)
		}
	}
}

// The line moving between the preparation and the push stops the pull-request flow too: the release would not carry the
// commit that landed, so nothing is pushed and the step says to prepare again (AC-4).
func TestThePullRequestFlowNeverPushesOverTheLine(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	ctx := context.Background()
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN", rc: lineName}
	e := f.lineEnv(pr)
	mustRun(t, f, "prepare", e.PreparePr(ctx, "v1.1.0-1"))
	fix := f.commitOnBranch(t, lineName, "fix-10.txt", "fixed\n", "fix(#10): a crash on the line")

	err := e.TagRcBranch(ctx, "v1.1.0-1")
	mustFail(t, f, "tag after the line moved", err, "rc-1.1.0 moved since the preparation")
	mustFail(t, f, "tag after the line moved", err, "fix(#10): a crash on the line")
	if f.originRef(t, lineName) != fix || f.tagOnOrigin(t, "v1.1.0-1") {
		t.Fatalf("a push went over the line's commit")
	}
	err = e.OpenPr(ctx, "v1.1.0-1")
	mustFail(t, f, "open-pr after the line moved", err, "rc-1.1.0 moved since the preparation")
	if f.originRef(t, lineName) != fix {
		t.Fatalf("a push went over the line's commit")
	}
}

// The branch the pull-request flow left (its release was merged into the release branch) is made again from the trunk for
// the next candidate, as that flow always did: it is no line, since no freeze recorded one (AC-9).
func TestASpentRcBranchIsRemadeFromTheTrunk(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	writeFile(t, filepath.Join(f.checkout, ".saasfoundry.json"), `{"workflow":{"branchNaming":{"release":"rc-{version}"}}}`)
	gitIn(t, f.checkout, "add", ".saasfoundry.json")
	gitIn(t, f.checkout, "commit", "--quiet", "-m", "chore(#4): the harness")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
	pr := &fakePrGitHub{t: t, f: f, checks: []string{"pass"}, state: "CLEAN"}
	e := f.env()
	e.Run = pr.run
	ctx := context.Background()

	mustRun(t, f, "prepare", e.PreparePr(ctx, "v1.0.0-1"))
	mustRun(t, f, "open-pr", e.OpenPr(ctx, "v1.0.0-1"))
	mustRun(t, f, "merge-pr", e.MergePr(ctx, "v1.0.0-1", MergePrOptions{}))
	mustRun(t, f, "tag", e.Tag(ctx, "v1.0.0-1"))
	mustRun(t, f, "sync-back", e.SyncBack(ctx, "v1.0.0-1"))
	gitIn(t, f.origin, "update-ref", "refs/heads/develop", f.originRef(t, "chore/sync-back-v1.0.0-1"))
	f.commitOnDevelop(t, "feat(#8): work after the first candidate")
	f.out.Reset()
	mustRun(t, f, "prepare the next candidate", e.PreparePr(ctx, "v1.0.0-2"))
	wantOutput(t, f, "on rc-1.0.0 made from origin/develop")
	if got := readFile(t, filepath.Join(f.worktree(), "app.txt")); !strings.Contains(got, "work after the first candidate") {
		t.Fatalf("the next candidate lacks the trunk's work:\n%s", got)
	}
}

// A project with no release line takes every step as it always did: no line is read, and nothing says otherwise.
func TestWithoutALineTheChainIsUnchanged(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	ctx := context.Background()
	f.commitOnDevelop(t, "feat(#2): a feature")
	e := f.env()
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}, Tag: "v1.0.0-1"}))
	if f.originRef(t, "main") != f.originRef(t, "develop") {
		t.Fatalf("main was not promoted from the trunk")
	}
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.0.0-1"))
	if out := f.out.String(); strings.Contains(out, "release line") || strings.Contains(out, "rc-1.0.0") {
		t.Fatalf("a project without a line talks of one:\n%s", out)
	}
	mustRun(t, f, "sync-back", f.env().SyncBack(ctx, "v1.0.0-1"))
	wantOutput(t, f, "Carrying v1.0.0-1 back to develop")
}
