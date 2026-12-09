// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wcore

import (
	"context"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/onboarding"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// The accounts of the coding agents (FR-ACCT-001 to 014, #2687) are pkg/molten/agentaccounts'. It cannot import the
// contexts' writer, the first run's sign-in or the guides' installer, which sit above it: they are handed in here, once,
// before the route starts.

// StartAgentAccountsRoute lets MoltenTerm's windows manage the accounts and `molten agent accounts` list them; wavesrv
// calls it once.
func StartAgentAccountsRoute() {
	svc := agentaccounts.Default()
	svc.Writer.ApplyContexts = ApplyContexts
	svc.SignIn = agentaccounts.SignInHooks{
		BlockMeta: func(agent agentaccounts.Agent, account agentaccounts.Account, note string) (waveobj.MetaMapType, error) {
			return onboarding.SignInBlockMetaForAccount(agent, account, note, onboarding.AccountSignInPath())
		},
		Procedure: onboarding.SignInProcedureFor,
		Check: func(ctx context.Context, agent agentaccounts.Agent, account agentaccounts.Account, blockId string) (agentaccounts.SignInCheck, error) {
			return onboarding.CheckSignInDoneForAccount(ctx, agent, account, blockId, molten.LoginPath())
		},
	}
	svc.SyncGuides = func(account agentaccounts.Account) { svc.SyncAccountGuides(account, wavebase.WaveVersion) }
	agentaccounts.StartRoute(svc)
}
