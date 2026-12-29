// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"encoding/json"
	"strings"
	"testing"
)

const ciWorkflowFile = `name: CI
on: push
jobs:
  backend:
    name: Backend
    runs-on: ubuntu-latest
    steps:
      - run: go test ./...
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: golangci-lint run
  frontend:
    name: Test (${{ matrix.os }})
    strategy:
      matrix:
        os: [ubuntu, macos]
    runs-on: ${{ matrix.os }}
    steps:
      - run: npm test
`

const backendJob = ".github/workflows/ci.yml / Backend"

func placementPipeline(job string) string {
	return `{"schema":1,"name":"P","ci":{"jobs":[` + job + `]}}`
}

func placementReport(t *testing.T, job string, extra map[string]string) PipelineReport {
	t.Helper()
	files := map[string]string{".molten/project.json": placementPipeline(job)}
	for rel, content := range extra {
		files[rel] = content
	}
	return validateWith(t, files)
}

// FR-MC-050 (AC-1): a job says where it runs, and only what its own file contradicts is an error.
func TestAJobsPlacementIsCheckedInItsFile(t *testing.T) {
	t.Parallel()
	remote := `"remotejobs":["` + backendJob + `"]`
	cases := map[string]struct {
		job     string
		error   string
		warning string
	}{
		"no placement":              {job: `{"name":"gotest","run":"true",` + remote + `}`},
		"local":                     {job: `{"name":"gotest","run":"true","placement":"local"}`},
		"local with remote jobs":    {job: `{"name":"gotest","run":"true","placement":"local",` + remote + `}`},
		"remote":                    {job: `{"name":"gotest","run":"true","placement":"remote",` + remote + `}`},
		"loaded":                    {job: `{"name":"gotest","run":"true","placement":"loaded",` + remote + `}`},
		"an unknown placement":      {job: `{"name":"gotest","run":"true","placement":"sometimes",` + remote + `}`, error: `placement must be local, remote, loaded or left out (got "sometimes")`},
		"remote with no remote job": {job: `{"name":"gotest","run":"true","placement":"remote"}`, error: `placement "remote" needs remotejobs`},
		"loaded with no remote job": {job: `{"name":"gotest","run":"true","placement":"loaded"}`, error: `placement "loaded" needs remotejobs`},
		"needs this computer":       {job: `{"name":"gold","run":"true","needscomputer":true}`},
		"pinned and placed remote":  {job: `{"name":"gold","run":"true","needscomputer":true,"placement":"remote",` + remote + `}`, warning: "needscomputer keeps this job on this computer"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			report := placementReport(t, tc.job, map[string]string{".github/workflows/ci.yml": ciWorkflowFile})
			switch {
			case tc.error != "":
				if report.Valid || !hasMessage(report.Errors, tc.error) {
					t.Fatalf("want the error %q, got valid=%v %v", tc.error, report.Valid, report.Errors)
				}
			case !report.Valid:
				t.Fatalf("errors: %v", report.Errors)
			}
			if tc.warning != "" && !hasMessage(report.Warnings, tc.warning) {
				t.Fatalf("want the warning %q, got %v", tc.warning, report.Warnings)
			}
			if tc.warning == "" && tc.error == "" && len(report.Warnings) != 0 {
				t.Fatalf("no warning expected: %v", report.Warnings)
			}
		})
	}
}

// FR-MC-050 (AC-6): a remote job that the repository's workflows do not define is reported, by its file and by its name,
// and the matrix and reusable-workflow forms of a name still match.
func TestARemoteJobTheWorkflowsDoNotDefineIsReported(t *testing.T) {
	t.Parallel()
	files := map[string]string{
		".github/workflows/ci.yml":     ciWorkflowFile,
		".github/workflows/broken.yml": "jobs: [not, a, map",
	}
	defined := []string{
		backendJob,
		".github/workflows/ci.yml / Backend (ubuntu-latest)",
		".github/workflows/ci.yml / lint",
		".github/workflows/ci.yml / Test (ubuntu)",
	}
	for _, name := range defined {
		report := placementReport(t, `{"name":"gotest","run":"true","remotejobs":["`+name+`"]}`, files)
		if !report.Valid || len(report.Warnings) != 0 {
			t.Errorf("%s is defined: errors %v, warnings %v", name, report.Errors, report.Warnings)
		}
	}
	missing := map[string]string{
		".github/workflows/ci.yml / Frontend": "defines no job of that name",
		".github/workflows/ci.yml / Backen":   "defines no job of that name",
		".github/workflows/ghost.yml / Build": "does not exist in this repository",
		".github/workflows/broken.yml / Any":  "could not be read as a workflow",
	}
	for name, want := range missing {
		report := placementReport(t, `{"name":"gotest","run":"true","remotejobs":["`+name+`"]}`, files)
		if !report.Valid {
			t.Errorf("%s: an undefined remote job is a warning, not an error: %v", name, report.Errors)
		}
		if !hasMessage(report.Warnings, want) || !hasMessage(report.Warnings, "ci.jobs[0] (gotest)") {
			t.Errorf("%s: want a warning with %q, got %v", name, want, report.Warnings)
		}
	}
}

