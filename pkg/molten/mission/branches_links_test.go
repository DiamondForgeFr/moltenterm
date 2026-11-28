// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"reflect"
	"strings"
	"testing"
)

func movesOf(pairs ...string) []resourceMove {
	var rtn []resourceMove
	for i := 0; i+1 < len(pairs); i += 2 {
		rtn = append(rtn, resourceMove{from: pairs[i], to: pairs[i+1]})
	}
	return rtn
}

func TestRewriteLinksPointsEachFileAtItsNewPlace(t *testing.T) {
	t.Parallel()
	rules := rewriteRules("acme/widgets", "screenshots/pr-2389", movesOf(
		"pr-2389/acme.png", "2389/acme.png",
		"pr-2389/with space.png", "2389/with space.png",
		"pr-2389/mockup.html", "mockups/2389/mockup.html"))
	for _, c := range []struct {
		name string
		text string
		want string
		n    int
	}{
		{"raw address", "![a](https://raw.githubusercontent.com/acme/widgets/screenshots/pr-2389/pr-2389/acme.png)",
			"![a](https://raw.githubusercontent.com/acme/widgets/pr-assets/2389/acme.png)", 1},
		{"blob address with its query", "[a](https://github.com/acme/widgets/blob/screenshots/pr-2389/pr-2389/acme.png?raw=true)",
			"[a](https://github.com/acme/widgets/blob/pr-assets/2389/acme.png?raw=true)", 1},
		{"raw address on refs/heads, host and repository in other case", "https://Raw.GithubUserContent.com/ACME/Widgets/refs/heads/screenshots/pr-2389/pr-2389/acme.png",
			"https://Raw.GithubUserContent.com/ACME/Widgets/refs/heads/pr-assets/2389/acme.png", 1},
		{"escaped path", "![a](https://raw.githubusercontent.com/acme/widgets/screenshots/pr-2389/pr-2389/with%20space.png)",
			"![a](https://raw.githubusercontent.com/acme/widgets/pr-assets/2389/with%20space.png)", 1},
		{"a mockup goes under mockups", "https://github.com/acme/widgets/blob/screenshots/pr-2389/pr-2389/mockup.html",
			"https://github.com/acme/widgets/blob/pr-assets/mockups/2389/mockup.html", 1},
		{"a sentence's full stop is not the address", "See https://github.com/acme/widgets/blob/screenshots/pr-2389/pr-2389/acme.png.",
			"See https://github.com/acme/widgets/blob/pr-assets/2389/acme.png.", 1},
		{"two links", "https://github.com/acme/widgets/raw/screenshots/pr-2389/pr-2389/acme.png and https://raw.githubusercontent.com/acme/widgets/screenshots/pr-2389/pr-2389/acme.png",
			"https://github.com/acme/widgets/raw/pr-assets/2389/acme.png and https://raw.githubusercontent.com/acme/widgets/pr-assets/2389/acme.png", 2},
		{"another file of the same name is another file", "https://github.com/acme/widgets/blob/screenshots/pr-2389/pr-2389/acme.png2", "", 0},
		{"another extension", "https://github.com/acme/widgets/blob/screenshots/pr-2389/pr-2389/acme.png.bak", "", 0},
		{"another branch", "https://github.com/acme/widgets/blob/screenshots/pr-2389-more/pr-2389/acme.png", "", 0},
		{"another repository", "https://github.com/other/widgets/blob/screenshots/pr-2389/pr-2389/acme.png", "", 0},
		{"a file the branch does not hold", "https://github.com/acme/widgets/blob/screenshots/pr-2389/pr-2389/other.png", "", 0},
		{"the branch itself", "https://github.com/acme/widgets/tree/screenshots/pr-2389", "", 0},
		{"no link", "screenshots/pr-2389/pr-2389/acme.png", "", 0},
	} {
		got, n := rewriteLinks(c.text, rules)
		want := c.want
		if c.n == 0 {
			want = c.text
		}
		if got != want || n != c.n {
			t.Errorf("%s:\n got %q (%d)\nwant %q (%d)", c.name, got, n, want, c.n)
		}
	}
}

