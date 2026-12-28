// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wconfig

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/wavebase"
)

func readSettingsWith(t *testing.T, content string) FullConfigType {
	t.Helper()
	configDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(configDir, "settings.json"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	previous := wavebase.ConfigHome_VarCache
	wavebase.ConfigHome_VarCache = configDir
	t.Cleanup(func() { wavebase.ConfigHome_VarCache = previous })
	return ReadFullConfig()
}

// The explanations' setting reads as unset, which is on (#3140), whenever the file does not say false: a deleted line, and a
// settings.json that no longer parses, in which a developer's false is lost with the rest. What keeps their off then is the
// mark in the client's meta (pkg/molten/prexplain ExplainOffKey), and this test is why it must.
func TestAnUnreadableSettingsFileReadsTheExplanationsAsUnset(t *testing.T) {
	off := readSettingsWith(t, `{"review:explainpr": false, "term:fontsize": 13}`)
	if off.Settings.ReviewExplainPr == nil || *off.Settings.ReviewExplainPr {
		t.Fatalf("a settings.json that says false must read false: %v", off.Settings.ReviewExplainPr)
	}
	deleted := readSettingsWith(t, `{"term:fontsize": 13}`)
	if deleted.Settings.ReviewExplainPr != nil {
		t.Errorf("the deleted line must read as unset: %v", *deleted.Settings.ReviewExplainPr)
	}
	broken := readSettingsWith(t, `{"review:explainpr": false, "term:fontsize": 13,`)
	if broken.Settings.ReviewExplainPr != nil {
		t.Errorf("a file that does not parse reads as unset, not as its false: %v", *broken.Settings.ReviewExplainPr)
	}
	if len(broken.ConfigErrors) == 0 {
		t.Errorf("a file that does not parse must be reported")
	}
}