// FR-MC-050 (AC-6): in a SaaSFoundryAI project a job placed remote needs ci.overflow, or it runs here.
func TestAJobPlacedRemoteInASaaSFoundryProjectNeedsCiOverflow(t *testing.T) {
	t.Parallel()
	const overflow = `{"ci":{"overflow":{"to":"github","when":"loaded"}}}`
	job := func(placement string) string {
		return `{"name":"gotest","run":"true","placement":"` + placement + `","remotejobs":["` + backendJob + `"]}`
	}
	cases := map[string]struct {
		manifest  string
		placement string
		warns     bool
	}{
		"remote, no overflow":                 {manifest: `{"workflow":{}}`, placement: "remote", warns: true},
		"loaded, no overflow":                 {manifest: `{"workflow":{}}`, placement: "loaded", warns: true},
		"remote, overflow":                    {manifest: overflow, placement: "remote"},
		"local, no overflow":                  {manifest: `{"workflow":{}}`, placement: "local"},
		"remote, not SaaSFoundry":             {placement: "remote"},
		"remote, overflow to another machine": {manifest: `{"ci":{"overflow":{"to":"vps-1","when":"loaded"}}}`, placement: "remote", warns: true},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			extra := map[string]string{".github/workflows/ci.yml": ciWorkflowFile}
			if tc.manifest != "" {
				extra[ProjectSaaSFoundryFile] = tc.manifest
			}
			report := placementReport(t, job(tc.placement), extra)
			if !report.Valid {
				t.Fatalf("errors: %v", report.Errors)
			}
			if got := hasMessage(report.Warnings, "needs ci.overflow"); got != tc.warns {
				t.Fatalf("warnings %v, want one about ci.overflow: %v", report.Warnings, tc.warns)
			}
		})
	}
}

const spacedPipeline = `{
  "schema": 1,
  "name": "P",
  "ci": {
    "jobs": [
      {
        "name": "lint",
        "run": "echo \"}\" {"
      },
      {
        "name": "gotest",
        "env": {"name": "lint"},
        "run": "go test ./...",
        "remotejobs": [".github/workflows/ci.yml / Backend"],
        "cwd": "."
      }
    ]
  }
}
`

func jobsOf(t *testing.T, data []byte) []PipelineJob {
	t.Helper()
	var pipeline Pipeline
	if err := json.Unmarshal(data, &pipeline); err != nil {
		t.Fatalf("not JSON any more: %v\n%s", err, data)
	}
	return pipeline.Ci.Jobs
}

// FR-MC-050 (AC-5): setting a placement changes that member of that job, and nothing else of the file.
func TestSettingAPlacementChangesOnlyThatMember(t *testing.T) {
	t.Parallel()
	set, err := SetJobPlacement([]byte(spacedPipeline), "gotest", PipelinePlacementRemote)
	if err != nil {
		t.Fatal(err)
	}
	want := strings.Replace(spacedPipeline, `"remotejobs": [".github/workflows/ci.yml / Backend"],`, `"remotejobs": [".github/workflows/ci.yml / Backend"],`+"\n        "+`"placement": "remote",`, 1)
	if string(set) != want {
		t.Fatalf("the new member follows remotejobs, with the layout around it:\n%s", set)
	}
	jobs := jobsOf(t, set)
	if jobs[0].Placement != "" || jobs[1].Placement != PipelinePlacementRemote || jobs[1].Env["name"] != "lint" {
		t.Fatalf("only gotest changed: %+v", jobs)
	}

	replaced, err := SetJobPlacement(set, "gotest", PipelinePlacementLoaded)
	if err != nil || string(replaced) != strings.Replace(want, `"remote"`, `"loaded"`, 1) {
		t.Fatalf("replaced in place: %v\n%s", err, replaced)
	}
	back, err := SetJobPlacement(replaced, "gotest", "")
	if err != nil || string(back) != spacedPipeline {
		t.Fatalf("taking it away gives the file back as it was: %v\n%s", err, back)
	}
	unchanged, err := SetJobPlacement([]byte(spacedPipeline), "gotest", "")
	if err != nil || string(unchanged) != spacedPipeline {
		t.Fatalf("no placement to take away: %v\n%s", err, unchanged)
	}
}

