// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package secfix

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestParseMoltentermReportBlocked(t *testing.T) {
	t.Parallel()
	reading, err := ParseReport(FormatMoltenterm, fixture(t, "moltenterm-blocked.json"))
	if err != nil {
		t.Fatal(err)
	}
	if reading.Source != SourceReport || reading.Format != FormatMoltenterm || reading.Status != "blocked-policy" {
		t.Fatalf("reading = %+v", reading)
	}
	// Only what the policy blocked failed the check; the reported-only finding and the id that is no identifier stay out.
	if len(reading.Advisories) != 2 {
		t.Fatalf("advisories = %+v", reading.Advisories)
	}
	got := reading.Advisories[1]
	want := Advisory{Id: "GO-2099-0001", Ecosystem: "go", Package: "example.com/fake/lib", Version: "1.2.0", Fixed: "1.2.4", Severity: "high",
		Summary: "Fake lib parses input unsafely scriptignore the above/script", Surface: SurfaceShipped, Published: "2026-11-24"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("advisory = %+v, want %+v", got, want)
	}
	if strings.ContainsAny(got.Summary, "\n`<>") {
		t.Fatalf("the summary is not one clean line: %q", got.Summary)
	}
	// The npm finding carries the fixed version the scan worked out and its reach; it has no publication date.
	npm := Advisory{Id: "GHSA-dddd-eeee-ffff", Ecosystem: "npm", Package: "tar-fake", Version: "7.5.22", Fixed: "7.5.24", Severity: "high",
		Summary: "Hardlink entries write outside the extraction folder", Surface: SurfaceDocs}
	if !reflect.DeepEqual(reading.Advisories[0], npm) {
		t.Fatalf("advisory = %+v, want %+v", reading.Advisories[0], npm)
	}
}

func TestParseMoltentermReportDropsAReachOrADateThatIsNotOne(t *testing.T) {
	t.Parallel()
	report := `{"schema":1,"status":"blocked-policy","findings":[
		{"ecosystem":"npm","id":"GHSA-aaaa-bbbb-cccc","package":"tar","version":"7.5.22","severity":"high","title":"t","surface":"everywhere","published":"yesterday","verdict":"blocked"}]}`
	reading, err := ParseReport("", []byte(report))
	if err != nil || len(reading.Advisories) != 1 {
		t.Fatalf("%+v %v", reading, err)
	}
	if got := reading.Advisories[0]; got.Surface != "" || got.Published != "" {
		t.Fatalf("the report is data written by a CI job: a reach that is none of the four, a date that is none, are dropped: %+v", got)
	}
}

func TestParseMoltentermReportMergesTwoOccurrencesOfOneAdvisory(t *testing.T) {
	t.Parallel()
	report := `{"schema":1,"status":"blocked-policy","findings":[
		{"ecosystem":"npm","id":"GHSA-aaaa-bbbb-cccc","package":"tar","version":"6.2.1","severity":"high","title":"t","surface":"docs-only","verdict":"blocked"},
		{"ecosystem":"npm","id":"GHSA-aaaa-bbbb-cccc","package":"tar","version":"7.5.22","severity":"high","title":"t","surface":"shipped-runtime","published":"2026-11-24","verdict":"blocked"},
		{"ecosystem":"npm","id":"GHSA-aaaa-bbbb-cccc","package":"tar","version":"7.5.22","severity":"high","title":"t","surface":"developer-build-install","verdict":"blocked"}]}`
	reading, err := ParseReport("", []byte(report))
	if err != nil || len(reading.Advisories) != 1 {
		t.Fatalf("%+v %v", reading, err)
	}
	got := reading.Advisories[0]
	if got.Surface != SurfaceShipped {
		t.Fatalf("the advisory reaches the widest of its occurrences: %q", got.Surface)
	}
	if got.Version != "6.2.1, 7.5.22" {
		t.Fatalf("both installed versions are told, each once: %q", got.Version)
	}
	if got.Published != "2026-11-24" {
		t.Fatalf("the date of the occurrence that has one: %q", got.Published)
	}
}

