// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #2727: the mode of a browser panel is one block meta key; every recorder and every pick of a panel asks it.
func TestIsPrivateBrowser(t *testing.T) {
	t.Parallel()
	for mode, want := range map[string]bool{
		BrowserModePrivate:  true,
		BrowserModeDiscreet: true,
		"":                  false,
		"normal":            false,
		"Private":           false,
		"persist:private":   false,
	} {
		meta := waveobj.MetaMapType{"view": BrowserView, BrowserModeMetaKey: mode}
		if got := IsPrivateBrowser(meta); got != want {
			t.Errorf("mode %q: got %v, want %v", mode, got, want)
		}
	}
	if IsPrivateBrowser(nil) {
		t.Errorf("a block with no meta is not private")
	}
	if IsPrivateBrowser(waveobj.MetaMapType{"view": BrowserView, BrowserModeMetaKey: true}) {
		t.Errorf("a mode that is not text is not a mode")
	}
	if IsPrivateBrowser(waveobj.MetaMapType{"view": BrowserView, "url": "https://example.org/"}) {
		t.Errorf("a normal panel is not private")
	}
}

// The keys of the Go side must stay the keys of the window (frontend/moltenterm-shell/browser/private-page.ts).
func TestPrivateBrowserKeysMatchTheWindow(t *testing.T) {
	t.Parallel()
	if BrowserModeMetaKey != "molten:browser:mode" || BrowserModePrivate != "private" || BrowserModeDiscreet != "discreet" {
		t.Errorf("the mode key or its values moved: %q %q %q", BrowserModeMetaKey, BrowserModePrivate, BrowserModeDiscreet)
	}
	if BrowserPrivateStartUrl != "about:blank#moltenterm-private" {
		t.Errorf("the private start page moved: %q", BrowserPrivateStartUrl)
	}
}

// A private panel's saved page is the start page: nothing reads an address from it, so a terminal's `wsh` and an agent's
// listing learn nothing of the page the panel shows.
func TestPrivatePanelSavesNoAddress(t *testing.T) {
	t.Parallel()
	meta := waveobj.MetaMapType{
		"view":             BrowserView,
		"url":              BrowserPrivateStartUrl,
		BrowserModeMetaKey: BrowserModePrivate,
		BrowserTabsMetaKey: []any{map[string]any{"id": "t1", "url": BrowserPrivateStartUrl}},
	}
	if got := BrowserPageURL(meta); got != BrowserPrivateStartUrl {
		t.Errorf("the page of a private panel is its start page, got %q", got)
	}
	tabs := BrowserPanelTabs(meta)
	if len(tabs) != 1 || tabs[0].Url != BrowserPrivateStartUrl || tabs[0].Title != "" {
		t.Errorf("a private panel's saved tab holds no address and no title: %+v", tabs)
	}
}
