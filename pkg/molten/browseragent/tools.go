// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package browseragent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

const (
	blankUrl         = "about:blank"
	agentTabIdPrefix = "agent-"

	actionOpened = "Opened this tab"
	actionShown  = "Showed you the page"

	ownerAgent = "you"
	ownerUser  = "shared by the user"

	logOutcomeOk    = "ok"
	logOutcomeError = "error"
)

// callLog is what the audit line of a call may hold (NFR-BRW-008): ids and a host, never URLs, titles or arguments.
type callLog struct {
	tabId int64
	site  string
}

// Call runs one tool for a session. Every refusal is a tool result with a fixed sentence, so the agent keeps going.
func (m *Manager) Call(ctx context.Context, source string, req mcpbrowser.CallRequest) mcpbrowser.CallResult {
	start := m.now()
	s, ok := m.sessionFor(req.SessionId, source)
	if !ok {
		m.logCall(sessionInfo{id: req.SessionId}, req.Tool, callLog{}, mcpbrowser.ErrSessionEnded, start)
		return mcpbrowser.ErrorResult(mcpbrowser.ErrSessionEnded)
	}
	loc, err := m.env.LocateBlock(ctx, s.blockId)
	if err != nil || loc.View != TermView || !loc.Local {
		m.logCall(s, req.Tool, callLog{}, mcpbrowser.ErrNotInMoltenTerm, start)
		return mcpbrowser.ErrorResult(mcpbrowser.ErrNotInMoltenTerm)
	}
	var result mcpbrowser.CallResult
	var entry callLog
	if req.Tool == mcpbrowser.ToolBatch {
		result, entry = m.batch(ctx, s, loc, req.Args)
	} else {
		result, entry = m.dispatch(ctx, s, loc, req.Tool, req.Args)
	}
	outcome := logOutcomeOk
	if result.IsError {
		outcome = resultSentence(result)
	}
	m.logCall(s, req.Tool, entry, outcome, start)
	return m.withNotices(s.id, result)
}

// dispatch runs one tool, on its own or as an item of browser_batch.
func (m *Manager) dispatch(ctx context.Context, s sessionInfo, loc BlockLocation, tool string, args json.RawMessage) (mcpbrowser.CallResult, callLog) {
	switch tool {
	case mcpbrowser.ToolTabsContext:
		return m.tabsContext(ctx, s, loc, args), callLog{}
	case mcpbrowser.ToolTabsCreate:
		return m.tabsCreate(ctx, s, loc, args)
	case mcpbrowser.ToolTabsShow:
		return m.tabsShow(ctx, s, loc, args)
	case mcpbrowser.ToolTabsClose:
		return m.tabsClose(ctx, s, loc, args)
	case mcpbrowser.ToolNavigate:
		return m.navigate(ctx, s, loc, args)
	case mcpbrowser.ToolReadPage:
		return m.readPage(ctx, s, loc, args)
	case mcpbrowser.ToolGetPageText:
		return m.getPageText(ctx, s, loc, args)
	case mcpbrowser.ToolFind:
		return m.findElements(ctx, s, loc, args)
	case mcpbrowser.ToolComputer:
		return m.computer(ctx, s, loc, args)
	case mcpbrowser.ToolFormInput:
		return m.formInput(ctx, s, loc, args)
	case mcpbrowser.ToolResize:
		return m.resize(ctx, s, loc, args)
	}
	return mcpbrowser.ErrorResult(mcpbrowser.ErrUnknownTool), callLog{}
}