func TestLinksToBranchSeesWhatARewriteCannotMap(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		text string
		want bool
	}{
		{"https://github.com/acme/widgets/tree/screenshots/pr-2389", true},
		{"https://github.com/acme/widgets/tree/screenshots/pr-2389/pr-2389", true},
		{"[x](https://github.com/acme/widgets/tree/screenshots/pr-2389)", true},
		{"see https://github.com/acme/widgets/tree/screenshots/pr-2389.", true},
		{"https://github.com/acme/widgets/blob/screenshots/pr-2389/README.md#intro", true},
		{"https://raw.githubusercontent.com/acme/widgets/screenshots/pr-2389/pr-2389/acme.png", true},
		{"https://raw.githubusercontent.com/acme/widgets/refs/heads/screenshots/pr-2389/x.png", true},
		{"https://media.githubusercontent.com/media/acme/widgets/screenshots/pr-2389/x.png", true},
		{"HTTPS://GITHUB.COM/ACME/WIDGETS/BLOB/SCREENSHOTS/PR-2389/x.png", true},
		{"https://github.com/acme/widgets/blob/pr-assets/2389/acme.png", false},
		{"https://github.com/acme/widgets/blob/pr-assets/screenshots/pr-2389/x.png", false},
		{"https://github.com/acme/widgets/tree/screenshots/pr-2389-more", false},
		{"https://github.com/acme/widgets/tree/screenshots/pr-23890/x.png", false},
		{"https://github.com/other/widgets/tree/screenshots/pr-2389", false},
		{"the branch screenshots/pr-2389 holds them", false},
		{"", false},
	} {
		if got := linksToBranch(c.text, "acme/widgets", "screenshots/pr-2389"); got != c.want {
			t.Errorf("%q: got %v, want %v", c.text, got, c.want)
		}
	}
}

func TestLinkFilterQuotesTheNamesAndKeepsWhatMentionsThem(t *testing.T) {
	t.Parallel()
	filter := linkFilter([]string{"Screenshots/PR-2389", "evidence/2375"})
	if !strings.Contains(filter, `["screenshots/pr-2389","evidence/2375"]`) {
		t.Fatalf("filter: %s", filter)
	}
	if !strings.HasPrefix(filter, ".[] | select(") || strings.Contains(filter, "|=") {
		t.Fatalf("a filter only selects, it never edits: %s", filter)
	}
}

func TestParseLinkHitsReadsGhsStreamOfObjects(t *testing.T) {
	t.Parallel()
	hits, err := parseLinkHits([]byte(`{"kind":"issue","id":5,"number":5,"url":"u5","body":"a\nb"}` + "\n" + `{"kind":"comment","id":9,"number":5,"url":"u9","body":"c"}` + "\n"))
	want := []linkHit{{Kind: "issue", Id: 5, Number: 5, Url: "u5", Body: "a\nb"}, {Kind: "comment", Id: 9, Number: 5, Url: "u9", Body: "c"}}
	if err != nil || !reflect.DeepEqual(hits, want) {
		t.Fatalf("%+v, %v", hits, err)
	}
	if hits, err := parseLinkHits(nil); err != nil || len(hits) != 0 {
		t.Fatalf("an empty answer holds no hit: %+v, %v", hits, err)
	}
	if _, err := parseLinkHits([]byte(`{"kind":`)); err == nil {
		t.Fatal("a cut answer is no answer")
	}
}

func TestEditEndpointsAreTheKindsOwn(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		hit  linkHit
		want string
	}{
		{linkHit{Kind: linkKindIssue, Id: 2391, Number: 2391}, "repos/acme/widgets/issues/2391"},
		{linkHit{Kind: linkKindComment, Id: 7001, Number: 2389}, "repos/acme/widgets/issues/comments/7001"},
		{linkHit{Kind: linkKindReview, Id: 8001, Number: 2391}, "repos/acme/widgets/pulls/comments/8001"},
	} {
		if got := editEndpoint("acme/widgets", c.hit); got != c.want {
			t.Errorf("%+v: %s", c.hit, got)
		}
	}
}

func TestParseRawDiffAndLsTreeNameOnlyAddedFiles(t *testing.T) {
	t.Parallel()
	diff := ":000000 100644 0000000000000000000000000000000000000000 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa A\x00a.png\x00" +
		":100644 100644 bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb cccccccccccccccccccccccccccccccccccccccc M\x00b.png\x00"
	got := parseRawDiff(diff)
	want := []rawEntry{{path: "a.png", mode: "100644", oid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", added: true},
		{path: "b.png", mode: "100644", oid: "cccccccccccccccccccccccccccccccccccccccc", added: false}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("raw diff: %+v", got)
	}
	tree := "100644 blob aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\tdir/a b.png\x00160000 commit bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\tsub\x00"
	got = parseLsTree(tree)
	want = []rawEntry{{path: "dir/a b.png", mode: "100644", oid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", added: true},
		{path: "sub", mode: "160000", oid: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", added: false}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("ls-tree: %+v", got)
	}
	if got := parseRawDiff(":garbage\x00x\x00"); len(got) != 1 || got[0].added {
		t.Fatalf("an unreadable entry never counts as a resource: %+v", got)
	}
}
