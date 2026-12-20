// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

const maxPlanCommits = 500

type PlanReport struct {
	versions.PlanResult
	Milestone      *Milestone `json:"milestone,omitempty"`
	MilestoneError string     `json:"milestoneerror,omitempty"`
	// The line or the milestone that set the version, when one did (Proposal.Source).
	Source string `json:"source,omitempty"`
	// What the commits alone would have proposed, and the note that says both numbers: advice, never the proposal
	// (Proposal.CommitsSuggest).
	CommitsSuggest string `json:"commitssuggest,omitempty"`
	Mismatch       string `json:"mismatch,omitempty"`
	// The open release line against the trunk (FR-REL-008): its changes not on the trunk yet, and the tickets offered to
	// it. Absent when no line is open.
	Line      *LineReport `json:"line,omitempty"`
	LineError string      `json:"lineerror,omitempty"`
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

// Plan says what the next release of each asked channel would be, as the Release menu proposes it (FR-REL-001), and the
// milestone it ships with its open issues. The number is Propose's: the open line's version, else the next open
// milestone's, else the commits'; the version the commits suggest is shown beside it, never in its place.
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
	line, lineError := e.planLine(ctx, p)
	// The line is the next release only for a version a freeze recorded: a branch the pull-request flow left is not one.
	input := ProposalInput{Rules: p.Rules, Tags: tags, Commits: commits, Override: override}
	if line != nil {
		cuts, err := e.frozenCuts(ctx, p.Root)
		if _, frozen := cuts[line.Version]; frozen && err == nil {
			input.Line = &ProposalLine{Version: line.Version, Name: line.Line, Trunk: line.Trunk}
		}
	}
	if github && override == "" && input.Line == nil {
		if list, err := e.openMilestones(ctx, p.Root); err == nil {
			input.Milestones = list
		}
	}
	reports := []PlanReport{}
	for _, channel := range channels {
		proposal := Propose(input, channel)
		r := PlanReport{PlanResult: proposal.PlanResult, Source: proposal.Source, CommitsSuggest: proposal.CommitsSuggest, Mismatch: proposal.Mismatch,
			Line: line, LineError: lineError}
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
