// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/forecast"
)

// #2953: Validate on a single PR reads the stacking facts the group merge reads (the Reviews forecast). A PR built on
// an open PR is not merged alone: the plan names the base and holds the merge; a base merged or closed since holds
// nothing.

const stackedBase = 6

func stackedBasePr(state string) []byte {
	out, _ := json.Marshal(map[string]any{
		"number": stackedBase, "title": "The base", "url": "https://github.com/owner/name/pull/6", "state": state,
		"headRefName": "feature/6-base", "baseRefName": "develop", "headRefOid": oidB,
	})
	return out
}

// stackedMerger: #7 (head oidA) is built on #6 as the forecast saw it; GitHub has #6 in baseState.
func stackedMerger(t *testing.T, baseState string) (*Merger, *fakeGh, string) {
	t.Helper()
	gh := &fakeGh{views: []fakePr{cleanPr()}}
	run := func(ctx context.Context, dir string, args ...string) ([]byte, error) {
		if len(args) >= 3 && args[0] == "pr" && args[1] == "view" && args[2] == "6" {
			return stackedBasePr(baseState), nil
		}
		return gh.run(ctx, dir, args...)
	}
	dir := t.TempDir()
	m := MakeMerger(MakeStore(dir), run, nil)
	m.pollEvery = time.Millisecond
	m.stackedOn = func(d string, number int, head string) []int {
		if number == testKey.Number && head == oidA {
			return []int{stackedBase}
		}
		return nil
	}
	return m, gh, dir
}

func TestMergePlanHoldsAPrStackedOnAnOpenOne(t *testing.T) {
	t.Parallel()
	m, gh, dir := stackedMerger(t, "OPEN")
	plan, err := m.Plan(context.Background(), planReq(dir))
	if err != nil {
		t.Fatal(err)
	}
	if plan.CanMerge || plan.CanQueue {
		t.Fatalf("a PR stacked on an open one must not merge alone, nor join the queue alone: %+v", plan)
	}
	check := checkOf(plan, CheckIdStacked)
	if check.State != CheckFail || check.Code != CheckCodeStacked || !slices.Equal(check.Names, []string{"6"}) || check.Base != "develop" {
		t.Errorf("the stacked check names the base: %+v", check)
	}
	if len(plan.Stacked) != 1 || plan.Stacked[0] != (StackedPr{Number: 6, Title: "The base", Url: "https://github.com/owner/name/pull/6",
		HeadRef: "feature/6-base", BaseRef: "develop", HeadOid: oidB}) {
		t.Errorf("the plan describes the base to open it: %+v", plan.Stacked)
	}
	if _, err := m.Merge(MergeRequest{PrKey: testKey, PlanId: plan.Id}); err == nil || !strings.Contains(err.Error(), MergeErrBlocked) {
		t.Fatalf("merging alone is refused: %v", err)
	}
	if len(gh.writes()) != 0 {
		t.Fatalf("nothing is sent to GitHub: %v", gh.writes())
	}
}

func TestMergePlanIsFreeOnceTheBaseIsNoLongerOpen(t *testing.T) {
	t.Parallel()
	for _, state := range []string{"MERGED", "CLOSED"} {
		m, _, dir := stackedMerger(t, state)
		plan, err := m.Plan(context.Background(), planReq(dir))
		if err != nil {
			t.Fatal(err)
		}
		if !plan.CanMerge || len(plan.Stacked) != 0 || checkOf(plan, CheckIdStacked).Id != "" {
			t.Errorf("a base %s holds the plan: %+v", state, plan)
		}
	}
}

