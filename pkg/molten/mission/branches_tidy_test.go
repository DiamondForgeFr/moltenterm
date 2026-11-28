// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"reflect"
	"sort"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

const (
	acmeRaw  = "https://raw.githubusercontent.com/acme/widgets/"
	acmeBlob = "https://github.com/acme/widgets/blob/"
)

// errorCode is the code of the first sentence a result or an error carries.
func errorCode(t *testing.T, res BranchesCleanResult, err error) string {
	t.Helper()
	if err != nil {
		if text := uimsg.TextOf(err); text != nil {
			return text.Code
		}
		t.Fatalf("an error without a code: %v", err)
	}
	if len(res.ErrorsText) == 0 {
		t.Fatalf("neither an error nor a kept branch: %+v", res)
	}
	return res.ErrorsText[0].Code
}

// untouched checks that a refused move left the project, pr-assets and GitHub as they were.
func (fx *resourceFixture) untouched(t *testing.T, branch string, prAssets []string) {
	t.Helper()
	if got := fx.onOrigin(t, "pr-assets"); !reflect.DeepEqual(got, prAssets) {
		t.Errorf("pr-assets on origin changed: %v", got)
	}
	if !fx.branchExistsLocally(t, branch) || !fx.branchExistsOnOrigin(t, branch) {
		t.Errorf("%s is gone, locally or on origin", branch)
	}
	if edits := fx.gh.patchedEndpoints(); len(edits) != 0 {
		t.Errorf("GitHub was edited: %v", edits)
	}
}