// resultSentence keeps an error for the log only when it is one of the fixed sentences: other errors may quote
// something the page or the agent wrote.
func resultSentence(result mcpbrowser.CallResult) string {
	if len(result.Content) == 0 {
		return logOutcomeError
	}
	fixed := []string{
		mcpbrowser.ErrNotInMoltenTerm, mcpbrowser.ErrNotYourTab, mcpbrowser.ErrTakenOver, mcpbrowser.ErrStopped,
		mcpbrowser.ErrOtherEngine, mcpbrowser.ErrTabClosed, mcpbrowser.ErrNotOpenedByYou, mcpbrowser.ErrSessionEnded,
		mcpbrowser.ErrTabIdRequired, mcpbrowser.ErrUnknownTool, mcpbrowser.ErrPanelUnreadable, mcpbrowser.ErrTooManyTabs,
		mcpbrowser.ErrSiteBlocked, mcpbrowser.ErrSiteNotAllowed, mcpbrowser.ErrPermissionTimeout, mcpbrowser.ErrSchemeRefused,
		mcpbrowser.ErrUrlRequired, mcpbrowser.ErrNoHistory, mcpbrowser.ErrSiteChanged, mcpbrowser.ErrUnreadablePage,
		mcpbrowser.ErrRefUnknown, mcpbrowser.ErrQueryRequired, mcpbrowser.ErrActionRequired, mcpbrowser.ErrRegionRequired,
		mcpbrowser.ErrDurationRequired, mcpbrowser.ErrPageFailed, mcpbrowser.ErrCaptureFailed, mcpbrowser.ErrNavigationFailed,
		mcpbrowser.ErrTooManyRedirects, mcpbrowser.ErrCoordinateOutside, mcpbrowser.ErrTargetRequired, mcpbrowser.ErrRefRequired,
		mcpbrowser.ErrElementGone, mcpbrowser.ErrScrollAmount, mcpbrowser.ErrScrollDirection, mcpbrowser.ErrRepeat,
		mcpbrowser.ErrTextRequired, mcpbrowser.ErrTextTooLong, mcpbrowser.ErrUnknownKey, mcpbrowser.ErrModifiers,
		mcpbrowser.ErrStartRequired, mcpbrowser.ErrValueRequired, mcpbrowser.ErrFieldUnsupported, mcpbrowser.ErrFileInput,
		mcpbrowser.ErrOptionNotFound, mcpbrowser.ErrResizeBounds, mcpbrowser.ErrBatchActions, mcpbrowser.ErrBatchNested,
		mcpbrowser.ErrActionDenied, mcpbrowser.ErrActionTimeout, mcpbrowser.ErrInputFailed, mcpbrowser.ErrPageChanged, mcpbrowser.ErrRefOutside,
		mcpbrowser.ErrTooManyKeys, mcpbrowser.ErrClipboardKey, mcpbrowser.ErrNothingToReload, mcpbrowser.ErrCallCancelled,
		mcpbrowser.ErrLookalikeRefused, mcpbrowser.ErrPrivatePage,
	}
	if slices.Contains(fixed, result.Content[0].Text) {
		return result.Content[0].Text
	}
	return logOutcomeError
}

func (m *Manager) logCall(s sessionInfo, tool string, entry callLog, outcome string, start time.Time) {
	tab := "-"
	if entry.tabId > 0 {
		tab = strconv.FormatInt(entry.tabId, 10)
	}
	site := entry.site
	if site == "" {
		site = "-"
	}
	if !mcpbrowser.ToolNames()[tool] {
		tool = "unknown"
	}
	m.logf("%s session=%s agent=%q tool=%s tab=%s site=%s outcome=%q duration=%dms\n", logPrefix, shortId(s.id),
		s.agentName, tool, tab, site, outcome, m.now().Sub(start).Milliseconds())
}

// siteOf is the host of a page, the only part of a URL that is logged or labelled.
func siteOf(rawUrl string) string {
	u, err := url.Parse(rawUrl)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	return strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == ':' {
			return r
		}
		return -1
	}, host)
}

// untrustedBlock wraps page-originated values (DS-BRW-020). They are JSON-encoded, which escapes <, > and &, so a
// page cannot close the envelope or open another one.
func untrustedBlock(site string, payload any) string {
	data, err := json.Marshal(payload)
	if err != nil {
		data = []byte("{}")
	}
	attr := ""
	if site != "" {
		attr = fmt.Sprintf(" site=%q", site)
	}
	return mcpbrowser.UntrustedNotice + "\n<untrusted-page-content" + attr + ">" + string(data) + "</untrusted-page-content>"
}

func jsonText(v any) string {
	data, err := json.Marshal(v)
	if err != nil {
		return "{}"
	}
	return string(data)
}

