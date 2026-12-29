// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"testing"
)

// FR-REV-037: the panel tells a part of a ticket from its whole delivery by whether the pull request closes the ticket.
// A pull request into develop has no closingIssuesReferences (#3079), so its body's closing keywords are read, and
// "Part of #N" closes nothing.
func TestBuildReviewsSaysWhetherAPrClosesItsTicket(t *testing.T) {
	t.Parallel()
	prs := `[
	 {"number":20,"title":"part one","headRefName":"feature/50-one","baseRefName":"develop","isDraft":false,"updatedAt":"2026-10-10T10:00:00Z","body":"Does a part.\n\nPart of #50"},
	 {"number":21,"title":"the whole","headRefName":"feature/51-whole","baseRefName":"develop","isDraft":false,"updatedAt":"2026-10-10T11:00:00Z","body":"Does it.\n\nResolves #51"},
	 {"number":22,"title":"linked by GitHub","headRefName":"feature/52-linked","baseRefName":"develop","isDraft":false,"updatedAt":"2026-10-10T12:00:00Z","body":"","closingIssuesReferences":[{"number":52}]},
	 {"number":23,"title":"closes another","headRefName":"feature/53-other","baseRefName":"develop","isDraft":false,"updatedAt":"2026-10-10T13:00:00Z","body":"Resolves #54"},
	 {"number":24,"title":"no ticket","headRefName":"my-branch","baseRefName":"develop","isDraft":false,"updatedAt":"2026-10-10T14:00:00Z","body":"Resolves #55"},
	 {"number":25,"title":"another repository","headRefName":"feature/56-far","baseRefName":"develop","isDraft":false,"updatedAt":"2026-10-10T15:00:00Z","body":"Resolves other/repo#56"}
	]`
	answer := BuildReviews(reviewsSnapshot(reviewsProject(t, reviewsSfManifest), prs))
	got := map[int]string{}
	for _, pr := range answer.Ready {
		got[pr.Number] = pr.TicketCloses
	}
	want := map[int]string{
		20: ReviewKeepsTicket,
		21: ReviewClosesTicket,
		22: ReviewClosesTicket,
		23: ReviewKeepsTicket,
		24: "",
		25: ReviewKeepsTicket,
	}
	for number, expected := range want {
		if got[number] != expected {
			t.Errorf("PR %d: closes its ticket %q, want %q", number, got[number], expected)
		}
	}
}
