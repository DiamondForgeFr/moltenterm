// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package blockcontroller

import (
	"context"
	"log"
	"maps"

	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/util/shellutil"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// Agent accounts (FR-ACCT-003, FR-ACCT-004, FR-ACCT-014, #2687): the swap token of a local terminal or command carries the
// account's folder variable, from the terminal's own choice, else its workspace's, else its context's; the shell
// integration puts it back after the developer's startup files (the pins). SSH and WSL terminals get nothing.

func init() {
	agentaccounts.UseRestart(func(ctx context.Context, blockId string, notice string) error {
		return replaceTerminalShell(ctx, blockId, "", notice)
	})
}

// moltenAccountEnv adds the account environment of a block to its swap token. own is the environment the block's own
// cmd:env and connection set: a variable named there is the block's own choice, and the account leaves it alone.
func moltenAccountEnv(ctx context.Context, blockId string, blockMeta waveobj.MetaMapType, remoteName string, token *shellutil.TokenSwapEntry, own map[string]string) {
	applyAccountEnv(ctx, agentaccounts.Default(), moltenRecordStartAccounts, blockId, blockMeta, remoteName, token, own)
}

func applyAccountEnv(ctx context.Context, svc *agentaccounts.Service, record func(context.Context, string, waveobj.MetaMapType, map[string]agentaccounts.Choice), blockId string, blockMeta waveobj.MetaMapType, remoteName string, token *shellutil.TokenSwapEntry, own map[string]string) {
	choices := svc.SignInChoices(blockMeta)
	if choices == nil {
		// A block in a tab whose workspace was not found has bindings nobody could read: unknown, not none (a block in no tab
		// at all, as Brokk's own session can be, keeps the developer's environment).
		workspaceId, tabId := token.Env["WAVETERM_WORKSPACEID"], token.Env["WAVETERM_TABID"]
		resolved, err := svc.Resolve(ctx, agentaccounts.ResolveInput{WorkspaceId: workspaceId, ConnName: remoteName, BlockMeta: blockMeta, WorkspaceUnreadable: workspaceId == "" && tabId != ""})
		if err != nil {
			log.Printf("block %q: agent accounts: %v\n", blockId, err)
		}
		choices = resolved
	}
	for _, agent := range agentaccounts.Agents() {
		if _, named := own[agent.Var]; named {
			delete(choices, agent.Id)
		}
	}
	change := agentaccounts.TokenEnv(choices)
	maps.Copy(token.Env, change.Set)
	token.UnsetEnv = append(token.UnsetEnv, change.Unset...)
	record(ctx, blockId, blockMeta, choices)
}

// moltenRecordStartAccounts keeps in the block's meta what it started on, so a pane tells the developer (and the readers
// about a pane) its own account, not what its workspace names now. A start on no account clears it.
func moltenRecordStartAccounts(ctx context.Context, blockId string, blockMeta waveobj.MetaMapType, choices map[string]agentaccounts.Choice) {
	value, write := startAccountsUpdate(blockMeta, choices)
	if !write {
		return
	}
	oref := waveobj.MakeORef(waveobj.OType_Block, blockId)
	if err := wstore.UpdateObjectMeta(ctx, oref, waveobj.MetaMapType{agentaccounts.StartMetaKey: value}, false); err != nil {
		log.Printf("block %q: the account it starts on was not recorded: %v\n", blockId, err)
		return
	}
	publishBlockUpdate(ctx, oref)
}

// startAccountsUpdate is what the block's meta must hold of its start accounts, and whether that differs from what it holds:
// nil to delete the key when the terminal starts on no account of ours.
func startAccountsUpdate(blockMeta waveobj.MetaMapType, choices map[string]agentaccounts.Choice) (any, bool) {
	start := agentaccounts.StartAccounts(choices)
	_, had := blockMeta[agentaccounts.StartMetaKey]
	if len(start) == 0 {
		return nil, had
	}
	if had && maps.EqualFunc(start, startOf(blockMeta), func(a any, b string) bool { return a == b }) {
		return nil, false
	}
	return start, true
}

func startOf(blockMeta waveobj.MetaMapType) map[string]string {
	rtn := map[string]string{}
	if m, ok := blockMeta[agentaccounts.StartMetaKey].(map[string]any); ok {
		for k, v := range m {
			if s, ok := v.(string); ok {
				rtn[k] = s
			}
		}
	}
	return rtn
}