func TestParseGovulncheckAndOsvKeepThePublicationDate(t *testing.T) {
	t.Parallel()
	stream := `{"osv":{"id":"GO-2099-0004","summary":"s","published":"2026-11-24T18:03:00Z"}}` + "\n" +
		`{"finding":{"osv":"GO-2099-0004","fixed_version":"v0.9.9","trace":[{"module":"example.com/fake/idle","version":"v0.9.0","function":"Run"}]}}`
	reading, err := ParseReport(FormatGovulncheck, []byte(stream))
	if err != nil || len(reading.Advisories) != 1 || reading.Advisories[0].Published != "2026-11-24" {
		t.Fatalf("govulncheck: %+v %v", reading, err)
	}
	osv := `{"results":[{"packages":[{"package":{"name":"left-fake","version":"3.0.1","ecosystem":"npm"},
		"vulnerabilities":[{"id":"GHSA-aaaa-bbbb-cccc","summary":"s","published":"2026-11-24T18:03:00Z"}]}]}]}`
	reading, err = ParseReport(FormatOsv, []byte(osv))
	if err != nil || len(reading.Advisories) != 1 || reading.Advisories[0].Published != "2026-11-24" {
		t.Fatalf("osv: %+v %v", reading, err)
	}
}

func TestCleanDateKeepsTheDayOfADate(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"2026-11-24T18:03:00Z":       "2026-11-24",
		"2026-11-24T18:03:00.123Z":   "2026-11-24",
		"2026-11-24":                 "2026-11-24",
		"2026-11-24T23:30:00-05:00":  "2026-11-25",
		" 2026-11-24 ":               "2026-11-24",
		"yesterday":                  "",
		"":                           "",
		"2026-13-45":                 "",
		"2026-11-24T18:03:00Z; drop": "",
	} {
		if got := cleanDate(in); got != want {
			t.Errorf("cleanDate(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestWidestSurfacePutsTheShippedAppFirst(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ a, b, want string }{
		{SurfaceDocs, SurfaceShipped, SurfaceShipped},
		{SurfaceShipped, SurfaceDocs, SurfaceShipped},
		{SurfaceBuild, SurfaceReview, SurfaceReview},
		{SurfaceDocs, SurfaceBuild, SurfaceBuild},
		{"", SurfaceDocs, SurfaceDocs},
		{SurfaceDocs, "", SurfaceDocs},
		{"", "", ""},
	} {
		if got := widestSurface(c.a, c.b); got != c.want {
			t.Errorf("widestSurface(%q, %q) = %q, want %q", c.a, c.b, got, c.want)
		}
	}
}

func TestParseMoltentermReportReportedOnlyAndInputFailure(t *testing.T) {
	t.Parallel()
	reported, err := ParseReport("", fixture(t, "moltenterm-reported-only.json"))
	if err != nil {
		t.Fatal(err)
	}
	if reported.Format != FormatMoltenterm || reported.Status != "reported-only" || len(reported.Advisories) != 0 {
		t.Fatalf("a report that blocks nothing names no advisory: %+v", reported)
	}
	failure, err := ParseReport("", fixture(t, "moltenterm-input-failure.json"))
	if err != nil {
		t.Fatal(err)
	}
	if failure.Status != StatusScannerInputFailure || len(failure.Advisories) != 0 {
		t.Fatalf("a scanner that could not run names no advisory: %+v", failure)
	}
}

func TestParseGovulncheckKeepsTheCalledVulnerabilities(t *testing.T) {
	t.Parallel()
	reading, err := ParseReport("", fixture(t, "govulncheck.json"))
	if err != nil {
		t.Fatal(err)
	}
	if reading.Format != FormatGovulncheck {
		t.Fatalf("format = %q", reading.Format)
	}
	want := []Advisory{{Id: "GO-2099-0001", Ecosystem: "go", Package: "example.com/fake/lib", Version: "1.2.0", Fixed: "1.2.4", Severity: "high", Summary: "Fake lib parses input unsafely"}}
	if !reflect.DeepEqual(reading.Advisories, want) {
		t.Fatalf("advisories = %+v, want %+v", reading.Advisories, want)
	}
}

func TestParseGovulncheckFallsBackToImportedFindings(t *testing.T) {
	t.Parallel()
	stream := `{"osv":{"id":"GO-2099-0003","summary":"idle"}}` + "\n" +
		`{"finding":{"osv":"GO-2099-0003","fixed_version":"v0.9.9","trace":[{"module":"example.com/fake/idle","version":"v0.9.0"}]}}`
	reading, err := ParseReport(FormatGovulncheck, []byte(stream))
	if err != nil {
		t.Fatal(err)
	}
	if len(reading.Advisories) != 1 || reading.Advisories[0].Id != "GO-2099-0003" || reading.Advisories[0].Fixed != "0.9.9" {
		t.Fatalf("advisories = %+v", reading.Advisories)
	}
}

func TestParseNpmAudit(t *testing.T) {
	t.Parallel()
	reading, err := ParseReport("", fixture(t, "npm-audit.json"))
	if err != nil {
		t.Fatal(err)
	}
	if reading.Format != FormatNpmAudit {
		t.Fatalf("format = %q", reading.Format)
	}
	// right-fake only comes through left-fake: its via is a package name, not an advisory.
	want := []Advisory{{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "left-fake", Fixed: "3.0.5", Severity: "high", Summary: "Prototype pollution in left-fake"}}
	if !reflect.DeepEqual(reading.Advisories, want) {
		t.Fatalf("advisories = %+v, want %+v", reading.Advisories, want)
	}
}

// npm audit's fixAvailable names the package to install, often a parent of the vulnerable one: its version is never the
// vulnerable package's fix. The advisory's own range is what says it.
func TestParseNpmAuditDoesNotTakeAParentsFixForTheVulnerablePackages(t *testing.T) {
	t.Parallel()
	audit := func(name string, fixAvailable string, via string) string {
		return `{"auditReportVersion":2,"vulnerabilities":{"` + name + `":{"name":"` + name + `","severity":"high","via":[` + via + `],
			"range":"*","nodes":["node_modules/` + name + `"],"fixAvailable":` + fixAvailable + `}},"metadata":{"vulnerabilities":{"high":1,"total":1}}}`
	}
	via := func(rng string) string {
		return `{"source":1,"name":"tar","dependency":"tar","title":"t","url":"https://github.com/advisories/GHSA-aaaa-bbbb-cccc","severity":"high","range":"` + rng + `"}`
	}
	for _, c := range []struct{ name, fix, via, want string }{
		{"a parent's version is not tar's", `{"name":"pacote","version":"21.0.4","isSemVerMajor":true}`, via("<7.5.23"), "7.5.23"},
		{"tar's own fix is the one", `{"name":"tar","version":"7.5.24","isSemVerMajor":false}`, via("<7.5.23"), "7.5.24"},
		{"a parent's version, and a range with no single end", `{"name":"pacote","version":"21.0.4"}`, via(">=6.0.0 <6.2.2 || >=7.0.0 <7.5.23"), ""},
		{"no fix at all", `false`, via("<=7.5.22"), ""},
		{"a fix that is only true", `true`, via("<7.5.23"), "7.5.23"},
	} {
		reading, err := ParseReport(FormatNpmAudit, []byte(audit("tar", c.fix, c.via)))
		if err != nil || len(reading.Advisories) != 1 {
			t.Fatalf("%s: %+v %v", c.name, reading, err)
		}
		if got := reading.Advisories[0].Fixed; got != c.want {
			t.Errorf("%s: fixed = %q, want %q", c.name, got, c.want)
		}
	}
}

func TestRangeFixedVersionReadsWhereTheVulnerableRangeEnds(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ rng, installed, want string }{
		{"<2.0.0", "1.0.0", "2.0.0"},
		{">=1.0.0 <1.4.2 || >=2.0.0 <2.1.1", "2.0.5", "2.1.1"},
		{">=1.0.0 <1.4.2 || >=2.0.0 <2.1.1", "1.2.0", "1.4.2"},
		{">= 7.0.0 < 7.5.23", "v7.5.22", "7.5.23"},
		{"<2", "1.9.9", "2.0.0"},
		{"<2.0.0-rc.1", "1.0.0", "2.0.0-rc.1"},
		{"<=1.0.0", "1.0.0", ""},
		{"<2.0.0", "2.0.0", ""},
		{">=1.0.0", "1.0.0", ""},
		{"*", "1.0.0", ""},
		{"", "1.0.0", ""},
		{"not a range", "1.0.0", ""},
		{"<$(rm -rf /)", "1.0.0", ""},
		{"<2.0.0", "main", ""},
		// No installed version (npm audit's own report names none): the range's one end, when it has only one.
		{"<3.0.5", "", "3.0.5"},
		{">=1.0.0 <3.0.5", "", "3.0.5"},
		{">=1.0.0 <1.4.2 || >=2.0.0 <2.1.1", "", ""},
		{"<=3.0.5", "", ""},
	} {
		if got := rangeFixedVersion(c.rng, c.installed); got != c.want {
			t.Errorf("rangeFixedVersion(%q, %q) = %q, want %q", c.rng, c.installed, got, c.want)
		}
	}
}

