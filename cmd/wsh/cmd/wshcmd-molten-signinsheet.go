// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"fmt"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshrpc/wshclient"
)

// The page an account's sign-in opens loads in the browser pane of its sign-in sheet, never in a panel of the workspace
// or the system's browser (FR-ACCT-002, #2904). Only the sign-in terminal reaches the pane: it names the pane in its own
// block meta, which only wavesrv and the window write, and the pane names the terminal back (molten.SignInSheetPane).
// Every other terminal opens its pages as it did.

// signInSheetPane is the pane of the sheet this terminal belongs to, "" for any other terminal or when it cannot be told.
func signInSheetPane() string {
	if RpcContext.BlockId == "" || RpcClient == nil {
		return ""
	}
	self, err := moltenBlockMeta(RpcContext.BlockId)
	if err != nil {
		return ""
	}
	return molten.SignInSheetPane(RpcContext.BlockId, self, moltenBlockMeta)
}

func moltenBlockMeta(blockId string) (waveobj.MetaMapType, error) {
	return wshclient.GetMetaCommand(RpcClient, wshrpc.CommandGetMetaData{ORef: waveobj.MakeORef(waveobj.OType_Block, blockId)}, &wshrpc.RpcOpts{Timeout: moltenBrowserEnvRpcTimeoutMs})
}

// queueInSignInSheet writes the page request into the sheet's pane; the pane opens it and removes the key.
func queueInSignInSheet(pane string, requestMeta func(id string) waveobj.MetaMapType) error {
	requestId, err := uuid.NewV7()
	if err != nil {
		return err
	}
	err = wshclient.SetMetaCommand(RpcClient, wshrpc.CommandSetMetaData{
		ORef: waveobj.MakeORef(waveobj.OType_Block, pane),
		Meta: requestMeta(requestId.String()),
	}, &wshrpc.RpcOpts{Timeout: moltenBrowserEnvRpcTimeoutMs})
	if err != nil {
		return fmt.Errorf("opening the page in the sign-in sheet: %w", err)
	}
	return nil
}
