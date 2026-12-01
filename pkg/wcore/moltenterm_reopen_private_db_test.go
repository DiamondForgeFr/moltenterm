// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wcore

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/reopen"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

func addPanelBlock(t *testing.T, ctx context.Context, tabId string, meta waveobj.MetaMapType) string {
	t.Helper()
	block := &waveobj.Block{
		OID:        uuid.NewString(),
		ParentORef: waveobj.MakeORef(waveobj.OType_Tab, tabId).String(),
		Meta:       meta,
	}
	if err := wstore.DBInsert(ctx, block); err != nil {
		t.Fatal(err)
	}
	tab, err := wstore.DBMustGet[*waveobj.Tab](ctx, tabId)
	if err != nil {
		t.Fatal(err)
	}
	tab.BlockIds = append(tab.BlockIds, block.OID)
	if err := wstore.DBUpdate(ctx, tab); err != nil {
		t.Fatal(err)
	}
	return block.OID
}

// #2727: a closed pane that held a private or discreet page is not kept to be opened again, and a closed view keeps
// its other panes without it. A normal page is kept as before.
func TestReopenKeepsNothingOfAPrivatePage(t *testing.T) {
	initWorkspaceViewStores(t)
	ctx := context.Background()
	wsId := makeProjectWorkspace(t, ctx, nil)
	tabId := addProjectTab(t, ctx, wsId, "Pages", nil, "")
	normal := addPanelBlock(t, ctx, tabId, waveobj.MetaMapType{waveobj.MetaKey_View: molten.BrowserView, "url": "https://example.org/"})
	private := addPanelBlock(t, ctx, tabId, waveobj.MetaMapType{
		waveobj.MetaKey_View: molten.BrowserView, "url": molten.BrowserPrivateStartUrl, molten.BrowserModeMetaKey: molten.BrowserModePrivate,
	})
	discreet := addPanelBlock(t, ctx, tabId, waveobj.MetaMapType{
		waveobj.MetaKey_View: molten.BrowserView, "url": molten.BrowserPrivateStartUrl, molten.BrowserModeMetaKey: molten.BrowserModeDiscreet,
	})
	record := func(blockId string) reopen.Entry {
		e, err := captureReopen(ctx, reopen.RecordRequest{Kind: reopen.KindPane, WorkspaceId: wsId, TabId: tabId, BlockId: blockId})
		if err != nil {
			t.Fatalf("capture %s: %v", blockId, err)
		}
		return e
	}
	if e := record(normal); e.Skip || e.Pane == nil {
		t.Fatalf("a normal page is kept: %+v", e)
	}
	for _, id := range []string{private, discreet} {
		if e := record(id); !e.Skip || e.Pane != nil {
			t.Fatalf("a private page is not kept: %+v", e)
		}
	}
	leaf := func(id string) map[string]any {
		return map[string]any{"id": "n-" + id, "data": map[string]any{"blockId": id}}
	}
	root := map[string]any{"id": "r", "flexDirection": "row", "children": []any{leaf(private), leaf(normal), leaf(discreet)}}
	e, err := captureReopen(ctx, reopen.RecordRequest{Kind: reopen.KindTab, WorkspaceId: wsId, TabId: tabId, Root: root})
	if err != nil {
		t.Fatalf("capture the view: %v", err)
	}
	if e.Skip || e.Tab == nil || len(e.Tab.Leaves) != 1 {
		t.Fatalf("a closed view keeps its normal page and no private one: %+v", e.Tab)
	}
	if got := e.Tab.Leaves[0].Meta.GetString("url", ""); got != "https://example.org/" {
		t.Fatalf("the page kept is the normal one, got %q", got)
	}
}

func TestReopenSkipsAViewThatHeldOnlyPrivatePages(t *testing.T) {
	initWorkspaceViewStores(t)
	ctx := context.Background()
	wsId := makeProjectWorkspace(t, ctx, nil)
	tabId := addProjectTab(t, ctx, wsId, "Private", nil, "")
	private := addPanelBlock(t, ctx, tabId, waveobj.MetaMapType{
		waveobj.MetaKey_View: molten.BrowserView, molten.BrowserModeMetaKey: molten.BrowserModePrivate,
	})
	root := map[string]any{"id": "n-private", "data": map[string]any{"blockId": private}}
	e, err := captureReopen(ctx, reopen.RecordRequest{Kind: reopen.KindTab, WorkspaceId: wsId, TabId: tabId, Root: root})
	if err != nil {
		t.Fatalf("capture the view: %v", err)
	}
	if !e.Skip {
		t.Fatalf("a view of private pages only is not kept: %+v", e)
	}
}
