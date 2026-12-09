// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshserver

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// The browser pane of a sign-in sheet takes pages from its own sign-in terminal only (#2904): a terminal of the same
// workspace that queues a page on a pane that is not its sheet's is refused and nothing is written, while the sheet's
// own terminal, a browser panel any terminal may open pages in, and the window still are let through.
func TestTerminalCannotSendAPageToAnotherSignInSheet(t *testing.T) {
	e := termOutputFixture(t)
	ctx := context.Background()
	ownPane, siblingPane, panel := uuid.NewString(), uuid.NewString(), uuid.NewString()
	parent := "tab:" + e.ownTab
	for _, block := range []*waveobj.Block{
		{OID: ownPane, ParentORef: parent, Meta: waveobj.MetaMapType{waveobj.MetaKey_View: molten.BrowserView, molten.BrowserSignInSheetMetaKey: e.ownBlock}},
		{OID: siblingPane, ParentORef: parent, Meta: waveobj.MetaMapType{waveobj.MetaKey_View: molten.BrowserView, molten.BrowserSignInSheetMetaKey: e.siblingBlock}},
		{OID: panel, ParentORef: parent, Meta: waveobj.MetaMapType{waveobj.MetaKey_View: molten.BrowserView}},
	} {
		if err := wstore.DBInsert(ctx, block); err != nil {
			t.Fatal(err)
		}
	}
	send := func(callCtx context.Context, blockId string, key string) error {
		return WshServerImpl.SetMetaCommand(callCtx, wshrpc.CommandSetMetaData{
			ORef: waveobj.MakeORef(waveobj.OType_Block, blockId),
			Meta: molten.BrowserOpenRequestMeta(key, "https://example.com/signin"),
		})
	}
	written := func(blockId string, key string) bool {
		block, err := wstore.DBMustGet[*waveobj.Block](ctx, blockId)
		if err != nil {
			t.Fatal(err)
		}
		_, has := block.Meta[molten.BrowserOpenKeyPrefix+key]
		return has
	}

	mustRefuseTermOutput(t, "a page queued on another terminal's sheet pane", send(e.ctx, siblingPane, "01"))
	if written(siblingPane, "01") {
		t.Errorf("the refused page was written on the other terminal's sheet pane")
	}
	mustRefuseTermOutput(t, "a url written on another terminal's sheet pane", WshServerImpl.SetMetaCommand(e.ctx, wshrpc.CommandSetMetaData{
		ORef: waveobj.MakeORef(waveobj.OType_Block, siblingPane),
		Meta: waveobj.MetaMapType{waveobj.MetaKey_Url: "https://example.com/signin"},
	}))
	mustRefuseTermOutput(t, "a page queued on a block that does not exist", send(e.ctx, uuid.NewString(), "01"))

	mustAllowTermOutput(t, "a page queued on its own sheet's pane", send(e.ctx, ownPane, "02"))
	if !written(ownPane, "02") {
		t.Errorf("the sign-in terminal's page was not queued on its own sheet's pane")
	}
	mustAllowTermOutput(t, "a page queued on a browser panel", send(e.ctx, panel, "03"))
	if !written(panel, "03") {
		t.Errorf("the page was not queued on the browser panel")
	}
	if err := send(context.Background(), siblingPane, "04"); err != nil {
		t.Errorf("the window was refused a page on a sheet pane: %v", err)
	}
	if !written(siblingPane, "04") {
		t.Errorf("the window's page was not queued on the sheet pane")
	}
}

