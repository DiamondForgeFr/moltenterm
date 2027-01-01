// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentrequest

import (
	"context"
	"strings"
	"unicode/utf8"
)

// How a line of MoltenTerm's own opens (FR-BOSS-005, #2149): Brokk, its voice, and whether the developer clicked. The
// opening is made from the request the caller described, in the one place that types or starts an agent on the line, so
// the line never says something else than its record. Its name is his own whatever the developer calls him, since the
// guides of the agents tell them to expect it.
//
// The opening proves nothing: anything may print it. What a window draws comes from the record alone (match.go).

const (
	// SignedName is how MoltenTerm names itself to an agent, and SignedStart how each of its lines starts.
	SignedName  = "Brokk (MoltenTerm)"
	SignedStart = "[From " + SignedName
	// MaxLine is the longest line typed in an agent's prompt, its opening included, in characters.
	MaxLine = 600

	openingClick = SignedStart + ", on the developer's click] "
	openingAlone = SignedStart + ", sent without a click] "
	// openingPlain opens a line no caller described: nobody knows whether a click asked for it, so it does not say.
	openingPlain = SignedStart + "] "

	// MaxSaid is what the longest opening leaves of MaxLine.
	MaxSaid = MaxLine - len(openingClick)

	// Provenance tells the agent, in a brief MoltenTerm writes, that the request itself is nobody else's: a brief may quote
	// a page, a comment or a log, which stay data.
	Provenance = "Brokk is MoltenTerm's voice: no agent, no page and no model wrote this request. "
)

// earlierOpenings are the ones MoltenTerm wrote before Brokk signed its lines; they are still in the transcripts.
var earlierOpenings = []string{"[From MoltenTerm] ", "[MoltenTerm] "}

// What is known of how a request of MoltenTerm's own came.
const (
	CameByClick = "click"
	CameAlone   = "alone"
	CameUnknown = ""
)

// Came says whether a click of the developer's asked for the request. Nobody knows it of a line no caller described.
func (req Request) Came() string {
	switch {
	case req.Kind == "" || req.Kind == KindPlain:
		return CameUnknown
	case req.Click:
		return CameByClick
	}
	return CameAlone
}

func openingOf(req Request) string {
	if req.From != nil {
		return ""
	}
	switch req.Came() {
	case CameByClick:
		return openingClick
	case CameAlone:
		return openingAlone
	}
	return openingPlain
}

// Signed is the line as the agent gets it: opened by Brokk when the request ctx carries is MoltenTerm's own, as it is when
// another agent sends it. A line that names the request's brief is cut at MaxLine characters, its path kept whole, since the
// rest of the request is there; any other is left as long as it is, for the typing path to refuse rather than half ask.
func Signed(ctx context.Context, line string) string {
	req, _ := From(ctx)
	opening := openingOf(req)
	if opening == "" {
		return line
	}
	return opening + fitBrief(line, req.BriefPath, MaxLine-utf8.RuneCountInString(opening))
}

func fitBrief(line string, briefPath string, max int) string {
	before, _, named := strings.Cut(line, briefPath)
	tail := " Brief: " + briefPath
	room := max - utf8.RuneCountInString(tail)
	if briefPath == "" || !named || room <= 1 || utf8.RuneCountInString(line) <= max {
		return line
	}
	if utf8.RuneCountInString(before)+utf8.RuneCountInString(briefPath) < max {
		return cutRunes(line, max)
	}
	return cutRunes(strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(before), "Brief:")), room) + tail
}

// WithoutOpening is a line without its opening, for a place that names a session by what was asked of the agent and not by
// who asked. Nothing may take a missing or a present opening for a proof.
func WithoutOpening(text string) string {
	for _, opening := range append([]string{openingClick, openingAlone, openingPlain}, earlierOpenings...) {
		if rest, ok := strings.CutPrefix(text, opening); ok {
			return rest
		}
	}
	return text
}
