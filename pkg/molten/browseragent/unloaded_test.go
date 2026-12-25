// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package browseragent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// A tab opened for a page that was never loaded closes by itself (#3110). The pages are synthetic (example hosts); the
// waits end on a signal (the question is published, the call returns), never on how long anything takes. Only the "no
// answer" cases use a short question timeout: the expiry is the behaviour under test.

// unknownUrl is on a site nobody has answered about yet. unloadedWorld is the reuse world: panels p1 to p3 beside the
// agent's terminal, p4 in another Wave tab, p5 in another workspace.
const unknownUrl = "https://unknown.example/report"

var unloadedWorld = makeReuseWorld

// pageWith plays each agent tab's page, arranged first.
func (w *reuseWorld) pageWith(arrange func(p *fakePage)) func(key TabKey, method string, params any) (json.RawMessage, error) {
	return func(key TabKey, method string, params any) (json.RawMessage, error) {
		page := w.pageFor(key)
		page.lock.Lock()
		arrange(page)
		page.lock.Unlock()
		return page.cdp(key, method, params)
	}
}

// agentTabKeys lists the agent tabs the panels of the world hold.
func (w *reuseWorld) agentTabKeys() []TabKey {
	var rtn []TabKey
	for _, wp := range mustPanels(w.env) {
		for _, tab := range wp.Tabs {
			if strings.HasPrefix(tab.Id, agentTabIdPrefix) {
				rtn = append(rtn, TabKey{PanelId: wp.BlockId, BrowserTabId: tab.Id})
			}
		}
	}
	return rtn
}

