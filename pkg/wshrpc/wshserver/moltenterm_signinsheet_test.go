// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshserver

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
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
