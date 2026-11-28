// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"reflect"
	"strings"
	"testing"
)

// The plan reads every kind of branch the ticket names from one project (the fixture is slow to build, so the cases share
// it: the plan reads and changes nothing).
func TestBranchesPlanReadsResourceBranchesAndClosedPullRequests(t *testing.T) {
	t.Parallel()
	fx := makeResourceFixture(t, resourceOptions{forge: true})
	plan, err := fx.r.PlanBranches(fx.dir)
	if err != nil {
		t.Fatal(err)
	}

	t.Run("every kind of branch has its fate, and none is deleted by the plain cleaning", func(t *testing.T) {
		got := planOf(plan)
		want := map[string]string{
			"screenshots/pr-2389":                    "keep:resources",
			"origin/screenshots/pr-2389":             "keep:resources",
			"evidence/2375":                          "keep:resources",
			"origin/evidence/2375":                   "keep:resources",
			"evidence/1200":                          "keep:resources",
			"assets/pictures":                        "keep:resources",
			"assets/nonumber":                        "keep:resources",
			"design/mockups":                         "keep:resources",
			"assets/2422-comment-screenshots":        "keep:resources",
			"origin/assets/2422-comment-screenshots": "keep:resources",
			"screenshots/mixed-2400":                 "keep:content-unknown",
			"assets/2501-with-code":                  "keep:not-on-trunk",
			"assets/2502-edits-logo":                 "keep:not-on-trunk",
			"pr-assets":                              "keep:pr-assets",
			"feature/1184-view-states":               "keep:closed-pr:#1200",
			"origin/feature/1184-view-states":        "keep:closed-pr:#1200",
			"feature/1190-simple":                    "keep:closed-pr:#1210",
			"origin/feature/1190-simple":             "keep:closed-pr:#1210",
		}
		for label, fate := range want {
			if got[label] != fate {
				t.Errorf("%s: got %q, want %q", label, got[label], fate)
			}
		}
		for label, fate := range got {
			if strings.HasPrefix(fate, "delete:") {
				t.Errorf("%s would go with the plain cleaning: %s", label, fate)
			}
		}
	})

	t.Run("a resource branch names the tickets and pull requests it serves", func(t *testing.T) {
		for _, c := range []struct {
			label   string
			numbers []int
			kind    string
			files   int
		}{
			{"screenshots/pr-2389", []int{2389}, ResourceKindPr, 2},
			{"evidence/2375", []int{2375}, ResourceKindTicket, 2},
			{"evidence/1200", []int{1200}, ResourceKindPr, 1},
			{"assets/2422-comment-screenshots", []int{2422}, ResourceKindTicket, 2},
			{"assets/pictures", []int{2389}, ResourceKindTicket, 1},
			{"assets/nonumber", []int{}, "", 1},
			{"design/mockups", []int{2511, 2583}, "", 4},
		} {
			b := rowOf(t, plan, c.label)
			if !reflect.DeepEqual(b.ResourceFor, c.numbers) || b.ResourceKind != c.kind || b.ResourceFiles != c.files {
				t.Errorf("%s: serves %v (%q), %d files; want %v (%q), %d files", c.label, b.ResourceFor, b.ResourceKind, b.ResourceFiles,
					c.numbers, c.kind, c.files)
			}
			if b.Head == "" || b.Head != headOf(t, fx.dir, branchLabel(b)) {
				t.Errorf("%s: head %q is not the tip the list must confirm on", c.label, b.Head)
			}
		}
		for label, folders := range map[string][]string{
			"screenshots/pr-2389": {"2389/"},
			"evidence/2375":       {"2375/"},
			"design/mockups":      {"mockups/2511/", "mockups/2583/"},
			"assets/nonumber":     nil,
		} {
			if got := rowOf(t, plan, label).ResourceFolders; !reflect.DeepEqual(got, folders) {
				t.Errorf("%s would go to %v, want %v", label, got, folders)
			}
		}
	})

	t.Run("a branch that holds code or edits a file of the trunk is no resource branch", func(t *testing.T) {
		for _, label := range []string{"assets/2501-with-code", "assets/2502-edits-logo", "screenshots/mixed-2400"} {
			if b := rowOf(t, plan, label); b.Reason == BranchKeepResources || b.ResourceFiles != 0 {
				t.Errorf("%s is no resource branch (%s)", label, b.Reason)
			}
		}
	})

	t.Run("a closed pull request's branch names its pull request and what deleting it would lose", func(t *testing.T) {
		b := rowOf(t, plan, "origin/feature/1184-view-states")
		if b.Pr != 1200 || b.ClosedAt != "2026-05-04T10:00:00Z" || b.CommitCount != 2 || b.OutsidePr != 1 {
			t.Fatalf("closed pull request: %+v", b)
		}
		if len(b.Commits) != 2 || b.Commits[0].Subject != "fix(#1184): a commit pushed after" || b.Commits[1].Subject != "feat(#1184): the view states" {
			t.Fatalf("its commits, the newest first: %+v", b.Commits)
		}
		if b.Head != headOf(t, fx.dir, "origin/feature/1184-view-states") {
			t.Fatalf("head %s", b.Head)
		}
		simple := rowOf(t, plan, "feature/1190-simple")
		if simple.Pr != 1210 || simple.CommitCount != 1 || simple.OutsidePr != 0 {
			t.Fatalf("the merged #1211 listed under the same name is not the closed one: %+v", simple)
		}
	})

	t.Run("with no closed pull request listed a branch is only not on the trunk, and a number no pull request holds is a ticket's", func(t *testing.T) {
		fx.gh.setClosed("[]")
		again, err := fx.r.PlanBranches(fx.dir)
		if err != nil {
			t.Fatal(err)
		}
		if got := planOf(again)["feature/1190-simple"]; got != "keep:not-on-trunk" {
			t.Fatalf("feature/1190-simple: %s", got)
		}
		if b := rowOf(t, again, "evidence/1200"); b.ResourceKind != ResourceKindTicket {
			t.Fatalf("evidence/1200 serves %q", b.ResourceKind)
		}
	})
}