// siteQuestion waits for the site question on a tab of the session and returns the tab and the question.
func (w *reuseWorld) siteQuestion(t *testing.T) (TabKey, *PermissionPrompt) {
	t.Helper()
	deadline := time.Now().Add(waitFor)
	for time.Now().Before(deadline) {
		for _, panelId := range []string{"p1", "p2", "p3", "panel-new-1"} {
			for _, tab := range w.m.panelState(panelId).Tabs {
				if tab.Permission != nil && tab.Permission.Kind == PromptSite {
					return TabKey{PanelId: panelId, BrowserTabId: tab.BrowserTabId}, tab.Permission
				}
			}
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("no site question was asked")
	return TabKey{}, nil
}

func (w *reuseWorld) answerSite(t *testing.T, key TabKey, p *PermissionPrompt, decision string) {
	t.Helper()
	err := w.m.Answer(wshutil.ElectronRoute, AnswerRequest{BlockId: key.PanelId, BrowserTabId: key.BrowserTabId, RequestId: p.RequestId, Decision: decision})
	if err != nil {
		t.Fatalf("answer: %v", err)
	}
}

func (w *reuseWorld) control(t *testing.T, key TabKey, action string) {
	t.Helper()
	if err := w.m.Control(wshutil.ElectronRoute, ControlRequest{BlockId: key.PanelId, BrowserTabId: key.BrowserTabId, Action: action}); err != nil {
		t.Fatalf("control %s: %v", action, err)
	}
}

func (w *reuseWorld) wasClosed(key TabKey) bool {
	w.env.lock.Lock()
	defer w.env.lock.Unlock()
	for _, k := range w.env.closed {
		if k == key {
			return true
		}
	}
	return false
}

// expectClosed: the call failed with want, the tab it opened is closed and released, and the agent is told what to do.
func (w *reuseWorld) expectClosed(t *testing.T, r mcpbrowser.CallResult, want string) {
	t.Helper()
	expectError(t, r, want)
	if keys := w.agentTabKeys(); len(keys) != 0 {
		t.Fatalf("no tab stays open for a page that was never loaded: %v", keys)
	}
	if !strings.Contains(text(r), "No tab stays open") || !strings.Contains(text(r), "Give the developer the address in your answer") {
		t.Fatalf("the agent is told that no tab stays open and what to do: %s", text(r))
	}
	if strings.Contains(text(r), "open and empty") {
		t.Fatalf("the old sentence is gone: %s", text(r))
	}
	if tabs := parseContext(t, w.call(mcpbrowser.ToolTabsContext, `{}`)).Tabs; len(tabs) != 0 {
		t.Fatalf("the session holds no tab any more: %+v", tabs)
	}
}

func (w *reuseWorld) expectKept(t *testing.T, key TabKey) {
	t.Helper()
	if w.wasClosed(key) {
		t.Fatalf("the tab %v must stay open", key)
	}
	found := false
	for _, k := range w.agentTabKeys() {
		found = found || k == key
	}
	if !found {
		t.Fatalf("the tab %v is still in its panel: %v", key, w.agentTabKeys())
	}
}

func TestNoAnswerAboutTheSiteClosesTheTabMadeForThePage(t *testing.T) {
	w := unloadedWorld(t)
	w.m.permissionTimeout = 20 * time.Millisecond
	w.expectClosed(t, w.create(unknownUrl, ""), mcpbrowser.ErrPermissionTimeout)
	if !strings.Contains(w.sink.all(), "closed (its page was never loaded)") {
		t.Fatalf("the close is logged: %s", w.sink.all())
	}
}

func TestRefusingTheSiteClosesTheTab(t *testing.T) {
	for _, decision := range []string{DecisionDismiss, DecisionBlock} {
		t.Run(decision, func(t *testing.T) {
			w := unloadedWorld(t)
			pending := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q}`, unknownUrl))
			key, p := w.siteQuestion(t)
			w.answerSite(t, key, p, decision)
			want := mcpbrowser.ErrSiteNotAllowed
			if decision == DecisionBlock {
				want = mcpbrowser.ErrSiteBlocked
			}
			w.expectClosed(t, w.result(t, pending), want)
			if !w.wasClosed(key) {
				t.Fatalf("the tab of the question is the one closed")
			}
		})
	}
}

func TestABlockedSiteClosesTheTabWithoutAQuestion(t *testing.T) {
	w := unloadedWorld(t)
	w.env.SetAgentSite("unknown.example", SiteBlock)
	w.expectClosed(t, w.create(unknownUrl, ""), mcpbrowser.ErrSiteBlocked)
}

func TestARefusedAddressClosesTheTab(t *testing.T) {
	cases := map[string]func(p *fakePage){
		"lookalike": func(p *fakePage) { p.navErrors[unknownUrl] = lookalikeCode },
		"redirect to another scheme": func(p *fakePage) {
			p.redirects[unknownUrl] = "file:///etc/passwd"
		},
	}
	for name, arrange := range cases {
		t.Run(name, func(t *testing.T) {
			w := unloadedWorld(t)
			w.env.SetAgentSite("unknown.example", SiteAllow)
			w.env.cdpFn = w.pageWith(arrange)
			r := w.create(unknownUrl, "")
			want := mcpbrowser.ErrLookalikeRefused
			if name != "lookalike" {
				want = mcpbrowser.ErrSchemeRefused
			}
			w.expectClosed(t, r, want)
		})
	}
}

func TestASessionThatEndsWhileTheQuestionWaitsLeavesNoTab(t *testing.T) {
	w := unloadedWorld(t)
	pending := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q}`, unknownUrl))
	key, _ := w.siteQuestion(t)
	w.m.Bye("proc:a", w.sid)
	expectError(t, w.result(t, pending), mcpbrowser.ErrSessionEnded)
	if !w.wasClosed(key) || len(w.agentTabKeys()) != 0 {
		t.Fatalf("the empty tab closes with its session: closed=%v tabs=%v", w.wasClosed(key), w.agentTabKeys())
	}
}

func TestASessionThatEndsKeepsATabThatShowsAPage(t *testing.T) {
	w := unloadedWorld(t)
	pending := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q}`, unknownUrl))
	key, _ := w.siteQuestion(t)
	page := w.pageFor(key)
	page.lock.Lock()
	page.goTo("https://elsewhere.example/")
	page.lock.Unlock()
	w.m.Bye("proc:a", w.sid)
	w.result(t, pending)
	w.expectKept(t, key)
}

func TestATabTakenOverWhileTheQuestionWaitsStays(t *testing.T) {
	w := unloadedWorld(t)
	pending := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q}`, unknownUrl))
	key, _ := w.siteQuestion(t)
	w.control(t, key, ControlTakeOver)
	r := w.result(t, pending)
	expectError(t, r, mcpbrowser.ErrTakenOver)
	w.expectKept(t, key)
	if strings.Contains(text(r), "No tab stays open") {
		t.Fatalf("a tab the developer took is not said to be closed: %s", text(r))
	}
}

