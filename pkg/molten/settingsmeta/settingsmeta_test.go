// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package settingsmeta

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

func settingsKeys() []string {
	var keys []string
	t := reflect.TypeOf(wconfig.SettingsType{})
	for i := 0; i < t.NumField(); i++ {
		name := strings.Split(t.Field(i).Tag.Get("json"), ",")[0]
		if name != "" && name != "-" {
			keys = append(keys, name)
		}
	}
	return keys
}

// cmd/generateschema drops these from the schema (moltentermIsAISettingKey), so the screen never sees them.
func isAIKey(key string) bool {
	return strings.HasPrefix(key, "ai:") || strings.HasPrefix(key, "waveai:") || key == "app:hideaibutton"
}

func TestEverySettingIsMapped(t *testing.T) {
	for _, key := range settingsKeys() {
		if isAIKey(key) {
			continue
		}
		if _, ok := Lookup(key); !ok {
			t.Errorf("settings key %s has no entry: give it a section (or Hidden) in settingsmeta.go", key)
		}
	}
}

func TestEveryEntryIsASetting(t *testing.T) {
	keys := settingsKeys()
	seen := map[string]bool{}
	for _, s := range All() {
		if seen[s.Key] {
			t.Errorf("%s is listed twice", s.Key)
		}
		seen[s.Key] = true
		if !slices.Contains(keys, s.Key) {
			t.Errorf("%s is not a key of wconfig.SettingsType", s.Key)
		}
	}
}

func TestEntriesAreComplete(t *testing.T) {
	for _, s := range All() {
		if s.Hidden {
			continue
		}
		if !slices.Contains(Sections, s.Section) {
			t.Errorf("%s: unknown section %q", s.Key, s.Section)
		}
		if !slices.Contains(Controls, s.Control) {
			t.Errorf("%s: unknown control %q", s.Key, s.Control)
		}
		if s.Label == "" || s.Description == "" || s.Group == "" {
			t.Errorf("%s: a shown setting needs a group, a label and a description", s.Key)
		}
		if strings.Contains(s.Description, "\n") || len(s.Description) > 110 {
			t.Errorf("%s: the description must fit one line (%d characters)", s.Key, len(s.Description))
		}
		if (s.Control == ControlSelect || s.Control == ControlMulti) && len(s.Options) == 0 && s.OptionsFrom == "" {
			t.Errorf("%s: a %s needs options", s.Key, s.Control)
		}
		if (s.Control == ControlNumber || s.Control == ControlSlider) && s.Range == nil {
			t.Errorf("%s: a %s needs a range", s.Key, s.Control)
		}
	}
}

// The developer who lets the fix start on its own is told where the advisory ids are looked up (GitHub's and OSV's databases),
// in the setting's own line and, in full, in the confirmation they read before turning it on, in both languages.
func TestTheSecurityFixSettingSaysWhereTheIdsAreLookedUp(t *testing.T) {
	entry, ok := Lookup("review:securityfix")
	if !ok || !strings.Contains(entry.Description, "GitHub") || !strings.Contains(entry.Description, "OSV") {
		t.Fatalf("the catalog's line names the databases: %+v", entry)
	}
	for _, code := range []string{"en", "fr"} {
		raw, err := os.ReadFile(filepath.Join("..", "..", "..", "frontend", "moltenterm-shell", "i18n", "locales", code+".json"))
		if err != nil {
			t.Fatal(err)
		}
		var locale struct {
			Settings struct {
				Items map[string]struct {
					Description string `json:"description"`
					Confirm     string `json:"confirm"`
				} `json:"items"`
			} `json:"settings"`
		}
		if err := json.Unmarshal(raw, &locale); err != nil {
			t.Fatal(err)
		}
		item := locale.Settings.Items["review:securityfix"]
		for name, text := range map[string]string{"description": item.Description, "confirm": item.Confirm} {
			if !strings.Contains(text, "GitHub") || !strings.Contains(text, "OSV") {
				t.Errorf("%s %s does not say that the ids are looked up on GitHub and OSV: %q", code, name, text)
			}
		}
		if len(item.Description) == 0 {
			t.Errorf("%s: the setting has a description", code)
		}
	}
}