func TestResourceDestinations(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		mockupBranch bool
		number       int
		file         string
		want         string
		ok           bool
	}{
		{false, 2389, "pr-2389/acme.png", "2389/acme.png", true},
		{false, 2375, "after.gif", "2375/after.gif", true},
		{false, 2422, "shots/list.png", "2422/shots/list.png", true},
		{false, 0, "2511/mockup-1.png", "mockups/2511/mockup-1.png", true},
		{true, 0, "2583/screen.png", "mockups/2583/screen.png", true},
		{false, 2537, "mockup-2537.html", "mockups/2537/mockup-2537.html", true},
		{false, 2537, "page.html", "mockups/2537/page.html", true},
		{false, 2537, "Mockup-final.png", "mockups/2537/Mockup-final.png", true},
		{false, 0, "pic.png", "", false},
	} {
		got, ok := resourceDest(c.mockupBranch, c.number, c.file)
		if got != c.want || ok != c.ok {
			t.Errorf("%+v: got %q, %v", c, got, ok)
		}
	}
}

func TestResourceNumbersComeFromTheNameThenFilesThenCommits(t *testing.T) {
	t.Parallel()
	files := func(paths ...string) []resourceFile {
		var rtn []resourceFile
		for _, p := range paths {
			rtn = append(rtn, resourceFile{path: p})
		}
		return rtn
	}
	for _, c := range []struct {
		name     string
		files    []resourceFile
		subjects []string
		numbers  []int
		branch   int
	}{
		{"screenshots/pr-2389", files("pr-2389/a.png"), nil, []int{2389}, 2389},
		{"evidence/2375", files("a.gif"), nil, []int{2375}, 2375},
		{"assets/2422-comment-screenshots", files("a.png"), nil, []int{2422}, 2422},
		{"design/mockups", files("2583/a.png", "2511/a.png", "2511/b.png"), nil, []int{2511, 2583}, 0},
		{"assets/pictures", files("a.png"), []string{"chore(#2389): shots", "wip"}, []int{2389}, 2389},
		{"assets/pictures", files("a.png"), []string{"see #12 and #13"}, []int{12, 13}, 0},
		{"assets/pictures", files("a.png"), []string{"chore(#7): shots for #12"}, []int{7}, 7},
		{"assets/nonumber", files("a.png"), []string{"pictures"}, []int{}, 0},
		{"v2/shots", files("a.png"), nil, []int{}, 0},
	} {
		numbers, branch := resourceNumbers(c.name, c.files, func() []string { return c.subjects })
		if !reflect.DeepEqual(numbers, c.numbers) || branch != c.branch {
			t.Errorf("%s: got %v and %d, want %v and %d", c.name, numbers, branch, c.numbers, c.branch)
		}
	}
}

func TestResourceFoldersAndPaths(t *testing.T) {
	t.Parallel()
	moves := []resourceMove{{to: "2389/a.png"}, {to: "2389/sub/b.png"}, {to: "mockups/2511/m.html"}, {to: "mockups/2583/m.png"}}
	if got := moveFolders(moves); !reflect.DeepEqual(got, []string{"2389/", "mockups/2511/", "mockups/2583/"}) {
		t.Fatalf("folders: %v", got)
	}
	for dest, ok := range map[string]bool{
		"2389/a.png": true, "mockups/2511/a b.png": true, "2389//a.png": false, "2389/../a.png": false, "/2389/a.png": false,
		"2389/a\\b.png": false, "2389/a\nb.png": false, "2389/./a.png": false,
	} {
		if validDest(dest) != ok {
			t.Errorf("%q: valid %v, want %v", dest, !ok, ok)
		}
	}
}