// The decision is the manager's, under its lock, at the moment it closes: a Take over that lands between the question's
// end and the close keeps the tab, even when the developer gave it back since, and so does a Stop.
func TestTheCloseIsDecidedOnTheTabsStateWhenItHappens(t *testing.T) {
	cases := []struct {
		name    string
		actions []string
		closed  bool
	}{
		{"untouched", nil, true},
		{"taken over", []string{ControlTakeOver}, false},
		{"taken over and given back", []string{ControlTakeOver, ControlGiveBack}, false},
		{"stopped", []string{ControlStop}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			w := unloadedWorld(t)
			tabId := resultTabId(t, w.call(mcpbrowser.ToolTabsCreate, `{}`))
			info, _ := w.m.tab(w.sid, tabId)
			w.m.awaitPage(w.sid, tabId, true)
			for _, action := range c.actions {
				w.control(t, info.key, action)
			}
			outcome := w.m.closeUnloadedTab(w.sid, tabId)
			if (outcome == unloadedClosed) != c.closed || w.wasClosed(info.key) != c.closed {
				t.Fatalf("closed=%v wanted %v (outcome %s)", w.wasClosed(info.key), c.closed, outcome)
			}
			if c.closed {
				return
			}
			// A Take over that comes after the close finds no tab of the agent's: it changes nothing.
			w.m.Bye("proc:a", w.sid)
			w.expectKept(t, info.key)
		})
	}
	w := unloadedWorld(t)
	tabId := resultTabId(t, w.call(mcpbrowser.ToolTabsCreate, `{}`))
	info, _ := w.m.tab(w.sid, tabId)
	w.m.awaitPage(w.sid, tabId, true)
	if w.m.closeUnloadedTab(w.sid, tabId) != unloadedClosed {
		t.Fatalf("the tab closes")
	}
	w.control(t, info.key, ControlTakeOver)
	if w.env.controlled(info.key) {
		t.Fatalf("a Take over after the close gives no agent the tab")
	}
}

func TestATabTheDeveloperNavigatedMeanwhileStays(t *testing.T) {
	w := unloadedWorld(t)
	pending := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q}`, unknownUrl))
	key, p := w.siteQuestion(t)
	page := w.pageFor(key)
	page.lock.Lock()
	page.goTo("https://elsewhere.example/")
	page.lock.Unlock()
	w.answerSite(t, key, p, DecisionDismiss)
	r := w.result(t, pending)
	expectError(t, r, mcpbrowser.ErrSiteNotAllowed)
	w.expectKept(t, key)
	if !strings.Contains(text(r), "stays open") {
		t.Fatalf("the agent is told the tab stays: %s", text(r))
	}
}

func TestATabWhosePanelSavedAnotherPageStays(t *testing.T) {
	w := unloadedWorld(t)
	pending := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q}`, unknownUrl))
	key, p := w.siteQuestion(t)
	w.env.setPage(key.PanelId, key.BrowserTabId, "https://elsewhere.example/", "Elsewhere")
	w.answerSite(t, key, p, DecisionDismiss)
	w.result(t, pending)
	w.expectKept(t, key)
}

func TestALoadErrorAfterAnAllowedSiteKeepsTheTabAndItsError(t *testing.T) {
	w := unloadedWorld(t)
	w.env.SetAgentSite("unknown.example", SiteAllow)
	w.env.cdpFn = w.pageWith(func(p *fakePage) { p.navErrors[unknownUrl] = "ERR_CONNECTION_REFUSED" })
	r := w.create(unknownUrl, "")
	expectError(t, r, mcpbrowser.ErrNavigationFailed+" (ERR_CONNECTION_REFUSED)")
	keys := w.agentTabKeys()
	if len(keys) != 1 || w.wasClosed(keys[0]) || !strings.Contains(text(r), "stays open") {
		t.Fatalf("the tab keeps the error: tabs=%v %s", keys, text(r))
	}
	if tabs := parseContext(t, w.call(mcpbrowser.ToolTabsContext, `{}`)).Tabs; len(tabs) != 1 {
		t.Fatalf("the tab is still the agent's: %+v", tabs)
	}
	// It is no longer waiting for its page: the session's end leaves it as the developer's, as any tab.
	w.m.Bye("proc:a", w.sid)
	w.expectKept(t, keys[0])
}

func TestAnEmptyTabAskedForIsNeverClosed(t *testing.T) {
	w := unloadedWorld(t)
	w.env.SetAgentSite("unknown.example", SiteBlock)
	tabId := resultTabId(t, w.call(mcpbrowser.ToolTabsCreate, `{}`))
	info, _ := w.m.tab(w.sid, tabId)
	expectError(t, w.call(mcpbrowser.ToolNavigate, fmt.Sprintf(`{"tabId":%d,"url":%q}`, tabId, unknownUrl)), mcpbrowser.ErrSiteBlocked)
	w.expectKept(t, info.key)
	if _, ok := w.m.tab(w.sid, tabId); !ok {
		t.Fatalf("the empty tab is still the agent's")
	}
	w.m.Bye("proc:a", w.sid)
	w.expectKept(t, info.key)
}

func TestTwoCallsOnOneUnansweredSiteCloseBothTabs(t *testing.T) {
	w := unloadedWorld(t)
	w.m.permissionTimeout = 20 * time.Millisecond
	first := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q}`, unknownUrl))
	second := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q,"newTab":true}`, unknownUrl+"?again"))
	for _, ch := range []chan mcpbrowser.CallResult{first, second} {
		expectError(t, w.result(t, ch), mcpbrowser.ErrPermissionTimeout)
	}
	if keys := w.agentTabKeys(); len(keys) != 0 {
		t.Fatalf("both tabs close: %v", keys)
	}
}

