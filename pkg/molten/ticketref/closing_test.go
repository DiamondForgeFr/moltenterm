// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package ticketref

import (
	"slices"
	"testing"
)

func TestBodyClosing(t *testing.T) {
	t.Parallel()
	const repo = "acme/app"
	for _, c := range []struct {
		name string
		body string
		want []int
	}{
		{"resolves", "Resolves #7", []int{7}},
		{"every keyword and form", "close #1\ncloses #2\nclosed #3\nfix #4\nfixes #5\nfixed #6\nresolve #7\nresolved #8", []int{1, 2, 3, 4, 5, 6, 7, 8}},
		{"any case and a colon", "RESOLVES: #9 and Fixes:  #10", []int{9, 10}},
		{"inside a sentence", "This fixes #11, then closes #12.", []int{11, 12}},
		{"this repository by name", "Closes acme/app#13", []int{13}},
		{"this repository by name, any case", "Closes ACME/App#14", []int{14}},
		{"this repository by URL", "Fixes https://github.com/acme/app/issues/15", []int{15}},
		{"another repository by name", "Closes other/app#16", nil},
		{"another repository by URL", "Fixes https://github.com/other/app/issues/17", nil},
		{"part of", "Part of #18", nil},
		{"carries", "Carries the change of #19 from rc-1.2.0 to develop", nil},
		{"refs", "Refs #20", nil},
		{"not a keyword inside a word", "unresolved #21, prefixes #22, hotfix #23", nil},
		{"no number", "Fixes the build", nil},
		{"a pull request URL", "Fixes https://github.com/acme/app/pull/24", nil},
		{"an HTML comment", "<!-- Resolves #25 -->\nPart of #26", nil},
		{"a multi-line HTML comment", "<!--\nResolves #27\n-->", nil},
		{"a code span", "Write `Resolves #28` in the body", nil},
		{"a fenced block", "```\nResolves #29\n```\n~~~md\nCloses #30\n~~~", nil},
		{"after a fenced block", "```\nResolves #31\n```\nResolves #32", []int{32}},
		{"a quoted line", "> Resolves #33\n  > closes #34", nil},
		{"once each, in order", "Resolves #36\nCloses #35\nfixes #36", []int{36, 35}},
	} {
		if got := BodyClosing(c.body, repo); !slices.Equal(got, c.want) {
			t.Errorf("%s: %q gives %v, want %v", c.name, c.body, got, c.want)
		}
	}
}

func TestClosingIssues(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name string
		refs []int
		body string
		want []int
	}{
		{"GitHub's references only", []int{7, 9}, "", []int{7, 9}},
		{"the body only, as for a pull request into develop", nil, "Resolves #7", []int{7}},
		{"both name the same issue", []int{7}, "Resolves #7", []int{7}},
		{"GitHub's references first", []int{9, 0}, "Resolves #7\nCloses #9", []int{9, 7}},
		{"nothing", nil, "Part of #7", nil},
	} {
		if got := ClosingIssues(c.refs, c.body, "acme/app"); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}
