// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

// useConfigDir points wavesrv's configuration folder at a temporary one for the test, then back: the test never reads
// or writes the developer's settings. It changes a package variable, so the tests that call it do not run in parallel.
func useConfigDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	saved := wavebase.ConfigHome_VarCache
	wavebase.ConfigHome_VarCache = dir
	t.Cleanup(func() { wavebase.ConfigHome_VarCache = saved })
	return dir
}

func TestTheConfigStoreWritesAndReadsTheSetting(t *testing.T) {
	dir := useConfigDir(t)
	store := ConfigStore()
	if got, err := store.Read(); err != nil || len(got) != 0 {
		t.Fatalf("no settings file: %v %v", got, err)
	}
	accounts := []Account{
		{Id: "perso", Agent: "claude", Name: "Perso"},
		{Id: "pro", Agent: "claude", Name: "Pro", Folder: "/home/dev/.claude-pro", CreatedAt: 1764500000000},
	}
	if err := store.Write(accounts); err != nil {
		t.Fatal(err)
	}
	got, err := store.Read()
	if err != nil || len(got) != 2 || got[0] != accounts[0] || got[1] != accounts[1] {
		t.Fatalf("got %+v %v", got, err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "settings.json"))
	for _, want := range []string{`"agent:accounts"`, `"folder": ""`, `"createdat": 1764500000000`} {
		if !containsLoosely(string(raw), want) {
			t.Errorf("settings.json has no %s:\n%s", want, raw)
		}
	}
	// The other settings of the file are not touched.
	if err := wconfig.SetBaseConfigValue(map[string]any{"term:fontsize": 14.0}); err != nil {
		t.Fatal(err)
	}
	if got, _ := store.Read(); len(got) != 2 {
		t.Errorf("another setting's write changed the accounts: %v", got)
	}
	if err := store.Write(nil); err != nil {
		t.Fatal(err)
	}
	if got, _ := store.Read(); len(got) != 0 {
		t.Errorf("after clearing: %v", got)
	}
	raw, _ = os.ReadFile(filepath.Join(dir, "settings.json"))
	if containsLoosely(string(raw), "agent:accounts") || !containsLoosely(string(raw), "term:fontsize") {
		t.Errorf("clearing the accounts must leave the other settings:\n%s", raw)
	}
}

// containsLoosely: the file's layout (spaces, line breaks) is the writer's business.
func containsLoosely(text string, part string) bool {
	return strings.Contains(strings.Join(strings.Fields(text), ""), strings.Join(strings.Fields(part), ""))
}

// An unreadable file is an error and never an empty list: a workspace bound to an account must not start on another
// because settings.json was half-edited at that moment.
func TestTheConfigStoreSaysWhenTheFileIsUnreadable(t *testing.T) {
	dir := useConfigDir(t)
	path := filepath.Join(dir, "settings.json")
	if err := os.WriteFile(path, []byte(`{"agent:accounts": [`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, err := ConfigStore().Read(); err == nil {
		t.Errorf("got %v, want an error", got)
	}
	if err := os.WriteFile(path, []byte(`{"agent:accounts": "not a list"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, err := ConfigStore().Read(); err == nil {
		t.Errorf("a value that is no list: %v", got)
	}
}

// #2702: an unparseable file is parsed once for its stat: a read under the same size and time answers the same error
// without parsing it again, and a fix of the file (a new stat) is read.
func TestTheConfigStoreKeepsTheParseErrorUntilTheFileChanges(t *testing.T) {
	dir := useConfigDir(t)
	path := filepath.Join(dir, "settings.json")
	base := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	write := func(body string, at time.Time) {
		t.Helper()
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	store := ConfigStore()
	broken := `{"agent:accounts": [`
	write(broken, base)
	if _, err := store.Read(); err == nil {
		t.Fatal("an unparseable file gave no error")
	}
	// Same size, same time, other bytes: only a cached answer still sees the error.
	write(strings.Repeat(" ", len(broken)-2)+"{}", base)
	if _, err := store.Read(); err == nil {
		t.Error("the file was parsed again under the same stat")
	}
	write(`{"agent:accounts": [{"id":"a","agent":"claude","name":"A","folder":""}]}`, base.Add(time.Second))
	if got, err := store.Read(); err != nil || len(got) != 1 {
		t.Errorf("after the fix: %v %v", got, err)
	}
}

// The file is read again when it changes, and only then.
func TestTheConfigStoreReadsAgainWhenTheFileChanges(t *testing.T) {
	dir := useConfigDir(t)
	path := filepath.Join(dir, "settings.json")
	store := ConfigStore()
	write := func(body string, at time.Time) {
		t.Helper()
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	base := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	write(`{"agent:accounts": [{"id":"a","agent":"claude","name":"A","folder":""}]}`, base)
	if got, err := store.Read(); err != nil || len(got) != 1 || got[0].Id != "a" {
		t.Fatalf("first read: %v %v", got, err)
	}
	write(`{"agent:accounts": [{"id":"b","agent":"claude","name":"B","folder":""}]}`, base.Add(time.Second))
	if got, err := store.Read(); err != nil || len(got) != 1 || got[0].Id != "b" {
		t.Fatalf("after a change: %v %v", got, err)
	}
	first, _ := store.Read()
	first[0].Name = "changed by the caller"
	if again, _ := store.Read(); again[0].Name == "changed by the caller" {
		t.Error("the cache hands out its own list")
	}
}