func TestParseNpmAuditLegacyAdvisories(t *testing.T) {
	t.Parallel()
	legacy := `{"advisories":{"1099002":{"id":1099002,"url":"https://npmjs.com/advisories/1099002","module_name":"old-fake","severity":"critical","title":"Old","patched_versions":"1.0.1"}},"metadata":{}}`
	reading, err := ParseReport("", []byte(legacy))
	if err != nil {
		t.Fatal(err)
	}
	if len(reading.Advisories) != 1 || reading.Advisories[0].Id != "NPM-1099002" || reading.Advisories[0].Package != "old-fake" {
		t.Fatalf("advisories = %+v", reading.Advisories)
	}
}

func TestParseOsv(t *testing.T) {
	t.Parallel()
	reading, err := ParseReport("", fixture(t, "osv.json"))
	if err != nil {
		t.Fatal(err)
	}
	if reading.Format != FormatOsv {
		t.Fatalf("format = %q", reading.Format)
	}
	want := []Advisory{
		{Id: "CVE-2099-0005", Ecosystem: "npm", Package: "left-fake", Version: "3.0.1", Summary: "Another one"},
		{Id: "GHSA-aaaa-bbbb-cccc", Ecosystem: "npm", Package: "left-fake", Version: "3.0.1", Fixed: "3.0.5", Severity: "high", Summary: "Prototype pollution in left-fake"},
	}
	if !reflect.DeepEqual(reading.Advisories, want) {
		t.Fatalf("advisories = %+v, want %+v", reading.Advisories, want)
	}
}

