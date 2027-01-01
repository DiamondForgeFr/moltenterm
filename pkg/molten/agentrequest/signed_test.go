// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentrequest

import (
	"context"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

const testBrief = "/Users/someone/Library/Application Support/moltenterm/molten/handoffs/20270101-101200-moltenterm-to-jules-0a1b2c3d/brief.md"

// The opening says whether the developer clicked, as the record does, and never guesses it (AC13 of FR-BOSS-005).
func TestALineIsOpenedAsItsRecordSays(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		ctx  context.Context
		want string
	}{
		{"on a click", With(context.Background(), Request{Kind: KindRebase, Click: true}),
			"[From Brokk (MoltenTerm), on the developer's click] Rebase it."},
		{"without a click", With(context.Background(), Request{Kind: KindRebaseSecurity}),
			"[From Brokk (MoltenTerm), sent without a click] Rebase it."},
		{"described by nobody", context.Background(), "[From Brokk (MoltenTerm)] Rebase it."},
		{"described as a plain line", With(context.Background(), Request{Kind: KindPlain, Click: true}), "[From Brokk (MoltenTerm)] Rebase it."},
		{"sent by another agent", With(context.Background(), Request{Kind: KindAgent, From: &Sender{Name: "Malo"}}), "Rebase it."},
		{"sent by an agent the developer named as MoltenTerm signs", With(context.Background(), Request{Kind: KindAgent, Click: true, From: &Sender{Name: SignedName}}),
			"Rebase it."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := Signed(tt.ctx, "Rebase it."); got != tt.want {
				t.Fatalf("got %q", got)
			}
		})
	}
}

func TestASignedLineFitsAndKeepsItsBrief(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("é and more ", 100)
	tests := []struct{ name, line, holds, tail string }{
		{"the brief last", long + " Brief: " + testBrief, testBrief, "… Brief: " + testBrief},
		{"the brief in the middle", "Read the brief " + testBrief + " and follow it: " + long, "Read the brief " + testBrief + " and follow it: é", "…"},
		{"a short line", "Rebase it. Brief: " + testBrief, "click] Rebase it. Brief: ", testBrief},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got := Signed(With(context.Background(), Request{Kind: KindRebase, Click: true, BriefPath: testBrief}), tt.line)
			if n := utf8.RuneCountInString(got); n > MaxLine {
				t.Fatalf("%d characters", n)
			}
			if !strings.HasPrefix(got, openingClick) || !strings.Contains(got, tt.holds) || !strings.HasSuffix(got, tt.tail) {
				t.Fatalf("got %q", got)
			}
		})
	}
	// Nothing holds the rest of a line without a brief: it is not cut, and the typing path refuses it.
	for _, brief := range []string{"", testBrief} {
		if got := Signed(With(context.Background(), Request{Kind: KindRebase, BriefPath: brief}), long); got != openingAlone+long {
			t.Fatalf("the line was cut: %q", got)
		}
	}
	if MaxSaid+len(openingAlone) > MaxLine || MaxSaid+len(openingPlain) > MaxLine {
		t.Fatal("MaxSaid is not what the longest opening leaves")
	}
}

// Both openings, and the two MoltenTerm wrote before, are left out of a session's title.
func TestWithoutOpening(t *testing.T) {
	t.Parallel()
	for _, opening := range []string{openingClick, openingAlone, openingPlain, "[From MoltenTerm] ", "[MoltenTerm] "} {
		if got := WithoutOpening(opening + "PR #51 conflicts with main."); got != "PR #51 conflicts with main." {
			t.Fatalf("%q gives %q", opening, got)
		}
	}
	for _, text := range []string{"[From Malo · Claude Code · shop] Look at it.", "MoltenTerm: a tool", "look: " + openingClick + "x"} {
		if got := WithoutOpening(text); got != text {
			t.Fatalf("%q gives %q", text, got)
		}
	}
}

// A record written by an earlier version, of a line with the old opening, is matched as before; a text that only looks
// like one of Brokk's, in either form, stays a message (AC13).
func TestTheOpeningProvesNothing(t *testing.T) {
	t.Parallel()
	signed := Signed(With(context.Background(), Request{Kind: KindRebase, Click: true}), "PR #51 conflicts with main.")
	for _, line := range []string{signed, "MoltenTerm: PR #51 conflicts with main.", "[From MoltenTerm] PR #51 conflicts with main."} {
		b := makeBench(t)
		b.typed(Request{Kind: KindRebase, Params: map[string]string{"pr": "51"}, Click: true}, line, true)
		found := b.store.Match(b.read(b.message(1000, time.Second, line), b.message(1500, 5*time.Second, line)))
		wantRequests(t, found, "o1000")
		if rec := found["o1000"].Records[0]; rec.Kind != KindRebase || rec.From != nil || !rec.Click {
			t.Fatalf("the request is %+v", rec)
		}
		c := makeBench(t)
		wantRequests(t, c.store.Match(c.read(c.message(1000, time.Second, line))))
	}
}
