// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package contexts

import (
	"reflect"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// A context names the account its workspaces use, per agent (FR-ACCT-014): read and cleaned like its folder.
func TestReadContextsKeepsAccountsAndDropsWhatIsNotOne(t *testing.T) {
	t.Parallel()
	meta := waveobj.MetaMapType{ClientMetaKey: []any{
		map[string]any{"id": "a", "accounts": map[string]any{"claude": "p8w1zd", "codex": "default", "Bad Agent": "x", "kimi": 7, "gemini": "", "qwen": "A B"}},
		map[string]any{"id": "b", "accounts": "claude"},
		map[string]any{"id": "c", "accounts": map[string]any{"claude": ""}},
		map[string]any{"id": "d"},
	}}
	list := ReadContexts(meta)
	if want := (AccountMap{"claude": "p8w1zd", "codex": "default"}); !reflect.DeepEqual(list[0].Accounts, want) {
		t.Errorf("a: %v, want %v", list[0].Accounts, want)
	}
	for _, c := range list[1:] {
		if c.Accounts != nil {
			t.Errorf("%s: %v, want none", c.Id, c.Accounts)
		}
	}
}

func TestContextAccountsRoundTripThroughTheMeta(t *testing.T) {
	t.Parallel()
	list := []Context{{Id: "a", Name: "A", Accounts: map[string]string{"claude": "pro", "codex": AccountDefault}}, {Id: "b", Name: "B"}}
	back := ReadContexts(waveobj.MetaMapType{ClientMetaKey: MetaValue(list)})
	if !SameContexts(back, list) {
		t.Errorf("got %+v, want %+v", back, list)
	}
	entry := MetaValue(list)[1].(map[string]any)
	if _, has := entry["accounts"]; has {
		t.Errorf("a context with no account stores %v", entry)
	}
}

func TestAccountsOfTheWorkspacesContext(t *testing.T) {
	t.Parallel()
	list := []Context{{Id: "first", Accounts: map[string]string{"claude": "x"}}, {Id: "client", Accounts: map[string]string{"claude": "pro"}}}
	if got := AccountsOf(list, waveobj.MetaMapType{WorkspaceMetaKey: "client"}); got["claude"] != "pro" {
		t.Errorf("got %v", got)
	}
	if got := AccountsOf(list, waveobj.MetaMapType{}); got["claude"] != "x" {
		t.Errorf("a workspace with no context is in the first: %v", got)
	}
	got := AccountsOf(list, waveobj.MetaMapType{WorkspaceMetaKey: "client"})
	got["claude"] = "changed"
	if list[1].Accounts["claude"] != "pro" {
		t.Error("the answer shares the context's map")
	}
}

func TestSetAccountChangesOneContextAndLeavesTheStateAlone(t *testing.T) {
	t.Parallel()
	state := MakeState(waveobj.MetaMapType{ClientMetaKey: MetaValue([]Context{{Id: "a", Accounts: map[string]string{"claude": "pro"}}, {Id: "b"}})}, nil)
	next, err := state.SetAccount("b", "codex", "work")
	if err != nil {
		t.Fatal(err)
	}
	if next.Contexts[1].Accounts["codex"] != "work" || next.Contexts[0].Accounts["claude"] != "pro" || state.Contexts[1].Accounts != nil {
		t.Errorf("next %+v, state %+v", next.Contexts, state.Contexts)
	}
	again, _ := next.SetAccount("a", "claude", "")
	if again.Contexts[0].Accounts != nil || next.Contexts[0].Accounts["claude"] != "pro" {
		t.Errorf("clearing: %+v, the earlier state %+v", again.Contexts[0], next.Contexts[0])
	}
	for _, bad := range []struct{ id, agent, value string }{{"nobody", "claude", "x"}, {"a", "Bad Agent", "x"}, {"a", "claude", "A B"}, {"a", "claude", "../x"}} {
		if _, err := state.SetAccount(bad.id, bad.agent, bad.value); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}

func TestReplaceAndFindTheContextsThatUseAnAccount(t *testing.T) {
	t.Parallel()
	state := MakeState(waveobj.MetaMapType{ClientMetaKey: MetaValue([]Context{
		{Id: "a", Accounts: map[string]string{"claude": "pro", "codex": "pro"}},
		{Id: "b", Accounts: map[string]string{"claude": "other"}},
		{Id: "c", Accounts: map[string]string{"claude": "pro"}},
	})}, nil)
	if used := state.UsingAccount("claude", "pro"); len(used) != 2 || used[0].Id != "a" || used[1].Id != "c" {
		t.Errorf("using %+v", used)
	}
	if used := state.UsingAccount("claude", ""); len(used) != 0 {
		t.Errorf("no account: %+v", used)
	}
	next, changed := state.ReplaceAccount("claude", "pro", AccountDefault)
	if len(changed) != 2 || next.Contexts[0].Accounts["claude"] != AccountDefault || next.Contexts[0].Accounts["codex"] != "pro" || next.Contexts[1].Accounts["claude"] != "other" {
		t.Errorf("next %+v changed %v: only the named agent of the contexts that use the account moves", next.Contexts, changed)
	}
	if state.Contexts[0].Accounts["claude"] != "pro" {
		t.Error("the earlier state changed")
	}
	next, _ = state.ReplaceAccount("claude", "pro", "")
	if _, has := next.Contexts[2].Accounts["claude"]; has || next.Contexts[2].Accounts != nil {
		t.Errorf("inherit leaves %v", next.Contexts[2].Accounts)
	}
}

// A context holds a map, so the lists are compared by a function that names every field: a field added later without a
// line there would hide a change from the windows (the list is not written, no one is told).
func TestSameContextSeesEveryField(t *testing.T) {
	t.Parallel()
	base := Context{}
	typ := reflect.TypeOf(base)
	for i := 0; i < typ.NumField(); i++ {
		changed := Context{}
		field := reflect.ValueOf(&changed).Elem().Field(i)
		switch field.Kind() {
		case reflect.String:
			field.SetString("x")
		case reflect.Map:
			field.Set(reflect.ValueOf(map[string]string{"claude": "x"}))
		default:
			t.Fatalf("field %s is a %s: teach this test", typ.Field(i).Name, field.Kind())
		}
		if sameContext(base, changed) {
			t.Errorf("a change of %s is not seen by sameContext", typ.Field(i).Name)
		}
	}
	a := Context{Id: "a", Accounts: map[string]string{"claude": "x"}}
	b := Context{Id: "a", Accounts: map[string]string{"claude": "x"}}
	if !SameContexts([]Context{a}, []Context{b}) || SameContexts([]Context{a}, []Context{a, b}) {
		t.Error("equal lists differ, or different lengths are equal")
	}
	b.Accounts["claude"] = "y"
	if SameContexts([]Context{a}, []Context{b}) || SameIgnoringLast([]Context{a}, []Context{b}) {
		t.Error("a changed account is not a change")
	}
	b = a
	b.Last = "ws"
	if SameContexts([]Context{a}, []Context{b}) || !SameIgnoringLast([]Context{a}, []Context{b}) {
		t.Error("the last workspace is a change of the list but not of the roster")
	}
}
