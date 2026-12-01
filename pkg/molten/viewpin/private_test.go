// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package viewpin

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #2727: a pinned or copied private page opens as a private page again, in a session of its own: its mode is kept, and
// the keys that only say which panel it opened from, or hand an address over, never join a configuration.
func TestAPinnedPrivatePageOpensPrivateAgain(t *testing.T) {
	t.Parallel()
	meta := waveobj.MetaMapType{
		"view":                           "molten-browser",
		"url":                            "about:blank#moltenterm-private",
		"molten:browser:mode":            "discreet",
		"molten:browser:tabs":            []any{map[string]any{"id": "a", "url": "about:blank#moltenterm-private"}},
		"molten:browser:private:join":    "block-1",
		"molten:browser:private:handoff": "token-1",
	}
	for name, got := range map[string]waveobj.MetaMapType{
		"pinned": PaneConfig(meta, false, Project{}),
		"copied": CopyPane(meta, false),
	} {
		if got["molten:browser:mode"] != "discreet" {
			t.Errorf("%s: the mode is kept: %v", name, got)
		}
		if got["molten:browser:private:join"] != nil || got["molten:browser:private:handoff"] != nil {
			t.Errorf("%s: what says which panel it opened from stays out: %v", name, got)
		}
	}
	opened := NoCommands(PaneConfig(meta, false, Project{}))
	if opened["molten:browser:mode"] != "discreet" {
		t.Fatalf("a panel opened without a click keeps its mode: %v", opened)
	}
	if opened["molten:browser:private:join"] != nil {
		t.Fatalf("and nothing that would join another panel's session: %v", opened)
	}
}
