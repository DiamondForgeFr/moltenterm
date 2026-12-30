// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"reflect"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenthandoff"
	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// The lines this package has typed say what they are (FR-CONV-007, AC-5): the description reaches the typing path and the
// command that starts an agent, whichever way the line takes.

// abouts is what the typing path and the opened terminals were told of their lines, in order.
func (f *restartFixture) abouts() func() []agentrequest.Request {
	var seen []agentrequest.Request
	note := func(ctx context.Context) {
		req, _ := agentrequest.From(ctx)
		seen = append(seen, req)
	}
	typePrompt, openTerminal := f.r.env.TypePrompt, f.r.env.OpenTerminal
	f.r.env.TypePrompt = func(ctx context.Context, blockId string, line string) RestartTypeOutcome {
		note(ctx)
		return typePrompt(ctx, blockId, line)
	}
	f.r.env.OpenTerminal = func(ctx context.Context, tabId string, after string, meta waveobj.MetaMapType, line string) (string, error) {
		note(ctx)
		return openTerminal(ctx, tabId, after, meta, line)
	}
	return func() []agentrequest.Request { return seen }
}

func (f *restartFixture) idleAgent() {
	tree := f.agentTreeOnBranch()
	f.terms[realOf(tree)] = []mission.WorktreeTerminal{{BlockId: "agent-term"}}
	f.runs["agent-term"] = molten.AgentRunInfo{Agent: molten.AgentIdClaude, Running: true, State: molten.AgentStateIdle, FirstName: "Bruno"}
}

func wantAbout(t *testing.T, seen []agentrequest.Request, kind string, params map[string]string, brief string, outcome string) agentrequest.Request {
	t.Helper()
	if len(seen) != 1 {
		t.Fatalf("one line was described, got %+v", seen)
	}
	got := seen[0]
	if got.Kind != kind || !reflect.DeepEqual(got.Params, params) || !got.Click || got.BriefPath != brief || got.OutcomePath != outcome {
		t.Fatalf("the line is described as %+v", got)
	}
	return got
}

func TestTheAgentOnTheBranchIsToldWhatItsLineIs(t *testing.T) {
	t.Parallel()
	pr := map[string]string{"pr": "9"}
	t.Run("a pull request to finish", func(t *testing.T) {
		t.Parallel()
		f := makeRestartFixture(t)
		f.idleAgent()
		seen := f.abouts()
		res := f.askFinish(f.finishRequest(false))
		got := wantAbout(t, seen(), agentrequest.KindPrResume, pr, res.BriefPath, "")
		want := []agentrequest.Left{{Kind: agentrequest.LeftConflicts, Name: "develop"}, {Kind: agentrequest.LeftChecks, Name: "build"},
			{Kind: agentrequest.LeftChecks, Name: "lint rm -rf /"}, {Kind: agentrequest.LeftChanges}}
		if !reflect.DeepEqual(got.Whole.Left, want) || got.Marks[0] != (agentrequest.Mark{Kind: agentrequest.MarkPr, Label: "#9", Title: "Fix x"}) {
			t.Fatalf("what is left is %+v, the marks %+v", got.Whole.Left, got.Marks)
		}
	})
	t.Run("a new agent on it", func(t *testing.T) {
		t.Parallel()
		f := makeRestartFixture(t)
		seen := f.abouts()
		res := f.askFinish(f.finishRequest(true))
		wantAbout(t, seen(), agentrequest.KindPrResume, pr, res.BriefPath, "")
	})
	t.Run("a review round to apply", func(t *testing.T) {
		t.Parallel()
		f := makeRestartFixture(t)
		f.publishRound()
		seen := f.abouts()
		res := f.restart()
		wantAbout(t, seen(), agentrequest.KindReviewRound, map[string]string{"pr": "9", "round": "1"}, res.BriefPath, "")
	})
	t.Run("a check to repair, with its outcome line", func(t *testing.T) {
		t.Parallel()
		f := makeRestartFixture(t)
		f.idleAgent()
		seen := f.abouts()
		res, err := f.r.AskInvestigate(context.Background(), f.investigateRequest(false))
		if err != nil {
			t.Fatal(err)
		}
		got := wantAbout(t, seen(), agentrequest.KindChecks, pr, res.BriefPath, investigateOutcomePath(res.BriefPath))
		if !reflect.DeepEqual(got.Whole.Left, []agentrequest.Left{{Kind: agentrequest.LeftChecks, Name: "Backend"}}) {
			t.Fatalf("what is left is %+v", got.Whole.Left)
		}
	})
}

