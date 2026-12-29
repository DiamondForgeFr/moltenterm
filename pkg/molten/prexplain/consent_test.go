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

	"github.com/wavetermdev/waveterm/pkg/molten/metaguard"
	"github.com/wavetermdev/waveterm/pkg/molten/milestones"
	"github.com/wavetermdev/waveterm/pkg/molten/settingsmeta"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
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

func boolPtr(b bool) *bool {
	return &b
}

// #3140 AC-4: the explanations are on when the setting is unset and off only when the developer set it to false, and the
// setting is a pointer so that the two are told apart. It is their own setting, never the ticket summaries'.
func TestTheExplanationsAreOnUnlessTheDeveloperTurnedThemOff(t *testing.T) {
	t.Parallel()
	if ExplainSettingKey == wconfig.ConfigKey_CompanionTicketSummaries {
		t.Fatalf("the explanations share the ticket summaries' setting")
	}
	if ExplainSettingKey != wconfig.ConfigKey_ReviewExplainPr {
		t.Errorf("the setting key %q is not the config's %q", ExplainSettingKey, wconfig.ConfigKey_ReviewExplainPr)
	}
	for name, c := range map[string]struct {
		setting *bool
		want    bool
	}{
		"unset: on, and nothing was asked": {nil, true},
		"set on":                           {boolPtr(true), true},
		"set off: off, ahead and as a window opens": {boolPtr(false), false},
	} {
		if got := ExplainSetting(c.setting); got != c.want {
			t.Errorf("%s: on is %v, want %v", name, got, c.want)
		}
	}
	field, ok := reflect.TypeOf(wconfig.SettingsType{}).FieldByName("ReviewExplainPr")
	if !ok || field.Type != reflect.TypeOf((*bool)(nil)) {
		t.Errorf("ReviewExplainPr must be a *bool, so that an unset setting is not a false one: %v", field.Type)
	}
}

// #3140 review finding 1 and 5: a program that edits settings.json by hand (it deletes the line, writes true, or breaks the
// file so that it reads as unset) cannot turn the explanations back on over the developer's off, because his switch also
// leaves a mark in the client's meta. They are on only while the setting is not false and the mark is absent.
func TestTheDevelopersOffMarkHoldsWhateverTheSettingsFileSays(t *testing.T) {
	t.Parallel()
	mark := map[string]any{ExplainOffKey: float64(1767225600000)}
	for name, c := range map[string]struct {
		setting *bool
		meta    map[string]any
		want    bool
	}{
		"unset, no mark: on":                                  {nil, map[string]any{}, true},
		"unset, no meta at all: on":                           {nil, nil, true},
		"set on, no mark: on":                                 {boolPtr(true), map[string]any{}, true},
		"set off, no mark: off":                               {boolPtr(false), map[string]any{}, false},
		"the line deleted by hand, the mark stays: off":       {nil, mark, false},
		"true written by hand, the mark stays: off":           {boolPtr(true), mark, false},
		"the file does not parse and reads as unset: off":     {nil, mark, false},
		"set off and the mark: off":                           {boolPtr(false), mark, false},
		"the mark cleared (a deleted key): on":                {nil, map[string]any{ExplainOffKey: nil}, true},
		"another key of the client is not the mark":           {nil, map[string]any{"molten:explainpr": float64(1)}, true},
		"the summaries' agreement is not the mark either":     {nil, map[string]any{milestones.SummariesConsentKey: float64(1)}, true},
		"whatever the mark holds, it is there":                {nil, map[string]any{ExplainOffKey: true}, false},
		"the mark's value zero is still a mark":               {boolPtr(true), map[string]any{ExplainOffKey: float64(0)}, false},
		"the setting off and no mark, other client keys: off": {boolPtr(false), map[string]any{"molten:other": 1}, false},
	} {
		if got := ExplainAllowed(c.setting, c.meta); got != c.want {
			t.Errorf("%s: on is %v, want %v", name, got, c.want)
		}
	}
}

