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

// The explanations are on unless the developer turned them off (#3140, FR-REV-039): nothing is asked, and turning them
// off is one click on the setting. They are the explanations' own setting, never the ticket summaries': those promise that
// no file is sent, which cannot cover the changed lines of a pull request.
//
// Two things say "off", and either is enough:
//   - the setting, Settings › Agents › Code review, says false. The config guard (pkg/wshrpc/wshserver) refuses a
//     terminal that sets the key through RPC, but it cannot see a program that edits settings.json by hand: that one can
//     delete the line or write true, and a file that no longer parses reads as unset, which is on.
//   - the mark that MoltenTerm's window leaves in the client's meta when it turns the switch off. A terminal cannot write
//     a molten:* key of the client (pkg/molten/metaguard), so no program clears it: only the window's own switch does,
//     once the developer turns the explanations on again.
//
// When it is off nothing is written by itself, ahead or as a window opens; the developer's click on "Explain" still writes
// one explanation for its pull request.
const (
	// ExplainSettingKey must match wconfig.ConfigKey_ReviewExplainPr.
	ExplainSettingKey = "review:explainpr"
	// ExplainOffKey is the mark, a moment in milliseconds, present while the developer's own switch is off. It must match
	// frontend/moltenterm-shell/settings/explain-switch.ts ExplainOffMetaKey. The switch writes it before the setting when
	// it turns off and clears it after the setting when it turns on, so off wins at every moment between the two writes
	// and when one of them fails.
	ExplainOffKey = "molten:explainoff"

	clientReadTimeout = 5 * time.Second
)

// ExplainSetting: whether the setting, as the file says it, lets the explanations be written by themselves. Unset is on;
// only an explicit false is off.
func ExplainSetting(setting *bool) bool {
	return setting == nil || *setting
}

// ExplainMarkedOff: the client's meta holds the mark of the developer's own off. Whatever the mark holds counts, a null
// excepted (a deleted key).
func ExplainMarkedOff(clientMeta map[string]any) bool {
	return clientMeta[ExplainOffKey] != nil
}

// ExplainAllowed: the setting is not false and the mark is absent.
func ExplainAllowed(setting *bool, clientMeta map[string]any) bool {
	return ExplainSetting(setting) && !ExplainMarkedOff(clientMeta)
}

// ExplainOn: the explanations are on, as wavesrv reads the setting and the client's meta now. A client that cannot be read
// counts as off: nothing is sent on a guess.
func ExplainOn() bool {
	setting := wconfig.GetWatcher().GetFullConfig().Settings.ReviewExplainPr
	if !ExplainSetting(setting) {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), clientReadTimeout)
	defer cancel()
	client, err := wstore.DBGetSingleton[*waveobj.Client](ctx)
	return err == nil && client != nil && ExplainAllowed(setting, client.Meta)
}
