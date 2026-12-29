// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// The carry MoltenTerm does by itself while it runs (FR-REL-008, AC-2 and AC-3): every pull request merged into the
// release line whose change the trunk lacks is carried by a pull request into the trunk, one at a time, oldest first. A
// commit pushed straight to the line is listed ("not on develop yet") and carried only by `molten release carry`. Nothing
// reaches the line from here: the trunk's tickets are an offer.

// PendingOptions are what the caller that runs the pass again and again says.
type PendingOptions struct {
	// Skip says that a source that conflicted at these heads is not tried again until one of them moves; nil tries every
	// one.
	Skip func(key string, trunkHead string, lineHead string) bool
}

// CarryOutcome is what one merged pull request's carry came to.
type CarryOutcome struct {
	Key    string `json:"key"`
	Ticket int    `json:"ticket,omitempty"`
	Pr     int    `json:"pr"`
	Title  string `json:"title"`
	// CarryStateOpened, CarryStateUpdated, CarryStatePushed, CarryStateCarried or CarryStateUpToDate; empty when it conflicted or failed.
	State    string `json:"state,omitempty"`
	CarryPr  int    `json:"carrypr,omitempty"`
	CarryUrl string `json:"carryurl,omitempty"`
	Branch   string `json:"branch,omitempty"`
	// The files that conflict: nothing was pushed and no pull request opened.
	Conflict []string `json:"conflict,omitempty"`
	// What the conflict is, for what tells the ticket and the developer.
	ConflictOf *CarryConflict `json:"-"`
	// Why a carry failed otherwise.
	Error string `json:"error,omitempty"`
}

// PendingRun is one pass of the automatic carry.
type PendingRun struct {
	// nil: no release line is open.
	Line      *ReleaseLine   `json:"line,omitempty"`
	Trunk     string         `json:"trunk,omitempty"`
	TrunkHead string         `json:"trunkhead,omitempty"`
	Outcomes  []CarryOutcome `json:"outcomes"`
}

// CarryPending carries the pull requests merged into the open release line that the trunk lacks. It takes the carry lock
// once, fetches once, and goes on past a carry that conflicts or fails: each outcome is returned, none stops the others.
func (e *Env) CarryPending(ctx context.Context, opts PendingOptions) (*PendingRun, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	run := &PendingRun{Outcomes: []CarryOutcome{}}
	if !e.OnGithub(ctx, p.Root) {
		return run, nil
	}
	unlock, err := e.lockNamed(ctx, p.Root, carryLockName, "a carry is already running")
	if err != nil {
		return nil, err
	}
	defer unlock()
	if err := e.fetch(ctx, p.Root); err != nil {
		return nil, fmt.Errorf("nothing was carried: %w", err)
	}
	line, err := e.OpenReleaseLine(ctx, p)
	if err != nil || line == nil {
		return run, err
	}
	run.Line, run.Trunk = line, p.Trunk
	run.TrunkHead = e.revParse(ctx, p.Root, "origin/"+p.Trunk)
	changes, entries, _, err := e.pendingLineChanges(ctx, p, line, true, nil)
	if err != nil {
		return nil, err
	}
	for i, entry := range entries {
		// One a carry pull request holds already is for the developer to merge; `molten release carry` adds to it.
		if entry.pr == nil || entry.direct || changes[i].State == LineStateCarrying {
			continue
		}
		key := carryPrKey(entry.pr.Number)
		if opts.Skip != nil && opts.Skip(key, run.TrunkHead, line.Commit) {
			continue
		}
		outcome := CarryOutcome{Key: key, Ticket: entry.change.Ticket, Pr: entry.pr.Number, Title: entry.change.Title}
		result, err := e.carryChange(ctx, p, entry.change)
		var conflict *CarryConflict
		switch {
		case errors.As(err, &conflict):
			outcome.Conflict, outcome.ConflictOf = conflict.Files, conflict
			outcome.Branch = conflict.Branch
		case err != nil:
			outcome.Error = err.Error()
		default:
			outcome.State, outcome.CarryPr, outcome.CarryUrl, outcome.Branch = result.State, result.Pr, result.Url, result.Branch
		}
		run.Outcomes = append(run.Outcomes, outcome)
	}
	return run, nil
}

