// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// What a gold is built from (FR-REL-009): the open release line or the trunk, the milestone a gold for a release would
// freeze, what the installed gold lacks of the line, and the rule that a gold built from a line is never taken for a
// trunk commit. The projects are the freeze tests' synthetic ones: a bare origin in a temporary folder and a fake gh.

// commitOnLine adds a commit to a release line on origin, as a fix merged into it, and leaves the checkout on develop.
func commitOnLine(t *testing.T, f *fixture, line string, subject string) string {
	t.Helper()
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", line, "origin/"+line)
	path := filepath.Join(f.checkout, "app.txt")
	writeFile(t, path, readFile(t, path)+subject+"\n")
	gitIn(t, f.checkout, "commit", "--quiet", "-am", subject)
	gitIn(t, f.checkout, "push", "--quiet", "origin", line)
	sha := gitIn(t, f.checkout, "rev-parse", "HEAD")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")
	gitIn(t, f.checkout, "branch", "--quiet", "-D", line)
	return sha
}

func TestGoldSourcesWithALineOpenAreTheLineAndTheTrunk(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	e := f.env()
	ctx := context.Background()
	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))
	f.commitOnDevelop(t, "feat(#9): after the cut")
	f.commitOnDevelop(t, "fix(#10): after the cut too")

	got, err := e.GoldSources(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	if got.Line == nil || got.Line.Name != "rc-1.1.0" || got.Line.Version != "1.1.0" || got.Line.Commit != s.third {
		t.Fatalf("the open line: %+v, want rc-1.1.0 at %s", got.Line, s.third)
	}
	if got.Trunk != "develop" || got.TrunkHead != f.originRef(t, "develop") {
		t.Fatalf("the trunk: %q at %q, want develop at %s", got.Trunk, got.TrunkHead, f.originRef(t, "develop"))
	}
	if got.TrunkChanges != 2 {
		t.Fatalf("the trunk went on by %d changes since the cut, want 2", got.TrunkChanges)
	}
	if got.Next != nil {
		t.Fatalf("a gold for a release is offered with no line open only: %+v", got.Next)
	}
}

func TestGoldSourcesCountTheTrunkFromTheCommitTheFreezeCutTheLineAt(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	e := f.env()
	ctx := context.Background()
	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{At: s.second}))

	got, err := e.GoldSources(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	if got.Line == nil || got.Line.cut != s.second || got.TrunkChanges != 1 {
		t.Fatalf("the line %+v and %d trunk changes, want the cut at %s and the one commit after it", got.Line, got.TrunkChanges, s.second)
	}
}

func TestGoldSourcesTakeNoBranchForALineWithoutTheFreezesRecord(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	pushBranch(t, f, s.second, "rc-1.1.0")
	e := f.env()

	got, err := e.GoldSources(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	if got.Line != nil || got.TrunkChanges != 0 {
		t.Fatalf("a branch the pull-request flow left is no release line, the chain reads freezes only: %+v", got.Line)
	}
	if got.Next == nil || got.Next.Version != "1.1.0" {
		t.Fatalf("the milestone is still the next release to freeze: %+v", got.Next)
	}

	gitIn(t, f.checkout, "push", "--quiet", "origin", s.second+":refs/molten/freeze/1.1.0")
	got, err = e.GoldSources(context.Background(), true)
	if err != nil || got.Line == nil || got.Line.Name != "rc-1.1.0" || got.Next != nil {
		t.Fatalf("once the freeze is recorded the branch is the line: %+v %+v %v", got.Line, got.Next, err)
	}
}

func TestGoldSourcesTakeNoLineOfAReleasedVersion(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	e := f.env()
	ctx := context.Background()
	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))
	pushTag(t, f, "v1.1.0", s.third)

	got, err := e.GoldSources(ctx, true)
	if err != nil || got.Line != nil {
		t.Fatalf("a line whose release is out holds nothing more: %+v %v", got.Line, err)
	}
}

