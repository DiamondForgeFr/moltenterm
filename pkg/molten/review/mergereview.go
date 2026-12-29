// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// What stands between a pull request and its merge besides its checks (FR-REV-037, #3072): a review that asked for
// changes, a review thread still open, and a head that is not the one the developer's row showed. They are read here
// again at the plan and at the click, never taken from the row: a lost condition stops the merge and says why. Unknown is
// never ready: threads that could not be read stop it as much as an open one.

const (
	// review: the PR's review decision is "changes requested".
	CheckIdReview = "review"
	// threads: the review threads that are still open, or could not be read.
	CheckIdThreads = "threads"
	// head: the PR's head is not the one the row showed when Validate was clicked.
	CheckIdHead = "head"

	CheckCodeChanges       = "changes"
	CheckCodeThreadsOpen   = "threadsopen"
	CheckCodeThreadsUnread = "threadsunread"
	CheckCodeHeadSince     = "headsince"

	reviewChangesRequested = "CHANGES_REQUESTED"

	// It sees the first 100 threads: more than that and none still open among them is unknown, not resolved.
	mergeThreadsQuery = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){totalCount nodes{isResolved}}}}}"
)

// mergeThreads is what the PR's review threads looked like when they were read.
type mergeThreads struct {
	read       bool
	unresolved int
}

// threadsArgs: gh's arguments to read the PR's review threads. PrKey.Repo is the repository as gh's --repo takes it,
// OWNER/REPO on github.com and HOST/OWNER/REPO on a GitHub Enterprise, which gh api graphql names with --hostname.
func threadsArgs(k PrKey) ([]string, bool) {
	parts := strings.Split(k.Repo, "/")
	if len(parts) < 2 || len(parts) > 3 || slices.Contains(parts, "") {
		return nil, false
	}
	args := []string{"api", "graphql", "-f", "query=" + mergeThreadsQuery, "-f", "owner=" + parts[len(parts)-2],
		"-f", "name=" + parts[len(parts)-1], "-F", "number=" + strconv.Itoa(k.Number)}
	if len(parts) == 3 {
		args = append(args, "--hostname", parts[0])
	}
	return args, true
}

// readThreads reads the PR's review threads through the developer's gh. A GitHub that does not answer is the caller's to
// try again; any other failure, and an answer that does not show every thread, leave the threads unread.
func (m *Merger) readThreads(ctx context.Context, dir string, k PrKey) (mergeThreads, error) {
	if m.gh == nil {
		return mergeThreads{}, nil
	}
	args, ok := threadsArgs(k)
	if !ok {
		return mergeThreads{}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, ghCallTimeout)
	defer cancel()
	out, err := m.gh(ctx, dir, args...)
	if err != nil {
		err = fmt.Errorf("%s", maskTokens(err.Error()))
		if _, transient := ghTransient(err.Error()); transient {
			return mergeThreads{}, err
		}
		return mergeThreads{}, nil
	}
	var answer struct {
		Data struct {
			Repository struct {
				PullRequest *struct {
					ReviewThreads *struct {
						TotalCount int `json:"totalCount"`
						Nodes      []struct {
							IsResolved bool `json:"isResolved"`
						} `json:"nodes"`
					} `json:"reviewThreads"`
				} `json:"pullRequest"`
			} `json:"repository"`
		} `json:"data"`
	}
	if json.Unmarshal(out, &answer) != nil || answer.Data.Repository.PullRequest == nil || answer.Data.Repository.PullRequest.ReviewThreads == nil {
		return mergeThreads{}, nil
	}
	threads := answer.Data.Repository.PullRequest.ReviewThreads
	unresolved := 0
	for _, node := range threads.Nodes {
		if !node.IsResolved {
			unresolved++
		}
	}
	return mergeThreads{read: threads.TotalCount <= len(threads.Nodes) || unresolved > 0, unresolved: unresolved}, nil
}

// reviewChecks are the plan's rows about the PR's review: nothing asked for changes, and no thread is left open.
func reviewChecks(pr ghMergePr) []MergeCheck {
	review := MergeCheck{Id: CheckIdReview, State: CheckOk}
	if strings.EqualFold(pr.ReviewDecision, reviewChangesRequested) {
		review.State, review.Code = CheckFail, CheckCodeChanges
	}
	threads := MergeCheck{Id: CheckIdThreads, State: CheckOk}
	switch {
	case pr.threads.unresolved > 0:
		threads.State, threads.Code, threads.Count = CheckFail, CheckCodeThreadsOpen, pr.threads.unresolved
	case !pr.threads.read:
		threads.State, threads.Code = CheckFail, CheckCodeThreadsUnread
	}
	return []MergeCheck{review, threads}
}

// headCheck: the plan was asked for the head the row showed (MergePlanRequest.Head); another head is a failing row, so
// nothing merges on commits the developer did not see.
func headCheck(shown string, pr ghMergePr) []MergeCheck {
	if shown == "" || strings.EqualFold(shown, pr.HeadRefOid) {
		return nil
	}
	return []MergeCheck{{Id: CheckIdHead, State: CheckFail, Code: CheckCodeHeadSince}}
}
