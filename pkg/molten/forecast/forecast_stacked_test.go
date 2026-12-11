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