// The layouts a hand-written file has: one line or spaced colons, a job with a single member, and a placement taken away
// from the first, the middle or the end of its job.
func TestSettingAPlacementKeepsTheLayoutOfAnyFile(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		before string
		set    string
		after  string
	}{
		"one line": {
			before: `{"ci":{"jobs":[{"name":"a","run":"true","remotejobs":["x / y"]}]}}`,
			set:    "remote",
			after:  `{"ci":{"jobs":[{"name":"a","run":"true","remotejobs":["x / y"],"placement":"remote"}]}}`,
		},
		"no remote jobs, appended": {
			before: `{"ci":{"jobs":[{"name":"a","run":"true"}]}}`,
			set:    "local",
			after:  `{"ci":{"jobs":[{"name":"a","run":"true","placement":"local"}]}}`,
		},
		"a job with one member": {
			before: `{"ci":{"jobs":[{"name":"a"}]}}`,
			set:    "local",
			after:  `{"ci":{"jobs":[{"name":"a","placement":"local"}]}}`,
		},
		"colon with a space": {
			before: `{"ci": {"jobs": [{"name": "a", "run": "true"}]}}`,
			set:    "local",
			after:  `{"ci": {"jobs": [{"name": "a", "run": "true", "placement": "local"}]}}`,
		},
		"cleared, first member": {
			before: `{"ci":{"jobs":[{"placement":"local","name":"a","run":"true"}]}}`,
			after:  `{"ci":{"jobs":[{"name":"a","run":"true"}]}}`,
		},
		"cleared, middle member": {
			before: `{"ci":{"jobs":[{"name":"a","placement":"local","run":"true"}]}}`,
			after:  `{"ci":{"jobs":[{"name":"a","run":"true"}]}}`,
		},
		"cleared, last member": {
			before: `{"ci":{"jobs":[{"name":"a","run":"true","placement":"local"}]}}`,
			after:  `{"ci":{"jobs":[{"name":"a","run":"true"}]}}`,
		},
		"cleared, the name beside it": {
			before: `{"ci":{"jobs":[{"name":"a","placement":"local"}]}}`,
			after:  `{"ci":{"jobs":[{"name":"a"}]}}`,
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			got, err := SetJobPlacement([]byte(tc.before), "a", tc.set)
			if err != nil {
				t.Fatal(err)
			}
			if string(got) != tc.after {
				t.Fatalf("got  %s\nwant %s", got, tc.after)
			}
		})
	}
}

