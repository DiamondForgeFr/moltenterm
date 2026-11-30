// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"strings"
	"testing"
)

func TestValidateKeepsTheUsableEntries(t *testing.T) {
	t.Parallel()
	home := "/home/dev"
	long := strings.Repeat("n", 25)
	tests := []struct {
		name  string
		entry Account
		want  string
	}{
		{"a folder account", Account{Id: "pro", Agent: "claude", Name: "Pro", Folder: "/home/dev/.claude-pro"}, ""},
		{"the default folder, named", Account{Id: "perso", Agent: "claude", Name: "Perso"}, ""},
		{"an unknown agent", Account{Id: "pro", Agent: "gemini", Name: "Pro", Folder: "/x"}, IgnoredUnknownAgent},
		{"an id that is the default value", Account{Id: "default", Agent: "claude", Name: "Pro", Folder: "/x"}, IgnoredBadId},
		{"an id that is the inherit value", Account{Id: "inherit", Agent: "claude", Name: "Pro", Folder: "/x"}, IgnoredBadId},
		{"an id with a space", Account{Id: "a b", Agent: "claude", Name: "Pro", Folder: "/x"}, IgnoredBadId},
		{"an empty name", Account{Id: "pro", Agent: "claude", Folder: "/x"}, IgnoredBadName},
		{"a name of 25 characters", Account{Id: "pro", Agent: "claude", Name: long, Folder: "/x"}, IgnoredBadName},
		{"a name with a slash", Account{Id: "pro", Agent: "claude", Name: "a/b", Folder: "/x"}, IgnoredBadName},
		{"a name with spaces around", Account{Id: "pro", Agent: "claude", Name: " Pro", Folder: "/x"}, IgnoredBadName},
		{"a relative folder", Account{Id: "pro", Agent: "claude", Name: "Pro", Folder: "x/y"}, IgnoredBadFolder},
		{"a folder with a trailing slash", Account{Id: "pro", Agent: "claude", Name: "Pro", Folder: "/x/y/"}, IgnoredBadFolder},
		{"the agent's default folder as a second account", Account{Id: "pro", Agent: "claude", Name: "Pro", Folder: "/home/dev/.claude"}, IgnoredDefaultFolder},
		{"codex's default folder", Account{Id: "pro", Agent: "codex", Name: "Pro", Folder: "/home/dev/.codex"}, IgnoredDefaultFolder},
		{"codex in claude's default folder is fine", Account{Id: "pro", Agent: "codex", Name: "Pro", Folder: "/home/dev/.claude"}, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			valid, ignored := Validate([]Account{tt.entry}, Env{Home: home})
			if tt.want == "" {
				if len(valid) != 1 || len(ignored) != 0 {
					t.Fatalf("valid %v ignored %v, want the entry kept", valid, ignored)
				}
				return
			}
			if len(valid) != 0 || len(ignored) != 1 || ignored[0].Code != tt.want {
				t.Fatalf("valid %v ignored %v, want it ignored as %s", valid, ignored, tt.want)
			}
		})
	}
}

func TestValidateRefusesDuplicatesAndKeepsTheFirst(t *testing.T) {
	t.Parallel()
	entries := []Account{
		{Id: "a", Agent: "claude", Name: "Pro", Folder: "/p/one"},
		{Id: "a", Agent: "claude", Name: "Other", Folder: "/p/two"},
		{Id: "b", Agent: "claude", Name: "pro", Folder: "/p/three"},
		{Id: "c", Agent: "claude", Name: "Third", Folder: "/p/one"},
		{Id: "d", Agent: "codex", Name: "Pro", Folder: "/p/four"},
		{Id: "e", Agent: "claude", Name: "Perso"},
		{Id: "f", Agent: "claude", Name: "Again"},
		{Id: "g", Agent: "codex", Name: "Perso"},
	}
	valid, ignored := Validate(entries, Env{Home: "/home/dev"})
	var ids []string
	for _, a := range valid {
		ids = append(ids, a.Id)
	}
	if strings.Join(ids, ",") != "a,d,e,g" {
		t.Errorf("kept %v, want a, d (the same name on another agent is fine), e, g", ids)
	}
	want := map[int]string{1: IgnoredDuplicateId, 2: IgnoredDuplicateName, 3: IgnoredDuplicateFolder, 6: IgnoredDuplicateFolder}
	if len(ignored) != len(want) {
		t.Fatalf("ignored %v", ignored)
	}
	for _, ig := range ignored {
		if want[ig.Index] != ig.Code {
			t.Errorf("entry %d ignored as %s, want %s", ig.Index, ig.Code, want[ig.Index])
		}
	}
}

func TestValidateBoundsTheList(t *testing.T) {
	t.Parallel()
	var entries []Account
	for i := 0; i < maxAccounts+3; i++ {
		entries = append(entries, Account{Id: "a" + strings.Repeat("x", i%5) + string(rune('a'+i%26)) + string(rune('a'+i/26)), Agent: "claude", Name: "n" + string(rune('a'+i%26)) + string(rune('a'+i/26)), Folder: "/p/" + string(rune('a'+i%26)) + string(rune('a'+i/26))})
	}
	valid, ignored := Validate(entries, Env{})
	if len(valid) != maxAccounts {
		t.Fatalf("kept %d, want %d", len(valid), maxAccounts)
	}
	for _, ig := range ignored {
		if ig.Code != IgnoredTooMany && ig.Code != IgnoredDuplicateId {
			t.Errorf("entry %d ignored as %s", ig.Index, ig.Code)
		}
	}
}

func TestMakeIdIsSixBase32Characters(t *testing.T) {
	t.Parallel()
	seen := map[string]bool{}
	for i := 0; i < 200; i++ {
		id, err := MakeId()
		if err != nil {
			t.Fatal(err)
		}
		if len(id) != 6 || strings.Trim(id, idAlphabet) != "" || !validId(id) {
			t.Fatalf("id %q", id)
		}
		seen[id] = true
	}
	if len(seen) < 150 {
		t.Errorf("only %d different ids in 200", len(seen))
	}
}

func TestCleanName(t *testing.T) {
	t.Parallel()
	if got, err := CleanName("  Pro  "); err != nil || got != "Pro" {
		t.Errorf("%q %v", got, err)
	}
	if got, err := CleanName(strings.Repeat("é", 24)); err != nil || len([]rune(got)) != 24 {
		t.Errorf("24 characters of two bytes are 24 characters: %q %v", got, err)
	}
	for _, bad := range []string{"", "   ", strings.Repeat("a", 25), "a/b", `a\b`, "a\nb", "a\x00b"} {
		if _, err := CleanName(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestCredentialVarsLooksUpNamesOnly(t *testing.T) {
	t.Parallel()
	env := map[string]string{"ANTHROPIC_API_KEY": "sk-secret-value", "PATH": "/bin", "CODEX_API_KEY": ""}
	var asked []string
	got := CredentialVars(func(name string) (string, bool) {
		asked = append(asked, name)
		v, ok := env[name]
		return v, ok
	})
	if strings.Join(got, ",") != "ANTHROPIC_API_KEY,CODEX_API_KEY" {
		t.Errorf("got %v", got)
	}
	for _, g := range got {
		if strings.Contains(g, "secret") {
			t.Errorf("a value reached the names: %q", g)
		}
	}
	if len(asked) != 4 {
		t.Errorf("asked %v", asked)
	}
}
