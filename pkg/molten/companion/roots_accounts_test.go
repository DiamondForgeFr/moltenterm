// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
)

// useAccountRoots wires the companion's session roots the way Start does: the setting's folders and the folders of the
// accounts, from a list in memory.
func useAccountRoots(t *testing.T, setting map[string][]string, accounts ...agentaccounts.Account) {
	t.Helper()
	svc := &agentaccounts.Service{
		Settings: agentaccounts.SettingsStore{Read: func() ([]agentaccounts.Account, error) { return accounts, nil }},
		Home:     func() (string, error) { return t.TempDir(), nil },
	}
	SetConfiguredRoots(func() map[string][]string { return svc.WithAccountFolders(setting) })
	t.Cleanup(func() { SetConfiguredRoots(nil) })
}

// FR-ACCT-010 AC1: the sessions of an account show in the companion of their pane without agent:sessionroots, and a
// transcript a hook reports from the account's folder is accepted, with the checks every session root has.
func TestAccountFoldersAreSessionRoots(t *testing.T) {
	pro := privateDir(t)
	codexPro := privateDir(t)
	useAccountRoots(t, nil,
		agentaccounts.Account{Id: "perso", Agent: "claude", Name: "Perso"},
		agentaccounts.Account{Id: "pro", Agent: "claude", Name: "Pro", Folder: pro},
		agentaccounts.Account{Id: "cperso", Agent: "codex", Name: "Perso"},
		agentaccounts.Account{Id: "cpro", Agent: "codex", Name: "Pro", Folder: codexPro},
	)
	claude := AdapterFor("claude")
	if !slices.Contains(claude.Roots(), filepath.Join(pro, "projects")) {
		t.Fatalf("Pro's sessions are not read: %v", claude.Roots())
	}
	if !slices.Contains(AdapterFor("codex").Roots(), filepath.Join(codexPro, "sessions")) {
		t.Fatalf("Codex Pro's sessions are not read: %v", AdapterFor("codex").Roots())
	}
	transcript := filepath.Join(pro, "projects", "-work-demo", "s.jsonl")
	if err := os.MkdirAll(filepath.Dir(transcript), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(transcript, []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ValidateSessionPath(claude, transcript); err != nil {
		t.Errorf("a transcript under the account's folder: %v", err)
	}
	if err := MakeManager().ReportSession(molten.AgentSessionRequest{BlockId: "b1", Agent: "claude", Path: transcript}); err != nil {
		t.Errorf("a hook report from the account's folder: %v", err)
	}
	beside := filepath.Join(pro, "other", "s.jsonl")
	if err := os.MkdirAll(filepath.Dir(beside), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(beside, []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ValidateSessionPath(claude, beside); err == nil {
		t.Error("only the agent's session folder inside the account's folder is a root")
	}
}

func TestAnAccountFolderOthersCanWriteIsNoSessionRoot(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("modes")
	}
	open := privateDir(t)
	if err := os.Chmod(open, 0o777); err != nil {
		t.Fatal(err)
	}
	group := privateDir(t)
	if err := os.Chmod(group, 0o770); err != nil {
		t.Fatal(err)
	}
	good := privateDir(t)
	useAccountRoots(t, nil,
		agentaccounts.Account{Id: "perso", Agent: "claude", Name: "Perso"},
		agentaccounts.Account{Id: "open", Agent: "claude", Name: "Open", Folder: open},
		agentaccounts.Account{Id: "group", Agent: "claude", Name: "Group", Folder: group},
		agentaccounts.Account{Id: "good", Agent: "claude", Name: "Good", Folder: good},
	)
	roots := AdapterFor("claude").Roots()
	for _, folder := range []string{open, group} {
		if slices.Contains(roots, filepath.Join(folder, "projects")) {
			t.Errorf("%s is a session root: a folder others can write to is where a forged transcript would come from", folder)
		}
	}
	if !slices.Contains(roots, filepath.Join(good, "projects")) {
		t.Errorf("the good account is not a root: %v", roots)
	}
}

// The accounts and the setting both name a folder: it is a root once.
func TestAccountFolderAlreadyInTheSettingIsOneRoot(t *testing.T) {
	pro := privateDir(t)
	useAccountRoots(t, map[string][]string{"claude": {pro}},
		agentaccounts.Account{Id: "perso", Agent: "claude", Name: "Perso"},
		agentaccounts.Account{Id: "pro", Agent: "claude", Name: "Pro", Folder: pro},
	)
	count := 0
	for _, r := range AdapterFor("claude").Roots() {
		if r == filepath.Join(pro, "projects") {
			count++
		}
	}
	if count != 1 {
		t.Errorf("%d roots for the same folder", count)
	}
}