func TestTidyMovesResourcesIntoPrAssetsAndRewritesTheirLinks(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true})
	fx.gh.add(linkKindIssue, 2391, 2391, "Screenshots:\n![acme]("+acmeRaw+"screenshots/pr-2389/pr-2389/acme.png)\n"+
		"[borealis]("+acmeBlob+"screenshots/pr-2389/pr-2389/borealis.png?raw=true).\nResolves #2389\n")
	fx.gh.add(linkKindComment, 7001, 2389, "Seen: https://RAW.githubusercontent.com/Acme/Widgets/refs/heads/screenshots/pr-2389/pr-2389/acme.png")
	fx.gh.add(linkKindReview, 8001, 2391, "Look at "+acmeBlob+"screenshots/pr-2389/pr-2389/borealis.png")
	fx.gh.add(linkKindComment, 7002, 2375, acmeRaw+"evidence/2375/after.gif")
	fx.gh.add(linkKindComment, 7003, 2389, "the images are kept on screenshots/pr-2389, no link")
	fx.gh.add(linkKindIssue, 2400, 2400, "unrelated")
	acme := gitIn(t, fx.dir, "rev-parse", "screenshots/pr-2389:pr-2389/acme.png")
	borealis := gitIn(t, fx.dir, "rev-parse", "screenshots/pr-2389:pr-2389/borealis.png")
	checkout := gitIn(t, fx.dir, "rev-parse", "HEAD")
	localPrAssets := gitIn(t, fx.dir, "rev-parse", "pr-assets")

	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(res.Deleted)
	if res.Failed != 0 || !reflect.DeepEqual(res.Deleted, []string{"origin/screenshots/pr-2389", "screenshots/pr-2389"}) ||
		res.Copied != 2 || res.Rewritten != 3 || !reflect.DeepEqual(res.Folders, []string{"2389/"}) {
		t.Fatalf("result: %+v", res)
	}

	if got := fx.onOrigin(t, "pr-assets"); !reflect.DeepEqual(got, []string{"1409/old.png", "2389/acme.png", "2389/borealis.png"}) {
		t.Fatalf("pr-assets on origin: %v", got)
	}
	if gitIn(t, fx.origin, "rev-parse", "pr-assets:2389/acme.png") != acme || gitIn(t, fx.origin, "rev-parse", "pr-assets:2389/borealis.png") != borealis {
		t.Fatal("the files are not the branch's own")
	}
	if log := gitIn(t, fx.origin, "log", "--format=%s", "pr-assets"); log != "chore(#2389): resources of screenshots/pr-2389 moved into pr-assets\ndocs: old assets" {
		t.Fatalf("pr-assets history: %q", log)
	}

	if got := fx.gh.bodyOf(linkKindIssue, 2391); got != "Screenshots:\n![acme]("+acmeRaw+"pr-assets/2389/acme.png)\n"+
		"[borealis]("+acmeBlob+"pr-assets/2389/borealis.png?raw=true).\nResolves #2389\n" {
		t.Errorf("the pull request's body: %q", got)
	}
	if got := fx.gh.bodyOf(linkKindComment, 7001); got != "Seen: https://RAW.githubusercontent.com/Acme/Widgets/refs/heads/pr-assets/2389/acme.png" {
		t.Errorf("the comment keeps the address as it was written: %q", got)
	}
	if got := fx.gh.bodyOf(linkKindReview, 8001); got != "Look at "+acmeBlob+"pr-assets/2389/borealis.png" {
		t.Errorf("the review comment: %q", got)
	}
	if got := fx.gh.bodyOf(linkKindComment, 7002); got != acmeRaw+"evidence/2375/after.gif" {
		t.Errorf("another branch's link was touched: %q", got)
	}
	if edits := fx.gh.patchedEndpoints(); !reflect.DeepEqual(edits, []string{"issues/2391", "issues/comments/7001", "pulls/comments/8001"}) {
		t.Errorf("edits: %v", edits)
	}

	if fx.branchExistsLocally(t, "screenshots/pr-2389") || fx.branchExistsOnOrigin(t, "screenshots/pr-2389") {
		t.Error("the branch is not deleted")
	}
	if !fx.branchExistsLocally(t, "evidence/2375") || !fx.branchExistsOnOrigin(t, "evidence/2375") {
		t.Error("another resource branch went")
	}
	if gitIn(t, fx.dir, "rev-parse", "HEAD") != checkout || gitIn(t, fx.dir, "status", "--porcelain") != "" || gitIn(t, fx.dir, "branch", "--show-current") != "develop" {
		t.Error("the project's checkout was touched")
	}
	if gitIn(t, fx.dir, "rev-parse", "pr-assets") != localPrAssets {
		t.Error("the local pr-assets branch was moved")
	}

	again, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "evidence/2375"})
	if err != nil || again.Failed != 0 || again.Copied != 2 || again.Rewritten != 1 {
		t.Fatalf("a second branch into the same pr-assets: %+v, %v", again, err)
	}
	if got := fx.onOrigin(t, "pr-assets"); !reflect.DeepEqual(got, []string{"1409/old.png", "2375/after.gif", "2375/before.gif", "2389/acme.png", "2389/borealis.png"}) {
		t.Fatalf("pr-assets on origin: %v", got)
	}
	if got := fx.gh.bodyOf(linkKindComment, 7002); got != acmeRaw+"pr-assets/2375/after.gif" {
		t.Errorf("the second branch's link: %q", got)
	}
}