// #3140 review finding 1: the mark is a molten:* key of the client, which no terminal writes or clears; the window does.
func TestATerminalCannotWriteOrClearTheOffMark(t *testing.T) {
	t.Parallel()
	if !strings.HasPrefix(ExplainOffKey, "molten:") {
		t.Fatalf("%s is not a molten:* key: the guard of the client's meta would not hold it", ExplainOffKey)
	}
	client := waveobj.MakeORef(waveobj.OType_Client, "client")
	terminal := metaguard.Caller{Local: true, BlockId: "block-terminal", WorkspaceId: "ws-own"}
	for name, caller := range map[string]metaguard.Caller{
		"a local terminal":               terminal,
		"a terminal without a workspace": {Local: true, BlockId: "block-terminal"},
		"a terminal with no block":       {Local: true},
		"a remote or forged caller":      {},
	} {
		for what, meta := range map[string]waveobj.MetaMapType{
			"writes the mark":     {ExplainOffKey: float64(1767225600000)},
			"clears the mark":     {ExplainOffKey: nil},
			"hides it in a batch": {"bg": "red", ExplainOffKey: nil},
		} {
			if err := metaguard.CheckWrite(caller, client, meta); err == nil {
				t.Errorf("%s %s on the client: not refused", name, what)
			}
		}
	}
	for what, meta := range map[string]waveobj.MetaMapType{
		"the window turns the switch off": {ExplainOffKey: float64(1767225600000)},
		"the window turns the switch on":  {ExplainOffKey: nil},
	} {
		if err := metaguard.CheckWrite(metaguard.Caller{Trusted: true}, client, meta); err != nil {
			t.Errorf("%s: refused: %v", what, err)
		}
	}
}

// #3140 review finding 1: the window writes the mark under the key wavesrv reads, and its switch writes the mark before the
// setting when it turns off and clears it after the setting when it turns on.
func TestTheWindowWritesTheOffMarkWhereWavesrvReadsIt(t *testing.T) {
	t.Parallel()
	source := shellFile(t, "frontend", "moltenterm-shell", "settings", "explain-switch.ts")
	pair := regexp.MustCompile(`ExplainOffMetaKey\s*=\s*"([^"]+)"`).FindStringSubmatch(source)
	if pair == nil || pair[1] != ExplainOffKey {
		t.Errorf("the window's key for the mark is %v, wavesrv reads %s", pair, ExplainOffKey)
	}
	keyOfSetting := regexp.MustCompile(`ExplainSettingKey\s*=\s*"([^"]+)"`).FindStringSubmatch(source)
	if keyOfSetting == nil || keyOfSetting[1] != ExplainSettingKey {
		t.Errorf("the window's key for the setting is %v, wavesrv reads %s", keyOfSetting, ExplainSettingKey)
	}
}

// #3140 AC-4, AC-9: the window asks no confirmation for the setting and writes no agreement, the three other settings keep
// theirs, and the guard of the terminals holds the key: no program writes it, on or off.
func TestTheWindowAsksNothingAndTheGuardStillHoldsTheKey(t *testing.T) {
	t.Parallel()
	catalog := shellFile(t, "frontend", "moltenterm-shell", "settings", "settings-catalog.ts")
	confirmOn := regexp.MustCompile(`ConfirmOnKeys = new Set<string>\(\[([^\]]*)\]`).FindStringSubmatch(catalog)
	if confirmOn == nil {
		t.Fatalf("the catalog's ConfirmOnKeys was not found")
	}
	if strings.Contains(confirmOn[1], ExplainSettingKey) {
		t.Errorf("%s still asks its confirmation: %s", ExplainSettingKey, confirmOn[1])
	}
	for _, key := range []string{"boss:autoapprove", "companion:ticketsummaries", "review:securityfix"} {
		if !strings.Contains(confirmOn[1], key) {
			t.Errorf("%s no longer asks its confirmation", key)
		}
	}
	consent := regexp.MustCompile(`ConfirmConsentKeys: Record<string, string> = \{([^}]*)\}`).FindStringSubmatch(catalog)
	if consent == nil {
		t.Fatalf("the catalog's ConfirmConsentKeys was not found")
	}
	if strings.Contains(consent[1], ExplainSettingKey) || strings.Contains(consent[1], "molten:explainpr") {
		t.Errorf("%s still records an agreement: %s", ExplainSettingKey, consent[1])
	}
	guard := shellFile(t, "pkg", "wshrpc", "wshserver", "moltenterm_configguard.go")
	if !strings.Contains(guard, "wconfig.ConfigKey_ReviewExplainPr:") {
		t.Errorf("a terminal may set %s: the config guard does not hold it", ExplainSettingKey)
	}
	entry, ok := settingsmeta.Lookup(ExplainSettingKey)
	if !ok || entry.Control != settingsmeta.ControlToggle || entry.Group != "Code review" || entry.Default != true {
		t.Errorf("the catalog's entry is a toggle of Code review that starts on: %+v", entry)
	}
}

