// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agenthandoff"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// #2270, FR-REV-022 AC23: Resume on an Upcoming ticket whose sub-agent stopped without a pull request. Synthetic agent
// states and tickets only.

func (f *leadFixture) upcomingResume() RestartResult {
	f.t.Helper()
	res, err := f.r.ResumeUpcoming(context.Background(), UpcomingResumeRequest{Dir: f.dir, Branch: "feature/9-fix-x", Ticket: 9,
		Title: "Fix x", Ahead: 3, Base: "develop"})
	if err != nil {
		f.t.Fatalf("resume: %v", err)
	}
	return res
}

func TestUpcomingResumeHandsTheStoppedSubagentToItsLead(t *testing.T) {
	t.Parallel()
	for _, state := range []string{companion.SubagentDone, companion.SubagentQuiet} {
		f := makeLeadFixture(t)
		f.arthurRuns()
		f.arthurRunsIn(f.runs)
		f.index(subagentOn("/w/agent-9", state))
		res := f.upcomingResume()
		if res.Status != RestartSent || !res.Lead || !res.Subagent || res.BlockId != "lead-block" || res.FirstName != "Arthur" ||
			res.Worktree != realOf("/w/agent-9") {
			t.Fatalf("%s: %+v", state, res)
		}
		f.nothingStarted()
		sent := f.sentRequests()
		if len(sent) != 1 || sent[0].ToBlockId != "lead-block" || !strings.HasPrefix(sent[0].Key, "upcomingresume|") {
			t.Fatalf("%s: one keyed request to the lead: %+v", state, sent)
		}
		brief := sent[0].Goal + "\n" + sent[0].Context + "\n" + sent[0].Closing
		for _, part := range []string{"a1b2c3d4e5f6", "SendMessage", "ticket #9", "feature/9-fix-x", realOf("/w/agent-9"),
			"never in a second one", "draft pull request", "push", "never merge", "Commits ahead when asked: 3", "\"Fix x\""} {
			if !strings.Contains(brief, part) {
				t.Errorf("%s: the brief misses %q:\n%s", state, part, brief)
			}
		}
		if strings.Contains(sent[0].Goal, "Fix x") || strings.Contains(sent[0].Goal, "#9 fix x") {
			t.Errorf("%s: the typed goal quotes no ticket or task words: %q", state, sent[0].Goal)
		}
	}
}

func TestUpcomingResumeSendsNothingTwiceWhilePending(t *testing.T) {
	t.Parallel()
	f := makeLeadFixture(t)
	f.arthurRuns()
	f.arthurRunsIn(f.runs)
	f.sendOut.Status = agenthandoff.StatusQueued
	f.index(subagentOn("/w/agent-9", companion.SubagentDone))
	if res := f.upcomingResume(); res.Status != RestartQueued {
		t.Fatalf("first: %+v", res)
	}
	again := f.upcomingResume()
	if again.Status != RestartBusy || again.Reason != RestartReasonAlreadyHanded || again.FirstName != "Arthur" {
		t.Fatalf("second click: %+v", again)
	}
	if n := len(f.sentRequests()); n != 1 {
		t.Fatalf("one brief only, got %d", n)
	}

	// Past the window, still queued for the lead's prompt: still handled.
	var lock sync.Mutex
	now := time.UnixMilli(5000)
	f.r.env.Now = func() time.Time {
		lock.Lock()
		defer lock.Unlock()
		return now
	}
	queued := true
	f.r.env.HandoffQueued = func(blockId string) bool { return queued && blockId == "lead-block" }
	lock.Lock()
	now = now.Add(handedWindow + time.Second)
	lock.Unlock()
	if res := f.upcomingResume(); res.Reason != RestartReasonAlreadyHanded {
		t.Fatalf("still queued: %+v", res)
	}
	// Out of the queue and the lead idle: a new click sends again.
	queued = false
	if res := f.upcomingResume(); res.Status != RestartQueued || len(f.sentRequests()) != 2 {
		t.Fatalf("after the queue: %+v, sent %d", res, len(f.sentRequests()))
	}
}

func TestUpcomingResumeLeavesAWorkingSubagent(t *testing.T) {
	t.Parallel()
	f := makeLeadFixture(t)
	f.arthurRuns()
	f.arthurRunsIn(f.runs)
	f.index(subagentOn("/w/agent-9", companion.SubagentRunning))
	res := f.upcomingResume()
	if res.Status != RestartBusy || res.Reason != RestartReasonSubagentBusy {
		t.Fatalf("result: %+v", res)
	}
	if len(f.sentRequests()) != 0 {
		t.Fatal("nothing is sent while the sub-agent works")
	}
}

func TestUpcomingResumeWithoutARunningLeadSendsNothing(t *testing.T) {
	t.Parallel()
	f := makeLeadFixture(t)
	f.index(subagentOn("/w/agent-9", companion.SubagentDone))
	res := f.upcomingResume()
	if res.Status != RestartFailed || res.Reason != RestartReasonNothingToResume {
		t.Fatalf("lead gone (the index says so): %+v", res)
	}
	// The lead's terminal still runs an agent but the handoffs cannot reach it.
	f.arthurRunsIn(f.runs)
	res = f.upcomingResume()
	if res.Status != RestartFailed || res.Reason != RestartReasonLeadNotRunning || !strings.Contains(res.Message, "Arthur") {
		t.Fatalf("lead not reachable: %+v", res)
	}
	if len(f.sentRequests()) != 0 {
		t.Fatal("nothing is sent")
	}
	f.nothingStarted()
}

