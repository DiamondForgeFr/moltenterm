// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const planPipeline = `{
  "schema": 1,
  "name": "orbit",
  "branches": {"trunk": "develop", "release": "main"},
  "ci": {
    "statuses": "github",
    "jobs": [
      {"name": "lint", "title": "Lint", "lane": "web", "run": "npm run lint", "description": "Checks the style."},
      {"name": "vitest", "lane": "web", "run": "npx vitest run"},
      {"name": "gotest", "lane": "go", "run": "go test ./..."}
    ]
  },
  "builds": [
    {"id": "gold", "title": "Build gold", "kind": "gold", "verify": "ci", "run": "task package", "artifact": "out", "description": "The local build."}
  ],
  "release": {
    "rc": [{"id": "cut", "run": "molten release cut"}],
    "public": [{"id": "publish", "run": "molten release publish"}]
  },
  "steps": [
    {"id": "deploy-prod", "title": "Deploy to production", "section": "cd", "environment": "production", "run": "./deploy.sh prod"},
    {"id": "check-docs", "title": "Check the docs", "section": "cilocal", "run": "./docs.sh"}
  ]
}
`

const planCi = `# What runs on every change.
name: CI
on:
  push:
    branches: [develop, main]
  pull_request:
jobs:
  # Lints the sources.
  lint:
    runs-on: ubuntu-latest
  gotest:
    name: Go tests
    needs: lint
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
`

const planNightly = `name: Nightly
on:
  schedule:
    - cron: "0 3 * * *"
  workflow_dispatch:
jobs:
  nightly:
    runs-on: ubuntu-latest
`

const planDeps = `name: Dependency security
on:
  schedule:
    - cron: "0 5 * * 1"
  pull_request:
    paths: [package-lock.json]
jobs:
  audit:
    runs-on: ubuntu-latest
`

const planRelease = `name: Release
on:
  push:
    tags: ["v*"]
jobs:
  publish:
    runs-on: ubuntu-latest
