// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshserver

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

// moltenConsentConfigKeys are the settings that record what the user allowed a site or an agent to do in the browser
// panel (#1961, FR-BRW-009, FR-BRW-014). Wave's setconfig writes any key for any caller, so an agent told by a page to
// run `wsh setconfig 'browser:agentsites={"bank.example":"allow"}'` would give itself a site the user never approved.
// browser:clientcertificates is the same kind of answer (#1979, FR-BRW-016): the certificate that identifies the user to
// a site, which an agent must never choose. Only the MoltenTerm window and Electron main, where the user answers, write
// them. browser:localpages lists the files the user let a terminal open in the panel without a question (#1978).
// boss:autoapprove lets Brokk's agent act without asking (#2257): an agent must never give it to itself.
// companion:ticketsummaries spends the developer's subscription on the milestone's sentences (#2392): his to agree to.
// review:securityfix lets MoltenTerm start a coding agent without a click (#2589, FR-REV-036 AC10), the widest reach it gives
// one: no agent may switch it on, or off to hide that it did.
// review:explainpr sends a pull request's text and changed lines to the coding agent without a click (#3129, FR-REV-039).
// It is on when unset (#3140). This guard stops a terminal that sets it through RPC, which is all it can see: a program
// that edits settings.json by hand deletes the line or writes true past it. What holds the developer's off is the mark
// his switch leaves in the client's meta (prexplain.ExplainOffKey), a molten:* key that only the window writes
// (pkg/molten/metaguard): the explanations are on only while the setting is not false and that mark is absent.
// agent:accounts names the folders the agents sign in to (#2687, FR-ACCT-001): an agent that could add one, or change
// where an account points, would choose which account its own next terminal starts on.
// molten:resources:* set the budget of heavy work and of agents (#2773, FR-SHELL-161): an agent that could raise them would
// lift the very ceiling that stops agents from overloading the computer, so only the window, where the developer sets them,
// writes them.
var moltenConsentConfigKeys = map[string]bool{
	wconfig.ConfigKey_AgentAccounts:             true,
	wconfig.ConfigKey_BrowserAgentSites:         true,
	wconfig.ConfigKey_BrowserAgentFrameConsents: true,
	wconfig.ConfigKey_BrowserSitePermissions:    true,
	wconfig.ConfigKey_BrowserClientCertificates: true,
	wconfig.ConfigKey_BrowserLocalPages:         true,
	wconfig.ConfigKey_BossAutoApprove:           true,
	wconfig.ConfigKey_CompanionTicketSummaries:  true,
	wconfig.ConfigKey_ReviewSecurityFix:         true,
	wconfig.ConfigKey_ReviewExplainPr:           true,

	wconfig.ConfigKey_MoltenResourcesReserveCores: true,
	wconfig.ConfigKey_MoltenResourcesReserveMem:   true,
	wconfig.ConfigKey_MoltenResourcesSlots:        true,
	wconfig.ConfigKey_MoltenResourcesAgents:       true,
	wconfig.ConfigKey_MoltenResourcesFreeIdle:     true,
}

func moltenCheckConfigWrite(ctx context.Context, meta waveobj.MetaMapType) error {
	var refused []string
	for key := range meta {
		if moltenConsentConfigKeys[key] {
			refused = append(refused, key)
		}
	}
	if len(refused) == 0 {
		return nil
	}
	if moltenMetaCaller(ctx, false).Trusted {
		return nil
	}
	sort.Strings(refused)
	return fmt.Errorf("refused: a terminal cannot set %s; the user answers in the MoltenTerm window", strings.Join(refused, ", "))
}