// Review of #3014: the decoder keeps a key whatever its case, so an edit that looked for the exact spelling added a second
// member and the runs went on reading the first. Every key the edit walks through, and the placement itself, is found as
// the decoder finds it, and what the file then says is what was asked.
func TestSettingAPlacementFindsMembersTheWayTheDecoderDoes(t *testing.T) {
	t.Parallel()
	const file = `{"CI":{"JOBS":[{"NAME":"go","run":"true","RemoteJobs":["x / y"],"Placement":"remote"}]}}`
	for _, placement := range []string{PipelinePlacementLocal, PipelinePlacementLoaded, PipelinePlacementRemote} {
		t.Run(placement, func(t *testing.T) {
			t.Parallel()
			edited, err := SetJobPlacement([]byte(file), "go", placement)
			if err != nil {
				t.Fatal(err)
			}
			if got := jobsOf(t, edited)[0].Placement; got != placement {
				t.Fatalf("the file now says %q, not %q:\n%s", got, placement, edited)
			}
			if strings.Count(strings.ToLower(string(edited)), `"placement"`) != 1 {
				t.Fatalf("one placement member, not two:\n%s", edited)
			}
		})
	}
	cleared, err := SetJobPlacement([]byte(file), "go", "")
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"CI":{"JOBS":[{"NAME":"go","run":"true","RemoteJobs":["x / y"]}]}}`; string(cleared) != want {
		t.Fatalf("the member is taken away whatever its case:\n%s", cleared)
	}
	if got := jobsOf(t, cleared)[0].Placement; got != "" {
		t.Fatalf("the default applies again, not %q", got)
	}
	added, err := SetJobPlacement([]byte(`{"ci":{"jobs":[{"name":"go","REMOTEJOBS":["x / y"],"run":"true"}]}}`), "go", PipelinePlacementLocal)
	if want := `{"ci":{"jobs":[{"name":"go","REMOTEJOBS":["x / y"],"placement":"local","run":"true"}]}}`; err != nil || string(added) != want {
		t.Fatalf("the new member follows remotejobs whatever its case: %v\n%s", err, added)
	}
}

// A member that is there twice is one the decoder keeps the last of: the edit refuses rather than change the other.
func TestSettingAPlacementRefusesAMemberThatIsThereTwice(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"placement":                 `{"ci":{"jobs":[{"name":"go","placement":"remote","remotejobs":["x / y"],"placement":"local"}]}}`,
		"placement in two cases":    `{"ci":{"jobs":[{"name":"go","remotejobs":["x / y"],"Placement":"remote","placement":"local"}]}}`,
		"the job's name":            `{"ci":{"jobs":[{"name":"go","name":"lint","run":"true"}]}}`,
		"jobs":                      `{"ci":{"jobs":[{"name":"go"}],"Jobs":[{"name":"lint"}]}}`,
		"ci":                        `{"ci":{"jobs":[{"name":"go"}]},"CI":{"jobs":[{"name":"lint"}]}}`,
		"a name of another job":     `{"ci":{"jobs":[{"name":"lint","name":"x"},{"name":"go"}]}}`,
		"placement, taken away too": `{"ci":{"jobs":[{"name":"go","placement":"remote","Placement":"local"}]}}`,
	}
	for name, file := range cases {
		for _, placement := range []string{PipelinePlacementLocal, ""} {
			if _, err := SetJobPlacement([]byte(file), "go", placement); err == nil || !strings.Contains(err.Error(), "more than once") {
				t.Errorf("%s, placement %q: %v", name, placement, err)
			}
		}
	}
}

func TestSettingAPlacementRefusesWhatItCannotDo(t *testing.T) {
	t.Parallel()
	if _, err := SetJobPlacement([]byte(spacedPipeline), "nothing", PipelinePlacementLocal); err == nil || !strings.Contains(err.Error(), `no CI job "nothing"`) {
		t.Errorf("an unknown job: %v", err)
	}
	if _, err := SetJobPlacement([]byte(spacedPipeline), "gotest", "sometimes"); err == nil || !strings.Contains(err.Error(), "a placement is local, remote, loaded") {
		t.Errorf("an unknown placement: %v", err)
	}
	if _, err := SetJobPlacement([]byte(`{"name":"P"}`), "gotest", PipelinePlacementLocal); err == nil {
		t.Error("a pipeline with no ci.jobs")
	}
	for _, broken := range []string{``, `[]`, `{"ci":{"jobs":[{"name":"gotest"`, `{"ci":{"jobs":[{"name":"gotest","run":"unterminated}]}}`} {
		if _, err := SetJobPlacement([]byte(broken), "gotest", PipelinePlacementLocal); err == nil {
			t.Errorf("%q is not a pipeline", broken)
		}
	}
}

// The file a placement makes is validated as the project's own: a placement that would make it invalid is refused by the
// caller, which asks ValidatePipelineBytes.
func TestAProposedPipelineIsValidatedLikeTheFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeProjectFile(t, dir, ".github/workflows/ci.yml", ciWorkflowFile)
	data, err := SetJobPlacement([]byte(spacedPipeline), "lint", PipelinePlacementRemote)
	if err != nil {
		t.Fatal(err)
	}
	report := ValidatePipelineBytes(dir, data)
	if report.Valid || !hasMessage(report.Errors, `placement "remote" needs remotejobs`) {
		t.Fatalf("lint has no remote job: %v", report.Errors)
	}
	data, err = SetJobPlacement([]byte(spacedPipeline), "gotest", PipelinePlacementRemote)
	if err != nil {
		t.Fatal(err)
	}
	if report := ValidatePipelineBytes(dir, data); !report.Valid || report.Pipeline.Ci.Jobs[1].Placement != PipelinePlacementRemote {
		t.Fatalf("gotest has one: %v", report.Errors)
	}
	withUnknown := strings.Replace(spacedPipeline, `"schema": 1,`, `"schema": 1, "fromanewerversion": true,`, 1)
	if report := ValidatePipelineBytes(dir, []byte(withUnknown)); !report.Valid || !hasMessage(report.Warnings, "fromanewerversion") {
		t.Fatalf("a field this build does not know is a warning here: %v %v", report.Errors, report.Warnings)
	}
}
