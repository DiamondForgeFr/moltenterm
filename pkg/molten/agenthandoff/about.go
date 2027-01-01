// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthandoff

import (
	"context"
	"net/url"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/molten/viewpin"
)

// What the Conversation view says of a hand-off's line (FR-CONV-007, #3166): the description goes with the delivery, so
// that a line typed an hour later from the queue is described as one typed at once.

var (
	// issuePathRegex reads the path of a pull request's or a ticket's page: its repository, with GitLab's "/-" left out,
	// what it is, and its number.
	issuePathRegex = regexp.MustCompile(`^(/.+?)(?:/-)?/(issues|pull|merge_requests)/(\d{1,9})(?:/.*)?$`)
	numberKinds    = map[string]string{"issues": agentrequest.MarkTicket, "pull": agentrequest.MarkPr, "merge_requests": agentrequest.MarkPr}
)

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
	if len(b.Links) > 0 {
		repo := repoOf(viewpin.OriginUrl(to.ProjectDir))
		for _, l := range b.Links {
			if mark, ok := linkMark(l, repo); ok {
				req.Marks = append(req.Marks, mark)
			}
		}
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

// linkMark names a link the sender gives. "#51" is what the developer reads as a pull request or a ticket of their project,
// so only one of repo, the project's own repository, is written so. A number elsewhere is named by its whole address, and
// so is a link whose title, the sender's own words, holds a "#". false: nothing is left to name it by.
func linkMark(l LinkRef, repo string) (agentrequest.Mark, bool) {
	address, numbered := l.Url, false
	if isWebUrl(l.Url) {
		u, _ := url.Parse(l.Url)
		address = strings.TrimSuffix(u.Host+u.Path, "/")
		if match := issuePathRegex.FindStringSubmatch(path.Clean(u.Path)); match != nil {
			if repo != "" && u.Port() == "" && strings.EqualFold(u.Hostname()+match[1], repo) {
				return agentrequest.Mark{Kind: numberKinds[match[2]], Label: "#" + match[3], Title: l.Title}, true
			}
			numbered = true
		}
	} else if strings.HasPrefix(address, "#") {
		address = ""
	}
	if l.Title != "" && !numbered && !strings.Contains(l.Title, "#") {
		return agentrequest.Mark{Kind: agentrequest.MarkPage, Label: l.Title, Title: l.Note}, true
	}
	tip := l.Title
	if tip == "" {
		tip = l.Note
	}
	return agentrequest.Mark{Kind: agentrequest.MarkPage, Label: address, Title: tip}, address != ""
}

// repoOf is "host/owner/repo" of a git remote, "" when it names none: git@host:owner/repo.git, ssh://git@host/owner/repo,
// https://host/owner/repo.git.
func repoOf(remote string) string {
	remote = strings.TrimSpace(remote)
	if !strings.Contains(remote, "://") {
		host, name, ok := strings.Cut(remote, ":")
		if !ok || strings.ContainsAny(host, `/\`) {
			return ""
		}
		remote = "ssh://" + host + "/" + name
	}
	u, err := url.Parse(remote)
	if err != nil || u.Hostname() == "" {
		return ""
	}
	name := strings.TrimSuffix(strings.Trim(path.Clean(u.Path), "/"), ".git")
	if !strings.Contains(name, "/") {
		return ""
	}
	return u.Hostname() + "/" + name
}

// aboutReceipt describes MoltenTerm's line to a sender whose hand-off the developer answered later.
func aboutReceipt(kind string, from Party, to Party) agentrequest.Request {
	return agentrequest.Request{Kind: kind, Params: map[string]string{"from": from.FirstName, "to": to.callName()}, Click: true}
}

// describedBy is what the caller says of a request MoltenTerm wrote, with an empty kind when it says nothing.
func describedBy(ctx context.Context, req AppRequest) agentrequest.Request {
	if req.About.Kind != "" {
		return req.About
	}
	about, _ := agentrequest.From(ctx)
	return about
}

// aboutApp completes the description of a request MoltenTerm wrote with its folder: the brief, the outcome line when it
// is asked for, and the pictures, which are kept there and swept with it.
func aboutApp(ctx context.Context, req AppRequest, b Brief, briefPath string) agentrequest.Request {
	about := describedBy(ctx, req)
	if about.Kind == "" {
		about = agentrequest.Request{Kind: agentrequest.KindPlain, Whole: &agentrequest.Detail{Asked: b.Goal, Context: b.Context}}
	}
	about.BriefPath = briefPath
	if b.Closing == "" {
		about.OutcomePath = OutcomePathOf(briefPath)
	}
	kept := agentrequest.KeepPictures(filepath.Dir(briefPath), about.Pictures)
	about.Pictures = nil
	if about.Whole == nil || len(kept) == 0 {
		return about
	}
	whole := *about.Whole
	whole.Comments = append([]agentrequest.Comment(nil), whole.Comments...)
	for i := range whole.Comments {
		c := &whole.Comments[i]
		c.Picture, c.PictureSum = kept[c.N].Name, kept[c.N].Sum
	}
	about.Whole = &whole
	return about
}