// The facts are the forecast's last answer, for the PR's current head only: never computed again by Validate.
func TestForecasterStackedOnReadsTheLastAnswerForTheHead(t *testing.T) {
	t.Parallel()
	f := MakeForecaster(ForecastEnv{})
	dir := t.TempDir()
	if got := f.StackedOn(dir, 7, oidA); got != nil {
		t.Fatalf("no forecast yet says nothing: %v", got)
	}
	f.states[dir] = &forecastState{answer: Forecast{Dir: dir, State: ForecastStateReady, Rows: []forecast.Row{
		{Number: 7, HeadOid: oidA, Stacked: []int{6}},
		{Number: 8, HeadOid: oidC},
	}}}
	if got := f.StackedOn(dir, 7, oidA); !slices.Equal(got, []int{6}) {
		t.Errorf("#7 at its head is built on %v, want [6]", got)
	}
	if got := f.StackedOn(dir, 7, oidB); got != nil {
		t.Errorf("a forecast of another head says nothing of this one: %v", got)
	}
	if got := f.StackedOn(dir, 8, oidC); got != nil {
		t.Errorf("#8 is built on nothing: %v", got)
	}
	f.states[dir].answer.State = ForecastStateFailed
	if got := f.StackedOn(dir, 7, oidA); got != nil {
		t.Errorf("a failed forecast says nothing: %v", got)
	}
}

// A stacked stop whose base was closed without a merge says so (Code closed): Try again would never clear it.
func TestBatchStopsAPrStackedOnAClosedBaseAsClosed(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, func(prs map[int]*hubPr) { prs[1].state = "CLOSED" })
	f.stackOn(4, 1)
	four := f.prs[4]
	four.On = []int{1}
	f.startWith("merge", four)
	got := itemOf(f.waitEnd(), 4)
	if got.State != BatchItemStopped || got.Reason != BatchReasonStacked || got.Code != BatchStackedClosed || !slices.Equal(got.Names, []string{"1"}) {
		t.Fatalf("#4 ended %s (%s %s %v), want stopped as stacked on #1, closed", got.State, got.Reason, got.Code, got.Names)
	}
	if len(f.hub.merged()) != 0 {
		t.Errorf("nothing merges: %v", f.hub.merged())
	}
}

// A base still open keeps the plain stacked stop, whose Try again clears once it is merged.
func TestBatchStopsAPrStackedOnAnOpenBaseWithoutTheClosedCode(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, nil)
	f.stackOn(4, 1)
	four := f.prs[4]
	four.On = []int{1}
	f.startWith("merge", four)
	if got := itemOf(f.waitEnd(), 4); got.Reason != BatchReasonStacked || got.Code != "" {
		t.Fatalf("#4 ended %s (%s %q), want stacked with no code", got.State, got.Reason, got.Code)
	}
}

// The agent's way out of a closed base: a rebase that keeps only the PR's own commits, sent although the PR does not
// conflict.
func TestRebaseOffAClosedBaseIsSentWithoutAConflict(t *testing.T) {
	t.Parallel()
	clean := conflicting()
	clean.mergeable, clean.mergeState = "MERGEABLE", "CLEAN"
	f := makeGuardFixture(t, clean)
	req := f.rebaseRequest(false)
	req.Unstack = 8
	res, err := f.r.AskRebase(context.Background(), req)
	if err != nil || res.Status != RestartSent {
		t.Fatalf("result: %+v %v", res, err)
	}
	line := f.typedLines()[res.BlockId]
	for _, part := range []string{"PR #9", "built on PR #8, closed without a merge", "leaving #8's out", "git rebase --onto",
		"never merge develop into the branch", "--force-with-lease", res.BriefPath} {
		if !strings.Contains(line, part) {
			t.Errorf("the prompt misses %q: %s", part, line)
		}
	}
	if len(line) > 600 {
		t.Errorf("the prompt must fit the guarded typing path (%d chars)", len(line))
	}
	brief := readText(t, res.BriefPath)
	for _, part := range []string{"closed without a merge", "gh pr view 8 --repo " + req.Repo + " --json headRefOid", "git rebase --onto origin/develop",
		"stop to ask the developer", "git push --force-with-lease"} {
		if !strings.Contains(brief, part) {
			t.Errorf("the brief misses %q:\n%s", part, brief)
		}
	}
	if strings.Contains(brief, "`git rebase origin/develop`") {
		t.Errorf("a plain rebase would keep #8's commits:\n%s", brief)
	}
}
