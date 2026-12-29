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
// there. The validator says so for every such job: when no condition of the job keeps your own workflows from sending forks
// there, and, in a second wording, when one does, since a fork's pull request runs its own copy of the workflow file and can
// drop the condition. Only a job no pull request reaches goes without a word.
func TestAJobOnTheRunnerThatAForkCanStartIsWarned(t *testing.T) {
	t.Parallel()
	workflow := func(on string, condition string) string {
		return "name: CI\non: " + on + "\njobs:\n  backend:\n    runs-on: [self-hosted, vps-atelier]\n" + condition + "    steps:\n      - run: go test ./...\n"
	}
	cases := map[string]struct {
		workflow string
		warns    bool
		// second: the job has a guard, and the warning says the guard is a second line only.
		second bool
	}{
		"pushes only":                     {workflow: workflow("push", "")},
		"a pull request":                  {workflow: workflow("pull_request", ""), warns: true},
		"a pull request target":           {workflow: workflow("[push, pull_request_target]", ""), warns: true},
		"a mapping of events":             {workflow: workflow("\n  pull_request:\n    branches: [develop]", ""), warns: true},
		"guarded by the head repository":  {workflow: workflow("pull_request", "    if: github.event.pull_request.head.repo.full_name == github.repository\n"), second: true},
		"guarded to pushes":               {workflow: workflow("[push, pull_request]", "    if: github.event_name == 'push'\n"), second: true},
		"a condition on the owner is not": {workflow: workflow("pull_request", "    if: github.repository_owner == 'acme'\n"), warns: true},
		"a schedule":                      {workflow: workflow("\n  schedule:\n    - cron: '0 3 * * *'", "")},

		// github.repository is the base repository on a fork's pull request, so naming it keeps nothing out.
		"a condition on the repository is not": {workflow: workflow("pull_request", "    if: github.repository == 'acme/app'\n"), warns: true},
		"the repository on a target is not":    {workflow: workflow("pull_request_target", "    if: github.repository == 'acme/app'\n"), warns: true},
		// A comparison turned around lets in exactly the pull requests that must stay out.
		"the head repository inverted":            {workflow: workflow("pull_request", "    if: github.event.pull_request.head.repo.full_name != github.repository\n"), warns: true},
		"anything but a pull request on a target": {workflow: workflow("pull_request_target", "    if: github.event_name != 'pull_request'\n"), warns: true},
		"anything but a pull request":             {workflow: workflow("[push, pull_request]", "    if: github.event_name != 'pull_request'\n"), warns: true},
		"a head repository that is only named":    {workflow: workflow("pull_request", "    if: contains(github.event.pull_request.head.repo.full_name, 'acme')\n"), warns: true},
		// The forms that do guard, in the shapes a project writes them.
		"the head repository, turned around":     {workflow: workflow("pull_request", "    if: github.repository == github.event.pull_request.head.repo.full_name\n"), second: true},
		"the head repository in an expression":   {workflow: workflow("pull_request", "    if: ${{ github.event.pull_request.head.repo.full_name == github.repository }}\n"), second: true},
		"the head repository and another":        {workflow: workflow("pull_request", "    if: github.actor != 'dependabot[bot]' && github.event.pull_request.head.repo.full_name == github.repository\n"), second: true},
		"pushes or the head repository":          {workflow: workflow("[push, pull_request]", "    if: github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository\n"), second: true},
		"a guard in parentheses":                 {workflow: workflow("pull_request", "    if: (github.event.pull_request.head.repo.full_name == github.repository)\n"), second: true},
		"a guard that is only one side of an or": {workflow: workflow("[push, pull_request]", "    if: github.event_name == 'push' || github.actor == 'octocat'\n"), warns: true},
		"pushes or pull requests":                {workflow: workflow("[push, pull_request]", "    if: github.event_name == 'push' || github.event_name == 'pull_request'\n"), warns: true},
		"a guard under a negation":               {workflow: workflow("[push, pull_request]", "    if: ${{ !(github.event_name == 'push') }}\n"), warns: true},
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
			if got := hasMessage(report.Warnings, "by a condition that is only a second line"); got != tc.second {
				t.Fatalf("warnings %v, want the warning about a guard that is a second line: %v", report.Warnings, tc.second)
			}
		})
	}
}

