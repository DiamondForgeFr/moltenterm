// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package secfix

import (
	"reflect"
	"testing"
)

// What the advisory database already said of an id completes the block's advisories (#2748): never a new question, only
// the answers a fix launch already got, so a scan's report is shown with the database's date and fixed version.

func notesOf(answers map[string][]Advisory, asked *[]string) func(string) ([]Advisory, bool) {
	return func(id string) ([]Advisory, bool) {
		if asked != nil {
			*asked = append(*asked, id)
		}
		entries, ok := answers[id]
		return entries, ok
	}
}

func TestEnrichAdvisoriesPrefersTheDatabasesFixedVersionAndFillsTheRest(t *testing.T) {
	t.Parallel()
	reported := []Advisory{
		{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "tar", Version: "7.5.22", Fixed: "7.5.23", Severity: "high", Surface: SurfaceShipped},
		{Id: "GHSA-dddd-eeee-ffff", Ecosystem: "npm", Package: "tar", Version: "7.5.22", Fixed: "7.5.30", Summary: "the report's summary", Published: "2026-01-01"},
	}
	notes := map[string][]Advisory{
		"GHSA-aaaa-bbbb-cccc": {{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "tar", Fixed: "7.5.24", Fixes: []string{"7.5.24", "6.2.2"},
			Severity: "critical", Summary: "the database's summary", Published: "2026-11-24"}},
		"GHSA-dddd-eeee-ffff": {{Id: "GHSA-dddd-eeee-ffff", Ecosystem: "npm", Package: "tar", Fixed: "7.5.31", Summary: "other", Published: "2026-11-02"}},
	}
	got := EnrichAdvisories(reported, notesOf(notes, nil))
	if got[0].Fixed != "7.5.24" || !reflect.DeepEqual(got[0].Fixes, []string{"7.5.24", "6.2.2"}) {
		t.Fatalf("the database's fixed versions win over the report's: %+v", got[0])
	}
	if got[0].Published != "2026-11-24" || got[0].Summary != "the database's summary" {
		t.Fatalf("a date and a summary the report lacks are the database's: %+v", got[0])
	}
	if got[0].Severity != "high" || got[0].Surface != SurfaceShipped || got[0].Version != "7.5.22" {
		t.Fatalf("what the report holds stays: %+v", got[0])
	}
	if got[1].Fixed != "7.5.31" || got[1].Published != "2026-01-01" || got[1].Summary != "the report's summary" {
		t.Fatalf("the date and the summary of the report are kept, only the fixed version is replaced: %+v", got[1])
	}
}

func TestEnrichAdvisoriesLeavesWhatTheDatabaseDoesNotSay(t *testing.T) {
	t.Parallel()
	reported := []Advisory{
		{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "tar", Version: "7.5.22", Fixed: "7.5.23"},
		{Id: "GO-2099-0001", Ecosystem: "go", Package: "example.com/fake/lib", Version: "1.2.0", Fixed: "1.2.4"},
		{Id: "GHSA-dddd-eeee-ffff"},
		{Id: "GHSA-gggg-hhhh-iiii", Ecosystem: "npm", Package: "left-fake", Fixed: "1.0.1"},
	}
	notes := map[string][]Advisory{
		// Another package of the same advisory, and an entry that names another ecosystem: neither is this advisory's.
		"GHSA-aaaa-bbbb-cccc": {{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "other", Fixed: "9.9.9", Published: "2026-11-24"}},
		"GO-2099-0001":        {{Id: "GO-2099-0001", Ecosystem: "pip", Package: "example.com/fake/lib", Fixed: "9.9.9", Published: "2026-11-24"}},
		// An advisory the report names without a package is shown as it is: the package is not the database's to name.
		"GHSA-dddd-eeee-ffff": {{Id: "GHSA-dddd-eeee-ffff", Ecosystem: "npm", Package: "tar", Fixed: "9.9.9", Published: "2026-11-24"}},
		// The database lists the package with no fixed version: the report's stays.
		"GHSA-gggg-hhhh-iiii": {{Id: "GHSA-gggg-hhhh-iiii", Ecosystem: "npm", Package: "left-fake", Published: "2026-11-03"}},
	}
	got := EnrichAdvisories(reported, notesOf(notes, nil))
	for i := 0; i < 3; i++ {
		if !reflect.DeepEqual(got[i], reported[i]) {
			t.Errorf("advisory %d changed: %+v", i, got[i])
		}
	}
	if got[3].Fixed != "1.0.1" || got[3].Published != "2026-11-03" {
		t.Fatalf("the report's fixed version stays when the database has none, and the date is filled: %+v", got[3])
	}
}

func TestEnrichAdvisoriesNeverChangesWhatItIsGiven(t *testing.T) {
	t.Parallel()
	reported := []Advisory{{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "tar", Fixed: "7.5.23", Fixes: []string{"7.5.23", "6.2.2"}}}
	kept := []Advisory{{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "tar", Fixed: "7.5.23", Fixes: []string{"7.5.23", "6.2.2"}}}
	notes := map[string][]Advisory{"GHSA-aaaa-bbbb-cccc": {{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "tar", Fixed: "7.5.24", Published: "2026-11-24"}}}
	got := EnrichAdvisories(reported, notesOf(notes, nil))
	if !reflect.DeepEqual(reported, kept) {
		t.Fatalf("the assessment it was given is the one every answer reads: %+v", reported)
	}
	if got[0].Fixed != "7.5.24" || len(got[0].Fixes) != 0 {
		t.Fatalf("a single database fix replaces the report's two: %+v", got[0])
	}
}

func TestEnrichAdvisoriesAsksEachIdOnceAndNothingWithoutANotebook(t *testing.T) {
	t.Parallel()
	reported := []Advisory{
		{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "tar", Version: "7.5.22"},
		{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "tar", Version: "6.2.1"},
		{Id: "GO-2099-0001", Ecosystem: "go", Package: "example.com/fake/lib"},
	}
	var asked []string
	EnrichAdvisories(reported, notesOf(map[string][]Advisory{}, &asked))
	if !reflect.DeepEqual(asked, []string{"GHSA-aaaa-bbbb-cccc", "GO-2099-0001"}) {
		t.Fatalf("each id is read once: %v", asked)
	}
	if got := EnrichAdvisories(reported, nil); !reflect.DeepEqual(got, reported) {
		t.Fatalf("no notebook leaves the advisories as read: %+v", got)
	}
	if got := EnrichAdvisories(nil, notesOf(nil, nil)); len(got) != 0 {
		t.Fatalf("nothing in, nothing out: %+v", got)
	}
}