func TestOneAnswerForTwoCallsOnOneSiteLoadsBoth(t *testing.T) {
	w := unloadedWorld(t)
	first := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q}`, unknownUrl))
	key, p := w.siteQuestion(t)
	second := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q}`, unknownUrl+"?again"))
	deadline := time.Now().Add(waitFor)
	for time.Now().Before(deadline) && len(w.agentTabKeys()) < 2 {
		time.Sleep(2 * time.Millisecond)
	}
	w.answerSite(t, key, p, DecisionOnce)
	for _, ch := range []chan mcpbrowser.CallResult{first, second} {
		if r := w.result(t, ch); r.IsError {
			t.Fatalf("Allow once loads both pages: %s", text(r))
		}
	}
	if keys := w.agentTabKeys(); len(keys) != 2 || w.wasClosed(keys[0]) || w.wasClosed(keys[1]) {
		t.Fatalf("both tabs stay with their page: %v", keys)
	}
}

func TestOpenAnotherTabThenNoAnswerClosesOnlyTheNewTab(t *testing.T) {
	w := unloadedWorld(t)
	w.env.SetAgentSite("docs.example", "")
	w.env.recent["p2"] = 0
	w.env.recent["p3"] = 1
	pending := w.callAsync(mcpbrowser.ToolTabsCreate, fmt.Sprintf(`{"url":%q}`, guideUrl))
	ask := w.waitAsk(t, "p2")
	w.answer(t, "p2", ask, DecisionDeny)
	key, p := w.siteQuestion(t)
	w.answerSite(t, key, p, DecisionDismiss)
	w.expectClosed(t, w.result(t, pending), mcpbrowser.ErrSiteNotAllowed)
	panel, _, _ := w.env.ReadPanel(context.Background(), "p2")
	if len(panel.Tabs) != 1 || panel.Tabs[0].Id != "docs-tab" {
		t.Fatalf("the developer's own tab is left alone: %+v", panel.Tabs)
	}
}

func TestTheCommandLineOpenClosesTheTabOfAPageNeverLoaded(t *testing.T) {
	m, env, _ := cliWorld(t)
	env.SetAgentSite("blocked.example", SiteBlock)
	term := &cliTerm{m: m, blockId: "term-a", token: "tok-a"}
	r := term.call(mcpbrowser.ToolTabsCreate, `{"url":"https://blocked.example/"}`)
	expectError(t, r, mcpbrowser.ErrSiteBlocked)
	panel, _, _ := env.ReadPanel(context.Background(), "p1")
	if len(panel.Tabs) != 1 || panel.Tabs[0].Id != "user-tab" || !strings.Contains(text(r), "No tab stays open") {
		t.Fatalf("molten browser open leaves no empty tab: %+v %s", panel.Tabs, text(r))
	}
}

// The panel made for the tab is left with no tab, which the window closes with its last tab (handleCloseRequests); a
// panel with other tabs keeps them.
func TestThePanelMadeForTheTabIsEmptiedAndAnotherKeepsItsTabs(t *testing.T) {
	env := makeFakeEnv()
	env.addBlock("term-a", "t1", "ws1", TermView)
	m := MakeManager(env)
	m.logf = (&logSink{}).logf
	env.SetAgentSite("blocked.example", SiteBlock)
	sid := hello(t, m, "proc:a", "tok-a", "claude-code")
	r := call(m, "proc:a", sid, mcpbrowser.ToolTabsCreate, `{"url":"https://blocked.example/"}`)
	expectError(t, r, mcpbrowser.ErrSiteBlocked)
	made, found, _ := env.ReadPanel(context.Background(), "panel-new-1")
	if !found || len(made.Tabs) != 0 || len(env.closed) != 1 || env.closed[0].PanelId != "panel-new-1" {
		t.Fatalf("the tab of the panel made for it is closed: found=%v tabs=%+v closed=%v", found, made.Tabs, env.closed)
	}

	// makeWorld's Wave tab has one panel, p1, with the developer's page: the agent's tab opens in it and closes alone.
	m2, env2, _ := makeWorld(t)
	env2.SetAgentSite("blocked.example", SiteBlock)
	sid2 := hello(t, m2, "proc:a", "tok-a", "claude-code")
	expectError(t, call(m2, "proc:a", sid2, mcpbrowser.ToolTabsCreate, `{"url":"https://blocked.example/"}`), mcpbrowser.ErrSiteBlocked)
	kept, _, _ := env2.ReadPanel(context.Background(), "p1")
	if len(env2.closed) != 1 || env2.closed[0].PanelId != "p1" || len(kept.Tabs) != 1 || kept.Tabs[0].Id != "user-tab" {
		t.Fatalf("a panel with other tabs keeps them: %+v closed=%v", kept.Tabs, env2.closed)
	}
}
