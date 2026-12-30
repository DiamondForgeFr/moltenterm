// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"reflect"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

// The developer's comments on a page reach the agent's conversation numbered, with the pictures MoltenTerm wrote again and
// the page by its name (FR-CONV-007, AC-1, AC-3).
func TestTheCommentsOfAPageAreDescribed(t *testing.T) {
	t.Parallel()
	f := makeAnnotateFixture(t)
	req := f.request(AnnotateSend, "The title is cut.", "Wrong colour")
	req.PageTitle, req.Zones[1].Capture = "Your cart\u202e", ""
	if _, err := runAnnotate(context.Background(), f.env, req); err != nil {
		t.Fatal(err)
	}
	about := f.sent[0].About
	if about.Kind != agentrequest.KindPageComments || !about.Click || about.Params["count"] != "2" || about.Params["page"] != "Your cart" || about.Params["file"] != "" {
		t.Fatalf("the comments are described as %+v", about)
	}
	marks := []agentrequest.Mark{{Kind: agentrequest.MarkImage, N: 1, Title: "The title is cut."},
		{Kind: agentrequest.MarkPage, Label: "Your cart", Branch: "feature/12-loader"}}
	if !reflect.DeepEqual(about.Marks, marks) {
		t.Fatalf("the marks are %+v", about.Marks)
	}
	comments := []agentrequest.Comment{{N: 1, Text: "The title is cut.", Element: "main > .card:nth-of-type(2)"},
		{N: 2, Text: "Wrong colour", Element: "main > .card:nth-of-type(2)"}}
	if !reflect.DeepEqual(about.Whole.Comments, comments) || len(about.Pictures) != 1 || about.Pictures[0].N != 1 || about.Pictures[0].Ext != ".png" {
		t.Fatalf("the comments are %+v, %d pictures", about.Whole.Comments, len(about.Pictures))
	}
}

func TestAPrivatePageGivesNoNameAndNoPicture(t *testing.T) {
	t.Parallel()
	f := makeAnnotateFixture(t)
	req := f.request(AnnotateSend, "The title is cut.")
	req.PageTitle, req.Private = "Your cart", true
	if _, err := runAnnotate(context.Background(), f.env, req); err != nil {
		t.Fatal(err)
	}
	about := f.sent[0].About
	if !about.Private || about.Params["page"] != "" || about.Params["count"] != "1" || len(about.Marks) != 0 || len(about.Pictures) != 0 {
		t.Fatalf("the comments of a private page are described as %+v", about)
	}
}

func TestThePageIsNamedWithoutItsQuery(t *testing.T) {
	t.Parallel()
	for want, f := range map[string]annotateFacts{
		"localhost:5173/some/path": {address: "http://localhost:5173/some/path?token=x"},
		"example.org":              {address: "https://example.org/"},
		"Your cart":                {address: "https://example.org/cart", pageTitle: "Your cart"},
		"promo.html":               {file: "/work/shop/docs/promo.html", pageTitle: "Promo"},
	} {
		if got := f.pageName(); got != want {
			t.Errorf("%+v is named %q, want %q", f, got, want)
		}
	}
}

func TestTheOtherLinesOfMissionControl(t *testing.T) {
	t.Parallel()
	trust := aboutTrust("/work/shop", "molten ci run")
	if trust.Kind != agentrequest.KindTrustGiven || !trust.Click || trust.Params["project"] != "shop" || trust.Params["command"] != "molten ci run" {
		t.Errorf("an agreement is %+v", trust)
	}
	job := aboutJob(JobDescribeRequest{Job: "lint", Kind: JobKindWorkflow, File: "ci.yml"})
	if job.Kind != agentrequest.KindJob || job.Params["job"] != "lint" || job.Marks[0].Label != workflowsDir+"/ci.yml" {
		t.Errorf("a job is %+v", job)
	}
	if got := aboutPipeline("Shop"); got.Kind != agentrequest.KindPipeline || got.Params["project"] != "Shop" {
		t.Errorf("a pipeline is %+v", got)
	}
}