// #3140 AC-5: what the developer reads in the setting says exactly what is sent, when and how often, in both languages, and
// nothing of it still asks for an agreement. The byline's tip says what was sent, the titles of the other parts and the files
// left out included, and in a sentence of its own, shown only while the explanations are on, where to turn it off; a French
// text keeps a no-break space before its colons.
func TestTheSettingAndTheBylineSayWhatIsSentWhenAndHowOften(t *testing.T) {
	t.Parallel()
	for code, c := range map[string]struct {
		description []string
		tip         []string
		turnOff     string
	}{
		"en": {
			description: []string{"As soon as a pull request is ready to merge", "or when its Validate window opens", "title, description and branch names of the pull request", "commit messages", "names of its changed files", "labels and first lines of its tickets", "titles of the other parts of those tickets", "changed lines", "what looks like a secret left out", "their names too", "10 times an hour", "40 times a day", "no tool", "from a fork is written only when its window opens", "Explain button"},
			tip:         []string{"Sent to your coding agent", "no tool", "title, description and branch names of the pull request", "commit messages", "names of its changed files", "first lines of its tickets", "titles of the other parts of those tickets", "changed lines", "what looks like a secret and the files that usually hold secrets left out"},
			turnOff:     "Settings › Agents › Code review",
		},
		"fr": {
			description: []string{"Dès qu'une pull request est prête à fusionner", "ou quand sa fenêtre Valider s'ouvre", "titre, la description et les noms de branches de la pull request", "messages de commit", "noms de ses fichiers modifiés", "étiquettes et les premières lignes de ses tickets", "titres des autres parties de ces tickets", "lignes modifiées", "sans ce qui ressemble à un secret", "noms compris", "10 fois par heure", "40 fois par jour", "aucun outil", "d'un fork n'est écrite qu'à l'ouverture de sa fenêtre", "bouton Expliquer"},
			tip:         []string{"Envoyé à votre agent de code", "aucun outil", "titre, la description et les noms de branches de la pull request", "messages de commit", "noms de ses fichiers modifiés", "premières lignes de ses tickets", "titres des autres parties de ces tickets", "lignes modifiées", "sans ce qui ressemble à un secret ni les fichiers qui en contiennent d'ordinaire"},
			turnOff:     "Réglages › Agents › Revue de code",
		},
	} {
		var locale struct {
			Settings struct {
				Items map[string]map[string]any `json:"items"`
			} `json:"settings"`
			Review struct {
				Validate map[string]any `json:"validate"`
			} `json:"review"`
		}
		if err := json.Unmarshal([]byte(shellFile(t, "frontend", "moltenterm-shell", "i18n", "locales", code+".json")), &locale); err != nil {
			t.Fatal(err)
		}
		item := locale.Settings.Items[ExplainSettingKey]
		if label, _ := item["label"].(string); label == "" {
			t.Errorf("%s: the setting has no label", code)
		}
		for _, part := range []string{"confirm", "confirmOn", "confirmCancel"} {
			if _, still := item[part]; still {
				t.Errorf("%s: the setting still has %s, a question nobody asks any more", code, part)
			}
		}
		description, _ := item["description"].(string)
		for _, want := range c.description {
			if !strings.Contains(description, want) {
				t.Errorf("%s: the description does not say %q:\n%s", code, want, description)
			}
		}
		tip, _ := locale.Review.Validate["bylineTip"].(string)
		for _, want := range c.tip {
			if !strings.Contains(tip, want) {
				t.Errorf("%s: the byline's tip does not say %q:\n%s", code, want, tip)
			}
		}
		turnOff, _ := locale.Review.Validate["bylineTipOff"].(string)
		if !strings.Contains(turnOff, c.turnOff) || strings.Contains(tip, c.turnOff) {
			t.Errorf("%s: where to turn it off belongs in a sentence of its own, shown only while it is on:\n%s\n%s", code, tip, turnOff)
		}
		if code == "fr" {
			for name, text := range map[string]string{"description": description, "tip": tip, "turn off": turnOff} {
				if !strings.Contains(text, "\u00a0:") || strings.Contains(text, " :") {
					t.Errorf("fr: the %s must keep a no-break space before each colon:\n%s", name, text)
				}
			}
		}
	}
}

// The service wavesrv runs asks the explanations' own setting, not the ticket summaries': a developer who agreed to one
// sentence per ticket has not agreed to send a diff.
func TestTheLiveServiceAsksTheExplanationsSettingNotTheSummaries(t *testing.T) {
	t.Parallel()
	got := reflect.ValueOf(Live().env.ExplainOn).Pointer()
	if got != reflect.ValueOf(ExplainOn).Pointer() {
		t.Errorf("the live service does not ask ExplainOn")
	}
	if got == reflect.ValueOf(milestones.SummariesOn).Pointer() {
		t.Errorf("the live service asks the ticket summaries' agreement")
	}
}

// The caps the setting states are the caps the service holds.
func TestTheSettingStatesTheRealCaps(t *testing.T) {
	t.Parallel()
	if maxRunsPerHour != 10 || maxRunsPerDay != 40 {
		t.Errorf("the caps are %d an hour and %d a day: the setting of both languages says 10 and 40", maxRunsPerHour, maxRunsPerDay)
	}
}
