// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

const maxPlanCommits = 500

const (
	// HowMilestone: the version is the one of a finished milestone the project declared (#416).
	HowMilestone = "milestone"
	// HowLine: the version is the one frozen on the open release line (FR-REL-007).
	HowLine = "line"
)

type PlanReport struct {
	versions.PlanResult
	Milestone      *Milestone `json:"milestone,omitempty"`
	MilestoneError string     `json:"milestoneerror,omitempty"`
	// When a finished milestone sets the version: what the commits alone would have proposed, and whether it differs.
	CommitsSuggest string `json:"commitssuggest,omitempty"`
	Mismatch       string `json:"mismatch,omitempty"`
	// The open release line against the trunk (FR-REL-008): its changes not on the trunk yet, and the tickets offered to
	// it. Absent when no line is open.
	Line      *LineReport `json:"line,omitempty"`
	LineError string      `json:"lineerror,omitempty"`
}

// finishedMilestone is the release the project already declared and completed (#416): an open milestone naming a
// public version above the last public release, with no open issue, not tagged yet. With several, the lowest comes
// first: it is the next one.
func finishedMilestone(list []githubMilestone, rules versions.Rules, tags []string) *githubMilestone {
	var last versions.Version
	lastOk := false
	if lastPublic := rules.LastPublic(tags); lastPublic != "" {
		last, lastOk = rules.ReleaseOf(lastPublic)
	}
	var best *githubMilestone
	var bestVersion versions.Version
	for i := range list {
		m := &list[i]
		if m.OpenIssues != 0 {
			continue
		}
		v, err := versions.ParseBase(MilestoneKey(m.Title))
		if err != nil {
			continue
		}
		if lastOk && versions.Compare(v, last) <= 0 {
			continue
		}
		if _, ok := rules.ReleaseOf(rules.Tag(v.WithRc(1))); !ok {
			continue
		}
		if slices.Contains(tags, rules.Tag(v)) {
			continue
		}
		if best == nil || versions.Compare(v, bestVersion) < 0 {
			best, bestVersion = m, v
		}
	}
	return best
}

// openMilestones lists every open milestone of the repository, page by page: a repository with more than a hundred of
// them must not hide the version's.
func (e *Env) openMilestones(ctx context.Context, dir string) ([]githubMilestone, error) {
	var list []githubMilestone
	for page := 1; page <= milestoneMaxPages; page++ {
		out, err := e.gh(ctx, dir, "api", fmt.Sprintf("repos/{owner}/{repo}/milestones?state=open&per_page=%d&page=%d", milestonePageSize, page))
		if err != nil {
			return nil, err
		}
		var batch []githubMilestone
		if err := json.Unmarshal(out, &batch); err != nil {
			return nil, fmt.Errorf("gh api milestones: unreadable answer")
		}
		list = append(list, batch...)
		if len(batch) < milestonePageSize {
			break
		}
	}
	return list, nil
}

// Plan says what the next release of each asked channel would be, as the Release menu computes it (FR-REL-001), and
// the milestone it ships with its open issues. A finished, untagged milestone comes first (#416): its version is
// proposed, and the version the commits suggest is shown beside it, with any mismatch, never in its place.
func (e *Env) Plan(ctx context.Context, channels []string, override string) ([]PlanReport, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	if err := e.fetch(ctx, p.Root); err != nil {
		e.printf("Warning: %v; the numbers are computed from the local tags.\n", err)
	}
	tags := e.releaseTags(ctx, p.Root, p)
	base := "origin/" + p.Trunk
	if e.revParse(ctx, p.Root, base) == "" {
		base = "HEAD"
	}
	// The range of the notes and of the changelog check (#1731): after a sync-back, last..base would count the
	// previous release's commits again under their other hashes.
	commits, err := e.rangeCommits(ctx, p.Root, p.Rules.LastPublic(tags), base)
	if err != nil {
		return nil, err
	}
	if commits == nil {
		commits = []versions.CommitInput{}
	}
	if len(commits) > maxPlanCommits {
		commits = commits[:maxPlanCommits]
	}
	github := e.OnGithub(ctx, p.Root)
	var finished *githubMilestone
	if github && override == "" {
		if list, err := e.openMilestones(ctx, p.Root); err == nil {
			finished = finishedMilestone(list, p.Rules, tags)
		}
	}
	line, lineError := e.planLine(ctx, p)
	// The line is the next release only for a version a freeze recorded: a branch the pull-request flow left is not one.
	frozen := false
	if line != nil {
		cuts, err := e.frozenCuts(ctx, p.Root)
		_, frozen = cuts[line.Version]
		if err != nil {
			frozen = false
		}
	}
	reports := []PlanReport{}
	for _, channel := range channels {
		r := PlanReport{PlanResult: p.Rules.Plan(tags, commits, channel, override), Line: line, LineError: lineError}
		switch {
		case line != nil && frozen:
			r = planFromLine(p, tags, commits, channel, r, line, override)
		case finished != nil:
			r = planFromMilestone(p, tags, commits, channel, r, finished)
		}
		if r.Base != "" && github {
			m, err := e.MilestoneOf(ctx, p.Root, r.Base)
			if err != nil {
				r.MilestoneError = err.Error()
			}
			r.Milestone = m
		}
		reports = append(reports, r)
	}
	return reports, nil
}

