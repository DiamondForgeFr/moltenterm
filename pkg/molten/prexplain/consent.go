// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"context"
	"time"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// The explanations have their own setting and their own agreement, apart from the ticket summaries': the summaries'
// agreement promises that "only each ticket's number, title and first lines are sent, never your files", which cannot
// cover the changed lines of a pull request. Off by default; the developer's click on "Explain" still writes one
// explanation for its pull request without it.
const (
	// ExplainSettingKey is the setting, Settings › Agents › Code review. Must match wconfig.ConfigKey_ReviewExplainPr.
	ExplainSettingKey = "review:explainpr"
	// ExplainConsentKey is the developer's agreement, written by the window in the client's meta when he turns the setting
	// on with its confirmation, removed when he turns it off. A terminal cannot write molten:* keys on the client
	// (pkg/molten/metaguard) nor set review:explainpr (pkg/wshrpc/wshserver configguard); an agent writing settings.json by
	// hand gets the setting without the agreement, which counts as off. Must match
	// frontend/moltenterm-shell/settings/settings-catalog.ts ConfirmConsentKeys.
	ExplainConsentKey = "molten:explainpr"

	clientReadTimeout = 5 * time.Second
)

// ExplainAgreed: the setting and the developer's agreement agree.
func ExplainAgreed(setting bool, clientMeta map[string]any) bool {
	if !setting {
		return false
	}
	at, ok := clientMeta[ExplainConsentKey].(float64)
	return ok && at > 0
}

// ExplainOn: the developer turned the explanations on and confirmed it, as wavesrv reads it now.
func ExplainOn() bool {
	if !wconfig.GetWatcher().GetFullConfig().Settings.ReviewExplainPr {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), clientReadTimeout)
	defer cancel()
	client, err := wstore.DBGetSingleton[*waveobj.Client](ctx)
	return err == nil && client != nil && ExplainAgreed(true, client.Meta)
}
