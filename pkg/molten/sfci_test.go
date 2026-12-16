// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func writeSfCiManifest(t *testing.T, manifest string) string {
	t.Helper()
	dir := t.TempDir()
	if manifest != "" {
		if err := os.WriteFile(filepath.Join(dir, ProjectSaaSFoundryFile), []byte(manifest), 0644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// #2980: MoltenTerm reads ci.overflow as SaaSFoundryAI does (#1456): github and loaded only, anything else is no overflow.
func TestCiOverflowIsReadAsSaaSFoundryReadsIt(t *testing.T) {
	cases := []struct {
		manifest string
		want     bool
	}{
		{`{"ci":{"overflow":{"to":"github","when":"loaded"}}}`, true},
		{``, false},
		{`{"workflow":{}}`, false},
		{`{"ci":{}}`, false},
		{`{"ci":"github"}`, false},
		{`{"ci":{"overflow":{"to":"GitHub","when":"loaded"}}}`, false},
		{`{"ci":{"overflow":{"to":"vps-1","when":"loaded"}}}`, false},
		{`{"ci":{"overflow":{"to":"github","when":"always"}}}`, false},
		{`{"ci":{"overflow":{"to":"github"}}}`, false},
		{`{"ci":{"overflow":"github"}}`, false},
		{`not json`, false},
	}
	for _, c := range cases {
		overflow, ok := SaaSFoundryCiOverflow(writeSfCiManifest(t, c.manifest))
		if ok != c.want || (ok && overflow != (SfCiOverflow{To: SfCiOverflowGithub, When: SfCiOverflowLoaded})) {
			t.Errorf("%s: got %+v %v, want %v", c.manifest, overflow, ok, c.want)
		}
	}
}

// #2980 (D1): the switch is the working branch's on origin, never the checkout's, and the manifest there must name that
// same branch.
func TestCiOverflowIsReadFromTheWorkingBranchOnOrigin(t *testing.T) {
	const on = `{"workflow":{"workingBranch":"develop"},"ci":{"overflow":{"to":"github","when":"loaded"}}}`
	const off = `{"workflow":{"workingBranch":"develop"}}`
	gitWith := func(origin map[string]string) GitQuery {
		return func(args ...string) (string, bool) {
			if len(args) == 2 && args[0] == "show" {
				content, ok := origin[args[1]]
				return content, ok
			}
			return "", false
		}
	}
	cases := []struct {
		name     string
		checkout string
		origin   map[string]string
		trunk    string
	}{
		{"on on origin", off, map[string]string{"refs/remotes/origin/develop:.saasfoundry.json": on}, "develop"},
		{"on in the checkout only", on, map[string]string{"refs/remotes/origin/develop:.saasfoundry.json": off}, ""},
		{"no manifest on origin", on, map[string]string{}, ""},
		{"origin names another working branch", off, map[string]string{"refs/remotes/origin/develop:.saasfoundry.json": `{"workflow":{"workingBranch":"main"},"ci":{"overflow":{"to":"github","when":"loaded"}}}`}, ""},
		{"a branch name that is an option", `{"workflow":{"workingBranch":"--output=x"}}`, map[string]string{}, ""},
	}
	for _, c := range cases {
		overflow, trunk, ok := SaaSFoundryCiOverflowOnTrunk(writeSfCiManifest(t, c.checkout), gitWith(c.origin))
		if ok != (c.trunk != "") || trunk != c.trunk || (ok && overflow.To != SfCiOverflowGithub) {
			t.Errorf("%s: got %+v %q %v", c.name, overflow, trunk, ok)
		}
	}
}

// #2980 (D1, L5): a remote job is pinned by its workflow file, and the list stays short and printable.
func TestRemoteJobsArePinnedAndBounded(t *testing.T) {
	pipeline := func(remote string) string {
		return `{"schema":1,"name":"P","ci":{"jobs":[{"name":"gotest","run":"true","remotejobs":` + remote + `}]}}`
	}
	if report := validateWith(t, map[string]string{".molten/project.json": pipeline(`[".github/workflows/ci.yml / Backend", ".github/workflows/ci.yml / Backend (macos)"]`)}); !report.Valid {
		t.Fatalf("pinned jobs: %v", report.Errors)
	}
	many := make([]string, MaxRemoteJobs+1)
	for i := range many {
		many[i] = `".github/workflows/ci.yml / J` + strings.Repeat("x", i) + `"`
	}
	refused := map[string]string{
		`["Backend"]`:                            "is not \"<workflow file> / <job>\"",
		`["CI / Backend"]`:                       "is not \"<workflow file> / <job>\"",
		`["../ci.yml / Backend"]`:                "is not \"<workflow file> / <job>\"",
		`[".github/workflows/ci.yml / A\u0007"]`: "control character",
		`[".github/workflows/ci.yml / ` + strings.Repeat("x", MaxRemoteJobName) + `"]`: "longer than",
		`[` + strings.Join(many, ",") + `]`:                                            "at most",
		`[".github/workflows/ci.yml / A", ".github/workflows/ci.yml / A"]`:             "twice",
	}
	for remote, want := range refused {
		if report := validateWith(t, map[string]string{".molten/project.json": pipeline(remote)}); report.Valid || !hasMessage(report.Errors, want) {
			t.Errorf("%.60s: want %q, got %v", remote, want, report.Errors)
		}
	}
	if path, job, ok := SplitRemoteJob(".github/workflows/ci.yml / Backend"); !ok || path != ".github/workflows/ci.yml" || job != "Backend" {
		t.Errorf("split: %q %q %v", path, job, ok)
	}
}

func TestLocalCiStatusesAreTheManifestsRequiredOnes(t *testing.T) {
	statuses, ok := SaaSFoundryLocalCiStatuses(writeSfCiManifest(t, `{"workflow":{"localCi":{"requiredStatuses":["local-unit"," local-lint ",""]}}}`))
	if !ok || !reflect.DeepEqual(statuses, []string{"local-unit", "local-lint"}) {
		t.Fatalf("declared: %v %v", statuses, ok)
	}
	if statuses, ok := SaaSFoundryLocalCiStatuses(writeSfCiManifest(t, `{"workflow":{"localCi":{"requiredStatuses":[]}}}`)); !ok || len(statuses) != 0 {
		t.Fatalf("an empty list is declared, and requires nothing: %v %v", statuses, ok)
	}
	if _, ok := SaaSFoundryLocalCiStatuses(writeSfCiManifest(t, `{"workflow":{}}`)); ok {
		t.Fatal("no list declared")
	}
}
