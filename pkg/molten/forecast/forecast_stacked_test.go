// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package forecast

import (
	"reflect"
	"testing"
)

// #2946: a PR whose branch is built on another PR's (its head holds the other's head) says so, for the merge order to
// put it after that one.
func TestForecastFindsStackedPrs(t *testing.T) {
	p := makeProject(t)
	six := commitOn(t, p.dir, "pr6", p.heads[4], map[string]string{"f6": "six\n"})
	seven := commitOn(t, p.dir, "pr7", six, map[string]string{"f7": "seven\n"})
	git(t, p.dir, "checkout", "-q", "main")
	in := p.input(MethodRebase)
	in.Prs = append(in.Prs, Pr{Number: 6, Branch: "pr6", HeadOid: six, Ready: true}, Pr{Number: 7, Branch: "pr7", HeadOid: seven, Ready: true})
	result := compute(t, newEngine(t), in)
	want := map[int][]int{6: {4}, 7: {4, 6}}
	for number := 1; number <= 7; number++ {
		if got := rowOf(t, result, number).Stacked; !reflect.DeepEqual(got, want[number]) {
			t.Errorf("#%d is built on %v, want %v", number, got, want[number])
		}
	}
}

// The base PR amended after the other branched from it: its current head is no longer in the other's history, but
// their shared commits still say which one is built on which.
func TestForecastFindsAPrStackedOnAnAmendedBase(t *testing.T) {
	p := makeProject(t)
	first := commitOn(t, p.dir, "pr6", p.heads[4], map[string]string{"f6": "six\n"})
	second := commitOn(t, p.dir, "pr6", "", map[string]string{"f6b": "six b\n"})
	top := commitOn(t, p.dir, "pr7", second, map[string]string{"f7": "seven\n"})
	// git commit --amend of #6's last commit: the same parent, another commit, no longer in #7.
	amended := commitOn(t, p.dir, "pr6", first, map[string]string{"f6b": "six b, amended\n"})
	// #8 is a sibling: it grew from #4 too, and shares nothing with #6 or #7 beyond #4.
	sibling := commitOn(t, p.dir, "pr8", p.heads[4], map[string]string{"f8": "eight\n"})
	git(t, p.dir, "checkout", "-q", "main")
	in := p.input(MethodRebase)
	in.Prs = append(in.Prs, Pr{Number: 6, Branch: "pr6", HeadOid: amended, Ready: true}, Pr{Number: 7, Branch: "pr7", HeadOid: top, Ready: true},
		Pr{Number: 8, Branch: "pr8", HeadOid: sibling, Ready: true})
	result := compute(t, newEngine(t), in)
	want := map[int][]int{6: {4}, 7: {4, 6}, 8: {4}}
	for number, on := range want {
		if got := rowOf(t, result, number).Stacked; !reflect.DeepEqual(got, on) {
			t.Errorf("#%d is built on %v, want %v", number, got, on)
		}
	}
}