`

func writePlanProject(t *testing.T, dir string) {
	t.Helper()
	files := map[string]string{
		filepath.Join(".molten", "project.json"):             planPipeline,
		filepath.Join(".github", "workflows", "ci.yml"):      planCi,
		filepath.Join(".github", "workflows", "nightly.yml"): planNightly,
		filepath.Join(".github", "workflows", "deps.yml"):    planDeps,
		filepath.Join(".github", "workflows", "release.yml"): planRelease,
	}
	files["deploy.sh"], files["docs.sh"] = "#!/bin/sh\n", "#!/bin/sh\n"
	for name, text := range files {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

func planAction(plan CicdPlan, id string) (CicdAction, bool) {
	for _, action := range plan.Actions {
		if action.Id == id {
			return action, true
		}
	}
	return CicdAction{}, false
}

func planJob(plan CicdPlan, id string) (CicdJob, bool) {
	for _, job := range plan.Jobs {
		if job.Id == id {
			return job, true
		}
	}
	return CicdJob{}, false
}

// What the Actions bar offers is what the pipeline declares and what the workflows allow, each with its last run.
func TestCicdPlanListsTheActionsTheProjectDeclares(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	writePlanProject(t, f.dir)
	nightly := ghRunAt(700, "Nightly", "schedule", "develop", "completed", "success", cicdAt(-9*time.Hour), 6*time.Minute)
	f.setSnapshot([]cicdGhRun{nightly}, "")
	f.setRuns(RunRecord{Id: "gold-1", Dir: f.dir, Kind: RunKindBuild, StepId: "gold", Title: "Build gold", State: RunStateSuccess, StartedAt: cicdMs(-time.Hour), FinishedAt: cicdMs(-50 * time.Minute)},
		RunRecord{Id: "prod-1", Dir: f.dir, Kind: RunKindStep, StepId: "deploy-prod", State: RunStateFailure, StartedAt: cicdMs(-3 * time.Hour), FinishedAt: cicdMs(-170 * time.Minute)})
	f.setCi(CiRunRecord{Id: "ci-1", Dir: f.dir, Status: CiStateFailure, StartedAt: cicdMs(-2 * time.Hour), FinishedAt: cicdMs(-time.Hour)})

	plan, err := f.c.Plan(CicdPlanRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	if !plan.Present || !plan.Valid || plan.Statuses != "github" || plan.GithubState != GithubStateOk {
		t.Fatalf("the pipeline: %+v", plan)
	}
	ids := []string{}
	for _, action := range plan.Actions {
		ids = append(ids, action.Id)
	}
	want := []string{"ci", "build:gold", "release", "step:deploy-prod", "step:check-docs", "workflow:ci.yml", "workflow:deps.yml", "workflow:nightly.yml", "workflow:release.yml"}
	if !sameStrings(ids, want) {
		t.Fatalf("the actions: %v, want %v", ids, want)
	}
	if ci, _ := planAction(plan, "ci"); ci.Kind != CicdActionCi || ci.Place != CicdPlaceLocal || ci.Last == nil || ci.Last.State != CicdStateFailure {
		t.Fatalf("the local CI and its last run: %+v", ci)
	}
	if gold, _ := planAction(plan, "build:gold"); gold.TargetId != "gold" || gold.Title != "Build gold" || gold.Description != "The local build." || gold.Variant != "gold" || gold.Last == nil || gold.Last.State != CicdStateSuccess {
		t.Fatalf("a build: %+v", gold)
	}
	if release, _ := planAction(plan, "release"); release.Kind != CicdActionRelease || !sameStrings(release.Channels, []string{"rc", "public"}) {
		t.Fatalf("the release offers both channels: %+v", release)
	}
	if prod, _ := planAction(plan, "step:deploy-prod"); prod.Kind != CicdActionDeploy || prod.Environment != "production" || prod.Variant != "cd" || prod.Last == nil || prod.Last.State != CicdStateFailure {
		t.Fatalf("a deploy: %+v", prod)
	}
	if docs, _ := planAction(plan, "step:check-docs"); docs.Kind != CicdActionStep || docs.Environment != "" || docs.Variant != "cilocal" {
		t.Fatalf("a step: %+v", docs)
	}
	if flow, _ := planAction(plan, "workflow:nightly.yml"); flow.Place != CicdPlaceGithub || !flow.Dispatch || flow.Automatic || flow.Last == nil || flow.Last.State != CicdStateSuccess {
		t.Fatalf("a workflow started by hand, with its last run found by its name: %+v", flow)
	}
	if flow, _ := planAction(plan, "workflow:ci.yml"); flow.Dispatch || !flow.Automatic || flow.Title != "CI" {
		t.Fatalf("a workflow only events start has nothing to launch: %+v", flow)
	}
}

func TestCicdPlanFilesEachJobUnderItsTrigger(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	writePlanProject(t, f.dir)
	greenCi := func(id string, started time.Duration, lint time.Duration, vitest time.Duration) CiRunRecord {
		return CiRunRecord{Id: id, Dir: f.dir, Status: CiStateSuccess, StartedAt: cicdMs(started), FinishedAt: cicdMs(started + lint + vitest),
			Jobs: []CiJobRecord{ciJob("lint", "web", CiStateSuccess, started, lint), ciJob("vitest", "web", CiStateSuccess, started+lint, vitest)}}
	}
	f.setCi(greenCi("a", -time.Hour, time.Minute, 4*time.Minute), greenCi("b", -2*time.Hour, 3*time.Minute, 6*time.Minute))
	f.setRuns(
		RunRecord{Id: "g1", Dir: f.dir, Kind: RunKindBuild, StepId: "gold", State: RunStateSuccess, StartedAt: cicdMs(-time.Hour), FinishedAt: cicdMs(-50 * time.Minute)},
		RunRecord{Id: "g2", Dir: f.dir, Kind: RunKindBuild, StepId: "gold", State: RunStateSuccess, StartedAt: cicdMs(-3 * time.Hour), FinishedAt: cicdMs(-3*time.Hour + 20*time.Minute)},
	)

	plan, err := f.c.Plan(CicdPlanRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	trigger := map[string]string{}
	for _, job := range plan.Jobs {
		trigger[job.Id] = job.Trigger
	}
	want := map[string]string{
		"gh:ci.yml:lint": CicdTriggerEvent, "gh:ci.yml:gotest": CicdTriggerEvent,
		"gh:nightly.yml:nightly": CicdTriggerSchedule, "gh:deps.yml:audit": CicdTriggerSchedule, "gh:release.yml:publish": CicdTriggerEvent,
		"local:lint": CicdTriggerManual, "local:vitest": CicdTriggerManual, "local:gotest": CicdTriggerManual,
		"build:gold": CicdTriggerManual, "release": CicdTriggerManual, "step:deploy-prod": CicdTriggerManual, "step:check-docs": CicdTriggerManual,
	}
	if len(trigger) != len(want) {
		t.Fatalf("the jobs: %v", trigger)
	}
	for id, class := range want {
		if trigger[id] != class {
			t.Errorf("%s is filed under %q, want %q", id, trigger[id], class)
		}
	}

	gotest, _ := planJob(plan, "gh:ci.yml:gotest")
	if gotest.Name != "Go tests" || gotest.Group != "CI" || !sameStrings(gotest.Needs, []string{"lint"}) || gotest.If != "github.event_name == 'push'" || gotest.Line == 0 || gotest.File != "ci.yml" || gotest.Place != CicdPlaceGithub {
		t.Fatalf("a workflow job keeps what the Jobs tab words: %+v", gotest)
	}
	if lint, _ := planJob(plan, "gh:ci.yml:lint"); lint.Description != "Lints the sources." || len(lint.Triggers) != 2 || lint.Triggers[0].Event != "push" {
		t.Fatalf("its comment is its description, every event its trigger: %+v", lint)
	}

	nightly, _ := planJob(plan, "gh:nightly.yml:nightly")
	nextNightly := time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC).UnixMilli()
	if nightly.NextAt != nextNightly || len(nightly.Triggers) != 2 {
		t.Fatalf("the nightly job's next run and its other trigger (by hand): %+v", nightly)
	}
	deps, _ := planJob(plan, "gh:deps.yml:audit")
	if want := time.Date(2026, 12, 7, 5, 0, 0, 0, time.UTC).UnixMilli(); deps.NextAt != want || len(deps.Triggers) != 2 {
		t.Fatalf("a job with a schedule and an event is filed once, under its schedule: %+v", deps)
	}
	if plan.Next == nil || plan.Next.At != nextNightly || plan.Next.Workflow != "Nightly" || plan.Next.File != "nightly.yml" || plan.Next.Cron != "0 3 * * *" {
		t.Fatalf("the next scheduled run of the project: %+v", plan.Next)
	}

	lint, _ := planJob(plan, "local:lint")
	vitest, _ := planJob(plan, "local:vitest")
	gotestLocal, _ := planJob(plan, "local:gotest")
	if lint.Name != "Lint" || lint.Lane != "web" || lint.Order != 1 || vitest.Order != 2 || gotestLocal.Lane != "go" || gotestLocal.Order != 1 || lint.Description != "Checks the style." || lint.Run != "npm run lint" {
		t.Fatalf("the local CI's jobs by lane and order: %+v %+v %+v", lint, vitest, gotestLocal)
	}
	if lint.UsualMs != 2*60*1000 || vitest.UsualMs != 5*60*1000 || gotestLocal.UsualMs != 0 {
		t.Fatalf("a local job's usual duration is the median of its green runs: lint %d, vitest %d, gotest %d", lint.UsualMs, vitest.UsualMs, gotestLocal.UsualMs)
	}
	if lint.Line == 0 || vitest.Line <= lint.Line || lint.File != filepath.Join(f.dir, ".molten", "project.json") {
		t.Fatalf("the job opens at its line in the pipeline file: %+v %+v", lint, vitest)
	}

	gold, _ := planJob(plan, "build:gold")
	if gold.Verifies != "ci" || gold.UsualMs != 15*60*1000 || gold.Line == 0 || gold.ActionId != "build:gold" || gold.Run != "task package" || len(gold.Triggers) != 0 {
		t.Fatalf("a build that checks the CI first, with its usual duration: %+v", gold)
	}
	if release, _ := planJob(plan, "release"); !sameStrings(release.Channels, []string{"rc", "public"}) || release.Kind != CicdJobRelease {
		t.Fatalf("the release: %+v", release)
	}
	if prod, _ := planJob(plan, "step:deploy-prod"); prod.Kind != CicdJobDeploy || prod.Environment != "production" || prod.Group != "cd" || prod.Line == 0 {
		t.Fatalf("a deploy: %+v", prod)
	}
}

func TestCicdPlanOfAProjectWithoutAPipelineStillListsItsWorkflows(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	plan, err := f.c.Plan(CicdPlanRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Present || plan.Valid || len(plan.Actions) != 1 || plan.Actions[0].Id != "workflow:ci.yml" || len(plan.Jobs) != 1 || plan.Jobs[0].Id != "gh:ci.yml:gotest" {
		t.Fatalf("git, gh and the workflows are enough: %+v", plan)
	}
	if plan.Next != nil {
		t.Fatalf("nothing is scheduled: %+v", plan.Next)
	}

	if err := os.MkdirAll(filepath.Join(f.dir, ".molten"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.dir, ".molten", "project.json"), []byte(`{"schema":1,"name":"x","builds":[{"id":"gold"}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	broken, err := f.c.Plan(CicdPlanRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	if !broken.Present || broken.Valid || len(broken.Errors) == 0 || len(broken.Actions) != 1 {
		t.Fatalf("an invalid pipeline offers no local action and says why: %+v", broken)
	}
}

// #2982: a workflow job that asks for the project's machine with runs-on carries its label, so the Jobs tab says it where it
// says GitHub; a job on GitHub's runners carries none, and a project that names no machine names none.
func TestCicdPlanNamesTheMachineAWorkflowJobRunsOn(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	writePlanProject(t, f.dir)
	ci := `name: CI
on: [push]
jobs:
  lint:
    runs-on: ubuntu-latest
  gotest:
    runs-on: [self-hosted, vps-atelier]
`
	if err := os.WriteFile(filepath.Join(f.dir, ".github", "workflows", "ci.yml"), []byte(ci), 0o644); err != nil {
		t.Fatal(err)
	}
	runnerOf := func() (string, string) {
		plan, err := f.c.Plan(CicdPlanRequest{Dir: f.dir})
		if err != nil {
			t.Fatal(err)
		}
		gotest, _ := planJob(plan, "gh:ci.yml:gotest")
		lint, _ := planJob(plan, "gh:ci.yml:lint")
		return gotest.Runner, lint.Runner
	}
	if gotest, lint := runnerOf(); gotest != "" || lint != "" {
		t.Fatalf("a project that names no machine names none: %q %q", gotest, lint)
	}
	named := strings.Replace(planPipeline, `"ci": {`, `"ci": {
    "runner": "vps-atelier",`, 1)
	if err := os.WriteFile(filepath.Join(f.dir, ".molten", "project.json"), []byte(named), 0o644); err != nil {
		t.Fatal(err)
	}
	if gotest, lint := runnerOf(); gotest != "vps-atelier" || lint != "" {
		t.Fatalf("the job on the machine carries its label, the other none: %q %q", gotest, lint)
	}
}

func TestCicdPlanNamesTheReleaseOnItsWay(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	writePlanProject(t, f.dir)
	f.lock.Lock()
	f.session = &ReleaseSession{Tag: "v1.0.0-4", Version: "1.0.0", Channel: ReleaseChannelRc, StartedAt: cicdMs(-time.Hour)}
	f.lock.Unlock()
	plan, err := f.c.Plan(CicdPlanRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	release, _ := planAction(plan, "release")
	if release.Last == nil || release.Last.State != CicdStateRunning || release.Last.Tag != "v1.0.0-4" {
		t.Fatalf("a release on its way is the release's last run, going: %+v", release.Last)
	}
	answer, err := f.c.Get(CicdLiveRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	if answer.Release == nil || answer.Release.Tag != "v1.0.0-4" || answer.Lasts["release"].Tag != "v1.0.0-4" {
		t.Fatalf("the live answer names it too, for the row that reads the release's own facts: %+v", answer.Release)
	}
}
