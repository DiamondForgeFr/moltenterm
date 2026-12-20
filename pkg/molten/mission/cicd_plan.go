// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// What the Actions bar and the Jobs tab read (#2695, for #2697 and #2698): what the pipeline lets the developer start,
// and every job with when it runs. Facts only, from the files on disk and the runs this computer knows; the words, the
// grouping by trigger and the filters are the panel's.

const (
	workflowDispatch = "workflow_dispatch"
	workflowCall     = "workflow_call"
	// The earlier green runs of a build or a step behind its usual duration.
	cicdUsualBuilds = 5
)

func triggerClassOf(triggers []WorkflowTrigger) string {
	event := false
	for _, trigger := range triggers {
		switch trigger.Event {
		case "schedule":
			return CicdTriggerSchedule
		case workflowDispatch:
		default:
			event = true
		}
	}
	if event {
		return CicdTriggerEvent
	}
	return CicdTriggerManual
}

func cronsOf(triggers []WorkflowTrigger) []string {
	var crons []string
	for _, trigger := range triggers {
		if trigger.Event == "schedule" {
			crons = append(crons, trigger.Crons...)
		}
	}
	return crons
}

func hasTrigger(triggers []WorkflowTrigger, event string) bool {
	for _, trigger := range triggers {
		if trigger.Event == event {
			return true
		}
	}
	return false
}

// jsonKeyLine finds the line declaring `"<key>": "<value>"` after the section starts; 0 when not found.
func jsonKeyLine(lines []string, section string, key string, value string) int {
	re := regexp.MustCompile(`"` + regexp.QuoteMeta(key) + `"\s*:\s*` + regexp.QuoteMeta(strconv.Quote(value)))
	start := 0
	for i, line := range lines {
		if strings.Contains(line, `"`+section+`"`) {
			start = i
			break
		}
	}
	for i := start; i < len(lines); i++ {
		if re.MatchString(lines[i]) {
			return i + 1
		}
	}
	return 0
}

// usualRunsMs is the median duration of the last green runs of a step or a build.
func usualRunsMs(runs []RunRecord, kind string, stepId string) int64 {
	var spans []int64
	for _, rec := range runs {
		if len(spans) >= cicdUsualBuilds {
			break
		}
		if rec.Kind == kind && rec.StepId == stepId && rec.State == RunStateSuccess && rec.FinishedAt > rec.StartedAt {
			spans = append(spans, rec.FinishedAt-rec.StartedAt)
		}
	}
	return medianMs(spans)
}

func lastPointer(lasts map[string]CicdLast, id string) *CicdLast {
	last, ok := lasts[id]
	if !ok {
		return nil
	}
	return &last
}

// cicdActions are the pipeline's actions and the GitHub workflows, each with its last run.
func cicdActions(pipeline *molten.Pipeline, cat *CiCatalogue, lasts map[string]CicdLast) []CicdAction {
	actions := []CicdAction{}
	if pipeline != nil {
		if pipeline.Ci != nil && len(pipeline.Ci.Jobs) > 0 {
			actions = append(actions, CicdAction{Id: CicdActionCi, Kind: CicdActionCi, Place: CicdPlaceLocal, Last: lastPointer(lasts, CicdActionCi)})
		}
		for _, build := range pipeline.Builds {
			id := CicdActionBuild + ":" + build.Id
			actions = append(actions, CicdAction{Id: id, Kind: CicdActionBuild, Place: CicdPlaceLocal, TargetId: build.Id,
				Title: firstNonEmpty(build.Title, build.Id), Description: strings.TrimSpace(build.Description), Variant: build.Kind, Last: lastPointer(lasts, id)})
		}
		if release := pipeline.Release; release != nil && (len(release.Rc) > 0 || len(release.Public) > 0) {
			action := CicdAction{Id: CicdActionRelease, Kind: CicdActionRelease, Place: CicdPlaceLocal, Last: lastPointer(lasts, CicdActionRelease)}
			if len(release.Rc) > 0 {
				action.Channels = append(action.Channels, ReleaseChannelRc)
			}
			if len(release.Public) > 0 {
				action.Channels = append(action.Channels, ReleaseChannelPublic)
			}
			actions = append(actions, action)
		}
		for _, step := range pipeline.Steps {
			id := CicdActionStep + ":" + step.Id
			action := CicdAction{Id: id, Kind: CicdActionStep, Place: CicdPlaceLocal, TargetId: step.Id, Title: firstNonEmpty(step.Title, step.Id),
				Variant: step.Section, Environment: step.Environment, Confirm: step.Confirm, Last: lastPointer(lasts, id)}
			if step.Environment != "" {
				action.Kind = CicdActionDeploy
			}
			actions = append(actions, action)
		}
		for i, dep := range pipeline.DependsOn {
			if dep.Sync == "" {
				continue
			}
			id := fmt.Sprintf("%s:%d", CicdActionSync, i)
			actions = append(actions, CicdAction{Id: id, Kind: CicdActionSync, Place: CicdPlaceLocal, TargetId: DepSyncStepId(i), Title: dep.Project, Last: lastPointer(lasts, id)})
		}
	}
	if cat != nil {
		for _, wf := range cat.Workflows {
			if wf.Error != "" {
				continue
			}
			id := CicdActionFlow + ":" + wf.File
			dispatch := hasTrigger(wf.Triggers, workflowDispatch)
			actions = append(actions, CicdAction{Id: id, Kind: CicdActionFlow, Place: CicdPlaceGithub, TargetId: wf.File, Title: firstNonEmpty(wf.Name, wf.File),
				Description: wf.Description, File: wf.File, Dispatch: dispatch, Automatic: !dispatch, Last: lastPointer(lasts, id)})
		}
	}
	return actions
}

