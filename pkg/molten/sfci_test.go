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
	// repo: a repository on branch, whose commit holds manifest (none when empty), fetched as origin/<branch>.
	repo := func(t *testing.T, branch string, manifest string) string {
		dir := t.TempDir()
		gitIn(t, dir, "init", "-q", "-b", branch)
		if manifest != "" {
			if err := os.WriteFile(filepath.Join(dir, ProjectSaaSFoundryFile), []byte(manifest), 0644); err != nil {
				t.Fatal(err)
			}
			gitIn(t, dir, "add", "-A")
		}
		gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "init")
		gitIn(t, dir, "update-ref", "refs/remotes/origin/"+branch, "HEAD")
		return dir
	}
	read := func(git GitQuery) (bool, string, error) {
		overflow, trunk, err := SaaSFoundryCiOverflowOnTrunk(git)
		return overflow.To == SfCiOverflowGithub, trunk, err
	}
	t.Run("on on origin", func(t *testing.T) {
		if on, trunk, err := read(ExecGitQuery(repo(t, "develop", on))); !on || trunk != "develop" || err != nil {
			t.Fatalf("%v %q %v", on, trunk, err)
		}
	})
	t.Run("on in the checkout only", func(t *testing.T) {
		dir := repo(t, "develop", off)
		if err := os.WriteFile(filepath.Join(dir, ProjectSaaSFoundryFile), []byte(on), 0644); err != nil {
			t.Fatal(err)
		}
		if on, _, err := read(ExecGitQuery(dir)); on || err != nil {
			t.Fatalf("%v %v", on, err)
		}
	})
	t.Run("no manifest on origin", func(t *testing.T) {
		if on, _, err := read(ExecGitQuery(repo(t, "develop", ""))); on || err != nil {
			t.Fatalf("%v %v", on, err)
		}
	})
	t.Run("origin names another working branch", func(t *testing.T) {
		if on, _, err := read(ExecGitQuery(repo(t, "develop", `{"workflow":{"workingBranch":"main"},"ci":{"overflow":{"to":"github","when":"loaded"}}}`))); on || err != nil {
			t.Fatalf("%v %v", on, err)
		}
	})
	// H1b: a branch only checked out is no working branch, whatever origin holds for it.
	t.Run("a trunk taken from the checkout", func(t *testing.T) {
		const feature = `{"workflow":{"workingBranch":"feature/9-x"},"ci":{"overflow":{"to":"github","when":"loaded"}}}`
		if on, trunk, err := read(ExecGitQuery(repo(t, "feature/9-x", feature))); on || trunk != "" || err != nil {
			t.Fatalf("%v %q %v", on, trunk, err)
		}
	})
	// H1b: origin/HEAD naming a revision, not a branch, is no working branch.
	t.Run("a trunk that is a revision", func(t *testing.T) {
		git := ExecGitQuery(repo(t, "develop", on))
		revision := func(args ...string) (string, bool) {
			if len(args) > 0 && args[0] == "symbolic-ref" && args[len(args)-1] == "refs/remotes/origin/HEAD" {
				return "origin/develop~1", true
			}
			if len(args) > 0 && args[0] == "rev-parse" && strings.Contains(args[len(args)-1], "develop~1") {
				return "x", true
			}
			return git(args...)
		}
		if on, trunk, err := read(revision); on || trunk != "" || err != nil {
			t.Fatalf("%v %q %v", on, trunk, err)
		}
	})
	// N3: a manifest on origin that cannot be read is not "off": the caller says so and asks for no trust again.
	t.Run("a manifest that cannot be read", func(t *testing.T) {
		git := ExecGitQuery(repo(t, "develop", on))
		failing := func(args ...string) (string, bool) {
			if len(args) > 0 && args[0] == "show" {
				return "", false
			}
			return git(args...)
		}
		if on, trunk, err := read(failing); on || trunk != "develop" || err == nil {
			t.Fatalf("%v %q %v", on, trunk, err)
		}
	})
}

// FR-MC-050 (AC-2, AC-3): whether a project is SaaSFoundryAI's is what the working branch on origin holds, apart from what
// its switch says: with the manifest, ci.overflow decides and the repository's visibility never does.
func TestTheWorkingBranchSaysWhetherTheProjectIsSaaSFoundrys(t *testing.T) {
	t.Parallel()
	const on = `{"workflow":{"workingBranch":"develop"},"ci":{"overflow":{"to":"github","when":"loaded"}}}`
	const off = `{"workflow":{"workingBranch":"develop"}}`
	cases := map[string]struct {
		manifest string
		held     bool
		overflow bool
	}{
		"switch on":                   {manifest: on, held: true, overflow: true},
		"switch off":                  {manifest: off, held: true},
		"another working branch":      {manifest: `{"workflow":{"workingBranch":"main"},"ci":{"overflow":{"to":"github","when":"loaded"}}}`, held: true},
		"a manifest that is not JSON": {manifest: `not json`, held: true},
		"no manifest":                 {},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			gitIn(t, dir, "init", "-q", "-b", "develop")
			if tc.manifest != "" {
				if err := os.WriteFile(filepath.Join(dir, ProjectSaaSFoundryFile), []byte(tc.manifest), 0644); err != nil {
					t.Fatal(err)
				}
				gitIn(t, dir, "add", "-A")
			}
			gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "init")
			gitIn(t, dir, "update-ref", "refs/remotes/origin/develop", "HEAD")
			got, err := SaaSFoundryCiOnTrunk(ExecGitQuery(dir))
			if err != nil || got.Trunk != "develop" || got.Manifest != tc.held || (got.Overflow.To == SfCiOverflowGithub) != tc.overflow {
				t.Fatalf("%+v %v", got, err)
			}
		})
	}
	t.Run("a manifest only in the checkout", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		gitIn(t, dir, "init", "-q", "-b", "develop")
		gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "init")
		gitIn(t, dir, "update-ref", "refs/remotes/origin/develop", "HEAD")
		if err := os.WriteFile(filepath.Join(dir, ProjectSaaSFoundryFile), []byte(on), 0644); err != nil {
			t.Fatal(err)
		}
		got, err := SaaSFoundryCiOnTrunk(ExecGitQuery(dir))
		if err != nil || got.Manifest || got.Overflow.To != "" {
			t.Fatalf("the checkout says nothing: %+v %v", got, err)
		}
	})
	t.Run("no working branch on origin", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		gitIn(t, dir, "init", "-q", "-b", "develop")
		gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "init")
		if got, err := SaaSFoundryCiOnTrunk(ExecGitQuery(dir)); err != nil || got != (SfCiTrunk{}) {
			t.Fatalf("%+v %v", got, err)
		}
	})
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
		`[".github/workflows/ci.yml / A‮B"]`:     "invisible format character",
		`[".github/workflows/ci.yml / A‍B"]`:     "invisible format character",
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
