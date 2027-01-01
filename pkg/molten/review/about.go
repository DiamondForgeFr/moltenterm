// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"strconv"

	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/molten/reviewsession"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// What the Conversation view says of the lines this package has typed in an agent's prompt (FR-CONV-007, #3166). A flow
// puts its description on its context where it starts, so that every way the line may take (typed now, queued for a lead,
// the first prompt of a new agent) carries the same one.

func describe(ctx context.Context, about agentrequest.Request) context.Context {
	return agentrequest.With(ctx, about)
}

func pullLabel(number int) string {
	return "#" + strconv.Itoa(number)
}

// aboutPr is a request on a pull request: its number, and the marks of the pull request and its ticket.
func aboutPr(kind string, number int, title string, ticket int, click bool) agentrequest.Request {
	req := agentrequest.Request{Kind: kind, Params: map[string]string{"pr": agentrequest.Number(number)}, Click: click,
		Whole: &agentrequest.Detail{}}
	req.Marks = append(req.Marks, agentrequest.Mark{Kind: agentrequest.MarkPr, Label: pullLabel(number), Title: title})
	if ticket > 0 {
		req.Marks = append(req.Marks, agentrequest.Mark{Kind: agentrequest.MarkTicket, Label: pullLabel(ticket)})
	}
	return req
}

func aboutRound(req RestartRequest, round int) agentrequest.Request {
	about := aboutPr(agentrequest.KindReviewRound, req.Number, req.Title, restartTicket(req), true)
	about.Params["round"] = agentrequest.Number(round)
	return about
}

func aboutFinish(req FinishRequest) agentrequest.Request {
	about := aboutPr(agentrequest.KindPrResume, req.Number, req.Title, restartTicket(req.restartRequest()), true)
	if req.Conflicts {
		about.Whole.Left = append(about.Whole.Left, agentrequest.Left{Kind: agentrequest.LeftConflicts, Name: req.BaseRef})
	}
	if req.CannotRebase {
		about.Whole.Left = append(about.Whole.Left, agentrequest.Left{Kind: agentrequest.LeftCannotRebase, Name: req.BaseRef})
	}
	for _, name := range req.FailedChecks {
		about.Whole.Left = append(about.Whole.Left, agentrequest.Left{Kind: agentrequest.LeftChecks, Name: name})
	}
	if req.ChangesRequested {
		about.Whole.Left = append(about.Whole.Left, agentrequest.Left{Kind: agentrequest.LeftChanges})
	}
	if req.NoReport {
		about.Whole.Left = append(about.Whole.Left, agentrequest.Left{Kind: agentrequest.LeftReport})
	}
	if req.MarkReady {
		about.Whole.Left = append(about.Whole.Left, agentrequest.Left{Kind: agentrequest.LeftDraft})
	}
	return about
}

// aboutRebase: asked by a click, or without one by the step after a security fix merged and by the cleanup after a merge.
func aboutRebase(req RebaseRequest) agentrequest.Request {
	if req.security != nil {
		about := aboutPr(agentrequest.KindRebaseSecurity, req.Number, req.Title, 0, false)
		about.Params["fix"] = agentrequest.Number(req.security.fixPr)
		about.Marks = append(about.Marks, agentrequest.Mark{Kind: agentrequest.MarkSecurity, Label: pullLabel(req.security.fixPr), Title: req.security.ids})
		return about
	}
	about := aboutPr(agentrequest.KindRebase, req.Number, req.Title, restartTicket(req.restartRequest()), !req.byItself)
	if req.MergedPr > 0 {
		about.Params["merged"] = agentrequest.Number(req.MergedPr)
	}
	return about
}

// aboutInvestigate: the failed checks alone are a repair; with anything else, what blocks the pull request.
func aboutInvestigate(req InvestigateRequest, b blockers) agentrequest.Request {
	kind := agentrequest.KindUnblock
	if b.rebase == "" && !b.noReport && !b.changesRequested && b.round == nil && !b.localMissing {
		kind = agentrequest.KindChecks
	}
	about := aboutPr(kind, req.Number, req.Title, restartTicket(req.restartRequest()), true)
	left := func(kind string, name string) {
		about.Whole.Left = append(about.Whole.Left, agentrequest.Left{Kind: kind, Name: name})
	}
	switch b.rebase {
	case InvestigateMergeConflicts:
		left(agentrequest.LeftConflicts, req.BaseRef)
	case InvestigateMergeCannotRebase:
		left(agentrequest.LeftCannotRebase, req.BaseRef)
	case InvestigateMergeBehind:
		left(agentrequest.LeftBehind, req.BaseRef)
	}
	for _, checks := range [][]InvestigateCheck{b.remote, b.local} {
		for _, c := range checks {
			left(agentrequest.LeftChecks, c.Name)
		}
	}
	if b.localMissing {
		left(agentrequest.LeftLocalCi, "")
	}
	if b.noReport {
		left(agentrequest.LeftReport, "")
	}
	switch {
	case b.round != nil:
		left(agentrequest.LeftRound, agentrequest.Number(b.roundNumber))
	case b.changesRequested:
		left(agentrequest.LeftChanges, "")
	}
	return about
}

