// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshserver

import (
	"context"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// The site decisions of the browser panel are the user's answers: a terminal (an agent's shell) cannot write them
// through setconfig, a window and Electron main can, and other keys stay open to terminals (#1961).
func TestMoltenConsentConfigCallers(t *testing.T) {
	e := routetest.Make(t)
	saved := wshutil.DefaultRouter
	wshutil.DefaultRouter = e.Router
	t.Cleanup(func() { wshutil.DefaultRouter = saved })
	ctxOf := func(from routetest.From) context.Context {
		return wshutil.WithCallerContext(context.Background(), from.Source, from.Link)
	}
	consent := []waveobj.MetaMapType{
		{wconfig.ConfigKey_BrowserAgentSites: map[string]any{"bank.example": "allow"}},
		{wconfig.ConfigKey_BrowserAgentFrameConsents: map[string]any{"bank.example|payment": "allow"}},
		{wconfig.ConfigKey_BrowserSitePermissions: map[string]any{"bank.example": map[string]any{"camera": "allow"}}},
		{wconfig.ConfigKey_BrowserClientCertificates: map[string]any{"bank.example": "sha256/abc"}},
		{"term:fontsize": 12, wconfig.ConfigKey_BrowserAgentSites: nil},
		{wconfig.ConfigKey_BrowserLocalPages: map[string]any{"/tmp/report/index.html": "allow"}},
		// #2257: Brokk's agent acting without asking is the developer's choice, never an agent's.
		{wconfig.ConfigKey_BossAutoApprove: true},
		// #2392: the companion's sentences spend the developer's subscription, his to agree to.
		{wconfig.ConfigKey_CompanionTicketSummaries: true},
		// #2589: starting a security fix agent without a click is the developer's consent; an agent can neither give it to
		// itself nor take it back.
		{wconfig.ConfigKey_ReviewSecurityFix: true},
		{wconfig.ConfigKey_ReviewSecurityFix: false},
		{"term:fontsize": 12, wconfig.ConfigKey_ReviewSecurityFix: nil},
		// #3129, #3140: sending a pull request's text and changed lines to the agent without a click is on until the developer
		// turns it off, and the choice is his: an agent can neither turn it on over his off nor off to hide what it spent.
		{wconfig.ConfigKey_ReviewExplainPr: true},
		{wconfig.ConfigKey_ReviewExplainPr: false},
		{"term:fontsize": 12, wconfig.ConfigKey_ReviewExplainPr: nil},
		// #2687: the accounts name the folders an agent signs in to; an agent cannot add one, repoint one or drop one to
		// start its own next terminal on another account.
		{wconfig.ConfigKey_AgentAccounts: []any{map[string]any{"id": "p8w1zd", "agent": "claude", "name": "Pro", "folder": "/tmp/pro"}}},
		{wconfig.ConfigKey_AgentAccounts: nil},
		// #2773: the budget of heavy work and of agents is the developer's; an agent cannot lift the ceiling that holds it.
		{wconfig.ConfigKey_MoltenResourcesSlots: 8, wconfig.ConfigKey_MoltenResourcesAgents: 32},
		{wconfig.ConfigKey_MoltenResourcesReserveCores: 1, wconfig.ConfigKey_MoltenResourcesReserveMem: 1},
		{wconfig.ConfigKey_MoltenResourcesSlots: nil},
		// #3063: freeing an idle slot by itself is the developer's; an agent cannot switch it on to take a run's slot, nor
		// off to keep its own.
		{wconfig.ConfigKey_MoltenResourcesFreeIdle: true},
		{wconfig.ConfigKey_MoltenResourcesFreeIdle: false},
		{wconfig.ConfigKey_MoltenResourcesFreeIdle: nil},
	}
	for _, from := range []routetest.From{e.Window(), e.Electron()} {
		for _, meta := range consent {
			if err := moltenCheckConfigWrite(ctxOf(from), meta); err != nil {
				t.Errorf("%s refused %v: %v", from.Name, meta, err)
			}
		}
	}
	if err := moltenCheckConfigWrite(context.Background(), consent[0]); err != nil {
		t.Errorf("wavesrv refused: %v", err)
	}
	untrusted := append([]routetest.From{e.Terminal()}, e.Forged()...)
	for _, from := range untrusted {
		for _, meta := range consent {
			mustRefuseConsentConfig(t, from.Name, moltenCheckConfigWrite(ctxOf(from), meta))
		}
		if err := moltenCheckConfigWrite(ctxOf(from), waveobj.MetaMapType{"term:fontsize": 12}); err != nil {
			t.Errorf("%s refused a key outside the consent keys: %v", from.Name, err)
		}
	}
	// The command itself refuses before writing anything.
	err := WshServerImpl.SetConfigCommand(ctxOf(e.Terminal()), wshrpc.MetaSettingsType{MetaMapType: consent[0]})
	mustRefuseConsentConfig(t, "setconfig from a terminal", err)
}

func mustRefuseConsentConfig(t *testing.T, name string, err error) {
	t.Helper()
	if err == nil || !(strings.HasPrefix(err.Error(), "refused: a terminal cannot set browser:") ||
		strings.HasPrefix(err.Error(), "refused: a terminal cannot set boss:autoapprove") ||
		strings.HasPrefix(err.Error(), "refused: a terminal cannot set companion:ticketsummaries") ||
		strings.HasPrefix(err.Error(), "refused: a terminal cannot set review:securityfix") ||
		strings.HasPrefix(err.Error(), "refused: a terminal cannot set review:explainpr") ||
		strings.HasPrefix(err.Error(), "refused: a terminal cannot set agent:accounts") ||
		strings.HasPrefix(err.Error(), "refused: a terminal cannot set molten:resources:")) {
		t.Errorf("%s: %v, want a refusal", name, err)
	}
}