func TestTidyPutsMockupsUnderMockups(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true})
	fx.gh.add(linkKindComment, 7010, 2583, acmeBlob+"design/mockups/2583/mockup-2583.html")
	fx.gh.add(linkKindComment, 7011, 2583, "![Validated mockup #2583]("+acmeRaw+"design/mockups/2583/mockup.png)")
	fx.gh.add(linkKindComment, 7012, 2511, acmeBlob+"design/mockups/2511/mockup-1-first-time.png?raw=true")
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "design/mockups"})
	if err != nil || res.Failed != 0 {
		t.Fatalf("%+v, %v", res, err)
	}
	if res.Copied != 4 || res.Rewritten != 3 || !reflect.DeepEqual(res.Folders, []string{"mockups/2511/", "mockups/2583/"}) {
		t.Fatalf("result: %+v", res)
	}
	want := []string{"1409/old.png", "mockups/2511/mockup-1-first-time.png", "mockups/2511/mockup-2511.html", "mockups/2583/mockup-2583.html", "mockups/2583/mockup.png"}
	if got := fx.onOrigin(t, "pr-assets"); !reflect.DeepEqual(got, want) {
		t.Fatalf("pr-assets on origin: %v (the README only describes the branch and is not copied)", got)
	}
	for id, link := range map[int64]string{
		7010: acmeBlob + "pr-assets/mockups/2583/mockup-2583.html",
		7011: "![Validated mockup #2583](" + acmeRaw + "pr-assets/mockups/2583/mockup.png)",
		7012: acmeBlob + "pr-assets/mockups/2511/mockup-1-first-time.png?raw=true",
	} {
		if got := fx.gh.bodyOf(linkKindComment, id); got != link {
			t.Errorf("comment %d: %q", id, got)
		}
	}
	if fx.branchExistsOnOrigin(t, "design/mockups") || fx.branchExistsLocally(t, "design/mockups") {
		t.Error("the branch stays")
	}
}

func TestTidyKeepsTheBranchWhileALinkIsLeft(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true})
	fx.gh.add(linkKindIssue, 2391, 2391, "![acme]("+acmeRaw+"screenshots/pr-2389/pr-2389/acme.png)")
	fx.gh.add(linkKindComment, 7004, 2389, "![a]("+acmeRaw+"screenshots/pr-2389/pr-2389/acme.png) and the folder https://github.com/acme/widgets/tree/screenshots/pr-2389")
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Failed != 1 || len(res.Deleted) != 0 || res.Copied != 2 || res.Rewritten != 2 {
		t.Fatalf("result: %+v", res)
	}
	if code := errorCode(t, res, nil); code != "mission.branches.tidyLinked" {
		t.Fatalf("code %s", code)
	}
	if links := res.ErrorsText[0].Vars["links"]; links != "https://github.com/acme/widgets/issues/2389#comment-7004" {
		t.Fatalf("the link that is left: %q", links)
	}
	if got := fx.gh.bodyOf(linkKindComment, 7004); got != "![a]("+acmeRaw+"pr-assets/2389/acme.png) and the folder https://github.com/acme/widgets/tree/screenshots/pr-2389" {
		t.Fatalf("what could be mapped is, the rest is left as written: %q", got)
	}
	if !fx.branchExistsLocally(t, "screenshots/pr-2389") || !fx.branchExistsOnOrigin(t, "screenshots/pr-2389") {
		t.Fatal("the branch went while a link points at it")
	}

	fx.gh.setBody(linkKindComment, 7004, "fixed by hand")
	res, err = fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err != nil || res.Failed != 0 || res.Copied != 0 || res.Rewritten != 0 || len(res.Deleted) != 2 {
		t.Fatalf("once no link is left: %+v, %v", res, err)
	}
}

func TestTidyKeepsTheBranchWhenTheTrunkLinksToIt(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true, trunkLink: true})
	fx.gh.add(linkKindIssue, 2391, 2391, acmeRaw+"screenshots/pr-2389/pr-2389/acme.png")
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err != nil {
		t.Fatal(err)
	}
	if code := errorCode(t, res, nil); code != "mission.branches.tidyTrunkLinked" || res.Failed != 1 || res.Copied != 0 {
		t.Fatalf("%+v", res)
	}
	if links := res.ErrorsText[0].Vars["links"]; links != "docs/shots.md" {
		t.Fatalf("the files that link: %q", links)
	}
	fx.untouched(t, "screenshots/pr-2389", []string{"1409/old.png"})
	if fx.gh.apiCallCount() != 0 {
		t.Fatal("nothing is read or written on GitHub before the trunk is cleared")
	}
}

