// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package onboarding

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// Cursor became Grok Build on 2026-11-30 (#2799): its profile says so and links the vendor's announcement.
func TestCursorProfileSaysItIsGrokBuild(t *testing.T) {
	f := agentFactsCatalog[molten.AgentIdCursor]
	if f.NoteKey == "" || f.NotePageKey == "" {
		t.Fatalf("the Cursor profile has no note about Grok Build: %+v", f)
	}
	if f.NotePage != "https://grok.com/news/cursor-is-now-grok-build" {
		t.Fatalf("the note links %q, not the announcement", f.NotePage)
	}
}

func TestEveryNoteLinkHasItsWords(t *testing.T) {
	for id, f := range agentFactsCatalog {
		if f.NotePage != "" && f.NoteKey == "" {
			t.Errorf("%s: a note page without its note", id)
		}
		if f.NotePageKey != "" && f.NotePage == "" {
			t.Errorf("%s: link words without a link", id)
		}
	}
}