func TestGoldSourcesWithNoLineOfferTheLowestOpenMilestoneToCome(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	f.gh.milestones = `[{"number":13,"title":"1.2.0","html_url":"https://m/13","open_issues":3},{"number":12,"title":"1.1.0","html_url":"https://m/12","open_issues":0},{"number":9,"title":"Later","html_url":"https://m/9","open_issues":1},{"number":2,"title":"1.0.0","html_url":"https://m/2","open_issues":0}]`
	e := f.env()
	ctx := context.Background()

	got, err := e.GoldSources(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	if got.Line != nil || got.Next == nil || got.Next.Version != "1.1.0" || got.Next.Milestone != "1.1.0" || got.Next.Url != "https://m/12" {
		t.Fatalf("with no line the lowest open milestone above v1.0.0 is next: line %+v next %+v", got.Line, got.Next)
	}
	if got.TrunkHead != s.third {
		t.Fatalf("the trunk head is %q, want %s", got.TrunkHead, s.third)
	}

	pushTag(t, f, "v1.1.0", s.second)
	got, err = e.GoldSources(ctx, false)
	if err != nil || got.Next == nil || got.Next.Version != "1.2.0" || got.Next.OpenCount != 3 {
		t.Fatalf("a version that is tagged is not offered again: %+v %v", got.Next, err)
	}
}

func TestGoldSourcesOffNoGithubOfferNothingToFreeze(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	f.github = false
	got, err := f.env().GoldSources(context.Background(), false)
	if err != nil || got.Line != nil || got.Next != nil {
		t.Fatalf("off GitHub there is no milestone to freeze: %+v %v", got, err)
	}
	f.github = true
	f.gh.milestones = `[{"number":9,"title":"Later","html_url":"https://m/9","open_issues":1}]`
	got, err = f.env().GoldSources(context.Background(), false)
	if err != nil || got.Next != nil {
		t.Fatalf("a milestone that names no version is not offered: %+v %v", got.Next, err)
	}
}

func TestGoldSourcesKeepWhatTheyReadWhenOriginCannotBeReached(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	gitIn(t, f.checkout, "remote", "set-url", "origin", filepath.Join(f.base, "no-such-origin.git"))
	got, err := f.env().GoldSources(context.Background(), false)
	if err == nil || !strings.Contains(err.Error(), "could not list the branches of origin") {
		t.Fatalf("an origin that cannot be reached is said: %v", err)
	}
	if got == nil || got.Trunk != "develop" || got.Line != nil {
		t.Fatalf("what was read before the failure stays: %+v", got)
	}
}

func TestFreezePreviewSaysWhatTheFreezeWouldHoldAndCreatesNothing(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	e := f.env()
	before := checkoutState(t, f)

	got, err := e.FreezePreview(context.Background(), true)
	if err != nil || got == nil {
		t.Fatalf("preview: %+v %v", got, err)
	}
	if got.Version != "1.1.0" || got.Line != "rc-1.1.0" || got.Milestone != "1.1.0" || got.Url != "https://m/12" {
		t.Fatalf("what it would freeze: %+v", got)
	}
	if got.Commit != s.third || got.Subject != "fix(#3): a crash on start" || got.Since != "v1.0.0" {
		t.Fatalf("the commit it would cut at: %q %q since %q, want %s", got.Commit, got.Subject, got.Since, s.third)
	}
	numbers := []int{}
	for _, ticket := range got.Tickets {
		numbers = append(numbers, ticket.Number)
	}
	if !slices.Equal(numbers, []int{3, 2}) || got.Tickets[0].Title != "a crash on start" || !slices.Equal(got.Tickets[0].Types, []string{"fix"}) {
		t.Fatalf("the tickets it holds, newest first: %+v", got.Tickets)
	}
	if got.OpenCount != 0 || len(got.Open) != 0 {
		t.Fatalf("nothing blocks it: %+v", got.Open)
	}
	if line := branchOnOrigin(t, f, "rc-1.1.0"); line != "" {
		t.Fatalf("a preview created rc-1.1.0 at %s", line)
	}
	if after := checkoutState(t, f); after != before {
		t.Fatalf("the checkout was touched:\n%s\n--- after ---\n%s", before, after)
	}
}

func TestFreezePreviewNamesTheOpenIssuesThatBlockTheFreeze(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	f.gh.milestones = `[{"number":12,"title":"1.1.0","html_url":"https://m/12","open_issues":2}]`
	got, err := f.env().FreezePreview(context.Background(), false)
	if err != nil || got == nil {
		t.Fatalf("preview: %+v %v", got, err)
	}
	if got.OpenCount != 1 || len(got.Open) != 1 || got.Open[0].Number != 41 || got.Open[0].Title != "An open bug" {
		t.Fatalf("the open issue blocks the freeze, a pull request does not: %+v (%d)", got.Open, got.OpenCount)
	}
}

func TestFreezePreviewHasNothingWithoutAMilestoneToFreeze(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	f.gh.milestones = `[{"number":9,"title":"Later","html_url":"https://m/9","open_issues":1}]`
	if got, err := f.env().FreezePreview(context.Background(), false); got != nil || err != nil {
		t.Fatalf("no milestone names a version to come: %+v %v", got, err)
	}
	f.github = false
	if got, err := f.env().FreezePreview(context.Background(), false); got != nil || err != nil {
		t.Fatalf("off GitHub there is no milestone to freeze: %+v %v", got, err)
	}
}

// The confirmation of a freeze from the Release menu (FR-REL-010 AC-3) offers the commit a freeze takes by default and the
// trunk's head, and reads the tickets of the commit that is chosen.
func TestFreezeChoiceOffersTheGoldsCommitAndTheTrunksHead(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	declareGold(t, f, writeGoldManifestFrom(t, f.base, s.second, "develop"))
	before := checkoutState(t, f)

	got, err := f.env().FreezeChoice(context.Background(), true, "")
	if err != nil || got == nil {
		t.Fatalf("choice: %+v %v", got, err)
	}
	if got.DefaultKind != FreezeKindGold || got.DefaultCommit != s.second || got.DefaultSubject != "feat(#2): a second feature" {
		t.Fatalf("the default is the commit of the gold: %q %q %q", got.DefaultKind, got.DefaultCommit, got.DefaultSubject)
	}
	if got.Head != s.third || got.HeadSubject != "fix(#3): a crash on start" || got.HeadAhead != 1 {
		t.Fatalf("the head is offered too, one commit ahead: %q %q %d", got.Head, got.HeadSubject, got.HeadAhead)
	}
	if got.Commit != s.second {
		t.Fatalf("the tickets are read at the default commit %s, not at %s", s.second, got.Commit)
	}
	numbers := []int{}
	for _, ticket := range got.Tickets {
		numbers = append(numbers, ticket.Number)
	}
	if !slices.Equal(numbers, []int{2}) {
		t.Fatalf("the tickets the gold's commit holds: %v, want [2]", numbers)
	}
	if line := branchOnOrigin(t, f, "rc-1.1.0"); line != "" {
		t.Fatalf("reading the choice created rc-1.1.0 at %s", line)
	}
	if after := checkoutState(t, f); after != before {
		t.Fatalf("the checkout was touched:\n%s\n--- after ---\n%s", before, after)
	}
}

func TestFreezeChoiceReadsTheTicketsOfTheCommitPickedAndKeepsTheDefaultOffered(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	declareGold(t, f, writeGoldManifestFrom(t, f.base, s.second, "develop"))

	got, err := f.env().FreezeChoice(context.Background(), false, s.third)
	if err != nil || got == nil {
		t.Fatalf("choice: %+v %v", got, err)
	}
	if got.Commit != s.third || got.Subject != "fix(#3): a crash on start" {
		t.Fatalf("the commit picked: %q %q, want %s", got.Commit, got.Subject, s.third)
	}
	if got.DefaultCommit != s.second || got.DefaultKind != FreezeKindGold {
		t.Fatalf("the default stays the gold's whichever is picked: %q %q", got.DefaultKind, got.DefaultCommit)
	}
	numbers := []int{}
	for _, ticket := range got.Tickets {
		numbers = append(numbers, ticket.Number)
	}
	if !slices.Equal(numbers, []int{3, 2}) {
		t.Fatalf("the tickets of the picked commit, newest first: %v, want [3 2]", numbers)
	}
}

func TestFreezeChoiceTakesTheHeadAloneWhenNoGoldIsInstalled(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)

	got, err := f.env().FreezeChoice(context.Background(), false, "")
	if err != nil || got == nil {
		t.Fatalf("choice: %+v %v", got, err)
	}
	if got.DefaultKind != FreezeKindHead || got.DefaultCommit != s.third || got.Commit != s.third {
		t.Fatalf("with no gold the default is the head: %q %q at %q", got.DefaultKind, got.DefaultCommit, got.Commit)
	}
	if got.Head != "" || got.HeadAhead != 0 {
		t.Fatalf("the head is not offered twice: %q (%d ahead)", got.Head, got.HeadAhead)
	}
}

