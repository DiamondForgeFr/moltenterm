// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package browseragent

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
)

// #2727: an agent has no hold on a page that is private or discreet unless the developer shared that page with the private
// confirmation. A page that turns private after an agent got it (one it opened itself, or one the developer shared while it
// was a normal page) is refused on the agent's next call and released, whatever the window did or did not do before.

func (w *pageWorld) turnPrivate() {
	w.env.lock.Lock()
	defer w.env.lock.Unlock()
	w.env.panels[w.key.PanelId].Private = true
}

func (e *fakeEnv) cdpCount() int {
	e.lock.Lock()
	defer e.lock.Unlock()
	return len(e.cdpCalls)
}

func TestATabTheAgentOpenedIsRefusedAndReleasedOnceItsPageTurnsPrivate(t *testing.T) {
	w := makePageWorld(t)
	w.navigateAllowed(t, "https://bank.invented.example/account")
	if !w.env.controlled(w.key) {
		t.Fatalf("setup: the agent drives the tab it opened")
	}
	w.turnPrivate()
	before := w.env.cdpCount()
	expectError(t, w.call(mcpbrowser.ToolGetPageText, w.args("")), mcpbrowser.ErrPrivatePage)
	if w.env.cdpCount() != before {
		t.Fatalf("a private page is not read: %v", w.env.cdpCalls[before:])
	}
	if w.env.controlled(w.key) {
		t.Fatalf("emain is told the agent no longer drives the page")
	}
	for _, tool := range []string{mcpbrowser.ToolReadPage, mcpbrowser.ToolGetPageText, mcpbrowser.ToolTabsShow, mcpbrowser.ToolTabsClose} {
		r := w.call(tool, w.args(""))
		if !r.IsError {
			t.Fatalf("%s works on a page that is private and not shared: %s", tool, text(r))
		}
	}
	if w.env.cdpCount() != before {
		t.Fatalf("no call reached the page: %v", w.env.cdpCalls[before:])
	}
	if len(w.env.closed) != 0 {
		t.Fatalf("the agent cannot close the developer's private page: %v", w.env.closed)
	}
	if ids := listedIds(t, call(w.m, "proc:a", w.sid, mcpbrowser.ToolTabsContext, `{}`)); len(ids) != 0 {
		t.Fatalf("the released page is not in the agent's tabs: %v", ids)
	}
	for _, tab := range w.m.panelState(w.key.PanelId).Tabs {
		if tab.BrowserTabId == w.key.BrowserTabId {
			t.Fatalf("the panel shows no control bar for a released page: %+v", tab)
		}
	}
}

func TestATabTheDeveloperSharedWhileNormalIsRefusedOnceItTurnsPrivate(t *testing.T) {
	m, env, _ := makeWorld(t)
	sa := hello(t, m, "proc:a", "tok-a", "Claude Code")
	if _, err := m.Share(context.Background(), "tab:t1", ShareRequest{BlockId: "p1", BrowserTabId: "user-tab", SessionId: sa}); err != nil {
		t.Fatalf("share: %v", err)
	}
	id := listedIds(t, call(m, "proc:a", sa, mcpbrowser.ToolTabsContext, `{}`))
	if len(id) != 1 {
		t.Fatalf("setup: the normal page is shared: %v", id)
	}
	args := fmt.Sprintf(`{"tabId":%d}`, id[0])
	if r := call(m, "proc:a", sa, mcpbrowser.ToolTabsShow, args); r.IsError {
		t.Fatalf("setup: the agent acts on the shared page: %s", text(r))
	}
	env.lock.Lock()
	env.panels["p1"].Private = true
	env.lock.Unlock()
	expectError(t, call(m, "proc:a", sa, mcpbrowser.ToolTabsShow, args), mcpbrowser.ErrPrivatePage)
	if env.controlled(userTab) {
		t.Fatalf("the page is released")
	}
	if ids := listedIds(t, call(m, "proc:a", sa, mcpbrowser.ToolTabsContext, `{}`)); len(ids) != 0 {
		t.Fatalf("the page is not in the agent's tabs: %v", ids)
	}
}