func TestTidyChangesNothingWhenTheLinksCannotBeRead(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true})
	fx.gh.failScan = true
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err == nil || errorCode(t, res, err) != "mission.branches.tidyScan" {
		t.Fatalf("%+v, %v", res, err)
	}
	fx.untouched(t, "screenshots/pr-2389", []string{"1409/old.png"})
}

func TestTidyNeverOverwritesAFileOfPrAssets(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true, prAssets: "other"})
	fx.gh.add(linkKindIssue, 2391, 2391, acmeRaw+"screenshots/pr-2389/pr-2389/acme.png")
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err == nil || errorCode(t, res, err) != "mission.branches.tidyConflict" {
		t.Fatalf("%+v, %v", res, err)
	}
	if text := uimsg.TextOf(err); text.Vars["path"] != "2389/acme.png" {
		t.Fatalf("the file in the way: %v", text.Vars)
	}
	fx.untouched(t, "screenshots/pr-2389", []string{"1409/old.png", "2389/acme.png"})
}

func TestTidyStopsAtAnEditGithubRefusesAndCanRunAgain(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true})
	fx.gh.add(linkKindIssue, 2391, 2391, acmeRaw+"screenshots/pr-2389/pr-2389/acme.png")
	fx.gh.add(linkKindComment, 7001, 2389, acmeRaw+"screenshots/pr-2389/pr-2389/borealis.png")
	fx.gh.add(linkKindReview, 8001, 2391, acmeBlob+"screenshots/pr-2389/pr-2389/borealis.png")
	fx.gh.failEdit = "issues/comments/7001"
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err == nil || errorCode(t, res, err) != "mission.branches.tidyEdit" {
		t.Fatalf("%+v, %v", res, err)
	}
	if text := uimsg.TextOf(err); text.Vars["url"] != "https://github.com/acme/widgets/issues/2389#comment-7001" {
		t.Fatalf("the body GitHub refused: %v", text.Vars)
	}
	if res.Rewritten != 1 || !fx.branchExistsLocally(t, "screenshots/pr-2389") || !fx.branchExistsOnOrigin(t, "screenshots/pr-2389") {
		t.Fatalf("the branch stays after a refused edit: %+v", res)
	}
	if got := fx.onOrigin(t, "pr-assets"); len(got) != 3 {
		t.Fatalf("the files are already in pr-assets, where the rewritten links point: %v", got)
	}

	fx.gh.failEdit = ""
	res, err = fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err != nil || res.Failed != 0 || res.Copied != 0 || res.Rewritten != 2 || len(res.Deleted) != 2 {
		t.Fatalf("run again: %+v, %v", res, err)
	}
}

func TestTidyNeedsTheTicketOfItsFiles(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true})
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "assets/nonumber"})
	if err == nil || errorCode(t, res, err) != "mission.branches.tidyNoNumber" {
		t.Fatalf("%+v, %v", res, err)
	}
	fx.untouched(t, "assets/nonumber", []string{"1409/old.png"})
}

func TestTidyReadsTheTicketFromTheCommitsWhenNothingElseNamesIt(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true})
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "assets/pictures"})
	if err != nil || res.Failed != 0 || res.Copied != 1 {
		t.Fatalf("%+v, %v", res, err)
	}
	if got := fx.onOrigin(t, "pr-assets"); !reflect.DeepEqual(got, []string{"1409/old.png", "2389/shot.png"}) {
		t.Fatalf("pr-assets on origin: %v", got)
	}
}

func TestTidyOnlyMovesWhatIsStillAResourceBranch(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true})
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/mixed-2400"})
	if err != nil || res.Failed != 1 || errorCode(t, res, nil) != "mission.branches.kept" {
		t.Fatalf("a branch holding code: %+v, %v", res, err)
	}
	if reason := res.ErrorsText[0].Vars["reason"]; reason != BranchKeepContentUnknown {
		t.Fatalf("reason %s", reason)
	}
	fx.untouched(t, "screenshots/mixed-2400", []string{"1409/old.png"})
	if _, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-9999"}); errorCodeOf(err) != "mission.branches.gone" {
		t.Fatalf("a branch that does not exist: %v", err)
	}
	if _, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "--force"}); err == nil {
		t.Fatal("an option is not a branch name")
	}
}

