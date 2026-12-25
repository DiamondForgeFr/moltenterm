// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package browseragent

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
)

// A tab opened for a page that never loaded (#3110). tabs_create with an address opens an empty tab first, then asks
// about the site: when nobody answers, the developer refuses, the site is blocked or the address is refused, the page
// never loads, and the empty tab used to stay in the panel for good with "<agent> drives this tab". Such a tab closes by
// itself (and its panel with it, when the tab was its only one), unless the developer took it over, it shows anything
// else than the empty page, or the call asked for an empty tab.

const (
	unloadedClosed = "closed"
	unloadedKept   = "kept"
	unloadedGone   = "gone"
)

// pageNeverLoaded lists the failures of navigate that come before any page loads in the tab: the site's question, a
// refused address or redirect, the session's end. A page that was allowed and failed to load (network, server) is not
// one of them: its tab keeps the error.
var pageNeverLoaded = map[string]bool{
	mcpbrowser.ErrPermissionTimeout: true,
	mcpbrowser.ErrSiteNotAllowed:    true,
	mcpbrowser.ErrSiteBlocked:       true,
	mcpbrowser.ErrSessionEnded:      true,
	mcpbrowser.ErrSchemeRefused:     true,
	mcpbrowser.ErrUnreadablePage:    true,
	mcpbrowser.ErrTooManyRedirects:  true,
	mcpbrowser.ErrLookalikeRefused:  true,
	mcpbrowser.ErrCallCancelled:     true,
}

func neverLoaded(result mcpbrowser.CallResult) bool {
	return result.IsError && len(result.Content) > 0 && pageNeverLoaded[result.Content[0].Text]
}

// awaitPage marks a tab the session just opened as waiting for its first page, so that the session's end closes it while
// it is still empty; done clears it.
func (m *Manager) awaitPage(sessionId string, tabId int64, waiting bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	if t := m.sessions[sessionId].tabOrNil(tabId); t != nil {
		t.awaitsPage = waiting
	}
}

// closeUnloadedTab closes the tab tabs_create opened for a page that was never loaded. The decision is taken under the
// manager's lock, which owns the tab's state: a Take over that came first keeps the tab, one that comes after finds it
// gone. It returns unloadedClosed, unloadedKept (the developer took it, it shows a page, it is not the session's own
// opened tab any more) or unloadedGone (the session ended: endSessions closes it).
func (m *Manager) closeUnloadedTab(sessionId string, tabId int64) string {
	info, ok := m.tab(sessionId, tabId)
	if !ok {
		if m.sessionGone(sessionId) {
			return unloadedGone
		}
		return unloadedKept
	}
	if !m.showsNothing(info.key) {
		m.awaitPage(sessionId, tabId, false)
		return unloadedKept
	}
	key, claimed, gone := m.claimUnloadedTab(sessionId, tabId, info.key)
	if gone {
		return unloadedGone
	}
	if !claimed {
		m.awaitPage(sessionId, tabId, false)
		return unloadedKept
	}
	m.syncControl(key)
	m.env.CloseTab(context.Background(), key)
	m.publishPanel(key.PanelId)
	m.logf("%s session=%s tab=%d closed (its page was never loaded)\n", logPrefix, shortId(sessionId), tabId)
	return unloadedClosed
}

func (m *Manager) sessionGone(sessionId string) bool {
	m.lock.Lock()
	defer m.lock.Unlock()
	return m.sessions[sessionId] == nil
}

// claimUnloadedTab takes the tab out of the session when it is still the one it opened for the page, active and never
// taken over by the developer. claimed: the caller closes it; gone: the session ended meanwhile.
func (m *Manager) claimUnloadedTab(sessionId string, tabId int64, key TabKey) (TabKey, bool, bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	s := m.sessions[sessionId]
	if s == nil {
		return TabKey{}, false, true
	}
	t := s.tabs[tabId]
	if t == nil || t.key != key || !unloadedClosable(t) || m.owners[key] != sessionId {
		return TabKey{}, false, false
	}
	cancelCallsLocked(t)
	m.endRequestsLocked(sessionId, tabId)
	delete(s.tabs, tabId)
	delete(m.owners, key)
	return key, true, false
}

// unloadedClosable: the tab was opened by the agent for a page it is still waiting for, and the developer never took it.
func unloadedClosable(t *agentTab) bool {
	return t.awaitsPage && t.origin == OriginOpened && t.state == TabStateActive && !t.takenOnce
}

// showsNothing: the tab shows nothing but the empty page it was opened with. The webview's history is read when it
// answers (the panel saves its pages with a delay), and the panel's saved page must be empty too. A tab the panel does
// not list yet is still queued, so empty.
func (m *Manager) showsNothing(key TabKey) bool {
	ctx, cancel := context.WithTimeout(context.Background(), liveReadTimeout)
	defer cancel()
	var history navigationHistory
	if raw, err := m.env.Cdp(ctx, key, "Page.getNavigationHistory", map[string]any{}); err == nil && json.Unmarshal(raw, &history) == nil {
		for _, entry := range history.Entries {
			if !isEmptyPage(entry.Url) {
				return false
			}
		}
	}
	panel, found, err := m.env.ReadPanel(ctx, key.PanelId)
	if err != nil {
		return false
	}
	if !found {
		return true
	}
	page, listed := panel.findTab(key.BrowserTabId)
	return !listed || isEmptyPage(page.Url)
}

func isEmptyPage(url string) bool {
	return url == "" || url == blankUrl
}

// closeEndedTabs closes the tabs an ended session had opened for a page that never came, once they are known to be
// still empty. They are no session's any more, so no Take over can reach them.
func (m *Manager) closeEndedTabs(keys []TabKey) {
	for _, key := range keys {
		if !m.showsNothing(key) {
			continue
		}
		m.env.CloseTab(context.Background(), key)
		m.logf("%s tab closed (its session ended before its page was loaded)\n", logPrefix)
	}
}

// unloadedText is what tabs_create adds to the failure of a page that was never loaded in the tab it opened.
func unloadedText(tabId int64, outcome string) string {
	switch outcome {
	case unloadedClosed:
		return fmt.Sprintf("No tab stays open: the page was not loaded, so MoltenTerm closed tab %d, which it had opened for "+
			"it. Give the developer the address in your answer, so they can open it themselves.", tabId)
	case unloadedGone:
		return ""
	}
	return fmt.Sprintf("Tab %d stays open: the page was not loaded in it.", tabId)
}