// The warning never says that a condition keeps a fork out: it names what does (no self-hosted runner on a public repository,
// or the approval of outside collaborators' workflows), and calls the condition a second line.
func TestTheForkWarningNamesWhatKeepsAForkOutAndNotACondition(t *testing.T) {
	t.Parallel()
	workflow := func(condition string) string {
		return "name: CI\non: pull_request\njobs:\n  backend:\n    runs-on: [self-hosted, vps-atelier]\n" + condition + "    steps:\n      - run: go test ./...\n"
	}
	guard := "    if: github.event.pull_request.head.repo.full_name == github.repository\n"
	for name, condition := range map[string]string{"an open job": "", "a guarded job": guard} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			report := runnerReport(t, `"runner":"vps-atelier",`, map[string]string{".github/workflows/ci.yml": workflow(condition)})
			if len(report.Warnings) != 1 {
				t.Fatalf("warnings %v, want one", report.Warnings)
			}
			warning := report.Warnings[0]
			for _, want := range []string{
				"use no self-hosted runner on a public repository",
				`"Require approval for all outside collaborators"`,
				"its own copy of the workflow file",
				"can drop",
			} {
				if !strings.Contains(warning, want) {
					t.Errorf("warning %q lacks %q", warning, want)
				}
			}
			for _, banned := range []string{"guard it with", "or keep it to pushes", "keeps forks off", "is safe"} {
				if strings.Contains(warning, banned) {
					t.Errorf("warning %q still suggests a condition is a protection (%q)", warning, banned)
				}
			}
		})
	}
}

// A condition guards forks only by comparing the head repository with this one, or by letting pushes through: the reading
// is of the expression's structure, so a guard cannot be faked by where it sits in the text.
func TestAConditionGuardsForksOnlyByTheHeadRepositoryOrPushes(t *testing.T) {
	t.Parallel()
	const head = "github.event.pull_request.head.repo.full_name == github.repository"
	cases := map[string]bool{
		head:                                     true,
		"github.event_name == 'push'":            true,
		"'push' == github.event_name":            true,
		`github.event_name == "push"`:            true,
		"${{ " + head + " }}":                    true,
		"(" + head + ")":                         true,
		"((" + head + "))":                       true,
		"a && " + head:                           true,
		head + " && a":                           true,
		"(a || b) && " + head:                    true,
		head + " || github.event_name == 'push'": true,
		"(" + head + ") || (github.event_name == 'push')": true,

		"":                                false,
		"github.repository == 'acme/app'": false,
		"github.repository":               false,
		"github.event.pull_request.head.repo.full_name != github.repository": false,
		"github.event_name != 'pull_request'":                                false,
		"github.event_name == 'push' || a":                                   false,
		head + " || a":                                                       false,
		"a || b":                                                             false,
		"!(" + head + ")":                                                    false,
		"(" + head + ") || (a && b)":                                         false,
		// A guard inside a string is no guard, and neither is a comparison that only ends like one.
		"a == '" + head + "'":        false,
		"'" + head + " || x' == 'y'": false,
		"github.event.pull_request.head.repo.full_name == github.repository_owner": false,
		"github.event.pull_request.head.repo.full_name == github.repository.x":     false,
		"${{ a }} && ${{ " + head + " }}":                                          false,
	}
	for cond, want := range cases {
		if got := (WorkflowJob{If: cond}).GuardsForks(); got != want {
			t.Errorf("%q: guards forks = %v, want %v", cond, got, want)
		}
	}
}

