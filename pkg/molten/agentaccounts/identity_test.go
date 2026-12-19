// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"slices"
	"testing"
)

func colorsOf(accounts []Account) []string {
	rtn := make([]string, len(accounts))
	for i, a := range accounts {
		rtn[i] = a.Color
	}
	return rtn
}

func TestThePaletteHasEightColoursAndEightIcons(t *testing.T) {
	t.Parallel()
	if got := Colors(); len(got) != 8 || got[0] != "1" || got[7] != "8" {
		t.Errorf("colours: %v", got)
	}
	for _, ok := range []string{"1", "5", "8"} {
		if !ValidColor(ok) {
			t.Errorf("%q is a colour of the palette", ok)
		}
	}
	for _, bad := range []string{"", "0", "9", "#ff0000", "orange", "01", "1 "} {
		if ValidColor(bad) {
			t.Errorf("%q is no colour of the palette: no free colour can be typed", bad)
		}
	}
	if len(Icons) != 8 || !ValidIcon("briefcase") || ValidIcon("") || ValidIcon("skull") {
		t.Errorf("icons: %v", Icons)
	}
}

func TestALabelHasOneToThreeCharactersAndKeepsItsCase(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{"W": "W", " Lab ": "Lab", "ÉCO": "ÉCO", "p": "p", "日本語": "日本語"} {
		got, err := CleanLabel(in)
		if err != nil || got != want {
			t.Errorf("CleanLabel(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "   ", "ABCD", "a\tb", "\x00"} {
		if got, err := CleanLabel(bad); err == nil {
			t.Errorf("CleanLabel(%q) = %q: refused expected", bad, got)
		}
	}
	for in, want := range map[string]string{"Work": "W", " perso": "P", "édith": "É", "": "?"} {
		if got := DefaultLabel(in); got != want {
			t.Errorf("DefaultLabel(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestTheDefaultColourIsTheFirstNoOtherAccountOfTheAgentUses(t *testing.T) {
	t.Parallel()
	if got := DefaultColor(nil); got != "1" {
		t.Errorf("none used: %q", got)
	}
	if got := DefaultColor([]string{"1", "3"}); got != "2" {
		t.Errorf("colour 2 is free: %q", got)
	}
	if got := DefaultColor([]string{"1", "2", "3", "4", "5", "6", "7"}); got != "8" {
		t.Errorf("only 8 is free: %q", got)
	}
	// All eight taken: the least used, first in palette order.
	all := []string{"1", "2", "3", "4", "5", "6", "7", "8"}
	if got := DefaultColor(all); got != "1" {
		t.Errorf("all taken once: %q", got)
	}
	if got := DefaultColor(append(slices.Clone(all), "1", "2", "4")); got != "3" {
		t.Errorf("3 is the least used, first of the palette: %q", got)
	}
}

func TestEachAgentHasItsOwnOrderOfDefaultColours(t *testing.T) {
	t.Parallel()
	got := ResolveIdentities([]Account{
		{Id: "a", Agent: "claude", Name: "Personal"},
		{Id: "b", Agent: "claude", Name: "Work"},
		{Id: "c", Agent: "kimi", Name: "Personal"},
		{Id: "d", Agent: "claude", Name: "Client"},
		{Id: "e", Agent: "kimi", Name: "lab"},
	})
	if want := []string{"1", "2", "1", "3", "2"}; !slices.Equal(colorsOf(got), want) {
		t.Errorf("colours %v, want %v", colorsOf(got), want)
	}
	if got[4].Label != "L" || got[0].Label != "P" {
		t.Errorf("labels: %+v", got)
	}
}

func TestAnExplicitIdentityWinsAndAValueThatIsNoneReadsAsTheDefault(t *testing.T) {
	t.Parallel()
	got := ResolveIdentities([]Account{
		{Id: "a", Agent: "claude", Name: "Personal", Color: "2", Label: "me", Icon: "house"},
		{Id: "b", Agent: "claude", Name: "Work"},
		{Id: "c", Agent: "claude", Name: "Hand", Color: "#ff7c0d", Label: "TOOLONG", Icon: "skull"},
	})
	if got[0].Color != "2" || got[0].Label != "me" || got[0].Icon != "house" {
		t.Errorf("explicit: %+v", got[0])
	}
	if got[1].Color != "1" {
		t.Errorf("Work takes the first colour Personal does not: %+v", got[1])
	}
	if got[2].Color != "3" || got[2].Label != "H" || got[2].Icon != "" {
		t.Errorf("a typed colour, a long label and an unknown icon are not used: %+v", got[2])
	}
}

func TestMaterializeWritesTheShownColourOfTheAccountsThatLackOne(t *testing.T) {
	t.Parallel()
	env := Env{Home: "/home/dev"}
	entries := []Account{
		{Id: "a", Agent: "claude", Name: "Personal"},
		{Id: "b", Agent: "claude", Name: "Work", Folder: "/home/dev/.claude-work"},
		{Id: "x", Agent: "codex", Name: "Other"},
		{Id: "bad id", Agent: "claude", Name: "Hand edited", Folder: "relative"},
	}
	got := MaterializeIdentities(entries, env, "claude")
	if got[0].Color != "1" || got[0].Label != "P" || got[1].Color != "2" || got[1].Label != "W" {
		t.Errorf("claude: %+v", got)
	}
	if got[2].Color != "" || got[3].Color != "" {
		t.Errorf("another agent's entry and an entry that is not used stay as written: %+v", got)
	}
	if entries[0].Color != "" {
		t.Errorf("the caller's list was changed: %+v", entries)
	}
}

func TestAddWithoutIdentityGivesTheFirstFreeColourAndTheInitial(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	res, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "work", DefaultName: "Personal"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Default == nil || res.Default.Color != "1" || res.Default.Label != "P" {
		t.Errorf("the default folder's account: %+v", res.Default)
	}
	if res.Account.Color != "2" || res.Account.Label != "W" || res.Account.Icon != "" {
		t.Errorf("the new account: %+v", res.Account)
	}
	if len(f.entries) != 2 || f.entries[0].Color != "1" || f.entries[0].Label != "P" || f.entries[1].Color != "2" {
		t.Errorf("the default folder's account keeps its identity in its own entry: %+v", f.entries)
	}
	again, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Client"})
	if err != nil {
		t.Fatal(err)
	}
	if again.Account.Color != "3" {
		t.Errorf("the next free colour: %+v", again.Account)
	}
	other, err := f.svc.Add(context.Background(), AddRequest{Agent: "codex", Name: "Personal", DefaultName: "Usual"})
	if err != nil {
		t.Fatal(err)
	}
	if other.Default.Color != "1" || other.Account.Color != "2" {
		t.Errorf("each agent has its own order: %+v %+v", other.Default, other.Account)
	}
}

func TestAddKeepsTheIdentityTheRequestNames(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	res, err := f.svc.Add(context.Background(), AddRequest{
		Agent: "claude", Name: "Work", DefaultName: "Personal",
		Color: "5", Label: "Wk", Icon: "briefcase", DefaultColor: "3", DefaultLabel: "me",
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Account.Color != "5" || res.Account.Label != "Wk" || res.Account.Icon != "briefcase" {
		t.Errorf("new account: %+v", res.Account)
	}
	if res.Default.Color != "3" || res.Default.Label != "me" {
		t.Errorf("default account: %+v", res.Default)
	}
	for _, bad := range []AddRequest{
		{Agent: "claude", Name: "A", Color: "#ff7c0d"},
		{Agent: "claude", Name: "B", Color: "9"},
		{Agent: "claude", Name: "C", Label: "ABCD"},
		{Agent: "claude", Name: "D", Icon: "skull"},
	} {
		_, err := f.svc.Add(context.Background(), bad)
		if err == nil {
			t.Errorf("accepted %+v", bad)
			continue
		}
		if code := codeOf(t, err); code != "accounts.badColor" && code != "accounts.badLabel" && code != "accounts.badIcon" {
			t.Errorf("%+v: code %q", bad, code)
		}
	}
}

func TestAddWritesTheColoursAnEarlierAccountHadOnlyByDefault(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	if _, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Client"}); err != nil {
		t.Fatal(err)
	}
	if got := colorsOf(f.entries); !slices.Equal(got, []string{"1", "2", "3"}) {
		t.Errorf("stored colours %v", got)
	}
}

func TestRemovingAnAccountLeavesTheOthersTheirColour(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	if _, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Work", DefaultName: "Personal"}); err != nil {
		t.Fatal(err)
	}
	client, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Client"})
	if err != nil {
		t.Fatal(err)
	}
	// An account made before accounts had an identity: no colour stored.
	f.entries[2].Color, f.entries[2].Label = "", ""
	if _, err := f.svc.Remove(context.Background(), RemoveRequest{Id: f.entries[1].Id}); err != nil {
		t.Fatal(err)
	}
	if len(f.entries) != 2 || f.entries[1].Id != client.Account.Id || f.entries[1].Color != "3" || f.entries[1].Label != "C" {
		t.Errorf("Client keeps colour 3 once Work is gone: %+v", f.entries)
	}
	lab, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Lab"})
	if err != nil {
		t.Fatal(err)
	}
	if lab.Account.Color != "2" {
		t.Errorf("colour 2 is free again: %+v", lab.Account)
	}
}

func TestTheListShowsTheEffectiveIdentityOfEveryAccount(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.entries[1].Color, f.entries[1].Label, f.entries[1].Icon = "4", "PRO", "star"
	list, err := f.svc.List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Accounts) != 2 {
		t.Fatalf("%+v", list.Accounts)
	}
	if a := list.Accounts[0]; a.Color != "1" || a.Label != "P" || a.Icon != "" {
		t.Errorf("an entry with no identity reads as its default: %+v", a)
	}
	if a := list.Accounts[1]; a.Color != "4" || a.Label != "PRO" || a.Icon != "star" {
		t.Errorf("an entry with an identity: %+v", a)
	}
	if len(f.entries[0].Color) != 0 {
		t.Errorf("a read rewrote the file: %+v", f.entries)
	}
}

func TestSetIdentityChangesTheTagAndNothingElse(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	perso, pro := f.twoClaudeAccounts()
	info, err := f.svc.SetIdentity(context.Background(), IdentityRequest{Id: pro.Id, Color: "6", Label: "Wk", Icon: "briefcase"})
	if err != nil {
		t.Fatal(err)
	}
	if info.Color != "6" || info.Label != "Wk" || info.Icon != "briefcase" || info.Name != "Pro" || info.Id != pro.Id {
		t.Errorf("got %+v", info)
	}
	if f.entries[1].Name != "Pro" || f.entries[1].Folder != pro.Folder || f.entries[1].Color != "6" {
		t.Errorf("saved %+v", f.entries)
	}
	if f.entries[0].Id != perso.Id || f.entries[0].Color != "1" {
		t.Errorf("Perso keeps the colour it showed: %+v", f.entries[0])
	}
	// The icon can be taken off, the label stays.
	info, err = f.svc.SetIdentity(context.Background(), IdentityRequest{Id: pro.Id, Color: "6", Label: "Wk"})
	if err != nil || info.Icon != "" || info.Label != "Wk" {
		t.Errorf("without the icon: %+v %v", info, err)
	}
}

func TestSetIdentityRefusesWhatIsNotOfThePalette(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	for _, tt := range []struct {
		req  IdentityRequest
		code string
	}{
		{IdentityRequest{Id: pro.Id, Color: "#ff7c0d", Label: "P"}, "accounts.badColor"},
		{IdentityRequest{Id: pro.Id, Color: "", Label: "P"}, "accounts.badColor"},
		{IdentityRequest{Id: pro.Id, Color: "2", Label: ""}, "accounts.badLabel"},
		{IdentityRequest{Id: pro.Id, Color: "2", Label: "four"}, "accounts.badLabel"},
		{IdentityRequest{Id: pro.Id, Color: "2", Label: "P", Icon: "skull"}, "accounts.badIcon"},
		{IdentityRequest{Id: "nobody", Color: "2", Label: "P"}, "accounts.notFound"},
	} {
		_, err := f.svc.SetIdentity(context.Background(), tt.req)
		if err == nil {
			t.Errorf("accepted %+v", tt.req)
			continue
		}
		if got := codeOf(t, err); got != tt.code {
			t.Errorf("%+v: code %q, want %q", tt.req, got, tt.code)
		}
	}
	if f.entries[1].Color != "" {
		t.Errorf("a refused request wrote: %+v", f.entries)
	}
}

func TestTheIdentityCommandAnswersWindowsOnly(t *testing.T) {
	t.Parallel()
	policy := Policy()
	window := localrouteCaller{window: true}
	terminal := localrouteCaller{terminal: true}
	electron := localrouteCaller{electron: true}
	if !policy.Admits(IdentityCommand, window.caller()) {
		t.Error("a window is refused")
	}
	if policy.Admits(IdentityCommand, terminal.caller()) || policy.Admits(IdentityCommand, electron.caller()) {
		t.Error("a terminal or Electron main may change an account's identity")
	}
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	out, err := f.svc.handle(context.Background(), IdentityCommand, window.caller(), map[string]any{"id": pro.Id, "color": "7", "label": "X"})
	if err != nil {
		t.Fatal(err)
	}
	if info, ok := out.(AccountInfo); !ok || info.Color != "7" || info.Label != "X" {
		t.Errorf("got %+v", out)
	}
}
