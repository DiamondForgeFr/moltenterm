// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wcore

import (
	"context"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// FR-BOSS-009, AC26 (#2033): Brokk's own tab is a hidden agent tab that shows when the developer is taken to it on
// purpose, and never stays among the views once he leaves it.
func TestBrokksTabIsHiddenAgainOnceTheDeveloperLeavesIt(t *testing.T) {
	initWorkspaceViewStores(t)
	ctx := context.Background()
	wsId := makeProjectWorkspace(t, ctx, nil)
	work := addProjectTab(t, ctx, wsId, "work", nil, "")
	brokk, err := CreateAgentTab(ctx, wsId, "Brokk", waveobj.MetaMapType{molten.OwnSessionMetaKey: true}, true)
	if err != nil {
		t.Fatal(err)
	}
	other := addProjectTab(t, ctx, wsId, "other", nil, "")
	if !slices.Contains(molten.HiddenTabIds(workspaceOf(t, ctx, wsId)), brokk) {
		t.Fatalf("his tab starts hidden")
	}
	if err := SetActiveTab(ctx, wsId, work); err != nil {
		t.Fatal(err)
	}

	if err := SetActiveTab(ctx, wsId, brokk); err != nil {
		t.Fatal(err)
	}
	shown := workspaceOf(t, ctx, wsId)
	if shown.ActiveTabId != brokk || slices.Contains(molten.HiddenTabIds(shown), brokk) {
		t.Fatalf("active tab %q, hidden %v: want his tab shown while the developer is in it", shown.ActiveTabId, molten.HiddenTabIds(shown))
	}

	if err := SetActiveTab(ctx, wsId, other); err != nil {
		t.Fatal(err)
	}
	got := workspaceOf(t, ctx, wsId)
	if !slices.Contains(molten.HiddenTabIds(got), brokk) {
		t.Fatalf("hidden %v, want his tab hidden again once he left it", molten.HiddenTabIds(got))
	}
	if slices.Contains(molten.HiddenTabIds(got), work) || slices.Contains(molten.HiddenTabIds(got), other) {
		t.Errorf("hidden %v, want the developer's views left alone", molten.HiddenTabIds(got))
	}
}

// #3108 (AC-9): a terminal where a human typed stops being Brokk's session. Neither it nor its tab carries a marker any more
// and its tab is among the views, so the developer sees it and can close it; the window keeps showing what it showed, no
// tab is activated, and asking again changes nothing more.
func TestAReleasedTerminalIsTheDevelopersAndTakesNoFocus(t *testing.T) {
	initWorkspaceViewStores(t)
	ctx := context.Background()
	wsId := makeProjectWorkspace(t, ctx, nil)
	work := addProjectTab(t, ctx, wsId, "work", nil, "")
	brokk, err := CreateAgentTab(ctx, wsId, "Brokk", waveobj.MetaMapType{molten.OwnSessionMetaKey: true, "tab:keep": "yes"}, true)
	if err != nil {
		t.Fatal(err)
	}
	block := &waveobj.Block{
		OID:        uuid.NewString(),
		ParentORef: waveobj.MakeORef(waveobj.OType_Tab, brokk).String(),
		Meta: waveobj.MetaMapType{
			waveobj.MetaKey_View: "term", waveobj.MetaKey_CmdCwd: "/work/dir",
			molten.OwnSessionMetaKey: true, "molten:brokkkind": "brainstorm", "molten:brokkretired": true, "block:keep": "yes",
		},
	}
	if err := wstore.DBInsert(ctx, block); err != nil {
		t.Fatal(err)
	}
	stored, _ := wstore.DBGet[*waveobj.Tab](ctx, brokk)
	stored.BlockIds = append(stored.BlockIds, block.OID)
	if err := wstore.DBUpdate(ctx, stored); err != nil {
		t.Fatal(err)
	}
	if err := SetActiveTab(ctx, wsId, work); err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(molten.HiddenTabIds(workspaceOf(t, ctx, wsId)), brokk) {
		t.Fatalf("his tab starts hidden")
	}

	blockKeys := []string{molten.OwnSessionMetaKey, "molten:brokkkind", "molten:brokkretired"}
	for i := 0; i < 2; i++ {
		if err := ReleaseAgentTerminal(ctx, block.OID, blockKeys, waveobj.MetaMapType{molten.ReleasedSessionMetaKey: true}, []string{molten.OwnSessionMetaKey}); err != nil {
			t.Fatalf("release %d: %v", i, err)
		}
	}

	ws := workspaceOf(t, ctx, wsId)
	if ws.ActiveTabId != work {
		t.Errorf("active tab %q, want the window left on %q: a release takes no focus", ws.ActiveTabId, work)
	}
	if slices.Contains(molten.HiddenTabIds(ws), brokk) || !slices.Contains(ws.TabIds, brokk) {
		t.Errorf("hidden %v, tabs %v: want the tab among the views", molten.HiddenTabIds(ws), ws.TabIds)
	}
	tab, _ := wstore.DBGet[*waveobj.Tab](ctx, brokk)
	if molten.IsOwnSession(tab.Meta) || tab.Meta["tab:keep"] != "yes" {
		t.Errorf("tab meta %v, want only its marker taken away", tab.Meta)
	}
	got, _ := wstore.DBGet[*waveobj.Block](ctx, block.OID)
	if molten.IsOwnSession(got.Meta) || got.Meta["molten:brokkkind"] != nil || got.Meta["molten:brokkretired"] != nil {
		t.Errorf("block meta %v, want no marker", got.Meta)
	}
	if got.Meta["block:keep"] != "yes" || got.Meta[waveobj.MetaKey_CmdCwd] != "/work/dir" || got.Meta[waveobj.MetaKey_View] != "term" {
		t.Errorf("block meta %v, want the rest of it kept", got.Meta)
	}
	if !molten.IsReleasedSession(got.Meta) || !molten.AsksTheDeveloper(got.Meta) {
		t.Errorf("block meta %v, want the key that keeps its agent's requests the developer's, set with the marker dropped", got.Meta)
	}
	if err := SetActiveTab(ctx, wsId, brokk); err != nil {
		t.Fatal(err)
	}
	if err := SetActiveTab(ctx, wsId, work); err != nil {
		t.Fatal(err)
	}
	if slices.Contains(molten.HiddenTabIds(workspaceOf(t, ctx, wsId)), brokk) {
		t.Errorf("the tab was hidden again once left: it is no tab of his")
	}
}