// parseTabId accepts the integer ids this server hands out, as a JSON number or a string of digits.
func parseTabId(args json.RawMessage) (int64, bool) {
	var parsed struct {
		TabId json.RawMessage `json:"tabId"`
	}
	if json.Unmarshal(args, &parsed) != nil || len(parsed.TabId) == 0 {
		return 0, false
	}
	raw := bytes.TrimSpace(parsed.TabId)
	if len(raw) > 0 && raw[0] == '"' {
		var text string
		if json.Unmarshal(raw, &text) != nil {
			return 0, false
		}
		raw = []byte(strings.TrimSpace(text))
	}
	value, err := strconv.ParseFloat(string(raw), 64)
	if err != nil || value < 1 || value > math.MaxInt32 || value != math.Trunc(value) {
		return 0, false
	}
	return int64(value), true
}

type resolvedTab struct {
	info  tabInfo
	panel Panel
	page  molten.BrowserPanelTab
}

// resolveTab is the scope check every tool acting on a tab goes through (NFR-BRW-004): the id must be one of the
// session's tabs, still in its panel, in the pane's workspace and in MoltenTerm's engine. A foreign id learns nothing
// about the tab it names. acting refuses a tab the user stopped or took over.
func (m *Manager) resolveTab(ctx context.Context, s sessionInfo, loc BlockLocation, tabId int64, acting bool) (resolvedTab, string) {
	info, ok := m.tab(s.id, tabId)
	if !ok {
		return resolvedTab{}, mcpbrowser.ErrNotYourTab
	}
	if info.state == TabStateStopped {
		// The user took a shared tab back: it is no longer in the session's scope (FR-BRW-011 AC4).
		if info.origin == OriginShared {
			return resolvedTab{}, mcpbrowser.ErrNotYourTab
		}
		return resolvedTab{}, mcpbrowser.ErrStopped
	}
	if acting && info.state == TabStateTakenOver {
		return resolvedTab{}, mcpbrowser.ErrTakenOver
	}
	panel, found, err := m.env.ReadPanel(ctx, info.key.PanelId)
	if err != nil {
		return resolvedTab{}, mcpbrowser.ErrPanelUnreadable
	}
	if !found {
		m.dropTab(s.id, tabId)
		return resolvedTab{}, mcpbrowser.ErrTabClosed
	}
	if panel.WorkspaceId != loc.WorkspaceId {
		return resolvedTab{}, mcpbrowser.ErrNotYourTab
	}
	// A private or discreet page is an agent's only when the developer shared it with the private confirmation (#2727). A
	// page that turned private after the agent got it (one it opened, one shared while it was normal) is released at once,
	// whatever the window did before: nothing of it is read, listed or driven.
	if panel.Private && !info.privateConfirmed {
		m.releasePrivate(info.key, s.id)
		return resolvedTab{}, mcpbrowser.ErrPrivatePage
	}
	page, inPanel := panel.findTab(info.key.BrowserTabId)
	if !inPanel {
		if info.confirmed || m.now().Sub(info.createdAt) > pendingTabGrace {
			m.dropTab(s.id, tabId)
			return resolvedTab{}, mcpbrowser.ErrTabClosed
		}
		page = molten.BrowserPanelTab{Id: info.key.BrowserTabId, Url: blankUrl}
	} else if !info.confirmed {
		m.confirmTab(s.id, tabId)
	}
	if page.Engine != "" {
		return resolvedTab{}, mcpbrowser.ErrOtherEngine
	}
	if acting && !info.engaged {
		m.engageTab(s.id, tabId)
		info.engaged = true
	}
	return resolvedTab{info: info, panel: panel, page: page}, ""
}

type tabEntry struct {
	TabId int64  `json:"tabId"`
	Owner string `json:"owner"`
	State string `json:"state"`
	Site  string `json:"site,omitempty"`
	// Note: "shared just now" or "given back", until the agent has been told (#971).
	Note string `json:"note,omitempty"`
}

type tabPage struct {
	TabId int64  `json:"tabId"`
	Title string `json:"title"`
	Url   string `json:"url"`
}

