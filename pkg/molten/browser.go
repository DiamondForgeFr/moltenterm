// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// Every web page Moltenterm opens uses its browser panel (FR-SHELL-007): tabs, Cmd+T. Wave's one-page web view stays
// registered for blocks explicitly set to it, but nothing creates one any more, and saved ones are migrated.

const (
	// must match MoltentermBrowserView in frontend/moltenterm-shell/browser/browser-view.tsx
	BrowserView = "molten-browser"
	// Wave's legacy web view, without tabs
	LegacyWebView = "web"
	// must match BrowserTabsMetaKey, BrowserActiveMetaKey, BrowserOpenKeyPrefix and BrowserRecentMetaKey in
	// frontend/moltenterm-shell/browser/browser-model.ts
	BrowserTabsMetaKey   = "molten:browser:tabs"
	BrowserActiveMetaKey = "molten:browser:active"
	// block meta: the queue of pages to open in the panel as new tabs, one key per page (prefix + time-ordered id =
	// url), so concurrent writers merge instead of overwriting a shared list; the panel removes what it opened (#140)
	BrowserOpenKeyPrefix = "molten:browser:open:"
	// block meta: the queue of tabs to close, one key per request (prefix + time-ordered id = the browser tab id); the
	// panel removes what it handled (FR-BRW-008, an agent's tabs_close). Must match BrowserCloseKeyPrefix in
	// frontend/moltenterm-shell/browser/browser-model.ts.
	BrowserCloseKeyPrefix = "molten:browser:close:"
	// block meta: the queue of tabs to bring into view, one key per request (prefix + time-ordered id = the browser tab
	// id); the panel selects the tab, comes into view and removes what it handled (#2333, `molten open` of a page that is
	// already open). Must match BrowserShowKeyPrefix in frontend/moltenterm-shell/browser/browser-model.ts.
	BrowserShowKeyPrefix = "molten:browser:show:"
	// tab meta: the tab's browser panels, most recently focused first, written by the frontend (#140)
	BrowserRecentMetaKey = "molten:browser:recent"
	// block meta: the panel was created for a link whose site may have no engine yet; its first tab asks (FR-BRW-006).
	// Must match BrowserAskMetaKey in frontend/moltenterm-shell/browser/browser-model.ts.
	BrowserAskMetaKey = "molten:browser:ask"
	// block meta: the panel was created for a page from BROWSER; it leaves the focus in the terminal (FR-BRW-007).
	// Must match BrowserKeepFocusMetaKey in frontend/moltenterm-shell/browser/browser-model.ts.
	BrowserKeepFocusMetaKey = "molten:browser:keepfocus"
	// block meta: the panel is a private or discreet page (#2727), "private" or "discreet". Its saved tabs hold no
	// address and no title (the page lives in the window's memory), and no terminal, agent or recorder takes it for a
	// panel to open a page in or to keep. Must match BrowserModeMetaKey in frontend/moltenterm-shell/browser/private-page.ts.
	BrowserModeMetaKey = "molten:browser:mode"
	// BrowserModePrivate and BrowserModeDiscreet are the two values of BrowserModeMetaKey.
	BrowserModePrivate  = "private"
	BrowserModeDiscreet = "discreet"
	// the page a private panel saves in place of its own. Must match PrivateStartUrl in
	// frontend/moltenterm-shell/browser/private-page.ts.
	BrowserPrivateStartUrl = "about:blank#moltenterm-private"
	// block meta of the browser pane of a sign-in sheet (#2904): the id of the sign-in terminal the pane belongs to. The
	// pane runs hidden, in the session every panel shares. wsh sends that terminal's pages to it (SignInSheetPane), and
	// wavesrv takes no write on it, hands no page of it (its tabs and queued pages) and lets no one follow its updates from
	// any other terminal (metaguard.CheckWriteOn, ReadBlockMeta, CheckFollow). Must match
	// BrowserSignInSheetMetaKey in frontend/moltenterm-shell/browser/private-page.ts.
	BrowserSignInSheetMetaKey = "molten:browser:signinsheet"
	// block meta of an account's sign-in terminal (#2904): the id of the browser pane of its sheet. Written by the window
	// when the sheet opens; a terminal cannot set it (pkg/molten/metaguard). Must match SignInPaneMetaKey in
	// frontend/moltenterm-shell/settings/agent-accounts-model.ts.
	SignInPaneMetaKey = "molten:agentsigninpane"
)

