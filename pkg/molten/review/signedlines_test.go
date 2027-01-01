// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// What MoltenTerm asks an agent is signed by Brokk, within the line's 600 characters (AC13 of FR-BOSS-005, #2149).

const (
	longBrief = "/Users/someone/Library/Application Support/moltenterm/molten/handoffs/20270101-101200-moltenterm-to-jules-0a1b2c3d/brief.md"
	longTree  = "/Users/someone/Library/Application Support/moltenterm/molten/worktrees/shop/2149-a-branch-with-a-rather-long-name"
	longRef   = "feature/2149-a-branch-with-a-rather-long-name"
)

// The rules of a line hold even when its brief is not read: none of them is cut away by the opening.
func TestTheLinesLeaveRoomForTheirOpening(t *testing.T) {
	t.Parallel()
	key := PrKey{Repo: restartRepo, Number: 2149}
	checks := []InvestigateCheck{{Name: "Backend tests"}, {Name: "Frontend tests"}, {Name: "Perf budgets"}, {Name: "Lint"}}
	finish := FinishRequest{PrKey: key, HeadRef: longRef, BaseRef: "develop", Conflicts: true, FailedChecks: []string{"x"}, ChangesRequested: true, NoReport: true}
	ready := FinishRequest{PrKey: key, HeadRef: longRef, BaseRef: "develop", MarkReady: true}
	rebase := RebaseRequest{PrKey: key, HeadRef: longRef, BaseRef: "develop"}
	cannot, unstack, security := rebase, rebase, rebase
	cannot.CannotRebase, unstack.Unstack = true, 2140
	security.security = &securityRebase{fixPr: 2147, ids: "GHSA-1"}
	investigate := InvestigateRequest{PrKey: key, HeadRef: longRef, BaseRef: "develop"}
	release := ReleaseResolveRequest{Tag: "v1.12.0-rc.1", Step: "Notarise the application", Phase: "publish", Trunk: "develop", Mode: AgentModeTogether}
	carry := CarryResolveRequest{Pr: 2149, From: "rc-1.12.0", To: "develop", Branch: "fix/2149-carry-to-develop", Files: []string{"a", "b"}}
	lines := map[string]string{
		"finish":         finishPromptLine(finish, longBrief),
		"finish a draft": finishPromptLine(ready, longBrief),
		"rebase":         rebasePromptLine(rebase, longBrief),
		"cannot":         rebasePromptLine(cannot, longBrief),
		"unstack":        rebasePromptLine(unstack, longBrief),
		"security":       rebasePromptLine(security, longBrief),
		"investigate":    investigatePromptLine(investigate, blockers{rebase: InvestigateMergeConflicts, remote: checks, local: checks}, longBrief),
		"release":        releasePromptLine(release, longBrief),
		"carry":          carryPromptLine(carry, longBrief),
		"batch":          batchPromptLine(BatchItem{BatchPr: BatchPr{Number: 2149, HeadRef: longRef}}, "develop", longTree, longBrief),
		"queue":          queuePromptLine(agentqueue.Launch{Ticket: 2149, Route: "0a1b2c3d4e5f6a7b8c9d", Branch: longRef, BriefFile: longBrief}, longTree),
		"security fix":   securityPromptLine(2149, []string{"GHSA-aaaa-bbbb-cccc", "GHSA-dddd-eeee-ffff", "GHSA-gggg-hhhh-jjjj", "GO-2026-1"}, longBrief),
		"round":          promptLine(RestartRequest{PrKey: key, HeadRef: longRef}, 12, "0a1b2c3d4e5f", longBrief, "fix(#2149): apply the review"),
	}
	for name, line := range lines {
		if n := utf8.RuneCountInString(line); n > agentrequest.MaxSaid || !strings.Contains(line, longBrief) {
			t.Errorf("%s: %d characters, over %d: %q", name, n, agentrequest.MaxSaid, line)
		}
		if strings.HasPrefix(line, "MoltenTerm") {
			t.Errorf("%s names its sender a second time: %q", name, line)
		}
	}
}

// Every agent this package starts gets its first prompt signed, and its command holds the very text that is recorded.
func TestAStartedAgentsLineIsSigned(t *testing.T) {
	t.Parallel()
	f := makeRestartFixture(t)
	for _, click := range []bool{true, false} {
		ctx := agentrequest.With(context.Background(), agentrequest.Request{Kind: agentrequest.KindRebase, Click: click})
		want := "[From Brokk (MoltenTerm), sent without a click] Rebase it."
		if click {
			want = "[From Brokk (MoltenTerm), on the developer'\"'\"'s click] Rebase it."
		}
		_, command, err := f.r.openAgent(ctx, "tab", waveobj.MetaMapType{}, "claude", []string{"--name", "x"}, "Rebase it.")
		if err != nil || command != fmt.Sprintf("claude --name x -- '%s'", want) || f.opened[len(f.opened)-1] != command {
			t.Errorf("click %v: %q, opened %q, %v", click, command, f.opened, err)
		}
	}
}

// Alerts have no brief: a line that cannot name them all names the first ones, and the others stay to be told.
func TestTheAlertsOfALineAreTheOnesItNames(t *testing.T) {
	t.Parallel()
	var ids []string
	for i := range 40 {
		ids = append(ids, fmt.Sprintf("GHSA-%04d-aaaa-bbbb", i))
	}
	line, told := securityMoreLine(ids)
	if len(line) > agentrequest.MaxSaid || len(told) == 0 || len(told) == len(ids) {
		t.Fatalf("%d characters, %d told", len(line), len(told))
	}
	if !strings.Contains(line, told[len(told)-1]) || strings.Contains(line, ids[len(told)]) || !strings.HasSuffix(line, "then write your outcome line again.") {
		t.Fatalf("%q", line)
	}
	if line, told = securityMoreLine(ids[:2]); len(told) != 2 || !strings.Contains(line, ids[1]) {
		t.Fatalf("%q, %v", line, told)
	}
}
