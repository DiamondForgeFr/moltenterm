// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

// BranchHasOpenPullRequest tells whether branch has an open pull request, draft or ready, from what the collector already
// holds of the project: it never starts a refresh nor calls GitHub, since the heavy-work places ask it while a run opens
// its lanes (#2986, FR-MC-055). A project the collector has not read says no.
func (c *Collector) BranchHasOpenPullRequest(dir string, branch string) bool {
	if branch == "" {
		return false
	}
	snap, ok := c.Cached(dir)
	if !ok {
		return false
	}
	return snapshotHasOpenPullRequest(snap, branch)
}

func snapshotHasOpenPullRequest(snap Snapshot, branch string) bool {
	answer := BuildReviews(snap)
	for _, list := range [][]ReviewPr{answer.Ready, answer.Drafts} {
		for _, pr := range list {
			if pr.Branch == branch {
				return true
			}
		}
	}
	return false
}