// IsPrivateBrowser tells whether a browser panel's block meta declares a private or discreet page, or is the pane of a
// sign-in sheet (#2904), which no workspace lists, reads or sends a page to. Every Go recorder of a panel's page asks it
// before it keeps an address, a title or a picture, and every pick of a panel to open a page in skips such a panel. Must
// match isPrivateBrowserMeta in frontend/moltenterm-shell/browser/private-page.ts.
func IsPrivateBrowser(blockMeta waveobj.MetaMapType) bool {
	mode := blockMeta.GetString(BrowserModeMetaKey, "")
	return mode == BrowserModePrivate || mode == BrowserModeDiscreet || blockMeta.GetString(BrowserSignInSheetMetaKey, "") != ""
}

// SignInSheetPane is the browser pane of the sign-in sheet the terminal selfBlockId belongs to (#2904), or "" for any
// other terminal: the terminal names its pane (SignInPaneMetaKey) and the pane names the terminal back
// (BrowserSignInSheetMetaKey), so a block that only claims a pane is no sheet's. paneMeta reads a block's meta.
func SignInSheetPane(selfBlockId string, selfMeta waveobj.MetaMapType, paneMeta func(blockId string) (waveobj.MetaMapType, error)) string {
	pane := selfMeta.GetString(SignInPaneMetaKey, "")
	if selfBlockId == "" || pane == "" || pane == selfBlockId || paneMeta == nil {
		return ""
	}
	meta, err := paneMeta(pane)
	if err != nil || meta.GetString(waveobj.MetaKey_View, "") != BrowserView || meta.GetString(BrowserSignInSheetMetaKey, "") != selfBlockId {
		return ""
	}
	return pane
}

// PickBrowserPanel returns the browser panel a link opened inside Moltenterm goes to (#140): the most recently
// focused one of the tab that still exists, else the tab's last one (never focused since a restart), else "" (a new
// panel). browserBlockIds are the tab's browser panels in layout order; recent is the tab meta BrowserRecentMetaKey.
// Must match pickBrowserPanel in frontend/moltenterm-shell/browser/browser-model.ts.
func PickBrowserPanel(browserBlockIds []string, recent any) string {
	if len(browserBlockIds) == 0 {
		return ""
	}
	recentIds, _ := recent.([]any)
	for _, raw := range recentIds {
		id, _ := raw.(string)
		if id != "" && slices.Contains(browserBlockIds, id) {
			return id
		}
	}
	return browserBlockIds[len(browserBlockIds)-1]
}

// BrowserOpenRequestMeta returns the block meta update that queues url in a browser panel. id must be time-ordered
// (UUID v7): the panel opens the queue in id order.
func BrowserOpenRequestMeta(id string, url string) waveobj.MetaMapType {
	return waveobj.MetaMapType{BrowserOpenKeyPrefix + id: url}
}

// BrowserHandoffRequestMeta returns the block meta update that adds a handed-off entry to a browser panel (FR-BRW-002):
// a page already opened in the installed browser engine (a browser id), kept in the tab strip. The panel reads an
// object instead of the plain url of BrowserOpenRequestMeta.
func BrowserHandoffRequestMeta(id string, url string, engine string) waveobj.MetaMapType {
	return waveobj.MetaMapType{BrowserOpenKeyPrefix + id: map[string]any{"url": url, "engine": engine}}
}

// BrowserEnvRequestMeta returns the block meta update that queues a page a terminal program opened through BROWSER
// (FR-BRW-007): the panel leaves the keyboard focus in the terminal the program runs in and, with ask, asks which
// engine the site uses when nothing is decided yet (DS-BRW-022). A page an installed browser sent back had an engine
// already: it never asks.
func BrowserEnvRequestMeta(id string, url string, ask bool) waveobj.MetaMapType {
	entry := map[string]any{"url": url, "keepfocus": true}
	if ask {
		entry["ask"] = true
	}
	return waveobj.MetaMapType{BrowserOpenKeyPrefix + id: entry}
}

// BrowserEnvBlockMeta is the meta of a browser panel created for a page a terminal program opened through BROWSER,
// when the tab has none: with ask, its first tab asks like a queued page does (BrowserEnvRequestMeta).
func BrowserEnvBlockMeta(url string, ask bool) waveobj.MetaMapType {
	meta := waveobj.MetaMapType{waveobj.MetaKey_View: BrowserView, waveobj.MetaKey_Url: url}
	if ask {
		meta[BrowserAskMetaKey] = true
		meta[BrowserKeepFocusMetaKey] = true
	}
	return meta
}