// squashMergedGone merges feature/9-fix-x into develop by squash on origin, as GitHub does, deletes it there and prunes
// the project: only its local branch is left, its upstream gone. The gh fake answers the head lookup with pull request
// #52, merged with the branch's head.
func (f *leadFixture) squashMergedGone() *[]string {
	f.t.Helper()
	f.git(f.dir, "fetch", "--quiet", "origin")
	f.git(f.dir, "branch", "--quiet", "--track", "feature/9-fix-x", "origin/feature/9-fix-x")
	other := filepath.Join(f.root, "author")
	f.git(other, "checkout", "--quiet", "develop")
	f.git(other, "merge", "--quiet", "--squash", "feature/9-fix-x")
	f.git(other, "commit", "--quiet", "-m", "fix(#9): x (#52)")
	f.git(other, "push", "--quiet", "origin", "develop")
	f.git(other, "push", "--quiet", "origin", "--delete", "feature/9-fix-x")
	f.git(f.dir, "fetch", "--quiet", "--prune", "origin")
	if track := f.git(f.dir, "for-each-ref", "--format=%(upstream:track)", "refs/heads/feature/9-fix-x"); !strings.Contains(track, "gone") {
		f.t.Fatalf("the fixture's upstream is gone: %q", track)
	}
	var lock sync.Mutex
	calls := &[]string{}
	f.r.env.Gh = func(ctx context.Context, dir string, args ...string) ([]byte, error) {
		lock.Lock()
		defer lock.Unlock()
		joined := strings.Join(args, " ")
		*calls = append(*calls, joined)
		if !strings.Contains(joined, "pullRequests(headRefName:") || !strings.Contains(joined, "h0=feature/9-fix-x") {
			return nil, fmt.Errorf("unexpected gh %s", joined)
		}
		return []byte(`{"data":{"repository":{"b0":{"nodes":[{"number":52,"title":"Fix x","url":"https://github.com/acme/app/pull/52",` +
			`"state":"MERGED","headRefName":"feature/9-fix-x","headRefOid":"` + f.headOid + `","isCrossRepository":false,` +
			`"mergedAt":"2026-12-18T20:00:00Z","closedAt":"2026-12-18T20:00:00Z"}]}}}}`), nil
	}
	return calls
}

// #2962: the card came from an answer that did not know the pull request had merged: Resume looks the branch up in
// every state, and a squash-merged branch, its remote deleted, is merged, to clean up: nothing is sent.
func TestUpcomingResumeRefusesASquashMergedBranch(t *testing.T) {
	t.Parallel()
	f := makeLeadFixture(t)
	f.arthurRuns()
	f.arthurRunsIn(f.runs)
	f.index(subagentOn("/w/agent-9", companion.SubagentDone))
	calls := f.squashMergedGone()
	res := f.upcomingResume()
	if res.Status != RestartFailed || res.Reason != RestartReasonBranchMerged || res.MessageText == nil ||
		res.MessageText.Code != "review.resumemerged" || res.MessageText.Vars["pr"] != "52" || !strings.Contains(res.Message, "#52") {
		t.Fatalf("merged, to clean up: %+v", res)
	}
	if len(f.sentRequests()) != 0 || len(*calls) != 1 {
		t.Fatalf("nothing is sent (sent %d, gh %v)", len(f.sentRequests()), *calls)
	}
	f.nothingStarted()
}

// #2962: commits after the merged head are follow-up work: Resume goes through, and the brief names the merged pull
// request instead of saying none exists.
func TestUpcomingResumeBriefNamesTheMergedPr(t *testing.T) {
	t.Parallel()
	f := makeLeadFixture(t)
	f.arthurRuns()
	f.arthurRunsIn(f.runs)
	f.index(subagentOn("/w/agent-9", companion.SubagentDone))
	f.squashMergedGone()
	tree := filepath.Join(f.root, "follow-up")
	f.git(f.dir, "worktree", "add", "--quiet", tree, "feature/9-fix-x")
	f.write(tree, "c.txt", "after\n")
	f.git(tree, "add", "c.txt")
	f.git(tree, "commit", "--quiet", "-m", "fix(#9): follow-up")
	res := f.upcomingResume()
	if res.Status != RestartSent {
		t.Fatalf("follow-up work is resumed: %+v", res)
	}
	sent := f.sentRequests()
	if len(sent) != 1 {
		t.Fatalf("one brief: %+v", sent)
	}
	if !strings.Contains(sent[0].Context, "Pull request #52 of this branch is merged; the 1 commits after its head") ||
		strings.Contains(sent[0].Context, "No pull request is open") {
		t.Fatalf("the brief names the merged pull request:\n%s", sent[0].Context)
	}
}

func TestUpcomingResumeRequestIsChecked(t *testing.T) {
	t.Parallel()
	f := makeLeadFixture(t)
	for _, req := range []UpcomingResumeRequest{
		{Dir: "relative", Branch: "feature/9-x"},
		{Dir: f.dir, Branch: "-bad"},
		{Dir: f.dir, Branch: "feature/9-x", Base: "..bad"},
		{Dir: f.dir, Branch: "feature/9-x", Ahead: -1},
	} {
		if _, err := f.r.ResumeUpcoming(context.Background(), req); err == nil {
			t.Errorf("%+v: refused", req)
		}
	}
}