// The setting that has the agent explain a pull request by itself says what the window says, in the catalog, in the key's own
// description and in the schema both are written into: "automatically", that what looks like a secret is left out, when it
// is written, how often, and that it is on while unset (#3140).
func TestTheExplainSettingSaysWhatTheWindowSays(t *testing.T) {
	entry, ok := Lookup("review:explainpr")
	if !ok {
		t.Fatalf("review:explainpr has no entry")
	}
	field, ok := reflect.TypeOf(wconfig.SettingsType{}).FieldByName("ReviewExplainPr")
	if !ok {
		t.Fatalf("wconfig.SettingsType has no ReviewExplainPr")
	}
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "schema", "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	var schema struct {
		Defs struct {
			Settings struct {
				Properties map[string]struct {
					Description string `json:"description"`
					Meta        struct {
						Label       string `json:"label"`
						Description string `json:"description"`
						Default     any    `json:"default"`
					} `json:"x-moltenterm"`
				} `json:"properties"`
			} `json:"SettingsType"`
		} `json:"$defs"`
	}
	if err := json.Unmarshal(raw, &schema); err != nil {
		t.Fatal(err)
	}
	property := schema.Defs.Settings.Properties["review:explainpr"]
	if entry.Default != true || property.Meta.Default != true {
		t.Errorf("the setting does not start on: catalog %v, schema %v", entry.Default, property.Meta.Default)
	}
	if field.Type != reflect.TypeOf((*bool)(nil)) {
		t.Errorf("an unset setting must be told from a false one: %v", field.Type)
	}
	if entry.Label != "Explain pull requests automatically" {
		t.Errorf("the label is not the window's: %q", entry.Label)
	}
	if property.Meta.Label != entry.Label || property.Meta.Description != entry.Description {
		t.Errorf("the schema is not generated from the catalog: run task build:schema (%+v)", property.Meta)
	}
	if !strings.Contains(entry.Description, "what looks like a secret left out") {
		t.Errorf("the catalog's line does not say a secret is left out: %q", entry.Description)
	}
	tagged := field.Tag.Get("jsonschema_description")
	if property.Description != tagged {
		t.Errorf("the schema is not generated from the key's description: run task build:schema")
	}
	for _, word := range []string{"what looks like a secret left out", "branch names", "names of its changed files", "labels", "as soon as the pull request is ready to merge or when its Validate window opens", "10 times an hour and 40 times a day", "On when unset", "a click on Explain"} {
		if !strings.Contains(tagged, word) {
			t.Errorf("the key's description does not say %q: %q", word, tagged)
		}
	}
}

func TestOrderFollowsTheList(t *testing.T) {
	all := All()
	for i, s := range all {
		if s.Order != i {
			t.Fatalf("%s has order %d, want %d", s.Key, s.Order, i)
		}
	}
}

// #2180: the number of visible panels "Do the same in every view" stores is a setting of the 360 view's group, so the
// developer can change it, or empty it, where the 360 view setting is.
func TestView360PlacesIsShownWithTheView360Setting(t *testing.T) {
	view, ok := Lookup("moltenterm:view360")
	if !ok {
		t.Fatalf("moltenterm:view360 has no entry")
	}
	places, ok := Lookup("moltenterm:view360places")
	if !ok || places.Hidden {
		t.Fatalf("moltenterm:view360places must be a shown setting")
	}
	if places.Section != view.Section || places.Group != view.Group {
		t.Errorf("moltenterm:view360places is in %s/%q, want %s/%q", places.Section, places.Group, view.Section, view.Group)
	}
	if places.Control != ControlSelect || places.UnsetLabel == "" {
		t.Errorf("moltenterm:view360places must be a select that can be empty, got %q %q", places.Control, places.UnsetLabel)
	}
	var values []string
	for _, o := range places.Options {
		values = append(values, o.Value)
	}
	if !slices.Equal(values, []string{"1", "2", "3"}) {
		t.Errorf("moltenterm:view360places offers %v, want 1, 2 and 3", values)
	}
	if places.Order != view.Order+1 {
		t.Errorf("moltenterm:view360places comes at %d, want right after the 360 view setting (%d)", places.Order, view.Order)
	}
}

func TestBossNameDefaultsToBrokk(t *testing.T) {
	s, ok := Lookup("boss:name")
	if !ok {
		t.Fatalf("boss:name has no entry")
	}
	if s.Default != "Brokk" {
		t.Errorf("boss:name defaults to %v, want Brokk", s.Default)
	}
}

// The table "Quand Brokk vient me chercher" (FR-BOSS-009, AC4, #2003) draws these keys: none stays hidden, and each
// carries the default the visit model falls back to (frontend/moltenterm-shell/boss/brokk-visit-events.ts).
func TestBrokkVisitKeysAreShown(t *testing.T) {
	defaults := map[string]any{
		"boss:visitsecurity": "vient",
		"boss:visitblocked":  "vient",
		"boss:visiterror":    "badge",
		"boss:visitci":       "badge",
		"boss:visitready":    "badge",
		"boss:visitfinished": "badge",
		"boss:visitdownload": "badge",
		"boss:visitupdate":   "badge",
		"boss:visitusage":    "rien",
		"boss:blockedmin":    5,
		"boss:quiet":         true,
		"boss:quietfrom":     "22:00",
		"boss:quietto":       "08:00",
	}
	for key, want := range defaults {
		s, ok := Lookup(key)
		if !ok || s.Hidden {
			t.Errorf("%s must be a shown setting", key)
			continue
		}
		if s.Section != SectionBoss || s.Group != BrokkTableGroup {
			t.Errorf("%s is in %s/%q, want the Brokk section's table", key, s.Section, s.Group)
		}
		if s.Default != want {
			t.Errorf("%s defaults to %v, want %v", key, s.Default, want)
		}
	}
	if s, ok := Lookup("boss:nevercome"); !ok || s.Hidden {
		t.Errorf("boss:nevercome must be a shown setting")
	}
}