func errorCodeOf(err error) string {
	if text := uimsg.TextOf(err); text != nil {
		return text.Code
	}
	return ""
}

func TestTidyWithoutAForgeNeedsNoLinkCheck(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{lean: true})
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err != nil || res.Failed != 0 || res.Copied != 2 || res.Rewritten != 0 || len(res.Deleted) != 2 {
		t.Fatalf("%+v, %v", res, err)
	}
	if got := fx.onOrigin(t, "pr-assets"); !reflect.DeepEqual(got, []string{"1409/old.png", "2389/acme.png", "2389/borealis.png"}) {
		t.Fatalf("pr-assets on origin: %v", got)
	}
	if fx.gh.apiCallCount() != 0 {
		t.Fatal("a project that is on no forge has no link to read")
	}
}

func TestTidyStopsWhenGithubKnowsAForgeOriginDoesNotSay(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{lean: true})
	fx.gh.noForge = false
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err == nil || errorCode(t, res, err) != "mission.branches.tidyForge" {
		t.Fatalf("gh knows a forge git's origin does not say: %+v, %v", res, err)
	}
	fx.untouched(t, "screenshots/pr-2389", []string{"1409/old.png"})
}

func TestTidyWithoutAnOriginKeepsPrAssetsLocal(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{lean: true, noOrigin: true})
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "evidence/2375"})
	if err != nil || res.Failed != 0 || res.Copied != 2 || !reflect.DeepEqual(res.Deleted, []string{"evidence/2375"}) {
		t.Fatalf("%+v, %v", res, err)
	}
	if files := gitIn(t, fx.dir, "ls-tree", "-r", "--name-only", "pr-assets"); files != "1409/old.png\n2375/after.gif\n2375/before.gif" {
		t.Fatalf("the local pr-assets: %q", files)
	}
	gitIn(t, fx.dir, "branch", "-D", "pr-assets")
	res, err = fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "screenshots/pr-2389"})
	if err != nil || res.Failed != 0 || res.Copied != 2 {
		t.Fatalf("with no pr-assets at all: %+v, %v", res, err)
	}
	if files := gitIn(t, fx.dir, "ls-tree", "-r", "--name-only", "pr-assets"); files != "2389/acme.png\n2389/borealis.png" {
		t.Fatalf("a new pr-assets: %q", files)
	}
	if gitIn(t, fx.dir, "rev-list", "--count", "pr-assets") != "1" {
		t.Fatal("it starts the branch with its own commit")
	}
}

func TestTidyOfTheNonOrphanBranchOnlyAddsItsFiles(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true})
	res, err := fx.r.TidyResourceBranch(BranchesTidyRequest{Dir: fx.dir, Name: "assets/2422-comment-screenshots"})
	if err != nil || res.Failed != 0 || res.Copied != 2 {
		t.Fatalf("%+v, %v", res, err)
	}
	if got := fx.onOrigin(t, "pr-assets"); !reflect.DeepEqual(got, []string{"1409/old.png", "2422/comment-list.png", "2422/comment-open.png"}) {
		t.Fatalf("pr-assets on origin: %v (not the trunk's files the branch is cut from)", got)
	}
}

