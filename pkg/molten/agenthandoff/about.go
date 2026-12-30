// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthandoff

import (
	"context"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

// What the Conversation view says of a hand-off's line (FR-CONV-007, #3166): the description goes with the delivery, so
// that a line typed an hour later from the queue is described as one typed at once.

var issueNumberRegex = regexp.MustCompile(`/(issues|pull|merge_requests)/(\d{1,9})(?:[/?#].*)?$`)

// aboutHandoff describes a request between agents: the sender's own goal, which nothing rewords.
func aboutHandoff(from Party, to Party, b Brief, briefPath string) agentrequest.Request {
	goal := cleanLine(b.Goal)
	req := agentrequest.Request{Kind: agentrequest.KindAgent, Params: map[string]string{"text": goal}, Reply: b.Reply, BriefPath: briefPath,
		From:  &agentrequest.Sender{Name: from.FirstName, Agent: from.Agent, AgentName: from.AgentName, Project: from.Project},
		Whole: &agentrequest.Detail{Context: b.Context}}
	if goal != b.Goal || len([]rune(goal)) > agentrequest.MaxText {
		req.Whole.Asked = b.Goal
	}
	for _, f := range b.Files {
		name := receiverName(f.Path, to)
		req.Marks = append(req.Marks, agentrequest.Mark{Kind: agentrequest.MarkFile, Label: name, Title: f.Lines})
		req.Whole.Files = append(req.Whole.Files, agentrequest.File{Name: name, Lines: f.Lines, Note: f.Note})
	}
	for _, l := range b.Links {
		req.Marks = append(req.Marks, linkMark(l))
	}
	return req
}

// receiverName is a file as the receiver's project names it, else its bare name: never a path of this computer.
func receiverName(path string, to Party) string {
	for _, dir := range []string{to.Folder, to.ProjectDir} {
		if within(path, dir) {
			if rel, err := filepath.Rel(dir, path); err == nil {
				return filepath.ToSlash(rel)
			}
		}
	}
	return filepath.Base(path)
}

func linkMark(l LinkRef) agentrequest.Mark {
	if match := issueNumberRegex.FindStringSubmatch(l.Url); match != nil {
		kind := agentrequest.MarkPr
		if match[1] == "issues" {
			kind = agentrequest.MarkTicket
		}
		return agentrequest.Mark{Kind: kind, Label: "#" + match[2], Title: l.Title}
	}
	label := l.Title
	if label == "" {
		label = strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(l.Url, "https://"), "http://"), "/")
	}
	return agentrequest.Mark{Kind: agentrequest.MarkPage, Label: label, Title: l.Note}
}

// aboutReceipt describes MoltenTerm's line to a sender whose hand-off the developer answered later.
func aboutReceipt(kind string, from Party, to Party) agentrequest.Request {
	return agentrequest.Request{Kind: kind, Params: map[string]string{"from": from.FirstName, "to": to.callName()}, Click: true}
}

// aboutApp completes the description of a request MoltenTerm wrote with its folder: the brief, the outcome line when it
// is asked for, and the pictures, which are kept there and swept with it.
func aboutApp(ctx context.Context, req AppRequest, b Brief, briefPath string) agentrequest.Request {
	about := req.About
	if about.Kind == "" {
		about, _ = agentrequest.From(ctx)
	}
	if about.Kind == "" {
		about = agentrequest.Request{Kind: agentrequest.KindPlain, Whole: &agentrequest.Detail{Asked: b.Goal, Context: b.Context}}
	}
	about.BriefPath = briefPath
	if b.Closing == "" {
		about.OutcomePath = OutcomePathOf(briefPath)
	}
	names := agentrequest.KeepPictures(filepath.Dir(briefPath), about.Pictures)
	about.Pictures = nil
	if about.Whole == nil || len(names) == 0 {
		return about
	}
	whole := *about.Whole
	whole.Comments = append([]agentrequest.Comment(nil), whole.Comments...)
	for i := range whole.Comments {
		whole.Comments[i].Picture = names[whole.Comments[i].N]
	}
	about.Whole = &whole
	return about
}
