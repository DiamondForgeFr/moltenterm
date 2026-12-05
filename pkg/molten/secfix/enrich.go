// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package secfix

// What the advisory database already said of the advisories a block shows (#2748). A scan's report may lack the day an
// advisory came out (npm audit gives none) and, for npm, the version that fixes it. The fix launcher asks the advisory
// database for the ids of a block (FR-REV-036 AC9) and keeps the answers for an hour: the panel reads those answers and
// never asks. No id leaves the computer for it, so a block whose fix never launched is shown as its report says it.

// EnrichAdvisories completes the advisories with what the database said of their id, read through notes (the answers the
// launcher kept, false for an id it has not asked). The database's fixed versions win over the report's, so the panel shows
// what the fix will raise to; the day, the summary and the severity only fill what the report left empty. An advisory the
// report names without a package stays as it is: the package is not the database's to name. An entry that is for another
// package or another ecosystem is not this advisory's. The given slice is left as it is: it is the assessment every answer
// reads.
func EnrichAdvisories(advisories []Advisory, notes func(id string) ([]Advisory, bool)) []Advisory {
	out := append([]Advisory{}, advisories...)
	if notes == nil {
		return out
	}
	type answer struct {
		entries []Advisory
		known   bool
	}
	asked := map[string]answer{}
	for i, advisory := range out {
		if advisory.Package == "" {
			continue
		}
		reply, seen := asked[advisory.Id]
		if !seen {
			reply.entries, reply.known = notes(advisory.Id)
			asked[advisory.Id] = reply
		}
		if !reply.known {
			continue
		}
		for _, entry := range reply.entries {
			if entry.Package == advisory.Package && (entry.Ecosystem == "" || advisory.Ecosystem == "" || entry.Ecosystem == advisory.Ecosystem) {
				out[i] = completedBy(advisory, entry)
				break
			}
		}
	}
	return out
}

func completedBy(advisory Advisory, entry Advisory) Advisory {
	if fixes := entry.FixedVersions(); len(fixes) > 0 {
		advisory.Fixed, advisory.Fixes = "", nil
		advisory = advisory.withFixes(fixes)
	}
	set := func(dst *string, src string) {
		if *dst == "" {
			*dst = src
		}
	}
	set(&advisory.Published, entry.Published)
	set(&advisory.Summary, entry.Summary)
	set(&advisory.Severity, entry.Severity)
	return advisory
}
