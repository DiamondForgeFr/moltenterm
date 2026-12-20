// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"reflect"
	"strings"
	"testing"
)

// #2982 (FR-MC-051): a project's own machine is named by its label in the pipeline file, and what the file or the
// repository's workflows say of it is checked without reaching anything: no address, no user, no key, no token.

func runnerPipeline(ci string) string {
	return `{"schema":1,"name":"P","ci":{` + ci + `"jobs":[{"name":"gotest","run":"true"}]}}`
}

func runnerReport(t *testing.T, ci string, extra map[string]string) PipelineReport {
	t.Helper()
	files := map[string]string{".molten/project.json": runnerPipeline(ci)}
	for rel, content := range extra {
		files[rel] = content
	}
	return validateWith(t, files)
}

const selfHostedWorkflow = `name: CI
on:
  push:
    branches: [develop]
jobs:
  backend:
    name: Backend
    runs-on: [self-hosted, vps-atelier]
    steps:
      - run: go test ./...
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: golangci-lint run
`

func TestARunnerLabelNamesAMachineAndNeverWhereItIs(t *testing.T) {
	t.Parallel()
	valid := []string{"vps-atelier", "Spare_Desk2", "a", "ci2-box", strings.Repeat("a", RunnerLabelMax)}
	for _, label := range valid {
		if err := ValidRunnerLabel(label); err != nil {
			t.Errorf("%q is a label: %v", label, err)
		}
	}
	invalid := map[string]string{
		"":                                    "empty",
		"vps.atelier.example.com":             "no dot",
		"10.0.0.5":                            "no dot",
		"root@vps":                            "joined by one",
		"vps:22":                              "joined by one",
		"vps atelier":                         "joined by one",
		"ssh://vps":                           "joined by one",
		"2024":                                "only digits",
		"-vps":                                "joined by one",
		"vps-":                                "joined by one",
		"vps--atelier":                        "joined by one",
		strings.Repeat("a", RunnerLabelMax+1): "longer than",
		"self-hosted":                         "every self-hosted runner has",
		"Linux":                               "every self-hosted runner has",
		"macos":                               "every self-hosted runner has",
		"ARM64":                               "every self-hosted runner has",
		"GitHub":                              "every self-hosted runner has",
		"local":                               "every self-hosted runner has",
	}
	for label, want := range invalid {
		err := ValidRunnerLabel(label)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q is no label of a project's machine (want %q): %v", label, want, err)
		}
	}
}

// AC-1: the pipeline file names the label, and a label that is no label is an error of the file alone.
func TestTheRunnerLabelOfThePipelineIsChecked(t *testing.T) {
	t.Parallel()
	files := map[string]string{".github/workflows/ci.yml": selfHostedWorkflow}
	report := runnerReport(t, `"runner":"vps-atelier",`, files)
	if !report.Valid || len(report.Warnings) != 0 {
		t.Fatalf("a label a workflow runs on is fine: errors %v, warnings %v", report.Errors, report.Warnings)
	}
	if report.Pipeline.Ci.Runner != "vps-atelier" {
		t.Fatalf("the runner is %q", report.Pipeline.Ci.Runner)
	}
	for _, label := range []string{"root@vps", "10.0.0.5", "self-hosted"} {
		report := runnerReport(t, `"runner":"`+label+`",`, files)
		if report.Valid || !hasMessage(report.Errors, "ci.runner: the runner label") {
			t.Errorf("%q: want an error on ci.runner, got valid=%v %v", label, report.Valid, report.Errors)
		}
	}
	report = runnerReport(t, "", files)
	if !report.Valid || len(report.Warnings) != 0 {
		t.Fatalf("no runner declared says nothing: %v %v", report.Errors, report.Warnings)
	}
}

