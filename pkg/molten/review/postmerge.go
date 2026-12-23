// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten/reviewsession"
)

// The cleanup after the merge (FR-REV-013, DS-REV-010 steps 2 to 5) plugs in here: Validate (FR-REV-012, merge.go)
// lists the hook's steps in its plan sheet and, once GitHub merged the PR, runs it once. The hook never runs for a
// refused, failed or cancelled merge, and the merge itself is never retried whatever the hook reports. wavesrv installs
// the review Service (Start): its Run is Service.Cleanup, whose outcome the review store keeps (State.Cleanup).

// MergedPr is the PR the hook works on. In Plan, MergedOid is empty and HeadOid is the head the plan was made for;
// in Run, HeadOid is the head GitHub merged (after a rebase by GitHub, the rebased head) and MergedOid the base's
// new tip when gh reported it.
type MergedPr struct {
	Dir       string `json:"dir"`
	Repo      string `json:"repo"`
	Number    int    `json:"number"`
	Ticket    int    `json:"ticket,omitempty"`
	Url       string `json:"url,omitempty"`
	HeadRef   string `json:"headref"`
	BaseRef   string `json:"baseref"`
	HeadOid   string `json:"headoid"`
	MergedOid string `json:"mergedoid,omitempty"`
	// AgentTree: the agent worktree the plan sheet showed, "" when none (#716).
	AgentTree string `json:"agenttree,omitempty"`
	// BatchPrs: the PRs a batch merge still has to merge (FR-REV-025).
	BatchPrs []int `json:"batchprs,omitempty"`
	// Closing: the issues the PR closes on GitHub; only those are closed and moved to Done (#2700, #3079).
	Closing []int `json:"closing,omitempty"`
}

// PostMerge is the cleanup after the merge (FR-REV-013).
type PostMerge interface {
	// Plan lists the steps Run would take (CleanupStatePlanned), shown in the plan sheet; it must not change anything.
	Plan(ctx context.Context, pr MergedPr) []CleanupStepResult
	// Run takes the steps after the merge and records their outcome in the review store.
	Run(ctx context.Context, pr MergedPr)
}

type noPostMerge struct{}

func (noPostMerge) Plan(ctx context.Context, pr MergedPr) []CleanupStepResult {
	return nil
}

func (noPostMerge) Run(ctx context.Context, pr MergedPr) {}

var postMergeLock sync.Mutex
var postMerge PostMerge = noPostMerge{}

// SetPostMerge installs the cleanup after the merge (FR-REV-013); nil puts back the default, which does nothing.
func SetPostMerge(hook PostMerge) {
	postMergeLock.Lock()
	defer postMergeLock.Unlock()
	if hook == nil {
		hook = noPostMerge{}
	}
	postMerge = hook
}

func currentPostMerge() PostMerge {
	postMergeLock.Lock()
	defer postMergeLock.Unlock()
	return postMerge
}

// Plan lists every step of the cleanup with what it will do, from read-only facts (the ticket, sf-workflow, the
// worktrees on the branch); whether a worktree holds work is only known after the merge, and each step then reports
// done, skipped or failed.
func (s *Service) Plan(ctx context.Context, pr MergedPr) []CleanupStepResult {
	if s.cleaner == nil {
		return nil
	}
	return s.cleaner.Plan(ctx, pr)
}

func (c *Cleaner) Plan(ctx context.Context, pr MergedPr) []CleanupStepResult {
	r := &cleanupRun{c: c, ctx: ctx, dir: filepath.Clean(pr.Dir), pr: mergedPrFacts{HeadRefName: pr.HeadRef, BaseRefName: pr.BaseRef}}
	agentTree := ""
	if reviewsession.ValidRef(pr.HeadRef) {
		agentTree = r.findAgentTree()
	}
	rtn := make([]CleanupStepResult, 0, len(CleanupSteps))
	for _, id := range CleanupSteps {
		if id == CleanupStepTicketDone && !ticketDoneShown(r.dir) {
			continue
		}
		step := CleanupStepResult{Id: id, State: CleanupStatePlanned, Ticket: pr.Ticket, Branch: pr.HeadRef, Base: pr.BaseRef}
		if (id == CleanupStepTicketClose || id == CleanupStepTicketDone) && len(pr.Closing) > 0 {
			step.Ticket = pr.Closing[0]
		}
		switch id {
		case CleanupStepTicketClose:
			if len(pr.Closing) == 0 {
				step.Code = unclosedTicket(id, pr.Ticket).Code
			}
		case CleanupStepTicketDone:
			if len(pr.Closing) == 0 {
				step.Code = unclosedTicket(id, pr.Ticket).Code
			} else if !UsesSfWorkflow(r.dir) {
				step.Code = CleanupCodeNoSfWorkflow
			}
		case CleanupStepReviewTree:
			tree := reviewsession.ReviewTreeDir(c.env.DataDir, r.dir, pr.Number)
			if _, err := os.Stat(tree); err != nil {
				step.Code = CleanupCodeNoReviewTree
			} else {
				step.Code, step.Path = CleanupCodeWillRemove, tree
			}
		case CleanupStepAgentTree:
			if agentTree == "" {
				step.Code = CleanupCodeNoAgentTree
			} else {
				step.Code, step.Path = CleanupCodeWillRemove, agentTree
			}
		case CleanupStepLocalTrunk:
			step.Branch = trunkOf(r.dir, pr.BaseRef)
		}
		rtn = append(rtn, step)
	}
	return rtn
}

// Run is the cleanup of the PR Validate merged; Service.Cleanup records its outcome.
func (s *Service) Run(ctx context.Context, pr MergedPr) {
	if s.cleaner == nil {
		return
	}
	batchPrs := pr.BatchPrs
	if s.batch != nil {
		// The merge queue rebases its PRs itself, after any merge (#912): asking their agents would void them.
		for _, n := range s.batch.QueuedPrs(pr.Dir, pr.BaseRef) {
			if n != pr.Number && !slices.Contains(batchPrs, n) {
				batchPrs = append(batchPrs, n)
			}
		}
	}
	_, err := s.Cleanup(ctx, CleanupRequest{Dir: pr.Dir, Repo: pr.Repo, Number: pr.Number, Ticket: pr.Ticket, PlannedAgentTree: pr.AgentTree, BatchPrs: batchPrs})
	if err != nil {
		log.Printf("%s %s#%d: the cleanup after the merge: %v\n", logPrefix, pr.Repo, pr.Number, err)
	}
}
