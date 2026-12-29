// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package forecast

import (
	"reflect"
	"testing"
)

// landedProject: #6 (two commits) grew from the base and reached it by a squash or a rebase merge, after the base
// moved on another file; #7 and #8 both grew from #6 (#8 with more commits of its own), and #9 is stacked on #7.
func landedProject(t *testing.T, how string) (project, Input) {
	t.Helper()
	p := makeProject(t)
	first := commitOn(t, p.dir, "pr6", p.base, map[string]string{"f6": "six\n"})
	second := commitOn(t, p.dir, "pr6", "", map[string]string{"f6b": "six b\n"})
	seven := commitOn(t, p.dir, "pr7", second, map[string]string{"f7": "seven\n"})
	commitOn(t, p.dir, "pr8", second, map[string]string{"f8": "eight\n"})
	eight := commitOn(t, p.dir, "pr8", "", map[string]string{"f8b": "eight b\n"})
	nine := commitOn(t, p.dir, "pr9", seven, map[string]string{"f9": "nine\n"})
	commitOn(t, p.dir, "main", "", map[string]string{"f5": "base moved\n"})
	switch how {
	case MethodSquash:
		commitOn(t, p.dir, "main", "", map[string]string{"f6": "six\n", "f6b": "six b\n"})
	case MethodRebase:
		git(t, p.dir, "cherry-pick", first, second)
	}
	base := git(t, p.dir, "rev-parse", "main")
	in := Input{Dir: p.dir, Base: "main", BaseOid: base, Method: how}
	in.Prs = []Pr{
		{Number: 7, Branch: "pr7", HeadOid: seven, Ready: true},
		{Number: 8, Branch: "pr8", HeadOid: eight, Ready: true},
		{Number: 9, Branch: "pr9", HeadOid: nine, Ready: true},
	}
	return p, in
}

// #2953: two PRs built on a squash-merged PR share its commits, which match no listed PR; they are not ordered one on
// the other. A PR really stacked on one of them still is.
func TestForecastIgnoresCommitsASquashMergeBroughtIn(t *testing.T) {
	t.Parallel()
	for _, how := range []string{MethodSquash, MethodRebase} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			_, in := landedProject(t, how)
			result := compute(t, newEngine(t), in)
			want := map[int][]int{7: nil, 8: nil, 9: {7}}
			for number, on := range want {
				if got := rowOf(t, result, number).Stacked; !reflect.DeepEqual(got, on) {
					t.Errorf("%s: #%d is built on %v, want %v", how, number, got, on)
				}
			}
		})
	}
}

// The base PR still open: its commits are not in the base by any content, so the stack is read as before.
func TestForecastKeepsTheStackOfAnOpenBase(t *testing.T) {
	t.Parallel()
	p, in := landedProject(t, MethodMerge)
	six := git(t, p.dir, "rev-parse", "pr6")
	in.Prs = append(in.Prs, Pr{Number: 6, Branch: "pr6", HeadOid: six, Ready: true})
	result := compute(t, newEngine(t), in)
	want := map[int][]int{6: nil, 7: {6}, 8: {6}, 9: {6, 7}}
	for number, on := range want {
		if got := rowOf(t, result, number).Stacked; !reflect.DeepEqual(got, on) {
			t.Errorf("#%d is built on %v, want %v", number, got, on)
		}
	}
}