func (m *Manager) tabsContext(ctx context.Context, s sessionInfo, loc BlockLocation, args json.RawMessage) mcpbrowser.CallResult {
	var parsed struct {
		CreateIfEmpty bool `json:"createIfEmpty"`
	}
	json.Unmarshal(args, &parsed)
	entries, pages := m.readTabs(ctx, s, loc)
	if len(entries) == 0 && parsed.CreateIfEmpty {
		if _, failed := m.openEmptyTab(ctx, s, loc); failed != nil {
			return *failed
		}
		entries, pages = m.readTabs(ctx, s, loc)
	}
	others, otherPages := m.readOtherPages(ctx, s, loc)
	if entries == nil {
		entries = []tabEntry{}
	}
	head := map[string]any{"tabs": entries}
	if len(others) > 0 {
		head["otherPages"] = others
	}
	parts := []string{jsonText(head)}
	if len(entries) == 0 {
		parts = append(parts, "No tabs yet: open one with tabs_create (or tabs_context with createIfEmpty).")
	}
	for i, entry := range entries {
		parts = append(parts, untrustedBlock(entry.Site, pages[i]))
	}
	for i, entry := range others {
		parts = append(parts, untrustedBlock(entry.Site, otherPages[i]))
	}
	if len(others) > 0 {
		parts = append(parts, otherPagesHint)
	}
	result := mcpbrowser.TextResult(strings.Join(parts, "\n"))
	result.Data = contextData(entries, pages, others, otherPages)
	return result
}

// contextData is the listing as data, for the command line: the same tabs and pages the text lists, each with the
// title and address its untrusted block carries.
func contextData(entries []tabEntry, pages []tabPage, others []pageEntry, otherPages []otherPage) json.RawMessage {
	data := mcpbrowser.ContextData{Tabs: make([]mcpbrowser.ContextTab, 0, len(entries))}
	for i, e := range entries {
		data.Tabs = append(data.Tabs, mcpbrowser.ContextTab{TabId: e.TabId, Owner: e.Owner, State: e.State, Site: e.Site, Note: e.Note,
			Title: pages[i].Title, Url: pages[i].Url})
	}
	for i, e := range others {
		data.OtherPages = append(data.OtherPages, mcpbrowser.ContextPage{Page: e.Page, Owner: e.Owner, Agent: e.Agent, State: e.State,
			Site: e.Site, Panel: e.Panel, Reuse: e.Reuse, Tab: otherPages[i].Tab, Title: otherPages[i].Title, Url: otherPages[i].Url})
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return nil
	}
	return raw
}

// readTabs lists the session's visible tabs with their page: live from the webview when the agent may act on the
// tab, else as the panel last saved it. The tabs are read in parallel, so a slow page does not delay the others.
func (m *Manager) readTabs(ctx context.Context, s sessionInfo, loc BlockLocation) ([]tabEntry, []tabPage) {
	infos := m.listTabs(s.id)
	type read struct {
		ok    bool
		entry tabEntry
		page  tabPage
	}
	reads := make([]read, len(infos))
	var wg sync.WaitGroup
	for i, info := range infos {
		wg.Add(1)
		go func(i int, info tabInfo) {
			defer func() {
				panichandler.PanicHandler("molten:browseragent:readtab", recover())
			}()
			defer wg.Done()
			resolved, errText := m.resolveTab(ctx, s, loc, info.id, false)
			if errText != "" {
				return
			}
			page := resolved.page
			if resolved.info.state == TabStateActive && resolved.info.confirmed && resolved.info.engaged {
				if live, ok := m.livePage(ctx, s, info.id, resolved.info.key); ok {
					page = live
				}
			}
			owner := ownerAgent
			if info.origin == OriginShared {
				owner = ownerUser
			}
			if page.Url != blankUrl && !m.siteAllowedNow(s.id, page.Url) {
				page = molten.BrowserPanelTab{Id: page.Id, Url: originOf(page.Url)}
			}
			reads[i] = read{
				ok:    true,
				entry: tabEntry{TabId: info.id, Owner: owner, State: resolved.info.state, Site: siteOf(page.Url), Note: m.tabNote(s.id, info.id)},
				page:  tabPage{TabId: info.id, Title: page.Title, Url: page.Url},
			}
		}(i, info)
	}
	wg.Wait()
	var entries []tabEntry
	var pages []tabPage
	for _, r := range reads {
		if r.ok {
			entries = append(entries, r.entry)
			pages = append(pages, r.page)
		}
	}
	return entries, pages
}