func aboutSubagent(req UpcomingResumeRequest) agentrequest.Request {
	about := agentrequest.Request{Kind: agentrequest.KindSubagent, Params: map[string]string{"branch": req.Branch}, Click: true,
		Whole: &agentrequest.Detail{}}
	if ticket := restartTicket(req.restartRequest()); ticket > 0 {
		about.Params["ticket"] = agentrequest.Number(ticket)
		about.Marks = append(about.Marks, agentrequest.Mark{Kind: agentrequest.MarkTicket, Label: pullLabel(ticket), Title: req.Title})
	}
	return about
}

// aboutBatch: the merge queue asks for a rebase by itself when a pull request conflicts; the developer asks for the
// straight line of one GitHub cannot rebase.
func aboutBatch(item BatchItem, base string) agentrequest.Request {
	about := aboutPr(agentrequest.KindRebaseBatch, item.Number, item.Title, 0, item.Linear)
	about.Params["base"] = base
	return about
}

func aboutSecurityFix(ticket int, count int, briefPath string, click bool) agentrequest.Request {
	return agentrequest.Request{Kind: agentrequest.KindSecurityFix, Params: map[string]string{"count": agentrequest.Number(count)}, Click: click,
		Marks: []agentrequest.Mark{{Kind: agentrequest.MarkTicket, Label: pullLabel(ticket)}}, Whole: &agentrequest.Detail{},
		BriefPath: briefPath, OutcomePath: investigateOutcomePath(briefPath)}
}

func aboutSecurityMore(ids []string) agentrequest.Request {
	return agentrequest.Request{Kind: agentrequest.KindSecurityMore, Params: map[string]string{"count": agentrequest.Number(len(ids))},
		Whole: &agentrequest.Detail{}}
}

func aboutCarry(req CarryResolveRequest, briefPath string) agentrequest.Request {
	about := aboutPr(agentrequest.KindCarry, req.Pr, req.Title, req.Ticket, true)
	about.Params["target"] = req.To
	about.Whole.Files = make([]agentrequest.File, 0, len(req.Files))
	for _, name := range req.Files {
		about.Whole.Files = append(about.Whole.Files, agentrequest.File{Name: name})
	}
	about.BriefPath, about.OutcomePath = briefPath, investigateOutcomePath(briefPath)
	return about
}

func aboutRelease(req ReleaseResolveRequest, briefPath string) agentrequest.Request {
	return agentrequest.Request{Kind: agentrequest.KindRelease, Params: map[string]string{"version": req.Tag, "step": req.Step}, Click: true,
		Whole: &agentrequest.Detail{}, BriefPath: briefPath, OutcomePath: investigateOutcomePath(briefPath)}
}

func aboutQueued(l agentqueue.Launch) agentrequest.Request {
	return agentrequest.Request{Kind: agentrequest.KindTicket, Params: map[string]string{"ticket": agentrequest.Number(l.Ticket)}, Click: l.ByHand,
		Marks: []agentrequest.Mark{{Kind: agentrequest.MarkTicket, Label: pullLabel(l.Ticket), Title: l.Title}},
		Whole: &agentrequest.Detail{}, BriefPath: l.BriefFile}
}

func aboutLeftover(req LeftoverAskRequest) agentrequest.Request {
	return aboutPr(agentrequest.KindWorktree, req.Number, "", 0, true)
}

// openAgent opens a terminal on the command that starts an agent on line, its first prompt, and keeps what ctx says of
// that prompt once the command really went in. It makes the command itself, with args before the prompt, so that no agent
// starts on a line without its opening (#2149), and gives it back for the caller to show when it did not go in.
func (r *Restarter) openAgent(ctx context.Context, tabId string, meta waveobj.MetaMapType, agent string, args []string, line string) (string, string, error) {
	line = agentrequest.Signed(ctx, line)
	command := reviewsession.CommandLine(agent, append(append([]string{}, args...), "--", line))
	opening := agentrequest.Opening(ctx, agent, line)
	blockId, err := r.env.OpenTerminal(ctx, tabId, "", meta, command)
	if err == nil {
		opening.In(blockId)
	}
	return blockId, command, err
}

// withBrief adds the brief of the line to what ctx says of it, and the outcome line an investigation asks for.
func withBrief(ctx context.Context, briefPath string) context.Context {
	about, _ := agentrequest.From(ctx)
	outcomePath := ""
	if about.Kind == agentrequest.KindChecks || about.Kind == agentrequest.KindUnblock {
		outcomePath = investigateOutcomePath(briefPath)
	}
	return agentrequest.WithBrief(ctx, briefPath, outcomePath)
}