func TestDiscardDeletesAClosedPullRequestsBranchOnceConfirmed(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true})
	plan, err := fx.r.PlanBranches(fx.dir)
	if err != nil {
		t.Fatal(err)
	}
	heads := []string{rowOf(t, plan, "feature/1190-simple").Head, rowOf(t, plan, "origin/feature/1190-simple").Head}

	if _, err := fx.r.DiscardClosedBranch(BranchesDiscardRequest{Dir: fx.dir, Name: "feature/1190-simple", Heads: []string{"0123456789012345678901234567890123456789"}}); errorCodeOf(err) != "mission.branches.discardMoved" {
		t.Fatalf("a head the list did not show: %v", err)
	}
	gitIn(t, fx.dir, "checkout", "-q", "feature/1190-simple")
	commitFiles(t, fx.dir, map[string]string{"simple.txt": "simple, and more\n"}, "feat(#1190): more")
	gitIn(t, fx.dir, "push", "-q", "origin", "feature/1190-simple")
	gitIn(t, fx.dir, "checkout", "-q", "develop")
	if _, err := fx.r.DiscardClosedBranch(BranchesDiscardRequest{Dir: fx.dir, Name: "feature/1190-simple", Heads: heads}); errorCodeOf(err) != "mission.branches.discardMoved" {
		t.Fatalf("a commit pushed since the list: %v", err)
	}
	if !fx.branchExistsLocally(t, "feature/1190-simple") || !fx.branchExistsOnOrigin(t, "feature/1190-simple") {
		t.Fatal("a branch that moved is not deleted")
	}

	plan, err = fx.r.PlanBranches(fx.dir)
	if err != nil {
		t.Fatal(err)
	}
	heads = []string{rowOf(t, plan, "feature/1190-simple").Head, rowOf(t, plan, "origin/feature/1190-simple").Head}
	res, err := fx.r.DiscardClosedBranch(BranchesDiscardRequest{Dir: fx.dir, Name: "feature/1190-simple", Heads: heads})
	if err != nil || res.Failed != 0 || !reflect.DeepEqual(res.Deleted, []string{"origin/feature/1190-simple", "feature/1190-simple"}) {
		t.Fatalf("%+v, %v", res, err)
	}
	if fx.branchExistsLocally(t, "feature/1190-simple") || fx.branchExistsOnOrigin(t, "feature/1190-simple") {
		t.Fatal("the branch stays")
	}
	if !fx.branchExistsOnOrigin(t, "feature/1184-view-states") {
		t.Fatal("another closed pull request's branch went")
	}
}

func TestDiscardOnlyDeletesAClosedPullRequestsBranch(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true, lean: true})
	plan, err := fx.r.PlanBranches(fx.dir)
	if err != nil {
		t.Fatal(err)
	}
	head := rowOf(t, plan, "evidence/2375").Head
	res, err := fx.r.DiscardClosedBranch(BranchesDiscardRequest{Dir: fx.dir, Name: "evidence/2375", Heads: []string{head}})
	if err != nil || res.Failed != 1 || errorCode(t, res, nil) != "mission.branches.kept" {
		t.Fatalf("a resource branch is not a closed pull request's: %+v, %v", res, err)
	}
	res, err = fx.r.DiscardClosedBranch(BranchesDiscardRequest{Dir: fx.dir, Name: "develop", Heads: []string{headOf(t, fx.dir, "develop")}})
	if err != nil || res.Failed != 1 || len(res.Deleted) != 0 {
		t.Fatalf("a main branch: %+v, %v", res, err)
	}
	if !fx.branchExistsOnOrigin(t, "evidence/2375") || !fx.branchExistsOnOrigin(t, "develop") {
		t.Fatal("a branch that is not a closed pull request's went")
	}
	if _, err := fx.r.DiscardClosedBranch(BranchesDiscardRequest{Dir: fx.dir, Name: "feature/none", Heads: nil}); errorCodeOf(err) != "mission.branches.gone" {
		t.Fatalf("no such branch: %v", err)
	}
	if _, err := fx.r.DiscardClosedBranch(BranchesDiscardRequest{Dir: fx.dir, Name: "-D", Heads: nil}); err == nil {
		t.Fatal("an option is not a branch name")
	}
}
