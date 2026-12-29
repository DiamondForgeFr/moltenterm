// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"fmt"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// Where a ticket is built from and where its pull request goes (FR-REL-008, DS-REL-007): a ticket of the frozen
// milestone is built from its release line and its pull request targets the line; any other ticket is built from the
// trunk and targets the branch the project's pull requests target. `molten release line --ticket N` prints it, so that
// any coding agent can follow it. Reason is that command's sentence for the agent that reads it: no window shows it, a
// window that draws a ticket's base words it from From, Line, Milestone and Version.

const (
	// TicketFromLine and TicketFromTrunk say where a ticket is built from.
	TicketFromLine  = "line"
	TicketFromTrunk = "trunk"
)

// TicketBase is the base branch of a ticket's worktree and the branch its pull request targets.
type TicketBase struct {
	Ticket int `json:"ticket"`
	// The title of the ticket's milestone, "" when it has none or it was not read.
	Milestone string `json:"milestone,omitempty"`
	// TicketFromLine or TicketFromTrunk.
	From string `json:"from"`
	// The release line the ticket is built from; empty when From is the trunk.
	Line    string `json:"line,omitempty"`
	Version string `json:"version,omitempty"`
	// The branch the worktree is cut from, as origin has it (origin/rc-1.2.0), and the branch the pull request targets.
	Base   string `json:"base"`
	Target string `json:"target"`
	// Why, in a sentence.
	Reason string `json:"reason"`
}

// trunkBase is the base of a ticket that is not built from a line: origin's trunk, and the branch the project's pull
// requests target (workflow.prTargetBranch), else the trunk.
func (p *Project) trunkBase(ticket int, reason string) *TicketBase {
	target := molten.PrTargetBranch(p.Root)
	if target == "" {
		target = p.Trunk
	}
	return &TicketBase{Ticket: ticket, From: TicketFromTrunk, Base: "origin/" + p.Trunk, Target: target, Reason: reason}
}

// TicketBase says where a ticket is built from: its milestone's release line when that milestone is the frozen
// version, else the trunk. A project that is not on GitHub has no milestones to read, so every ticket is built from the
// trunk there, and it says so.
func (e *Env) TicketBase(ctx context.Context, ticket int) (*TicketBase, error) {
	if ticket <= 0 {
		return nil, fmt.Errorf("--ticket N names the ticket whose base and target are asked")
	}
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	return e.ticketBaseOf(ctx, p, ticket)
}

func (e *Env) ticketBaseOf(ctx context.Context, p *Project, ticket int) (*TicketBase, error) {
	if !e.OnGithub(ctx, p.Root) {
		return p.trunkBase(ticket, "origin is not on GitHub: milestones are not read, so the ticket is built from "+p.Trunk), nil
	}
	line, err := e.OpenReleaseLine(ctx, p)
	if err != nil {
		return nil, err
	}
	if line == nil {
		return p.trunkBase(ticket, "no release line is open"), nil
	}
	title, err := e.ticketMilestone(ctx, p, ticket)
	if err != nil {
		return nil, fmt.Errorf("could not read the milestone of #%d (is gh installed and signed in?): %w", ticket, err)
	}
	if title == "" {
		return p.trunkBase(ticket, fmt.Sprintf("#%d has no milestone, so it is not a fix for the frozen %s", ticket, line.Version)), nil
	}
	v, err := versions.ParseBase(MilestoneKey(title))
	if err != nil || v.String() != line.Version {
		rtn := p.trunkBase(ticket, fmt.Sprintf("its milestone %s is not the frozen version %s", title, line.Version))
		rtn.Milestone = title
		return rtn, nil
	}
	return &TicketBase{Ticket: ticket, Milestone: title, From: TicketFromLine, Line: line.Name, Version: line.Version,
		Base: "origin/" + line.Name, Target: line.Name,
		Reason: fmt.Sprintf("its milestone %s is frozen on the release line %s: the fix goes to the line by pull request and is carried to %s once merged", title, line.Name, p.Trunk)}, nil
}