func TestAPrivatePageSharedWithTheConfirmationStaysTheAgents(t *testing.T) {
	m, env, _ := makeWorld(t)
	sa := hello(t, m, "proc:a", "tok-a", "Claude Code")
	env.lock.Lock()
	env.panels["p1"].Private = true
	env.lock.Unlock()
	if _, err := m.Share(context.Background(), "tab:t1", ShareRequest{BlockId: "p1", BrowserTabId: "user-tab", SessionId: sa, PrivateConfirmed: true}); err != nil {
		t.Fatalf("share: %v", err)
	}
	ids := listedIds(t, call(m, "proc:a", sa, mcpbrowser.ToolTabsContext, `{}`))
	if len(ids) != 1 {
		t.Fatalf("the confirmed page is the agent's: %v", ids)
	}
	args := fmt.Sprintf(`{"tabId":%d}`, ids[0])
	for i := 0; i < 2; i++ {
		if r := call(m, "proc:a", sa, mcpbrowser.ToolTabsShow, args); r.IsError {
			t.Fatalf("the agent acts on the page the developer confirmed: %s", text(r))
		}
	}
	if !env.controlled(userTab) {
		t.Fatalf("the agent drives the confirmed page")
	}
}

// emain drives a page of a private session only when wavesrv says the developer confirmed the share (#2727), so a page that
// turns private in the window's own meta and wavesrv's copy of it lagging cannot be driven by a tab that was not confirmed.
func TestEmainIsToldWhetherTheDeveloperConfirmedAPrivatePage(t *testing.T) {
	m, env, _ := makeWorld(t)
	sa := hello(t, m, "proc:a", "tok-a", "Claude Code")
	if _, err := m.Share(context.Background(), "tab:t1", ShareRequest{BlockId: "p1", BrowserTabId: "user-tab", SessionId: sa}); err != nil {
		t.Fatalf("share: %v", err)
	}
	id := listedIds(t, call(m, "proc:a", sa, mcpbrowser.ToolTabsContext, `{}`))[0]
	args := fmt.Sprintf(`{"tabId":%d}`, id)
	call(m, "proc:a", sa, mcpbrowser.ToolTabsShow, args)
	if !env.controlled(userTab) || env.privateControl[userTab] {
		t.Fatalf("a normal page is driven with no private confirmation: control=%v private=%v", env.controlled(userTab), env.privateControl[userTab])
	}

	env.lock.Lock()
	env.panels["p1"].Private = true
	env.lock.Unlock()
	if _, err := m.Share(context.Background(), "tab:t1", ShareRequest{BlockId: "p1", BrowserTabId: "user-tab", SessionId: sa}); err == nil {
		t.Fatalf("the page is private now: sharing it again needs the confirmation")
	}
	if _, err := m.Share(context.Background(), "tab:t1", ShareRequest{BlockId: "p1", BrowserTabId: "user-tab", SessionId: sa, PrivateConfirmed: true}); err != nil {
		t.Fatalf("the confirmed share: %v", err)
	}
	if !env.controlled(userTab) || !env.privateControl[userTab] {
		t.Fatalf("emain is told the developer confirmed the private page: control=%v private=%v", env.controlled(userTab), env.privateControl[userTab])
	}
	if r := call(m, "proc:a", sa, mcpbrowser.ToolTabsShow, args); r.IsError {
		t.Fatalf("the confirmed page is the agent's: %s", text(r))
	}
}

func TestTheRefusalOfAPrivatePageNamesNothingOfIt(t *testing.T) {
	w := makePageWorld(t)
	w.navigateAllowed(t, "https://bank.invented.example/account?token=tok-invented")
	w.turnPrivate()
	logged := len(w.sink.all())
	r := w.call(mcpbrowser.ToolGetPageText, w.args(""))
	if strings.Contains(text(r), "invented") {
		t.Fatalf("the refusal quotes the page: %s", text(r))
	}
	after := w.sink.all()[logged:]
	if strings.Contains(after, "invented") {
		t.Fatalf("the log quotes the page once it is private: %s", after)
	}
	if !strings.Contains(after, mcpbrowser.ErrPrivatePage) {
		t.Fatalf("the log keeps the fixed sentence of the refusal: %s", after)
	}
}