// A job of a reusable workflow (`on: workflow_call`) is started by the events of the workflow that calls it, so the pull
// requests that reach the caller reach it too, unless a condition on the way keeps forks off.
func TestAJobOfAReusableWorkflowIsReachedByThePullRequestsOfItsCaller(t *testing.T) {
	t.Parallel()
	callee := func(condition string) string {
		return "name: Test\non: workflow_call\njobs:\n  backend:\n    runs-on: [self-hosted, vps-atelier]\n" + condition + "    steps:\n      - run: go test ./...\n"
	}
	caller := func(on string, condition string, uses string) string {
		return "name: CI\non: " + on + "\njobs:\n  call:\n" + condition + "    uses: " + uses + "\n"
	}
	const test = "./.github/workflows/test.yml"
	const guard = "    if: github.event.pull_request.head.repo.full_name == github.repository\n"
	cases := map[string]struct {
		files map[string]string
		warns string
		// second: the way a pull request reaches the job has a condition, and the warning says it is a second line only.
		second string
	}{
		"a caller on a pull request": {
			files: map[string]string{".github/workflows/test.yml": callee(""), ".github/workflows/ci.yml": caller("pull_request", "", test)},
			warns: "is reached from .github/workflows/ci.yml › call, which starts on a pull request",
		},
		"a caller on a pull request target": {
			files: map[string]string{".github/workflows/test.yml": callee(""), ".github/workflows/ci.yml": caller("[push, pull_request_target]", "", test)},
			warns: "is reached from .github/workflows/ci.yml › call",
		},
		"a caller on pushes": {
			files: map[string]string{".github/workflows/test.yml": callee(""), ".github/workflows/ci.yml": caller("push", "", test)},
		},
		"a call guarded on the caller's job": {
			files:  map[string]string{".github/workflows/test.yml": callee(""), ".github/workflows/ci.yml": caller("pull_request", guard, test)},
			second: "is reached from .github/workflows/ci.yml › call",
		},
		"a job guarded in the reusable workflow": {
			files:  map[string]string{".github/workflows/test.yml": callee(guard), ".github/workflows/ci.yml": caller("pull_request", "", test)},
			second: "is reached from .github/workflows/ci.yml › call",
		},
		"a reusable workflow nothing calls": {
			files: map[string]string{".github/workflows/test.yml": callee("")},
		},
		"a call to another file": {
			files: map[string]string{".github/workflows/test.yml": callee(""), ".github/workflows/ci.yml": caller("pull_request", "", "./.github/workflows/other.yml")},
		},
		"a call to a workflow of another repository": {
			files: map[string]string{".github/workflows/test.yml": callee(""), ".github/workflows/ci.yml": caller("pull_request", "", "acme/tools/.github/workflows/test.yml@main")},
		},
		"one guarded caller and one that is not": {
			files: map[string]string{
				".github/workflows/test.yml": callee(""),
				".github/workflows/a.yml":    caller("pull_request", guard, test),
				".github/workflows/b.yml":    caller("pull_request", "", test),
			},
			warns: "is reached from .github/workflows/b.yml › call",
		},
		"a reusable workflow that calls another": {
			files: map[string]string{
				".github/workflows/test.yml": callee(""),
				".github/workflows/mid.yml":  "name: Mid\non: workflow_call\njobs:\n  inner:\n    uses: " + test + "\n",
				".github/workflows/ci.yml":   caller("pull_request", "", "./.github/workflows/mid.yml"),
			},
			warns: "is reached from .github/workflows/ci.yml › call",
		},
		"two workflows that call each other": {
			files: map[string]string{
				".github/workflows/test.yml": callee(""),
				".github/workflows/a.yml":    "name: A\non: workflow_call\njobs:\n  x:\n    uses: ./.github/workflows/b.yml\n  y:\n    uses: " + test + "\n",
				".github/workflows/b.yml":    "name: B\non: workflow_call\njobs:\n  x:\n    uses: ./.github/workflows/a.yml\n",
			},
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			report := runnerReport(t, `"runner":"vps-atelier",`, tc.files)
			if !report.Valid {
				t.Fatalf("errors: %v", report.Errors)
			}
			const open = "from a fork would run its code on that machine"
			const secondLine = "by a condition that is only a second line"
			if got := hasMessage(report.Warnings, open); got != (tc.warns != "") {
				t.Fatalf("warnings %v, want the fork warning: %v", report.Warnings, tc.warns != "")
			}
			if tc.warns != "" && !hasMessage(report.Warnings, tc.warns) {
				t.Fatalf("warnings %v, want one saying %q", report.Warnings, tc.warns)
			}
			if got := hasMessage(report.Warnings, secondLine); got != (tc.second != "") {
				t.Fatalf("warnings %v, want the warning about a second line: %v", report.Warnings, tc.second != "")
			}
			if tc.second != "" && !hasMessage(report.Warnings, tc.second) {
				t.Fatalf("warnings %v, want one saying %q", report.Warnings, tc.second)
			}
		})
	}
}

