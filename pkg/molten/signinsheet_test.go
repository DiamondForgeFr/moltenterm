// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"errors"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #2904: the browser pane of a sign-in sheet is a panel no workspace lists, reads or sends a page to.
func TestSignInSheetPaneIsPrivateToWorkspaces(t *testing.T) {
	t.Parallel()
	pane := waveobj.MetaMapType{"view": BrowserView, BrowserSignInSheetMetaKey: "term-1"}
	if !IsPrivateBrowser(pane) {
		t.Error("the pane of a sign-in sheet is listed by a workspace")
	}
	if IsPrivateBrowser(waveobj.MetaMapType{"view": BrowserView, BrowserSignInSheetMetaKey: ""}) {
		t.Error("an empty marker made a panel private")
	}
	if IsPrivateBrowser(waveobj.MetaMapType{"view": BrowserView, BrowserSignInSheetMetaKey: true}) {
		t.Error("a marker that is not a block id made a panel private")
	}
}

func TestSignInSheetKeysMatchTheWindow(t *testing.T) {
	t.Parallel()
	if BrowserSignInSheetMetaKey != "molten:browser:signinsheet" || SignInPaneMetaKey != "molten:agentsigninpane" {
		t.Errorf("a sign-in sheet key moved: %q %q", BrowserSignInSheetMetaKey, SignInPaneMetaKey)
	}
}

// Only the terminal that names the pane, which names it back, sends pages to it.
func TestSignInSheetPane(t *testing.T) {
	t.Parallel()
	panes := map[string]waveobj.MetaMapType{
		"pane-1":  {"view": BrowserView, BrowserSignInSheetMetaKey: "term-1"},
		"pane-2":  {"view": BrowserView, BrowserSignInSheetMetaKey: "term-other"},
		"panel":   {"view": BrowserView},
		"not-web": {"view": "term", BrowserSignInSheetMetaKey: "term-1"},
	}
	read := func(id string) (waveobj.MetaMapType, error) {
		if meta, ok := panes[id]; ok {
			return meta, nil
		}
		return nil, errors.New("no such block")
	}
	cases := []struct {
		name string
		self string
		meta waveobj.MetaMapType
		want string
	}{
		{"the sign-in terminal of the sheet", "term-1", waveobj.MetaMapType{SignInPaneMetaKey: "pane-1"}, "pane-1"},
		{"a terminal that claims a pane that names another", "term-1", waveobj.MetaMapType{SignInPaneMetaKey: "pane-2"}, ""},
		{"a terminal that claims a workspace's browser panel", "term-1", waveobj.MetaMapType{SignInPaneMetaKey: "panel"}, ""},
		{"a terminal that claims a block that is no browser", "term-1", waveobj.MetaMapType{SignInPaneMetaKey: "not-web"}, ""},
		{"a pane that is gone", "term-1", waveobj.MetaMapType{SignInPaneMetaKey: "pane-gone"}, ""},
		{"any other terminal", "term-2", waveobj.MetaMapType{}, ""},
		{"a terminal with no meta", "term-1", nil, ""},
		{"a caller with no block", "", waveobj.MetaMapType{SignInPaneMetaKey: "pane-1"}, ""},
		{"a terminal that names itself", "term-1", waveobj.MetaMapType{SignInPaneMetaKey: "term-1"}, ""},
	}
	for _, c := range cases {
		if got := SignInSheetPane(c.self, c.meta, read); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
	if got := SignInSheetPane("term-1", waveobj.MetaMapType{SignInPaneMetaKey: "pane-1"}, nil); got != "" {
		t.Errorf("a pane that cannot be read is no sheet's: %q", got)
	}
}