// cicdJobs are every job of the project: the workflows' jobs, the local CI's, and what the pipeline starts by hand.
func (c *Cicd) cicdJobs(g cicdGathered, cat *CiCatalogue, report molten.PipelineReport, lasts map[string]CicdLast, from time.Time) ([]CicdJob, *CicdNext) {
	jobs := []CicdJob{}
	var next *CicdNext
	if cat != nil {
		labels := runnerLabels(molten.DeclaredRunners(cat.Dir, g.pipeline))
		for _, wf := range cat.Workflows {
			if wf.Error != "" {
				continue
			}
			runs := workflowRunsOf(wf.Path, labels)
			class := triggerClassOf(wf.Triggers)
			nextAt := nextCronRun(cronsOf(wf.Triggers), from)
			if nextAt > 0 && (next == nil || nextAt < next.At) {
				next = &CicdNext{At: nextAt, Workflow: firstNonEmpty(wf.Name, wf.File), File: wf.File}
				for _, cron := range cronsOf(wf.Triggers) {
					if runs := nextCronRuns(cron, from, 1); len(runs) == 1 && runs[0].UnixMilli() == nextAt {
						next.Cron = cron
					}
				}
			}
			usual := g.ghUsual[firstNonEmpty(wf.Name, ".github/workflows/"+wf.File)].jobs
			for _, job := range wf.Jobs {
				name := firstNonEmpty(job.Name, job.Id)
				jobs = append(jobs, CicdJob{Id: "gh:" + wf.File + ":" + job.Id, Kind: CicdJobWorkflow, Place: CicdPlaceGithub, File: wf.File, Key: job.Id, Name: name,
					Group: firstNonEmpty(wf.Name, wf.File), Workflow: wf.Name, Description: job.Description, Line: job.Line, If: job.If, Needs: job.Needs, Uses: job.Uses,
					Runner: runnerOfWorkflowJob(runs, job.Id, labels), Trigger: class, Triggers: wf.Triggers, NextAt: nextAt, UsualMs: usual[name], Last: lastPointer(lasts, CicdActionFlow+":"+wf.File)})
			}
		}
	}
	pipeline := g.pipeline
	if pipeline == nil {
		return jobs, next
	}
	lines := strings.Split(readText(report.Path), "\n")
	manual := func(job CicdJob) {
		job.Place, job.Trigger, job.Triggers, job.File = CicdPlaceLocal, CicdTriggerManual, []WorkflowTrigger{}, report.Path
		jobs = append(jobs, job)
	}
	if cat != nil && cat.Local != nil {
		usual := ciJobUsual(g.ciRuns)
		for _, job := range cat.Local.Jobs {
			manual(CicdJob{Id: "local:" + job.Name, Kind: CicdJobLocal, Key: job.Name, Name: firstNonEmpty(job.Title, job.Name), Group: job.Lane, Lane: job.Lane, Order: job.Order,
				Description: job.Description, Line: job.Line, Run: job.Run, UsualMs: usual[job.Name], ActionId: CicdActionCi, Last: lastPointer(lasts, CicdActionCi)})
		}
	}
	for _, build := range pipeline.Builds {
		id := CicdActionBuild + ":" + build.Id
		job := CicdJob{Id: id, Kind: CicdJobBuild, Key: build.Id, Name: firstNonEmpty(build.Title, build.Id), Description: strings.TrimSpace(build.Description), Run: build.Run,
			Line: jsonKeyLine(lines, "builds", "id", build.Id), UsualMs: usualRunsMs(g.runs, RunKindBuild, build.Id), ActionId: id, Last: lastPointer(lasts, id)}
		if build.VerifiesWithCi() {
			job.Verifies = build.Verify
		}
		manual(job)
	}
	if release := pipeline.Release; release != nil && (len(release.Rc) > 0 || len(release.Public) > 0) {
		job := CicdJob{Id: CicdActionRelease, Kind: CicdJobRelease, Key: CicdActionRelease, ActionId: CicdActionRelease, Line: jsonKeyLine(lines, "release", "id", firstStepId(release)), Last: lastPointer(lasts, CicdActionRelease)}
		if len(release.Rc) > 0 {
			job.Channels = append(job.Channels, ReleaseChannelRc)
		}
		if len(release.Public) > 0 {
			job.Channels = append(job.Channels, ReleaseChannelPublic)
		}
		manual(job)
	}
	for _, step := range pipeline.Steps {
		id := CicdActionStep + ":" + step.Id
		kind := CicdJobStep
		if step.Environment != "" {
			kind = CicdJobDeploy
		}
		manual(CicdJob{Id: id, Kind: kind, Key: step.Id, Name: firstNonEmpty(step.Title, step.Id), Group: step.Section, Run: step.Run, Environment: step.Environment,
			Line: jsonKeyLine(lines, "steps", "id", step.Id), UsualMs: usualRunsMs(g.runs, RunKindStep, step.Id), ActionId: id, Last: lastPointer(lasts, id)})
	}
	for i, dep := range pipeline.DependsOn {
		if dep.Sync == "" {
			continue
		}
		id := fmt.Sprintf("%s:%d", CicdActionSync, i)
		manual(CicdJob{Id: id, Kind: CicdJobSync, Key: DepSyncStepId(i), Name: dep.Project, Run: dep.Sync, UsualMs: usualRunsMs(g.runs, RunKindSync, DepSyncStepId(i)), ActionId: id, Last: lastPointer(lasts, id)})
	}
	return jobs, next
}