// AC-1: `molten project validate` checks that the repository's workflows use the label (`runs-on`), in every form of it.
func TestTheWorkflowsOfTheRepositoryAreCheckedForTheRunnerLabel(t *testing.T) {
	t.Parallel()
	workflow := func(runsOn string) string {
		return "name: CI\non: push\njobs:\n  backend:\n    " + runsOn + "\n    steps:\n      - run: go test ./...\n"
	}
	cases := map[string]struct {
		files  map[string]string
		unused bool
	}{
		"a list":                            {files: map[string]string{".github/workflows/ci.yml": selfHostedWorkflow}},
		"one label":                         {files: map[string]string{".github/workflows/ci.yml": workflow("runs-on: vps-atelier")}},
		"another case":                      {files: map[string]string{".github/workflows/ci.yml": workflow("runs-on: [self-hosted, VPS-Atelier]")}},
		"a group and labels":                {files: map[string]string{".github/workflows/ci.yml": workflow("runs-on:\n      group: ci\n      labels: [vps-atelier]")}},
		"an expression":                     {files: map[string]string{".github/workflows/ci.yml": workflow("runs-on: ${{ github.event_name == 'push' && 'vps-atelier' || 'ubuntu-latest' }}")}},
		"a matrix":                          {files: map[string]string{".github/workflows/ci.yml": workflow("runs-on: ${{ matrix.os }}\n    strategy:\n      matrix:\n        os: [vps-atelier, ubuntu-latest]")}},
		"the yaml extension":                {files: map[string]string{".github/workflows/ci.yaml": workflow("runs-on: vps-atelier")}},
		"hosted runners only":               {files: map[string]string{".github/workflows/ci.yml": workflow("runs-on: ubuntu-latest")}, unused: true},
		"a longer label":                    {files: map[string]string{".github/workflows/ci.yml": workflow("runs-on: vps-atelier-2")}, unused: true},
		"an expression that names no label": {files: map[string]string{".github/workflows/ci.yml": workflow("runs-on: ${{ matrix.os }}\n    strategy:\n      matrix:\n        os: [ubuntu-latest]")}, unused: true},
		"no workflow":                       {files: map[string]string{}, unused: true},
		"a file that is no workflow":        {files: map[string]string{".github/workflows/ci.yml": "jobs: [not, a, map"}, unused: true},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			report := runnerReport(t, `"runner":"vps-atelier",`, tc.files)
			if !report.Valid {
				t.Fatalf("a label no workflow uses is a warning, not an error: %v", report.Errors)
			}
			if got := hasMessage(report.Warnings, `no workflow of this repository runs on "vps-atelier"`); got != tc.unused {
				t.Fatalf("warnings %v, want one about the unused label: %v", report.Warnings, tc.unused)
			}
		})
	}
}

// AC-3 (security notes): a job on the project's machine that a pull request from a fork can start runs that fork's code
// there, so the validator says so unless the job's own condition keeps forks off it.
func TestAJobOnTheRunnerThatAForkCanStartIsWarned(t *testing.T) {
	t.Parallel()
	workflow := func(on string, condition string) string {
		return "name: CI\non: " + on + "\njobs:\n  backend:\n    runs-on: [self-hosted, vps-atelier]\n" + condition + "    steps:\n      - run: go test ./...\n"
	}
	cases := map[string]struct {
		workflow string
		warns    bool
	}{
		"pushes only":                     {workflow: workflow("push", "")},
		"a pull request":                  {workflow: workflow("pull_request", ""), warns: true},
		"a pull request target":           {workflow: workflow("[push, pull_request_target]", ""), warns: true},
		"a mapping of events":             {workflow: workflow("\n  pull_request:\n    branches: [develop]", ""), warns: true},
		"guarded by the head repository":  {workflow: workflow("pull_request", "    if: github.event.pull_request.head.repo.full_name == github.repository\n")},
		"guarded to pushes":               {workflow: workflow("[push, pull_request]", "    if: github.event_name == 'push'\n")},
		"guarded on the repository":       {workflow: workflow("pull_request", "    if: github.repository == 'acme/app'\n")},
		"a condition on the owner is not": {workflow: workflow("pull_request", "    if: github.repository_owner == 'acme'\n"), warns: true},
		"a schedule":                      {workflow: workflow("\n  schedule:\n    - cron: '0 3 * * *'", "")},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			report := runnerReport(t, `"runner":"vps-atelier",`, map[string]string{".github/workflows/ci.yml": tc.workflow})
			if !report.Valid {
				t.Fatalf("errors: %v", report.Errors)
			}
			if got := hasMessage(report.Warnings, "from a fork would run its code on that machine"); got != tc.warns {
				t.Fatalf("warnings %v, want the fork warning: %v", report.Warnings, tc.warns)
			}
		})
	}
}

