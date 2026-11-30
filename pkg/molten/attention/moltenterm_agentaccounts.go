// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// The account of a pane's agent (FR-ACCT-007, #2687). The launcher reports the configuration folder the run really uses,
// which also shows a typed CLAUDE_CONFIG_DIR=… claude and a pane that started before accounts were set up; the agent
// accounts map it to an account. An agent with no launcher report (Kimi Code, an older run) falls back to the account its
// shell started on.

const paneAccountTimeout = 2 * time.Second

func init() {
	agentaccounts.UseRuns(accountRunningIn, accountReportedIn)
}

// accountRunningIn is the agent running in a terminal and its state, for the question asked before a terminal is reopened.
func accountRunningIn(blockId string) (string, string, bool) {
	run, ok := AgentRun(blockId)
	if !ok || !run.Running {
		return "", "", false
	}
	return run.Agent, run.State, true
}

// accountReportedIn is the folder the launcher reported for the agent running in a terminal; false when none did.
func accountReportedIn(blockId string) (string, *string, bool) {
	report, ok := AgentIntegration(blockId)
	if !ok || report.ConfigDir == nil {
		return "", nil, false
	}
	return report.Agent, report.ConfigDir, true
}

// withRunAccounts adds each running agent's account to its integration entry.
func withRunAccounts(runs []molten.AgentIntegrationRun) []molten.AgentIntegrationRun {
	svc := agentaccounts.Default()
	for i, run := range runs {
		var dir *string
		if report, ok := AgentIntegration(run.BlockId); ok && report.Agent == run.Agent {
			dir = report.ConfigDir
		}
		var meta waveobj.MetaMapType
		if dir == nil {
			meta = blockMetaOf(run.BlockId)
		}
		pane := svc.PaneAccountOf(run.BlockId, run.Agent, dir, meta)
		runs[i].AccountId, runs[i].ConfigDir, runs[i].AccountSource, runs[i].AccountUnknown = pane.AccountId, pane.ConfigDir, pane.Source, pane.Unknown
	}
	return runs
}

func blockMetaOf(blockId string) waveobj.MetaMapType {
	ctx, cancel := context.WithTimeout(context.Background(), paneAccountTimeout)
	defer cancel()
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	if err != nil || block == nil {
		return nil
	}
	return block.Meta
}