type navigationHistory struct {
	CurrentIndex int `json:"currentIndex"`
	Entries      []struct {
		Url   string `json:"url"`
		Title string `json:"title"`
	} `json:"entries"`
}

// livePage reads the tab's current page through DevTools (attaching on first use, DS-BRW-012); the panel's saved
// copy lags by its save delay.
func (m *Manager) livePage(ctx context.Context, s sessionInfo, tabId int64, key TabKey) (molten.BrowserPanelTab, bool) {
	readCtx, cancel := context.WithTimeout(ctx, liveReadTimeout)
	defer cancel()
	var history navigationHistory
	errText, err := m.runOnTab(readCtx, s.id, tabId, func(ctx context.Context) error {
		raw, err := m.env.Cdp(ctx, key, "Page.getNavigationHistory", map[string]any{})
		if err != nil {
			return err
		}
		return json.Unmarshal(raw, &history)
	})
	if errText != "" || err != nil || history.CurrentIndex < 0 || history.CurrentIndex >= len(history.Entries) {
		return molten.BrowserPanelTab{}, false
	}
	current := history.Entries[history.CurrentIndex]
	return molten.BrowserPanelTab{Id: key.BrowserTabId, Url: current.Url, Title: current.Title}, true
}

type tabsCreateArgs struct {
	Url string `json:"url"`
	// Reload: with a url, a page that is reused loads again instead of being shown as it is.
	Reload bool `json:"reload"`
	// NewTab: with a url, opens a new tab even when the page is already open.
	NewTab bool `json:"newTab"`
}

// tabsCreate opens an empty tab in the panel of the pane's tab, or in a new panel next to the terminal (AC2). With a url
// it first looks for the page among the pages already open in the workspace and reuses it (#2333, reuse.go), and loads
// the url in a new tab otherwise.
func (m *Manager) tabsCreate(ctx context.Context, s sessionInfo, loc BlockLocation, args json.RawMessage) (mcpbrowser.CallResult, callLog) {
	var parsed tabsCreateArgs
	if len(args) > 0 {
		json.Unmarshal(args, &parsed)
	}
	if strings.TrimSpace(parsed.Url) == "" {
		tabId, failed := m.openEmptyTab(ctx, s, loc)
		if failed != nil {
			return *failed, callLog{}
		}
		return mcpbrowser.TextResult(jsonText(map[string]any{"tabId": tabId}) + "\n" +
			fmt.Sprintf("Opened an empty tab (tabId %d) in the browser panel next to the terminal.", tabId)), callLog{tabId: tabId}
	}
	target, problem := navigateTarget(parsed.Url)
	if problem != "" {
		return mcpbrowser.ErrorResult(mcpbrowser.ErrSchemeRefused), callLog{}
	}
	return m.openPage(ctx, s, loc, target, parsed)
}

// openEmptyTab opens an empty tab for the session and returns its id; failed is the result to return when it could not.
func (m *Manager) openEmptyTab(ctx context.Context, s sessionInfo, loc BlockLocation) (int64, *mcpbrowser.CallResult) {
	fail := func(text string) (int64, *mcpbrowser.CallResult) {
		result := mcpbrowser.ErrorResult(text)
		return 0, &result
	}
	if m.openTabCount(s.id) >= maxTabsPerSession {
		return fail(mcpbrowser.ErrTooManyTabs)
	}
	panels, recent, err := m.env.TabPanels(ctx, loc.TabId)
	if err != nil {
		return fail(mcpbrowser.ErrPanelUnreadable)
	}
	key := TabKey{BrowserTabId: agentTabIdPrefix + uuid.NewString()}
	panelId, err := m.env.OpenTab(ctx, OpenTabRequest{
		TermBlockId:  s.blockId,
		TabId:        loc.TabId,
		PanelId:      molten.PickBrowserPanel(panels, recent),
		BrowserTabId: key.BrowserTabId,
		Url:          blankUrl,
	})
	if err != nil || panelId == "" {
		return fail(mcpbrowser.ErrPanelUnreadable)
	}
	key.PanelId = panelId
	tabId := m.addTab(s.id, key, OriginOpened, actionOpened)
	if tabId == 0 {
		m.env.CloseTab(context.Background(), key)
		return fail(mcpbrowser.ErrSessionEnded)
	}
	m.syncControl(key)
	m.publishPanel(panelId)
	m.waitForTab(ctx, s.id, tabId, key)
	return tabId, nil
}

