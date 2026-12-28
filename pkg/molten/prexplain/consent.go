// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

// ExplainSettingKey is the setting, Settings › Agents › Code review. Must match wconfig.ConfigKey_ReviewExplainPr.
//
// The explanations are on when the setting is unset and off only when it says false (#3140, FR-REV-039): the developer
// is asked nothing, and turning it off is one click on the setting. It is their own setting, never the ticket summaries':
// those promise that no file is sent, which cannot cover the changed lines of a pull request. A terminal cannot set it
// (pkg/wshrpc/wshserver configguard), so no agent turns it on over a developer's off, or off to hide what it spent. When
// it is off nothing is written by itself, ahead or as a window opens; the developer's click on "Explain" still writes one
// explanation for its pull request.
const ExplainSettingKey = "review:explainpr"

// ExplainSetting: whether the setting, as the developer left it, lets the explanations be written by themselves. Unset is
// on; only an explicit false is off.
func ExplainSetting(setting *bool) bool {
	return setting == nil || *setting
}

// ExplainOn: the explanations are on, as wavesrv reads the setting now.
func ExplainOn() bool {
	return ExplainSetting(wconfig.GetWatcher().GetFullConfig().Settings.ReviewExplainPr)
}
