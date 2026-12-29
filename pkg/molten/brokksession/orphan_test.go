// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/keepawake"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #3108: a request of a session left that nobody follows any more is never left to the ordinary path (a coffee would
// approve it there). It is refused when nobody typed in the terminal, so that its agent comes to rest and the terminal
// can close; and left to the agent's own prompt when somebody may have typed there. Never an allow.
func TestARequestOfASessionNobodyFollowsIsRefusedOrLeftToItsOwnPrompt(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name         string
		orphan       bool
		untouched    bool
		wantHandled  bool
		wantDecision string
	}{
		{"nobody typed", true, true, true, keepawake.PermissionDeny},
		{"a human may have typed", true, false, true, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			f := &fakePermits{}
			b := f.broker()
			b.env.Orphan = func(context.Context, string) (bool, bool) { return tc.orphan, tc.untouched }
			f.auto = true
			answer, handled := b.Ask(context.Background(), bashRequest("ls"))
			if handled != tc.wantHandled || answer.Decision != tc.wantDecision {
				t.Fatalf("got %+v handled %v, want %q handled %v: the request must be refused or left to its own prompt, never approved, not even by boss:autoapprove", answer, handled, tc.wantDecision, tc.wantHandled)
			}
			if tc.wantDecision == keepawake.PermissionDeny && answer.Message == "" {
				t.Errorf("a refusal tells his agent why: %+v", answer)
			}
			if p := b.Pending("brokk-1"); p != nil {
				t.Errorf("%+v waits for an answer nobody reads", p)
			}
		})
	}
}

// #3108: a session that is not an orphan keeps the broker's own way, and a block that is not his is none of its business.
func TestARequestOfASessionStillFollowedWaitsForTheDeveloper(t *testing.T) {
	t.Parallel()
	f := &fakePermits{}
	b := f.broker()
	b.env.Orphan = func(context.Context, string) (bool, bool) { return false, false }
	ctx, cancel := context.WithCancel(context.Background())
	done, pending := ask(t, b, ctx, bashRequest("ls"))
	if pending == nil {
		t.Fatalf("the request was not kept for the developer: %+v", waitAsked(t, done))
	}
	cancel()
	waitAsked(t, done)

	other := bashRequest("ls")
	other.BlockId = "terminal-9"
	if answer, handled := b.Ask(context.Background(), other); handled || answer.Decision != "" {
		t.Errorf("a terminal that is not his was answered: %+v %v", answer, handled)
	}
}

// #3108: what the live broker reads about a terminal: his marker, whatever the kind of his session, retired, and a session
// nobody follows. A terminal followed, not retired or not his is no orphan, and the proof is read only for an orphan.
func TestOrphanVerdictHoldsForBothKindsAndNothingElse(t *testing.T) {
	t.Parallel()
	meta := func(kind string, retired bool, marker bool) waveobj.MetaMapType {
		m := waveobj.MetaMapType{KindMetaKey: kind, StartedMetaKey: float64(42)}
		if marker {
			m[BlockMetaKey] = true
		}
		if retired {
			m[RetiredMetaKey] = true
		}
		return m
	}
	for _, kind := range Kinds {
		var asked []int64
		untouched := func(answer bool) func(int64) bool {
			return func(started int64) bool {
				asked = append(asked, started)
				return answer
			}
		}
		if orphan, ok := orphanVerdict(meta(kind, true, true), false, untouched(true)); !orphan || !ok {
			t.Errorf("%s: a session left that nobody follows, where nobody typed, is %v %v", kind, orphan, ok)
		}
		if orphan, ok := orphanVerdict(meta(kind, true, true), false, untouched(false)); !orphan || ok {
			t.Errorf("%s: a session left where a human may have typed is %v %v, want an orphan whose proof fails", kind, orphan, ok)
		}
		if len(asked) != 2 || asked[0] != 42 {
			t.Errorf("%s: the proof was asked %v, want it asked with the terminal's start each time", kind, asked)
		}
		asked = nil
		for name, c := range map[string]struct {
			meta     waveobj.MetaMapType
			followed bool
		}{
			"followed":    {meta(kind, true, true), true},
			"not retired": {meta(kind, false, true), false},
			"not his":     {meta(kind, true, false), false},
		} {
			if orphan, ok := orphanVerdict(c.meta, c.followed, untouched(true)); orphan || ok {
				t.Errorf("%s, %s: got %v %v, want no orphan", kind, name, orphan, ok)
			}
		}
		if len(asked) != 0 {
			t.Errorf("%s: the proof was read for a terminal that is no orphan: %v", kind, asked)
		}
	}
}
