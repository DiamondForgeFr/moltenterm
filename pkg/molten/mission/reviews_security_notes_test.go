// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/secfix"
)

// The advisories of a block carry what the advisory database already said of their id (#2748): the date it came out and the
// version that fixes it. The panel only reads the answers the fix launcher kept; it never asks, so a block whose fix never
// launched is shown as its report says it.
func TestReviewsSecurityShowsWhatTheAdvisoryDatabaseAlreadySaid(t *testing.T) {
	serialTest(t)
	gh := &securityGh{reports: map[string]string{"500": securityReport, "501": securityReport}}
	reviews, dir := securityReviews(t, gh)
	prs := securityPrs(scanRollup(500, 5001, "FAILURE"), scanRollup(501, 5011, "FAILURE"))
	first := BuildReviews(reviewsSnapshot(dir, prs))
	assessNow(t, reviews, &first)

	asked := 0
	read := func() secfix.Advisory {
		answer := BuildReviews(reviewsSnapshot(dir, prs))
		reviews.applySecurity(&answer)
		if len(answer.SecurityBlocks) != 1 || len(answer.SecurityBlocks[0].Advisories) != 1 {
			t.Fatalf("one block, one advisory: %+v", answer.SecurityBlocks)
		}
		return answer.SecurityBlocks[0].Advisories[0]
	}

	if got := read(); got.Published != "" || got.Fixed != "1.2.4" {
		t.Fatalf("with no notes, the advisory is what the report says: %+v", got)
	}

	SetAdvisoryNotes(func(id string) ([]secfix.Advisory, bool) {
		asked++
		if id != "GO-2099-0001" {
			return nil, false
		}
		return []secfix.Advisory{{Id: id, Ecosystem: "go", Package: "example.com/fake/lib", Fixed: "1.2.9", Published: "2026-11-24"}}, true
	})
	t.Cleanup(func() { SetAdvisoryNotes(nil) })
	got := read()
	if got.Published != "2026-11-24" || got.Fixed != "1.2.9" || got.Version != "1.2.0" || got.Severity != "high" {
		t.Fatalf("the database's date and fixed version, the report's version and severity: %+v", got)
	}
	if asked == 0 {
		t.Fatal("the notes were read")
	}

	// What the work that follows a block reads is the assessment as it was made: the display never writes into it.
	result, ok := reviews.SecurityResult(dir)
	if !ok || len(result.Blocks) != 1 || result.Blocks[0].Advisories[0].Published != "" || result.Blocks[0].Advisories[0].Fixed != "1.2.4" {
		t.Fatalf("the stored assessment keeps the report's text: %+v %v", result, ok)
	}

	SetAdvisoryNotes(nil)
	if got := read(); got.Published != "" || got.Fixed != "1.2.4" {
		t.Fatalf("an advisory the notes do not cover, or no notes at all, is the report's: %+v", got)
	}
}
