// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"path/filepath"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The branch of a pull request closed without a merge (#2606) is not merged work, so cleaning keeps it; the developer may
// still decide it goes. The list names the commits it would lose, the pull request's page keeps the ones it carried (and
// can restore the branch), and the click deletes the branch only if it is still at the head the list showed: a commit
// pushed since is a commit nobody confirmed.

type BranchesDiscardRequest struct {
	Dir  string `json:"dir"`
	Name string `json:"name"`
	// Heads: the tips of the branch's rows (local, origin) as the list showed them.
	Heads []string `json:"heads"`
}

func (r *Runs) DiscardClosedBranch(req BranchesDiscardRequest) (BranchesCleanResult, error) {
	if err := checkDir(req.Dir); err != nil {
		return BranchesCleanResult{}, err
	}
	if err := validBranchName(req.Name); err != nil {
		return BranchesCleanResult{}, err
	}
	dir := filepath.Clean(req.Dir)
	ctx, cancel := context.WithTimeout(context.Background(), branchesTimeout)
	defer cancel()
	plan, err := r.planBranches(ctx, dir)
	if err != nil {
		return BranchesCleanResult{}, err
	}
	entries := branchEntries(plan, req.Name)
	if len(entries) == 0 {
		return BranchesCleanResult{}, uimsg.Errorf(uimsg.Make("mission.branches.gone", "branch", req.Name), "%s is no longer a branch", req.Name)
	}
	shown := map[string]bool{}
	for _, head := range req.Heads {
		shown[head] = true
	}
	for _, b := range entries {
		if b.Reason != BranchKeepClosedPr {
			return keptResult(b), nil
		}
		if !shown[b.Head] {
			return BranchesCleanResult{}, uimsg.Errorf(uimsg.Make("mission.branches.discardMoved", "branch", branchLabel(b)),
				"%s changed since the list was read: nothing was deleted", branchLabel(b))
		}
	}
	deleted, err := r.deleteBranchEntries(ctx, dir, entries)
	return BranchesCleanResult{Deleted: deleted}, err
}