func readText(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return string(data)
}

func firstStepId(release *molten.PipelineRelease) string {
	if len(release.Rc) > 0 {
		return release.Rc[0].Id
	}
	if len(release.Public) > 0 {
		return release.Public[0].Id
	}
	return ""
}

// Plan reads what the project's files and runs say can be started, and when each job runs.
func (c *Cicd) Plan(req CicdPlanRequest) (CicdPlan, error) {
	if err := checkDir(req.Dir); err != nil {
		return CicdPlan{}, err
	}
	dir := filepath.Clean(req.Dir)
	c.takeSnapshot(dir)
	g := c.gather(dir)
	report := molten.ValidatePipeline(dir)
	g.pipeline = nil
	if report.Valid {
		g.pipeline = report.Pipeline
	}
	cat, err := ReadCiCatalogue(dir)
	if err != nil {
		return CicdPlan{}, err
	}
	lasts := cicdLasts(g.all, g.session, g.flows, g.now)
	plan := CicdPlan{Dir: dir, At: g.now, Present: report.Present, Valid: report.Valid, Errors: report.Errors, GithubState: g.live.GithubState}
	plan.Actions = cicdActions(g.pipeline, cat, lasts)
	plan.Jobs, plan.Next = c.cicdJobs(g, cat, report, lasts, time.UnixMilli(g.now))
	if g.pipeline != nil && g.pipeline.Ci != nil {
		plan.Statuses = g.pipeline.Ci.Statuses
	}
	return plan, nil
}
