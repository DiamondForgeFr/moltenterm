// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"strings"
	"testing"
)

// #3140 AC-7: the explanation of a pull request is written ahead only for the pull requests the Integration panel lists,
// and a stranger's pull request is never one of them. That rests on Mission Control reading, in the one query of the pull
// requests it already makes, whether the head is in a fork: the query asks it, and BuildReviews leaves such a pull request
// out of Ready and Drafts (TestBuildReviewsListsReadyPrsOfTheTarget).
func TestTheQueryOfThePullRequestsAsksWhetherTheHeadIsInAFork(t *testing.T) {
	t.Parallel()
	fragment := githubCollectQuery[strings.Index(githubCollectQuery, "fragment openPr"):strings.Index(githubCollectQuery, "fragment closedPr")]
	if !strings.Contains(fragment, "isCrossRepository") {
		t.Errorf("the open pull requests' fragment does not read isCrossRepository: %s", fragment)
	}
	if !strings.Contains(prFields, "isCrossRepository") {
		t.Errorf("gh's field list does not read isCrossRepository: %s", prFields)
	}
}
