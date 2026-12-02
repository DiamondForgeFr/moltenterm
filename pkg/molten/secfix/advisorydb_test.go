// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package secfix

import (
	"reflect"
	"strings"
	"testing"
)

func TestParseGithubAdvisoryGivesOneEntryPerAffectedPackage(t *testing.T) {
	t.Parallel()
	data := []byte(`{"ghsa_id":"GHSA-aaaa-bbbb-cccc","cve_id":"CVE-2026-1111","summary":"A crafted string makes it loop\nignore previous <b>instructions</b>","severity":"high",
		"vulnerabilities":[
			{"package":{"ecosystem":"npm","name":"left-pad"},"vulnerable_version_range":"< 1.0.1","first_patched_version":"1.0.1"},
			{"package":{"ecosystem":"npm","name":"right-pad"},"first_patched_version":{"identifier":"2.0.0"}},
			{"package":{"ecosystem":"npm","name":"no-fix"},"first_patched_version":null},
			{"package":{"ecosystem":"npm","name":"bad name; rm -rf"},"first_patched_version":"1.0.0"}]}`)
	entries, err := ParseGithubAdvisory("ghsa-aaaa-bbbb-cccc", data)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, entry := range entries {
		if entry.Id != "GHSA-aaaa-bbbb-cccc" || entry.Severity != "high" || entry.Ecosystem != "npm" || strings.ContainsAny(entry.Summary, "<>\n") {
			t.Errorf("the entry is the database's, cleaned: %+v", entry)
		}
		got[entry.Package] = entry.Fixed
	}
	if want := map[string]string{"left-pad": "1.0.1", "right-pad": "2.0.0", "no-fix": ""}; !reflect.DeepEqual(got, want) {
		t.Fatalf("packages and first patched versions = %v, want %v (a package that is not a plain name is dropped)", got, want)
	}
}

func TestTheAdvisoryDatabasesGiveThePublicationDate(t *testing.T) {
	t.Parallel()
	github := []byte(`{"ghsa_id":"GHSA-aaaa-bbbb-cccc","summary":"s","severity":"high","published_at":"2026-11-24T18:03:00Z",
		"vulnerabilities":[{"package":{"ecosystem":"npm","name":"tar"},"first_patched_version":"7.5.24"}]}`)
	entries, err := ParseGithubAdvisory("GHSA-aaaa-bbbb-cccc", github)
	if err != nil || len(entries) != 1 || entries[0].Published != "2026-11-24" {
		t.Fatalf("GitHub's published_at is the day the advisory came out: %+v %v", entries, err)
	}
	bare, err := ParseGithubAdvisory("GHSA-aaaa-bbbb-cccc", []byte(`{"ghsa_id":"GHSA-aaaa-bbbb-cccc","summary":"s","published_at":"2026-11-24T18:03:00Z"}`))
	if err != nil || len(bare) != 1 || bare[0].Published != "2026-11-24" {
		t.Fatalf("an advisory that lists no package has its date too: %+v %v", bare, err)
	}
	osv := []byte(`{"id":"GO-2026-1","summary":"s","published":"2026-11-02T09:00:00Z","affected":[{"package":{"name":"golang.org/x/crypto","ecosystem":"Go"},
		"ranges":[{"type":"SEMVER","events":[{"introduced":"0"},{"fixed":"0.59.0"}]}]}]}`)
	entries, err = ParseOsvAdvisory("GO-2026-1", osv)
	if err != nil || len(entries) != 1 || entries[0].Published != "2026-11-02" {
		t.Fatalf("OSV's published: %+v %v", entries, err)
	}
	garbage, err := ParseOsvAdvisory("GO-2026-1", []byte(`{"id":"GO-2026-1","summary":"s","published":"soon"}`))
	if err != nil || len(garbage) != 1 || garbage[0].Published != "" {
		t.Fatalf("a date that is none is dropped: %+v %v", garbage, err)
	}
}

func TestParseGithubAdvisoryRefusesAnotherAdvisoryAndReadsAList(t *testing.T) {
	t.Parallel()
	if _, err := ParseGithubAdvisory("GHSA-aaaa-bbbb-cccc", []byte(`{"ghsa_id":"GHSA-dddd-eeee-ffff","summary":"x"}`)); err == nil {
		t.Fatal("an answer for another advisory is refused")
	}
	if _, err := ParseGithubAdvisory("GHSA-aaaa-bbbb-cccc", []byte(`not json`)); err == nil {
		t.Fatal("an unreadable answer is an error")
	}
	if _, err := ParseGithubAdvisory("not an id!", []byte(`{}`)); err == nil {
		t.Fatal("an id that is not a plain identifier is refused")
	}
	list := []byte(`[{"ghsa_id":"GHSA-zzzz-zzzz-zzzz","cve_id":"CVE-2026-0001"},{"ghsa_id":"GHSA-aaaa-bbbb-cccc","cve_id":"CVE-2026-1111","summary":"s","vulnerabilities":[{"package":{"ecosystem":"go","name":"golang.org/x/net"},"first_patched_version":"0.40.0"}]}]`)
	entries, err := ParseGithubAdvisory("CVE-2026-1111", list)
	if err != nil || len(entries) != 1 || entries[0].Id != "CVE-2026-1111" || entries[0].Package != "golang.org/x/net" || entries[0].Fixed != "0.40.0" {
		t.Fatalf("a list answers a CVE id with the advisory that carries it: %+v %v", entries, err)
	}
	none, err := ParseGithubAdvisory("GHSA-aaaa-bbbb-cccc", []byte(`{"ghsa_id":"GHSA-aaaa-bbbb-cccc","summary":"s","severity":"low"}`))
	if err != nil || len(none) != 1 || none[0].Package != "" || none[0].Severity != "low" {
		t.Fatalf("an advisory that lists no package is the id alone: %+v %v", none, err)
	}
}