func TestTheLeadIsToldWhatItsLineIs(t *testing.T) {
	t.Parallel()
	f := makeLeadFixture(t)
	f.arthurRuns()
	sendLead := f.r.env.SendLead
	var got agentrequest.Request
	f.r.env.SendLead = func(ctx context.Context, req agenthandoff.AppRequest) (agenthandoff.AppSent, error) {
		got, _ = agentrequest.From(ctx)
		return sendLead(ctx, req)
	}
	f.askFinish(f.leadRequest())
	if got.Kind != agentrequest.KindPrResume || !got.Click || got.Params["pr"] != "9" {
		t.Fatalf("the lead's line is described as %+v", got)
	}
}

// What MoltenTerm asks by itself says no click asked for it.
func TestWhatNobodyClickedSaysSo(t *testing.T) {
	t.Parallel()
	rebase := RebaseRequest{PrKey: PrKey{Repo: restartRepo, Number: 9}, Title: "Fix x", HeadRef: "feature/9-fix-x", BaseRef: "develop"}
	security := rebase
	security.security = &securityRebase{fixPr: 49, ids: "GHSA-1"}
	tests := []struct {
		name  string
		got   agentrequest.Request
		kind  string
		click bool
	}{
		{"a branch to update, on a click", aboutRebase(rebase), agentrequest.KindRebase, true},
		{"a branch to update after a security fix", aboutRebase(security), agentrequest.KindRebaseSecurity, false},
		{"a conflict in the merge queue", aboutBatch(BatchItem{BatchPr: BatchPr{Number: 9}}, "develop"), agentrequest.KindRebaseBatch, false},
		{"a straight line the developer asked for", aboutBatch(BatchItem{BatchPr: BatchPr{Number: 9, Linear: true}}, "develop"), agentrequest.KindRebaseBatch, true},
		{"a security fix MoltenTerm started", aboutSecurityFix(12, 2, "/data/b.md", false), agentrequest.KindSecurityFix, false},
		{"more alerts for a fix", aboutSecurityMore([]string{"GHSA-1", "GHSA-2"}), agentrequest.KindSecurityMore, false},
		{"a ticket from the queue", aboutQueued(agentqueue.Launch{Ticket: 48}), agentrequest.KindTicket, false},
		{"a ticket the developer started", aboutQueued(agentqueue.Launch{Ticket: 48, ByHand: true}), agentrequest.KindTicket, true},
		{"a worktree to remove", aboutLeftover(LeftoverAskRequest{Number: 9}), agentrequest.KindWorktree, true},
	}
	for _, tt := range tests {
		if tt.got.Kind != tt.kind || tt.got.Click != tt.click {
			t.Errorf("%s: %+v", tt.name, tt.got)
		}
	}
	if got := aboutRebase(security); got.Params["fix"] != "49" || got.Marks[1].Kind != agentrequest.MarkSecurity {
		t.Errorf("the security fix is not named: %+v", got)
	}
}

// Failed checks alone are a repair; with anything else, everything that blocks the pull request is named.
func TestWhatBlocksAPullRequest(t *testing.T) {
	t.Parallel()
	req := InvestigateRequest{PrKey: PrKey{Repo: restartRepo, Number: 9}, HeadRef: "feature/9-fix-x", BaseRef: "develop"}
	checks := []InvestigateCheck{{Name: "Tests"}}
	if got := aboutInvestigate(req, blockers{remote: checks}); got.Kind != agentrequest.KindChecks {
		t.Fatalf("failed checks alone are %+v", got)
	}
	got := aboutInvestigate(req, blockers{remote: checks, rebase: InvestigateMergeBehind, noReport: true, changesRequested: true, localMissing: true})
	want := []agentrequest.Left{{Kind: agentrequest.LeftBehind, Name: "develop"}, {Kind: agentrequest.LeftChecks, Name: "Tests"},
		{Kind: agentrequest.LeftLocalCi}, {Kind: agentrequest.LeftReport}, {Kind: agentrequest.LeftChanges}}
	if got.Kind != agentrequest.KindUnblock || !reflect.DeepEqual(got.Whole.Left, want) {
		t.Fatalf("what blocks it is %+v", got)
	}
}
