// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/milestones"
	"github.com/wavetermdev/waveterm/pkg/molten/settingsmeta"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

func shellFile(t *testing.T, parts ...string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(append([]string{"..", "..", ".."}, parts...)...))
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// The ticket summaries' agreement promises that no file is sent: it never covers a diff. The explanations have their own
// setting and their own agreement, off until the developer says so.
func TestTheExplanationsHaveTheirOwnAgreement(t *testing.T) {
	t.Parallel()
	if ExplainConsentKey == milestones.SummariesConsentKey || ExplainSettingKey == wconfig.ConfigKey_CompanionTicketSummaries {
		t.Fatalf("the explanations share the ticket summaries' setting or agreement")
	}
	if ExplainSettingKey != wconfig.ConfigKey_ReviewExplainPr {
		t.Errorf("the setting key %q is not the config's %q", ExplainSettingKey, wconfig.ConfigKey_ReviewExplainPr)
	}
	now := float64(1767225600000)
	for name, c := range map[string]struct {
		setting bool
		meta    map[string]any
		want    bool
	}{
		"off":                                   {false, map[string]any{ExplainConsentKey: now}, false},
		"on and confirmed":                      {true, map[string]any{ExplainConsentKey: now}, true},
		"on by hand, never confirmed":           {true, map[string]any{}, false},
		"on, with no meta at all":               {true, nil, false},
		"on, confirmed with something else":     {true, map[string]any{ExplainConsentKey: true}, false},
		"on, the confirmation removed":          {true, map[string]any{ExplainConsentKey: nil}, false},
		"on, the confirmation zero":             {true, map[string]any{ExplainConsentKey: float64(0)}, false},
		"the summaries' agreement is not mine":  {true, map[string]any{milestones.SummariesConsentKey: now}, false},
		"the summaries on, mine off":            {false, map[string]any{milestones.SummariesConsentKey: now, ExplainConsentKey: now}, false},
		"on, confirmed with a negative moment":  {true, map[string]any{ExplainConsentKey: float64(-1)}, false},
		"on, the agreement under another key":   {true, map[string]any{"molten:explain": now}, false},
		"on, the agreement as a text":           {true, map[string]any{ExplainConsentKey: "1767225600000"}, false},
		"the summaries' key alone, setting off": {false, map[string]any{milestones.SummariesConsentKey: now}, false},
	} {
		if got := ExplainAgreed(c.setting, c.meta); got != c.want {
			t.Errorf("%s: agreed %v, want %v", name, got, c.want)
		}
	}
}

// The window writes the agreement under the key wavesrv reads, and the guard of the terminals holds the setting.
func TestTheWindowAndTheGuardsNameTheSameKeys(t *testing.T) {
	t.Parallel()
	catalog := shellFile(t, "frontend", "moltenterm-shell", "settings", "settings-catalog.ts")
	pair := regexp.MustCompile(`"` + regexp.QuoteMeta(ExplainSettingKey) + `":\s*"([^"]+)"`).FindStringSubmatch(catalog)
	if pair == nil || pair[1] != ExplainConsentKey {
		t.Errorf("the catalog's ConfirmConsentKeys does not map %s to %s: %v", ExplainSettingKey, ExplainConsentKey, pair)
	}
	if !regexp.MustCompile(`ConfirmOnKeys = new Set<string>\([^)]*"` + regexp.QuoteMeta(ExplainSettingKey) + `"`).MatchString(catalog) {
		t.Errorf("%s does not ask its confirmation", ExplainSettingKey)
	}
	guard := shellFile(t, "pkg", "wshrpc", "wshserver", "moltenterm_configguard.go")
	if !strings.Contains(guard, "wconfig.ConfigKey_ReviewExplainPr:") {
		t.Errorf("a terminal may set %s: the config guard does not hold it", ExplainSettingKey)
	}
}

// What the developer reads before turning it on says exactly what is sent, when and how often, in both languages, and the
// catalog's line for the setting says the agreement is not the summaries'.
func TestTheConfirmationSaysWhatIsSent(t *testing.T) {
	t.Parallel()
	entry, ok := settingsmeta.Lookup(ExplainSettingKey)
	if !ok || entry.Control != settingsmeta.ControlToggle || entry.Group != "Code review" {
		t.Fatalf("the catalog's entry: %+v", entry)
	}
	for code, words := range map[string][]string{
		"en": {"title, description and branch names of the pull request", "commit messages", "names of its changed files", "labels and first lines of its tickets", "titles of the other parts of those tickets", "changed lines", "what looks like a secret left out", "their names too", "10 times an hour", "40 times a day", "no tool", "Explain button", "for that pull request only"},
		"fr": {"titre, la description et les noms de branches de la pull request", "messages de commit", "noms de ses fichiers modifiés", "étiquettes et les premières lignes de ses tickets", "titres des autres parties de ces tickets", "lignes modifiées", "sans ce qui ressemble à un secret", "noms compris", "10 fois par heure", "40 fois par jour", "aucun outil", "bouton Expliquer", "cette seule pull request"},
	} {
		var locale struct {
			Settings struct {
				Items map[string]struct {
					Label       string `json:"label"`
					Description string `json:"description"`
					Confirm     string `json:"confirm"`
					ConfirmOn   string `json:"confirmOn"`
					Cancel      string `json:"confirmCancel"`
				} `json:"items"`
			} `json:"settings"`
		}
		if err := json.Unmarshal([]byte(shellFile(t, "frontend", "moltenterm-shell", "i18n", "locales", code+".json")), &locale); err != nil {
			t.Fatal(err)
		}
		item := locale.Settings.Items[ExplainSettingKey]
		if item.Label == "" || item.Description == "" || item.ConfirmOn == "" || item.Cancel == "" {
			t.Errorf("%s: the setting lacks words: %+v", code, item)
		}
		for _, want := range words {
			if !strings.Contains(item.Confirm, want) {
				t.Errorf("%s: the confirmation does not say %q:\n%s", code, want, item.Confirm)
			}
		}
	}
}

// The service wavesrv runs asks the explanations' agreement, not the ticket summaries': a developer who agreed to one
// sentence per ticket has not agreed to send a diff.
func TestTheLiveServiceAsksTheExplanationsAgreementNotTheSummaries(t *testing.T) {
	t.Parallel()
	got := reflect.ValueOf(Live().env.ExplainOn).Pointer()
	if got != reflect.ValueOf(ExplainOn).Pointer() {
		t.Errorf("the live service does not ask ExplainOn")
	}
	if got == reflect.ValueOf(milestones.SummariesOn).Pointer() {
		t.Errorf("the live service asks the ticket summaries' agreement")
	}
}

// The caps the confirmation states are the caps the service holds.
func TestTheConfirmationStatesTheRealCaps(t *testing.T) {
	t.Parallel()
	if maxRunsPerHour != 10 || maxRunsPerDay != 40 {
		t.Errorf("the caps are %d an hour and %d a day: the confirmation of both languages says 10 and 40", maxRunsPerHour, maxRunsPerDay)
	}
}