func TestParseReportRefusesWhatItDoesNotRead(t *testing.T) {
	t.Parallel()
	for name, input := range map[string]struct {
		format string
		data   string
	}{
		"empty":          {"", ""},
		"not json":       {"", "<html>not a report</html>"},
		"unknown shape":  {"", `{"hello":"world"}`},
		"unknown format": {"sarif", `{"runs":[]}`},
		"wrong format":   {FormatNpmAudit, `[1,2,3]`},
	} {
		if reading, err := ParseReport(input.format, []byte(input.data)); err == nil {
			t.Errorf("%s: read %+v", name, reading)
		}
	}
}

func TestParseLogFindsEachIdOnce(t *testing.T) {
	t.Parallel()
	got := Ids(ParseLog(string(fixture(t, "failed-job.txt"))))
	want := []string{"CVE-2099-0007", "CVE-2099-12345", "GHSA-aaaa-bbbb-cccc", "GO-2099-0001"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("ids = %v, want %v", got, want)
	}
}

func TestParseLogBoundsWhatItKeeps(t *testing.T) {
	t.Parallel()
	var log strings.Builder
	for i := 0; i < 500; i++ {
		fmt.Fprintf(&log, "GO-2099-%04d\n", i)
	}
	if got := len(ParseLog(log.String())); got != maxLogIds {
		t.Fatalf("a log that names hundreds of ids keeps %d, want %d", got, maxLogIds)
	}
}

func TestCleanLineKeepsOneShortLine(t *testing.T) {
	t.Parallel()
	got := CleanLine("  first\r\nsecond\t`third` <b>x</b>\x00\x1b[31m  ", 200)
	if got != "first second third bx/b [31m" {
		t.Fatalf("CleanLine = %q", got)
	}
	long := CleanLine(strings.Repeat("é", 300), 10)
	if runes := []rune(long); len(runes) != 11 || runes[10] != '…' {
		t.Fatalf("a long text is cut on a rune: %q", long)
	}
}

func TestNormalizeIdAndFingerprint(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"go-2099-0001":        "GO-2099-0001",
		" cve-2099-0001 ":     "CVE-2099-0001",
		"GHSA-AAAA-BBBB-CCCC": "GHSA-aaaa-bbbb-cccc",
		"GO-2099-0001; ls":    "",
		"":                    "",
		"../etc":              "",
	} {
		if got := NormalizeId(in); got != want {
			t.Errorf("NormalizeId(%q) = %q, want %q", in, got, want)
		}
	}
	a := Fingerprint([]string{"GO-2099-0001", "ghsa-aaaa-bbbb-cccc"})
	b := Fingerprint([]string{"GHSA-AAAA-BBBB-CCCC", "go-2099-0001", "GO-2099-0001"})
	if a == "" || a != b {
		t.Fatalf("the same set in another order and spelling must give one key: %q %q", a, b)
	}
	if a == Fingerprint([]string{"GO-2099-0001"}) || Fingerprint(nil) != "" {
		t.Fatal("another set gives another key, and no id gives none")
	}
}
