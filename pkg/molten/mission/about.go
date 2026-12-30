// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

// What the Conversation view says of the lines Mission Control has typed in an agent's prompt (FR-CONV-007, #3166).

// aboutAnnotation is the developer's comments with their pictures. The pictures given are the ones written again by
// decodeAnnotatePicture, never a window's bytes. A page of a private browser gives the record neither its name nor its
// pictures; what stays of it, as long as the request (agentrequest.Retention), is the comments and the elements they are
// on, and the brief, which tells the agent the page's address.
func aboutAnnotation(f annotateFacts, captures []annotatePicture) agentrequest.Request {
	page := agentrequest.Mark{Kind: agentrequest.MarkPage, Label: f.pageName(), Branch: f.branch}
	req := agentrequest.Request{Kind: agentrequest.KindPageComments, Click: true, Whole: &agentrequest.Detail{},
		Params: map[string]string{"count": agentrequest.Number(len(f.zones)), "page": page.Label}}
	if f.file != "" {
		page.Kind = agentrequest.MarkFile
		req.Params["file"] = "yes"
	}
	if f.lead {
		req.Params["lead"] = "yes"
	}
	for i, zone := range f.zones {
		n := i + 1
		req.Whole.Comments = append(req.Whole.Comments, agentrequest.Comment{N: n, Text: zone.comment, Element: zone.selector})
		if !f.private && i < len(captures) && len(captures[i].data) > 0 {
			req.Pictures = append(req.Pictures, agentrequest.Picture{N: n, Ext: captures[i].ext, Data: captures[i].data})
			req.Marks = append(req.Marks, agentrequest.Mark{Kind: agentrequest.MarkImage, N: n, Title: zone.comment})
		}
	}
	if f.private {
		delete(req.Params, "page")
		req.Private = true
		return req
	}
	req.Marks = append(req.Marks, page)
	return req
}

// pageName is the page as the developer knows it: its title, else its address without its scheme; a file by its name.
func (f annotateFacts) pageName() string {
	switch {
	case f.file != "":
		return filepath.Base(f.file)
	case f.pageTitle != "":
		return f.pageTitle
	}
	name, _, _ := strings.Cut(f.address, "?")
	return strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(name, "https://"), "http://"), "/")
}

func aboutPipeline(project string) agentrequest.Request {
	return agentrequest.Request{Kind: agentrequest.KindPipeline, Params: map[string]string{"project": project}, Click: true, Whole: &agentrequest.Detail{}}
}

func aboutJob(req JobDescribeRequest) agentrequest.Request {
	about := agentrequest.Request{Kind: agentrequest.KindJob, Params: map[string]string{"job": req.Job}, Click: true, Whole: &agentrequest.Detail{}}
	if req.Kind == JobKindWorkflow {
		about.Marks = []agentrequest.Mark{{Kind: agentrequest.MarkFile, Label: workflowsDir + "/" + req.File}}
	}
	return about
}

// aboutTrust: rerun is the command MoltenTerm refused and the agent may run again, "" when it is not known.
func aboutTrust(dir string, rerun string) agentrequest.Request {
	return agentrequest.Request{Kind: agentrequest.KindTrustGiven, Params: map[string]string{"project": filepath.Base(dir), "command": rerun}, Click: true,
		Whole: &agentrequest.Detail{}}
}