// FR-BOSS-015 (#2941): Brokk's tips are a switch of their own, on by default, in the Avatar group right after Proximity.
func TestBrokkTipsIsASwitchOnByDefault(t *testing.T) {
	s, ok := Lookup("boss:tips")
	if !ok || s.Hidden {
		t.Fatalf("boss:tips must be a shown setting")
	}
	if s.Section != SectionBoss || s.Group != "Avatar" {
		t.Errorf("boss:tips is in %s/%q, want the Brokk section's Avatar group", s.Section, s.Group)
	}
	if s.Control != ControlToggle {
		t.Errorf("boss:tips is a %s, want a toggle", s.Control)
	}
	if s.Default != true {
		t.Errorf("boss:tips defaults to %v, want true", s.Default)
	}
	proximity, ok := Lookup("boss:proximity")
	if !ok {
		t.Fatalf("boss:proximity has no entry")
	}
	if s.Order != proximity.Order+1 {
		t.Errorf("boss:tips comes at %d, want right after Proximity (%d)", s.Order, proximity.Order)
	}
}

// FR-CONV-002 (#3069): the conversation view is hidden behind a switch that is off until the view is built.
func TestConversationPreviewIsASwitchOffByDefault(t *testing.T) {
	s, ok := Lookup("conversation:preview")
	if !ok || s.Hidden {
		t.Fatalf("conversation:preview must be a shown setting")
	}
	if s.Section != SectionAgents || s.Group != "Companion" {
		t.Errorf("conversation:preview is in %s/%q, want the Agents section's Companion group", s.Section, s.Group)
	}
	if s.Control != ControlToggle {
		t.Errorf("conversation:preview is a %s, want a toggle", s.Control)
	}
	if s.Default != nil {
		t.Errorf("conversation:preview defaults to %v, want off when unset", s.Default)
	}
	// #3158: one writes to the agent from the view.
	if strings.Contains(strings.ToLower(s.Description), "read-only") {
		t.Errorf("conversation:preview says %q, but one writes to the agent from the view", s.Description)
	}
}

// FR-CONV-001 (#3068): the agents that open as a conversation are a list the developer ticks, empty (the terminal) when
// unset, next to the preview's switch.
func TestAgentsOpeningAsAConversationAreAListEmptyByDefault(t *testing.T) {
	s, ok := Lookup("agent:conversation")
	if !ok || s.Hidden {
		t.Fatalf("agent:conversation must be a shown setting")
	}
	if s.Section != SectionAgents || s.Group != "Companion" {
		t.Errorf("agent:conversation is in %s/%q, want the Agents section's Companion group", s.Section, s.Group)
	}
	if s.Control != ControlMulti || s.Inverted {
		t.Errorf("agent:conversation is a %s (inverted %v), want a multi that ticks the agents that open as a conversation", s.Control, s.Inverted)
	}
	if s.Default != nil {
		t.Errorf("agent:conversation defaults to %v, want empty when unset: the terminal stays the default", s.Default)
	}
	if len(s.Options) != 1 || s.Options[0].Value != "claude" {
		t.Errorf("agent:conversation offers %+v, want the agents whose session the view reads (claude)", s.Options)
	}
}

// FR-BOSS-009, AC75 (#2203): Brokk's proximity is a choice on a scale that 1.1.0 extends, never a switch.
func TestBrokkProximityIsAChoiceThatCanGrow(t *testing.T) {
	s, ok := Lookup("boss:proximity")
	if !ok || s.Hidden {
		t.Fatalf("boss:proximity must be a shown setting")
	}
	if s.Section != SectionBoss || s.Group != "Avatar" {
		t.Errorf("boss:proximity is in %s/%q, want the Brokk section's Avatar group", s.Section, s.Group)
	}
	if s.Control != ControlSelect {
		t.Errorf("boss:proximity is a %s, want a select: 1.1.0 adds Close and Partner", s.Control)
	}
	if s.Default != "colleague" {
		t.Errorf("boss:proximity defaults to %v, want colleague", s.Default)
	}
	var values []string
	for _, option := range s.Options {
		values = append(values, option.Value)
	}
	if strings.Join(values, ",") != "discreet,colleague" {
		t.Errorf("boss:proximity offers %v, want discreet then colleague", values)
	}
	if v, ok := Lookup("boss:visitfinished"); !ok || !strings.Contains(v.Description, "never brings him") {
		t.Errorf("boss:visitfinished must say that a finished agent never brings him")
	}
}