// AC-4: no address and no credential goes in a project file. The validator refuses a field that would hold one, wherever
// the pipeline's ci block has room for it, and a runner that is not a plain label.
func TestAProjectFileNeverHoldsAnAddressOrACredential(t *testing.T) {
	t.Parallel()
	files := map[string]string{".github/workflows/ci.yml": selfHostedWorkflow}
	refused := map[string]string{
		"a host":                 `"runner":"vps-atelier","host":"203.0.113.7",`,
		"an address":             `"runner":"vps-atelier","address":"vps.example.com",`,
		"a user":                 `"runner":"vps-atelier","user":"ci",`,
		"a port":                 `"runner":"vps-atelier","port":22,`,
		"an ssh key":             `"runner":"vps-atelier","sshKey":"-----BEGIN OPENSSH PRIVATE KEY-----",`,
		"a private key file":     `"runner":"vps-atelier","private_key":"~/.ssh/id_ed25519",`,
		"a token":                `"runner":"vps-atelier","token":"AABBCC",`,
		"a registration token":   `"runner":"vps-atelier","registrationToken":"AABBCC",`,
		"a password":             `"runner":"vps-atelier","password":"hunter2",`,
		"a url":                  `"runner":"vps-atelier","url":"https://vps.example.com",`,
		"a runner as an object":  `"runner":{"label":"vps-atelier","host":"203.0.113.7","token":"AABBCC"},`,
		"an address as a label":  `"runner":"ci@203.0.113.7",`,
		"a host name as a label": `"runner":"vps.example.com",`,
	}
	for name, ci := range refused {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			report := runnerReport(t, ci, files)
			if report.Valid {
				t.Fatalf("the file is valid: it must refuse this (%s)", ci)
			}
			for _, message := range report.Errors {
				if strings.Contains(message, "AABBCC") || strings.Contains(message, "hunter2") || strings.Contains(message, "PRIVATE KEY") {
					t.Fatalf("the refusal repeats the secret it refuses: %q", message)
				}
			}
		})
	}
	t.Run("a job's own field", func(t *testing.T) {
		t.Parallel()
		report := validateWith(t, map[string]string{".molten/project.json": `{"schema":1,"name":"P","ci":{"jobs":[{"name":"gotest","run":"true","password":"x"}]}}`})
		if report.Valid || !hasMessage(report.Errors, "ci.jobs[0].password: refused") {
			t.Fatalf("a job holds no credential: %v", report.Errors)
		}
	})
	t.Run("an environment variable is the developer's own name", func(t *testing.T) {
		t.Parallel()
		report := validateWith(t, map[string]string{".molten/project.json": `{"schema":1,"name":"P","ci":{"jobs":[{"name":"gotest","run":"true","env":{"GITHUB_TOKEN":"from the shell","HOST":"x"}}]}}`})
		if !report.Valid {
			t.Fatalf("the names of a job's environment variables are no fields of the file: %v", report.Errors)
		}
	})
	t.Run("another unknown field stays a warning", func(t *testing.T) {
		t.Parallel()
		report := validateWith(t, map[string]string{".molten/project.json": `{"schema":1,"name":"P","ci":{"jobs":[{"name":"gotest","run":"true"}],"futurething":1}}`})
		if !report.Valid || !hasMessage(report.Warnings, `unknown field "futurething"`) {
			t.Fatalf("errors %v, warnings %v", report.Errors, report.Warnings)
		}
	})
	t.Run("a proposed pipeline is refused too", func(t *testing.T) {
		t.Parallel()
		report := ValidatePipelineData(t.TempDir(), []byte(runnerPipeline(`"runner":"vps-atelier","host":"203.0.113.7",`)))
		if report.Valid {
			t.Fatalf("the release setup writes only fields this build knows: %v", report.Errors)
		}
	})
}

// AC-4: the types that carry a machine out of the project's files hold a label, and never a place or a way in.
func TestWhatCarriesAMachineHoldsNoAddressOrCredential(t *testing.T) {
	t.Parallel()
	for _, value := range []any{DeclaredRunner{}, PipelineCi{}} {
		typ := reflect.TypeOf(value)
		for i := 0; i < typ.NumField(); i++ {
			name := typ.Field(i).Tag.Get("json")
			name, _, _ = strings.Cut(name, ",")
			if name != "" && RefusedField("ci."+name) {
				t.Errorf("%s.%s (%q) is a field that holds an address or a credential", typ.Name(), typ.Field(i).Name, name)
			}
		}
	}
}

// SaaSFoundryAI names the machines (ci.resources.machines[].label); MoltenTerm only reads the labels.
func TestTheMachinesOfTheManifestAreReadByLabel(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeProjectFile(t, dir, ProjectSaaSFoundryFile, `{"ci":{"resources":{"machines":[
		{"label":"vps-atelier","platform":"linux","trusted":false,"address":"203.0.113.7"},
		{"label":"VPS-ATELIER","platform":"linux","trusted":false},
		{"label":"a.b.example.com","platform":"linux","trusted":false},
		{"label":"github","platform":"linux","trusted":false},
		{"label":"spare-desk","platform":"macos","trusted":true}]}}}`)
	got := SaaSFoundryMachines(dir)
	if len(got) != 2 || got[0].Label != "vps-atelier" || got[1].Label != "spare-desk" {
		t.Fatalf("machines: %+v", got)
	}
	if got[1].Key != "ci.resources.machines[4].label" || got[1].File != ProjectSaaSFoundryFile || got[1].From != RunnerFromManifest {
		t.Fatalf("where the label is named: %+v", got[1])
	}
	pipeline := &Pipeline{Ci: &PipelineCi{Runner: "Spare-Desk"}}
	declared := DeclaredRunners(dir, pipeline)
	if len(declared) != 2 || declared[0].Label != "Spare-Desk" || declared[0].From != RunnerFromPipeline || declared[1].Label != "vps-atelier" {
		t.Fatalf("the pipeline's label first, a machine named twice once: %+v", declared)
	}
	if len(DeclaredRunners(t.TempDir(), nil)) != 0 {
		t.Fatal("a project that names no machine declares none")
	}
}
