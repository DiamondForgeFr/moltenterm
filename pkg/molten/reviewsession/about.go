// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package reviewsession

import (
	"context"
	"fmt"
	"strconv"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpreview"
)

// What the Conversation view says of the lines typed in a review session's agent (FR-CONV-007, #3166).

// about describes a line of the session's pull request. at: the lines of the diff it is on, when it is on some.
func about(ctx context.Context, rec record, kind string, at *mcpreview.Anchor, params map[string]string, whole agentrequest.Detail) context.Context {
	pr := "#" + strconv.Itoa(rec.Number)
	req := agentrequest.Request{Kind: kind, Params: map[string]string{"pr": strconv.Itoa(rec.Number)}, Click: true, Whole: &whole,
		Marks: []agentrequest.Mark{{Kind: agentrequest.MarkPr, Label: pr, Title: rec.Title}}}
	for key, value := range params {
		req.Params[key] = value
	}
	if at != nil {
		req.Params["file"], req.Params["lines"] = at.Path, anchorLines(at)
		req.Marks = append(req.Marks, agentrequest.Mark{Kind: agentrequest.MarkFile, Label: at.Path, Title: anchorLines(at)})
	}
	return agentrequest.With(ctx, req)
}

// anchorLines is "12" or "12-30", "" for a comment on the whole file.
func anchorLines(at *mcpreview.Anchor) string {
	switch {
	case at.Line <= 0:
		return ""
	case at.StartLine > 0 && at.StartLine != at.Line:
		return fmt.Sprintf("%d-%d", at.StartLine, at.Line)
	}
	return strconv.Itoa(at.Line)
}

// aboutReview is the first prompt of the review the developer started.
func aboutReview(ctx context.Context, rec record) context.Context {
	return about(ctx, rec, agentrequest.KindReview, nil, nil, agentrequest.Detail{})
}

// aboutBriefing: MoltenTerm asks for a new briefing by itself when the pull request moved, the developer otherwise.
func aboutBriefing(ctx context.Context, rec record, moved bool) context.Context {
	ctx = about(ctx, rec, agentrequest.KindBriefing, nil, nil, agentrequest.Detail{})
	req, _ := agentrequest.From(ctx)
	req.Click = !moved
	return agentrequest.With(ctx, req)
}
