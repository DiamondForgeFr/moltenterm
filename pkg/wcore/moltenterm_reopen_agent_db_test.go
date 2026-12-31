// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wcore

import (
	"context"
	"reflect"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/reopen"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// #3177: what resuming a closed terminal's agent loses comes back with the terminal, and a terminal closed again before the
// question is answered keeps it.
func TestReopenKeepsWhatResumingTheAgentLoses(t *testing.T) {
	initWorkspaceViewStores(t)
	ctx := context.Background()
	wsId := makeProjectWorkspace(t, ctx, nil)
	tabId := addProjectTab(t, ctx, wsId, "Agents", nil, "")
	agent := reopen.ResumeAgent{Agent: "claude", Name: "Olivia", Command: "claude --continue", Guessed: true, Losses: "It loses --tools.",
		LossesText: uimsg.Make("termupdate.resume.onlylimit", "agent", "Claude Code", "option", "--tools")}
	first := addPanelBlock(t, ctx, tabId, waveobj.MetaMapType{waveobj.MetaKey_View: "term"})
	reopen.SetAgentResume(func(blockId string) (reopen.ResumeAgent, bool) { return agent, blockId == first })
	t.Cleanup(func() { reopen.SetAgentResume(nil) })

	closeAndReopen := func(blockId string) string {
		req := reopen.RecordRequest{Kind: reopen.KindPane, WorkspaceId: wsId, TabId: tabId, BlockId: blockId}
		e, err := captureReopen(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		res, err := restoreReopen(ctx, e, reopen.ReopenRequest{WorkspaceId: wsId, TabId: tabId})
		if err != nil {
			t.Fatal(err)
		}
		return res.BlockId
	}
	blockId := first
	for _, when := range []string{"reopened", "closed again unanswered"} {
		blockId = closeAndReopen(blockId)
		block, err := wstore.DBMustGet[*waveobj.Block](ctx, blockId)
		if err != nil {
			t.Fatal(err)
		}
		if got, ok := reopen.ReadResumeAgent(block.Meta); !ok || !reflect.DeepEqual(got, agent) {
			t.Fatalf("%s: %+v %v", when, got, ok)
		}
	}
}