// A reusable workflow called as owner/repo/.github/workflows/x.yml@ref is one of this repository's files when owner/repo is
// this repository (GitHub's names have no case), and another repository's workflow when it is not.
func TestACallThatNamesThisRepositoryReachesTheReusableWorkflow(t *testing.T) {
	t.Parallel()
	callee := "name: Test\non: workflow_call\njobs:\n  backend:\n    runs-on: [self-hosted, vps-atelier]\n    steps:\n      - run: go test ./...\n"
	caller := func(uses string) string {
		return "name: CI\non: pull_request\njobs:\n  call:\n    uses: " + uses + "\n"
	}
	cases := map[string]struct {
		uses    string
		repo    string
		reached bool
	}{
		"this repository":                 {uses: "acme/app/.github/workflows/test.yml@main", repo: "acme/app", reached: true},
		"this repository, another case":   {uses: "Acme/App/.github/workflows/test.yml@v2", repo: "acme/app", reached: true},
		"this repository on a host":       {uses: "acme/app/.github/workflows/test.yml@abc123", repo: "github.example.com/acme/app", reached: true},
		"the local form":                  {uses: "./.github/workflows/test.yml", repo: "acme/app", reached: true},
		"another repository":              {uses: "acme/tools/.github/workflows/test.yml@main", repo: "acme/app"},
		"a name that starts like it":      {uses: "acme/app-tools/.github/workflows/test.yml@main", repo: "acme/app"},
		"another file of this repository": {uses: "acme/app/.github/workflows/other.yml@main", repo: "acme/app"},
		"this repository, when not known": {uses: "acme/app/.github/workflows/test.yml@main", repo: ""},
		"the name under another owner":    {uses: "other/app/.github/workflows/test.yml@main", repo: "acme/app"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			writeProjectFile(t, dir, ".github/workflows/test.yml", callee)
			writeProjectFile(t, dir, ".github/workflows/ci.yml", caller(tc.uses))
			scan := ScanRunnerUseIn(dir, "vps-atelier", tc.repo)
			if len(scan.Uses) != 1 {
				t.Fatalf("uses %v, want the one job of test.yml", scan.Uses)
			}
			use := scan.Uses[0]
			if use.OnPullRequest != tc.reached || (tc.reached && (use.Guarded || use.Via != ".github/workflows/ci.yml › call")) {
				t.Fatalf("use %+v, want reached by a pull request through ci.yml: %v", use, tc.reached)
			}
		})
	}
}

// The validator reads the repository's name from origin, so a call that names this repository is followed there too.
func TestTheValidatorReadsThisRepositoryFromOrigin(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	gitIn(t, dir, "init", "-q", "-b", "main")
	gitIn(t, dir, "remote", "add", "origin", "git@github.com:acme/app.git")
	writeProjectFile(t, dir, ".molten/project.json", runnerPipeline(`"runner":"vps-atelier",`))
	writeProjectFile(t, dir, ".github/workflows/test.yml", "name: Test\non: workflow_call\njobs:\n  backend:\n    runs-on: [self-hosted, vps-atelier]\n    steps:\n      - run: go test ./...\n")
	writeProjectFile(t, dir, ".github/workflows/ci.yml", "name: CI\non: pull_request\njobs:\n  call:\n    uses: acme/app/.github/workflows/test.yml@main\n")
	report := ValidatePipeline(dir)
	if !hasMessage(report.Warnings, "is reached from .github/workflows/ci.yml › call, which starts on a pull request") {
		t.Fatalf("warnings %v, want the job reached through the call that names this repository", report.Warnings)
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