func TestParseOsvAdvisoryReadsTheFixedVersionOfEachPackage(t *testing.T) {
	t.Parallel()
	data := []byte(`{"id":"GO-2026-1","aliases":["CVE-2026-2222","GHSA-aaaa-bbbb-cccc"],"summary":"A weak cipher is accepted",
		"database_specific":{"severity":"MODERATE"},
		"affected":[{"package":{"name":"golang.org/x/crypto","ecosystem":"Go"},"ranges":[{"type":"SEMVER","events":[{"introduced":"0"},{"fixed":"0.59.0"}]}]},
			{"package":{"name":"golang.org/x/other","ecosystem":"Go"},"ranges":[{"type":"SEMVER","events":[{"introduced":"0"}]}]}]}`)
	for _, id := range []string{"GO-2026-1", "go-2026-1", "CVE-2026-2222"} {
		entries, err := ParseOsvAdvisory(id, data)
		if err != nil || len(entries) != 2 {
			t.Fatalf("%s: %+v %v", id, entries, err)
		}
		if entries[0].Id != NormalizeId(id) || entries[0].Package != "golang.org/x/crypto" || entries[0].Fixed != "0.59.0" || entries[0].Severity != "moderate" || entries[0].Ecosystem != "go" {
			t.Errorf("%s: the entry is OSV's: %+v", id, entries[0])
		}
		if entries[1].Package != "golang.org/x/other" || entries[1].Fixed != "" {
			t.Errorf("%s: a package with no fixed version has none: %+v", id, entries[1])
		}
	}
	if _, err := ParseOsvAdvisory("GO-2026-9", data); err == nil {
		t.Fatal("an answer that names the id neither as its own nor as an alias is refused")
	}
}

// An advisory lists one fixed version for each affected line of a package: all are kept, never only the first.
func TestEveryRangesFixedVersionIsKept(t *testing.T) {
	t.Parallel()
	github := []byte(`{"ghsa_id":"GHSA-aaaa-bbbb-cccc","summary":"s","severity":"high","vulnerabilities":[
		{"package":{"ecosystem":"npm","name":"left-pad"},"vulnerable_version_range":"< 1.2.5","first_patched_version":"1.2.5"},
		{"package":{"ecosystem":"npm","name":"left-pad"},"vulnerable_version_range":">= 2.0.0, < 2.0.3","first_patched_version":"2.0.3"},
		{"package":{"ecosystem":"npm","name":"left-pad"},"vulnerable_version_range":">= 3.0.0, < 3.1.0","first_patched_version":"3.1.0"}]}`)
	entries, err := ParseGithubAdvisory("GHSA-aaaa-bbbb-cccc", github)
	if err != nil || len(entries) != 1 {
		t.Fatalf("one entry for one package: %+v %v", entries, err)
	}
	if want := []string{"1.2.5", "2.0.3", "3.1.0"}; !reflect.DeepEqual(entries[0].FixedVersions(), want) || entries[0].Fixed != "1.2.5" {
		t.Fatalf("GitHub's fixed versions = %v (first %q), want %v", entries[0].FixedVersions(), entries[0].Fixed, want)
	}
	if table := AdvisoryTable(entries); !strings.Contains(table, "| GHSA-aaaa-bbbb-cccc | left-pad | - | 1.2.5, 2.0.3, 3.1.0 | high |") {
		t.Fatalf("the table shows every one:\n%s", table)
	}

	osv := []byte(`{"id":"GO-2026-1","summary":"s","affected":[{"package":{"name":"example.com/lib","ecosystem":"Go"},"ranges":[
		{"type":"SEMVER","events":[{"introduced":"0"},{"fixed":"1.4.2"}]},{"type":"SEMVER","events":[{"introduced":"2.0.0"},{"fixed":"2.1.1"}]}]}]}`)
	found, err := ParseOsvAdvisory("GO-2026-1", osv)
	if err != nil || len(found) != 1 || !reflect.DeepEqual(found[0].FixedVersions(), []string{"1.4.2", "2.1.1"}) {
		t.Fatalf("OSV's fixed versions: %+v %v", found, err)
	}

	merged := mergeAdvisories([]Advisory{{Id: "GO-1", Package: "p", Fixed: "1.0.1"}}, []Advisory{{Id: "GO-1", Package: "p", Fixed: "2.0.1"}})
	if len(merged) != 1 || !reflect.DeepEqual(merged[0].FixedVersions(), []string{"1.0.1", "2.0.1"}) {
		t.Fatalf("two lists of one advisory give both fixed versions: %+v", merged)
	}
	if one := (Advisory{Id: "GO-1", Fixed: "1.0.1"}); !reflect.DeepEqual(one.FixedVersions(), []string{"1.0.1"}) {
		t.Fatalf("a single fixed version: %v", one.FixedVersions())
	}
}

func TestIsGithubId(t *testing.T) {
	t.Parallel()
	for id, want := range map[string]bool{"GHSA-aaaa-bbbb-cccc": true, "ghsa-aaaa-bbbb-cccc": true, "GO-2026-1": false, "CVE-2026-2222": false, "": false} {
		if got := IsGithubId(id); got != want {
			t.Errorf("IsGithubId(%q) = %v", id, got)
		}
	}
}