func TestFreezeChoiceRefusesACommitThatIsNotOnTheTrunk(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	side := sideCommit(t, f)

	got, err := f.env().FreezeChoice(context.Background(), false, side)
	if err == nil || got != nil {
		t.Fatalf("a commit that develop does not hold cannot be frozen: %+v %v", got, err)
	}
}

func TestFreezeChoiceHasNothingWithoutAMilestoneToFreeze(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	f.gh.milestones = `[{"number":9,"title":"Later","html_url":"https://m/9","open_issues":1}]`
	if got, err := f.env().FreezeChoice(context.Background(), false, ""); got != nil || err != nil {
		t.Fatalf("no milestone names a version to come: %+v %v", got, err)
	}
}

func TestFixesSinceCountsWhatTheLineTookAfterTheGold(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	e := f.env()
	ctx := context.Background()
	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))

	if got := e.FixesSince(ctx, f.checkout, s.third, s.third); !got.Known || !got.OnLine || got.Count != 0 {
		t.Fatalf("a gold of the line's head lacks nothing: %+v", got)
	}
	if got := e.FixesSince(ctx, f.checkout, s.third, s.second); !got.Known || !got.OnLine || got.Count != 1 || !slices.Equal(got.Tickets, []int{3}) {
		t.Fatalf("a gold one commit behind: %+v", got)
	}

	commitOnLine(t, f, "rc-1.1.0", "fix(#12): first fix on the line")
	head := commitOnLine(t, f, "rc-1.1.0", "fix(#13): second fix on the line")
	got := e.FixesSince(ctx, f.checkout, head, s.third)
	if !got.Known || !got.OnLine || got.Count != 2 || !slices.Equal(got.Tickets, []int{13, 12}) {
		t.Fatalf("two fixes since the gold of the cut: %+v", got)
	}
}