// waitForTab returns once the panel has the tab, so the next call finds it; a panel that is not shown opens it later.
func (m *Manager) waitForTab(ctx context.Context, sessionId string, tabId int64, key TabKey) {
	deadline := m.now().Add(openWaitTimeout)
	for {
		panel, found, err := m.env.ReadPanel(ctx, key.PanelId)
		if err == nil && found {
			if _, ok := panel.findTab(key.BrowserTabId); ok {
				m.confirmTab(sessionId, tabId)
				return
			}
		}
		if m.now().After(deadline) {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(openPollEvery):
		}
	}
}

// tabsShow puts the page of one of the session's tabs in front of the developer without changing it (#1994): the
// panel is stamped as shown, which scrolls a 360 carpet to it or ends the magnification hiding it in a grid, and its
// bar says why. It reads and acts on nothing, so it asks no site permission, and it never moves the keyboard focus.
func (m *Manager) tabsShow(ctx context.Context, s sessionInfo, loc BlockLocation, args json.RawMessage) (mcpbrowser.CallResult, callLog) {
	tabId, ok := parseTabId(args)
	if !ok {
		return mcpbrowser.ErrorResult(mcpbrowser.ErrTabIdRequired), callLog{}
	}
	resolved, errText := m.resolveTab(ctx, s, loc, tabId, true)
	if errText != "" {
		return mcpbrowser.ErrorResult(errText), callLog{tabId: tabId}
	}
	entry := callLog{tabId: tabId, site: siteOf(resolved.page.Url)}
	errText, _ = m.runOnTab(ctx, s.id, tabId, func(ctx context.Context) error {
		m.showPage(s.id, tabId, actionShown)
		return nil
	})
	if errText != "" {
		return mcpbrowser.ErrorResult(errText), entry
	}
	return mcpbrowser.TextResult(jsonText(map[string]any{"tabId": tabId, "shown": true}) + "\n" +
		fmt.Sprintf("Tab %d is in front of the user. Their keyboard focus did not move.", tabId)), entry
}

// tabsClose closes a tab the session opened; shared tabs stay the user's (AC3).
func (m *Manager) tabsClose(ctx context.Context, s sessionInfo, loc BlockLocation, args json.RawMessage) (mcpbrowser.CallResult, callLog) {
	tabId, ok := parseTabId(args)
	if !ok {
		return mcpbrowser.ErrorResult(mcpbrowser.ErrTabIdRequired), callLog{}
	}
	resolved, errText := m.resolveTab(ctx, s, loc, tabId, true)
	if errText != "" {
		return mcpbrowser.ErrorResult(errText), callLog{}
	}
	entry := callLog{tabId: tabId, site: siteOf(resolved.page.Url)}
	if resolved.info.origin != OriginOpened {
		return mcpbrowser.ErrorResult(mcpbrowser.ErrNotOpenedByYou), entry
	}
	errText, err := m.runOnTab(ctx, s.id, tabId, func(ctx context.Context) error {
		return m.env.CloseTab(ctx, resolved.info.key)
	})
	if errText != "" {
		return mcpbrowser.ErrorResult(errText), entry
	}
	if err != nil {
		return mcpbrowser.ErrorResult(mcpbrowser.ErrPanelUnreadable), entry
	}
	m.dropTab(s.id, tabId)
	return mcpbrowser.TextResult(fmt.Sprintf("Closed tab %d.", tabId)), entry
}