const carryConflictMarkerName = "molten-carry-conflict"

// ConflictComment is what a ticket is told when its carry conflicts: the files, and what to do. The marker lets a pass
// that comes again know it was told.
func (c *CarryConflict) ConflictComment() string {
	var sb strings.Builder
	fmt.Fprintf(&sb, "Carrying %s from %s to %s conflicts, so no pull request was opened and nothing was pushed.\n\n", c.Source, c.From, c.To)
	sb.WriteString("Files in conflict:\n")
	for _, f := range c.Files {
		fmt.Fprintf(&sb, "- `%s`\n", f)
	}
	fmt.Fprintf(&sb, "\nMoltenTerm offers to hand the carry to the project's coding agent, in a worktree of its own: it resolves the conflicts on `%s` and opens the pull request into %s.\n\n", c.Branch, c.To)
	fmt.Fprintf(&sb, "<!-- %s source=%s to=%s -->", carryConflictMarkerName, c.sourceKey(), c.To)
	return sb.String()
}

func (c *CarryConflict) sourceKey() string {
	if c.SourcePr > 0 {
		return carryPrKey(c.SourcePr)
	}
	return "ticket:" + strconv.Itoa(c.Ticket)
}

// CommentConflict says on the conflict's ticket which files conflict, once: a comment that already carries the marker of
// this source and target is left alone. Reports whether it wrote one. A conflict that names no ticket is told only to the
// developer.
func (e *Env) CommentConflict(ctx context.Context, c *CarryConflict) (bool, error) {
	if c.Ticket <= 0 {
		return false, nil
	}
	p, err := e.LoadProject(ctx)
	if err != nil {
		return false, err
	}
	if !e.OnGithub(ctx, p.Root) {
		return false, nil
	}
	marker := fmt.Sprintf("<!-- %s source=%s to=%s -->", carryConflictMarkerName, c.sourceKey(), c.To)
	out, err := e.gh(ctx, p.Root, "issue", "view", strconv.Itoa(c.Ticket), "--json", "comments")
	if err != nil {
		return false, fmt.Errorf("could not read the comments of #%d: %w", c.Ticket, err)
	}
	var issue struct {
		Comments []struct {
			Body string `json:"body"`
		} `json:"comments"`
	}
	if err := json.Unmarshal(out, &issue); err != nil {
		return false, fmt.Errorf("gh issue view %d: unreadable answer", c.Ticket)
	}
	for _, comment := range issue.Comments {
		if strings.Contains(comment.Body, marker) {
			return false, nil
		}
	}
	if _, err := e.gh(ctx, p.Root, "issue", "comment", strconv.Itoa(c.Ticket), "--body", c.ConflictComment()); err != nil {
		return false, fmt.Errorf("could not comment on #%d: %w", c.Ticket, err)
	}
	return true, nil
}

// LineHeads is what a watcher compares from one pass to the next: the open release line and where the trunk points, as
// origin has them now (not as the last fetch left them).
type LineHeads struct {
	Trunk     string       `json:"trunk"`
	TrunkHead string       `json:"trunkhead,omitempty"`
	Line      *ReleaseLine `json:"line,omitempty"`
}

// LineHeads reads them; Line is nil when no release line is open. It writes nothing and fetches nothing.
func (e *Env) LineHeads(ctx context.Context) (*LineHeads, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	line, err := e.OpenReleaseLine(ctx, p)
	if err != nil {
		return nil, err
	}
	heads := &LineHeads{Trunk: p.Trunk, Line: line}
	if line == nil {
		return heads, nil
	}
	if heads.TrunkHead, err = e.remoteHead(ctx, p.Root, p.Trunk); err != nil {
		return nil, fmt.Errorf("could not read where %s points on origin: %w", p.Trunk, err)
	}
	return heads, nil
}

// InstalledGoldCommit is the commit the installed gold was built from (FR-REL-009), "" when none is known.
func InstalledGoldCommit(root string) string {
	commit, _ := goldCommit(root)
	return commit
}