func TestFixesSinceSaysWhenTheGoldIsNotOfTheLineOrNotKnown(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	e := f.env()
	ctx := context.Background()
	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))
	f.commitOnDevelop(t, "feat(#9): after the cut")
	afterCut := f.originRef(t, "develop")

	if got := e.FixesSince(ctx, f.checkout, s.third, afterCut); !got.Known || got.OnLine || got.Count != 0 {
		t.Fatalf("a gold built from the trunk after the cut is not on the line: %+v", got)
	}
	if got := e.FixesSince(ctx, f.checkout, s.third, strings.Repeat("ab", 20)); got.Known {
		t.Fatalf("a commit this repository does not hold is not known: %+v", got)
	}
	if got := e.FixesSince(ctx, f.checkout, s.third, ""); got.Known || got.OnLine || got.Count != 0 {
		t.Fatalf("no gold, nothing to say: %+v", got)
	}
}

func writeGoldManifestFrom(t *testing.T, dir string, commit string, branch string) string {
	t.Helper()
	path := filepath.Join(dir, "gold", "manifest.json")
	writeFile(t, path, fmt.Sprintf(`{"productName":"Fixture","version":"1.1.0","buildId":1,"builtAt":"2026-12-01T10:00:00Z","commit":%q,"branch":%q}`, commit, branch))
	return path
}

func TestReadGoldManifestReadsTheBranchTheCommitWasTakenFrom(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	commit := strings.Repeat("ab", 20)
	if got, branch := readGoldManifest(writeGoldManifestFrom(t, dir, commit, "rc-1.1.0")); got != commit || branch != "rc-1.1.0" {
		t.Fatalf("manifest read as %q on %q", got, branch)
	}
	if got, branch := readGoldManifest(writeGoldManifest(t, dir, commit)); got != commit || branch != "" {
		t.Fatalf("a manifest from before the branch was recorded: %q on %q", got, branch)
	}
	if got, branch := readGoldManifest(writeGoldManifestFrom(t, dir, "not-a-commit", "rc-1.1.0")); got != "" || branch != "" {
		t.Fatalf("a manifest with no commit says nothing: %q on %q", got, branch)
	}
}

// A gold built from a line is never taken for a commit of the trunk (AC-6): the freeze's default commit reads the
// delivered gold's manifest, and a manifest that names a branch other than the trunk is not a trunk commit.
func TestFreezeNeverTakesTheCommitOfAGoldBuiltFromALine(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	declareGold(t, f, writeGoldManifestFrom(t, f.base, s.second, "rc-1.0.5"))
	mustRun(t, f, "freeze", f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{}))
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.third {
		t.Fatalf("rc-1.1.0 is at %q, want develop's head %s: a gold of a line is not a trunk commit", got, s.third)
	}
	wantOutput(t, f, "the head of origin's develop", "the installed gold was built from rc-1.0.5, not from develop")
}

func TestFreezeStillTakesTheCommitOfAGoldBuiltFromTheTrunk(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	declareGold(t, f, writeGoldManifestFrom(t, f.base, s.second, "develop"))
	mustRun(t, f, "freeze", f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{}))
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.second {
		t.Fatalf("rc-1.1.0 is at %q, want the trunk gold's commit %s", got, s.second)
	}
}

func TestInstalledGoldCommitIsTheGoldsWhateverItsBranch(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	declareGold(t, f, writeGoldManifestFrom(t, f.base, s.second, "rc-1.1.0"))
	if got := InstalledGoldCommit(f.checkout); got != s.second {
		t.Fatalf("the line watch reads the gold's commit %q, want %s", got, s.second)
	}
}

func TestFreezeLineReturnsTheLineItCut(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	line, err := f.env().FreezeLine(context.Background(), "1.1.0", FreezeOptions{At: s.second})
	mustRun(t, f, "freeze", err)
	if line == nil || line.Name != "rc-1.1.0" || line.Version != "1.1.0" || line.Commit != s.second || line.cut != s.second {
		t.Fatalf("the line the freeze cut: %+v, want rc-1.1.0 cut at %s", line, s.second)
	}
	if got := f.originRef(t, "refs/molten/freeze/1.1.0"); got != s.second {
		t.Fatalf("the freeze's record is at %q, want %s: the gold reads the line by it", got, s.second)
	}
}