// BrowserBlockMeta returns the meta of a block opened in the browser panel instead of Wave's web view, and whether it
// differs from blockMeta (which is never modified). The panel opens meta "url" as its single tab when it has no saved
// tabs, so every other key is kept as is.
func BrowserBlockMeta(blockMeta waveobj.MetaMapType) (waveobj.MetaMapType, bool) {
	if blockMeta == nil || blockMeta.GetString(waveobj.MetaKey_View, "") != LegacyWebView {
		return blockMeta, false
	}
	rtn := make(waveobj.MetaMapType, len(blockMeta))
	for k, v := range blockMeta {
		rtn[k] = v
	}
	rtn[waveobj.MetaKey_View] = BrowserView
	return rtn, true
}

// BrowserPageURL returns the URL of the page a browser panel shows: its active tab, or meta "url" while the panel has
// not saved its tabs yet (as the panel itself reads them).
func BrowserPageURL(blockMeta waveobj.MetaMapType) string {
	tabs, _ := blockMeta[BrowserTabsMetaKey].([]any)
	activeId := blockMeta.GetString(BrowserActiveMetaKey, "")
	firstURL := ""
	for _, raw := range tabs {
		tab, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		id, _ := tab["id"].(string)
		url, ok := tab["url"].(string)
		if !ok || id == "" {
			continue
		}
		if id == activeId {
			return url
		}
		if firstURL == "" {
			firstURL = url
		}
	}
	if firstURL != "" {
		return firstURL
	}
	return blockMeta.GetString(waveobj.MetaKey_Url, "")
}

// LoggableMeta returns meta as it may be logged (NFR-BRW-008): the page addresses and titles of web blocks and browser
// panels (meta "url", molten:browser:*) are replaced by a mark, since a URL's query can carry a token. meta is never
// modified.
func LoggableMeta(meta waveobj.MetaMapType) waveobj.MetaMapType {
	var rtn waveobj.MetaMapType
	for k, v := range meta {
		if v == nil || (k != waveobj.MetaKey_Url && !strings.HasPrefix(k, "molten:browser:")) {
			continue
		}
		if rtn == nil {
			rtn = make(waveobj.MetaMapType, len(meta))
			for k2, v2 := range meta {
				rtn[k2] = v2
			}
		}
		rtn[k] = "(page data not logged)"
	}
	if rtn == nil {
		return meta
	}
	return rtn
}

// BrowserAgentTabRequestMeta queues a tab an agent opens (FR-BRW-008): its id is chosen by wavesrv, so the agent
// session knows it before the panel creates it, and the panel opens it without taking the focus from the terminal.
func BrowserAgentTabRequestMeta(id string, url string, browserTabId string) waveobj.MetaMapType {
	return waveobj.MetaMapType{BrowserOpenKeyPrefix + id: map[string]any{"url": url, "tabid": browserTabId, "agent": true}}
}

// BrowserCloseRequestMeta queues the closing of a panel tab.
func BrowserCloseRequestMeta(id string, browserTabId string) waveobj.MetaMapType {
	return waveobj.MetaMapType{BrowserCloseKeyPrefix + id: browserTabId}
}

// BrowserShowRequestMeta queues the bringing into view of a panel tab that already shows a page (#2333).
func BrowserShowRequestMeta(id string, browserTabId string) waveobj.MetaMapType {
	return waveobj.MetaMapType{BrowserShowKeyPrefix + id: browserTabId}
}

// BrowserPanelTab is one tab of a browser panel as the panel saves it (BrowserTabsMetaKey). Engine is "" for the
// in-app engine, else the installed browser a handed-off entry went to.
type BrowserPanelTab struct {
	Id     string
	Url    string
	Title  string
	Engine string
}

// BrowserPanelTabs reads a panel's saved tabs; a panel that has not saved them yet has none.
func BrowserPanelTabs(blockMeta waveobj.MetaMapType) []BrowserPanelTab {
	raw, _ := blockMeta[BrowserTabsMetaKey].([]any)
	rtn := make([]BrowserPanelTab, 0, len(raw))
	for _, item := range raw {
		tab, ok := item.(map[string]any)
		if !ok {
			continue
		}
		id, _ := tab["id"].(string)
		url, okUrl := tab["url"].(string)
		if id == "" || !okUrl {
			continue
		}
		title, _ := tab["title"].(string)
		engine, _ := tab["engine"].(string)
		if engine == "app" {
			engine = ""
		}
		rtn = append(rtn, BrowserPanelTab{Id: id, Url: url, Title: title, Engine: engine})
	}
	return rtn
}