// The pages a sign-in sheet's pane saves in its meta (the callback address with its code, a device page) are read by its
// own sign-in terminal and the window only (#2904): another terminal of the workspace gets none of them from getmeta,
// blockinfo, the blocks list or a subscription to the pane's updates, and keeps reading and following any other block.
func TestTerminalCannotReadOrFollowTheAddressesOfAnotherSignInSheet(t *testing.T) {
	e := termOutputFixture(t)
	ctx := context.Background()
	const callback = "https://auth.example.com/cb?code=SECRET&state=abc"
	ownPane, siblingPane, panel := uuid.NewString(), uuid.NewString(), uuid.NewString()
	paneMeta := func(owner string) waveobj.MetaMapType {
		return waveobj.MetaMapType{
			waveobj.MetaKey_View:               molten.BrowserView,
			molten.BrowserSignInSheetMetaKey:   owner,
			molten.BrowserTabsMetaKey:          []any{map[string]any{"id": "t1", "url": callback}},
			molten.BrowserActiveMetaKey:        "t1",
			molten.BrowserOpenKeyPrefix + "01": callback,
			waveobj.MetaKey_Url:                callback,
			"frame:title":                      "Sign in",
		}
	}
	blocks := map[string]waveobj.MetaMapType{
		ownPane:     paneMeta(e.ownBlock),
		siblingPane: paneMeta(e.siblingBlock),
		panel:       {waveobj.MetaKey_View: molten.BrowserView, molten.BrowserTabsMetaKey: []any{map[string]any{"id": "t1", "url": callback}}},
	}
	var ids []string
	for id, meta := range blocks {
		if err := wstore.DBInsert(ctx, &waveobj.Block{OID: id, ParentORef: "tab:" + e.ownTab, Meta: meta}); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	if err := wstore.DBUpdateFn(ctx, e.ownTab, func(tab *waveobj.Tab) { tab.BlockIds = append(tab.BlockIds, ids...) }); err != nil {
		t.Fatal(err)
	}
	holdsPage := func(meta waveobj.MetaMapType) bool {
		return meta[molten.BrowserTabsMetaKey] != nil || meta[molten.BrowserActiveMetaKey] != nil || meta[molten.BrowserOpenKeyPrefix+"01"] != nil || meta[waveobj.MetaKey_Url] != nil
	}
	reads := map[string]func(callCtx context.Context, blockId string) (waveobj.MetaMapType, error){
		"getmeta": func(callCtx context.Context, blockId string) (waveobj.MetaMapType, error) {
			return WshServerImpl.GetMetaCommand(callCtx, wshrpc.CommandGetMetaData{ORef: waveobj.MakeORef(waveobj.OType_Block, blockId)})
		},
		"blockinfo": func(callCtx context.Context, blockId string) (waveobj.MetaMapType, error) {
			info, err := WshServerImpl.BlockInfoCommand(callCtx, blockId)
			if err != nil {
				return nil, err
			}
			return info.Block.Meta, nil
		},
		"blocks list": func(callCtx context.Context, blockId string) (waveobj.MetaMapType, error) {
			entries, err := WshServerImpl.BlocksListCommand(callCtx, wshrpc.BlocksListRequest{WorkspaceId: e.ownWs})
			if err != nil {
				return nil, err
			}
			for _, entry := range entries {
				if entry.BlockId == blockId {
					return entry.Meta, nil
				}
			}
			t.Fatalf("the blocks list does not hold %s", blockId)
			return nil, nil
		},
	}
	for name, read := range reads {
		got, err := read(e.ctx, siblingPane)
		if err != nil {
			t.Fatalf("%s of another terminal's sheet pane: %v", name, err)
		}
		if holdsPage(got) {
			t.Errorf("%s hands another terminal's sheet pane's pages to a terminal of the workspace: %v", name, got)
		}
		if got[molten.BrowserSignInSheetMetaKey] != e.siblingBlock || got["frame:title"] != "Sign in" {
			t.Errorf("%s lost the keys that hold no page: %v", name, got)
		}
		for _, who := range []struct {
			what    string
			callCtx context.Context
			blockId string
		}{
			{"its own sheet's pane read by the sign-in terminal", e.ctx, ownPane},
			{"another terminal's sheet pane read by the window", context.Background(), siblingPane},
			{"a browser panel read by a terminal", e.ctx, panel},
		} {
			got, err := read(who.callCtx, who.blockId)
			if err != nil {
				t.Fatalf("%s of %s: %v", name, who.what, err)
			}
			if got[molten.BrowserTabsMetaKey] == nil {
				t.Errorf("%s of %s lost the pages: %v", name, who.what, got)
			}
		}
	}

	follow := func(callCtx context.Context, blockId string) error {
		return WshServerImpl.EventSubCommand(callCtx, wps.SubscriptionRequest{Event: wps.Event_WaveObjUpdate, Scopes: []string{"block:" + blockId}})
	}
	t.Cleanup(func() { wps.Broker.UnsubscribeAll(termOwnSource) })
	mustRefuseTermOutput(t, "the updates of another terminal's sheet pane", follow(e.ctx, siblingPane))
	mustRefuseTermOutput(t, "the updates of another terminal's sheet pane with a tab", WshServerImpl.EventSubCommand(e.ctx, wps.SubscriptionRequest{
		Event: wps.Event_WaveObjUpdate, Scopes: []string{"tab:" + e.ownTab, "block:" + siblingPane},
	}))
	_, err := WshServerImpl.EventReadHistoryCommand(e.ctx, wshrpc.CommandEventReadHistoryData{Event: wps.Event_WaveObjUpdate, Scope: "block:" + siblingPane, MaxItems: 1})
	mustRefuseTermOutput(t, "the history of another terminal's sheet pane", err)
	if err := follow(e.ctx, ownPane); err != nil {
		t.Errorf("the sign-in terminal was refused the updates of its own sheet's pane: %v", err)
	}
	if err := follow(e.ctx, panel); err != nil {
		t.Errorf("a terminal was refused the updates of a browser panel: %v", err)
	}
	if err := follow(e.ctx, e.siblingBlock); err != nil {
		t.Errorf("a terminal was refused the updates of another terminal: %v", err)
	}
	if err := moltenCheckSubscribe(context.Background(), wps.SubscriptionRequest{Event: wps.Event_WaveObjUpdate, Scopes: []string{"block:" + siblingPane}}); err != nil {
		t.Errorf("wavesrv was refused the updates of a sheet pane: %v", err)
	}
}