// planLine reads the open release line against the trunk for the plan; what cannot be read is a sentence, never a
// failure of the plan.
func (e *Env) planLine(ctx context.Context, p *Project) (*LineReport, string) {
	line, err := e.OpenReleaseLine(ctx, p)
	if err != nil {
		return nil, err.Error()
	}
	if line == nil {
		return nil, ""
	}
	report, err := e.lineReportOf(ctx, p, line, nil)
	if err != nil {
		return nil, fmt.Sprintf("the release line %s was not read: %v", line.Name, err)
	}
	return report, ""
}

// planFromLine proposes the open release line's version for both channels (FR-REL-007): the version frozen on the line is
// the next release, whatever the trunk's commits since the freeze would call for, and a release of another version is
// refused while the line is open. The numbers the commits suggest stay beside it, as for a milestone.
func planFromLine(p *Project, tags []string, commits []versions.CommitInput, channel string, derived PlanReport, line *LineReport, override string) PlanReport {
	if override != "" && override != line.Version {
		refused := derived
		refused.PlanResult = versions.PlanResult{Channel: channel, How: versions.HowRefused, LastPublic: derived.LastPublic,
			Reason: fmt.Sprintf("The release line %s is open: release %s from it first, or abandon it (molten release unfreeze %s), before releasing %s.", line.Line, line.Version, line.Version, override)}
		return refused
	}
	r := PlanReport{PlanResult: p.Rules.Plan(tags, commits, channel, line.Version), Line: derived.Line, LineError: derived.LineError}
	if r.How == versions.HowRefused {
		return derived
	}
	r.How = HowLine
	if derived.Base != line.Version {
		r.CommitsSuggest = derived.Base
	}
	r.Reason = fmt.Sprintf("Version %s is frozen on its release line %s: it is the next release, released from the line and never from %s.", line.Version, line.Line, line.Trunk)
	return r
}

// planFromMilestone proposes the finished milestone's version instead of the commit-derived one, and reports what the
// commits suggest: a feat since the last release suggests a minor version, a milestone may declare a patch.
func planFromMilestone(p *Project, tags []string, commits []versions.CommitInput, channel string, derived PlanReport, m *githubMilestone) PlanReport {
	version := MilestoneKey(m.Title)
	if derived.Base == version {
		return derived
	}
	r := PlanReport{PlanResult: p.Rules.Plan(tags, commits, channel, version)}
	if r.How == versions.HowRefused {
		return derived
	}
	r.How = HowMilestone
	r.CommitsSuggest = derived.Base
	switch {
	case derived.Base == "":
		r.Reason = fmt.Sprintf("Milestone %s is finished and not tagged yet (the commits alone justify no release).", m.Title)
	default:
		r.Reason = fmt.Sprintf("Milestone %s is finished and not tagged yet.", m.Title)
		r.Mismatch = fmt.Sprintf("the commits since %s suggest %s%s; milestone %s declares %s", lastOr(derived.LastPublic, "the start"), derived.Base, levelNote(derived.Level), m.Title, version)
	}
	return r
}

// " (a minor version)" for a derived bump, nothing for a choice.
func levelNote(level string) string {
	if level == "" {
		return ""
	}
	return fmt.Sprintf(" (a %s version)", level)
}

func lastOr(tag string, fallback string) string {
	if tag == "" {
		return fallback
	}
	return tag
}
