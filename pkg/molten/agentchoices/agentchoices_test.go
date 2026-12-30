// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentchoices

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenttoolkit"
)

const (
	blockA = "11111111-1111-4111-8111-111111111111"
	blockB = "22222222-2222-4222-8222-222222222222"
)

func server(name string) Item {
	return Item{AgentPart: molten.AgentPart{Kind: molten.AgentPartServer, Name: name}, Keys: []string{name}}
}

func skill(name string) Item {
	return Item{AgentPart: molten.AgentPart{Kind: molten.AgentPartSkill, Name: name}, Keys: []string{name}}
}

func names(items []Item) string {
	var rtn []string
	for _, it := range items {
		rtn = append(rtn, it.Kind+":"+it.Name)
	}
	return strings.Join(rtn, " ")
}

func mustSet(t *testing.T, dir string, block string, agent string, it Item, off bool) []Item {
	t.Helper()
	rtn, err := Set(dir, block, agent, it, off)
	if err != nil {
		t.Fatalf("Set(%s %s): %v", agent, it.Name, err)
	}
	return rtn
}

func mustLoad(t *testing.T, dir string, block string, agent string) []Item {
	t.Helper()
	rtn, err := Load(dir, block, agent)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	return rtn
}

// A choice is one agent's of one terminal: neither another terminal's agent nor another agent of this one gets it.
func TestAChoiceIsForOneAgentOfOneTerminal(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	mustSet(t, dir, blockA, "claude", server("docs"), true)
	mustSet(t, dir, blockA, "claude", skill("tests"), true)
	if got := names(mustLoad(t, dir, blockA, "claude")); got != "server:docs skill:tests" {
		t.Errorf("off: %q", got)
	}
	if got := mustLoad(t, dir, blockB, "claude"); got != nil {
		t.Errorf("another terminal: %+v", got)
	}
	if got := mustLoad(t, dir, blockA, "codex"); got != nil {
		t.Errorf("another agent: %+v", got)
	}
	if got := names(mustSet(t, dir, blockA, "claude", server("docs"), false)); got != "skill:tests" {
		t.Errorf("on again: %q", got)
	}
}

func TestSettingTwiceKeepsOneAndNothingOffKeepsNoFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	mustSet(t, dir, blockA, "claude", server("docs"), true)
	if got := mustSet(t, dir, blockA, "claude", server("docs"), true); len(got) != 1 {
		t.Errorf("twice: %+v", got)
	}
	path := filepath.Join(dir, "molten", dirName, blockA+".json")
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("no file: %v", err)
	}
	mustSet(t, dir, blockA, "claude", server("docs"), false)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("a file is left with nothing off: %v", err)
	}
	mustSet(t, dir, blockA, "claude", server("docs"), true)
	Forget(dir, blockA)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("a closed terminal's file is left: %v", err)
	}
}

func TestTheFileIsTheOwnersOnly(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	mustSet(t, dir, blockA, "claude", server("docs"), true)
	folder := filepath.Join(dir, "molten", dirName)
	for path, want := range map[string]os.FileMode{folder: dirMode, filepath.Join(folder, blockA+".json"): fileMode} {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if got := info.Mode().Perm(); got != want {
			t.Errorf("%s: mode %o, want %o", filepath.Base(path), got, want)
		}
	}
	entries, err := os.ReadDir(folder)
	if err != nil || len(entries) != 1 {
		t.Errorf("a file is left beside the choices: %v %v", entries, err)
	}
}

// A name that is not one line of printable text is kept nowhere; one with quotes, dollars or dots is an ordinary name.
func TestHostileNames(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	for _, name := range []string{"", " x", "x ", "a\nb", "a\x00b", "a\x1b[31mb", "a\tb", "\xff\xfe", strings.Repeat("x", 257)} {
		if _, err := Set(dir, blockA, "claude", server(name), true); err == nil {
			t.Errorf("%q was kept", name)
		}
	}
	if got := mustLoad(t, dir, blockA, "claude"); got != nil {
		t.Errorf("kept: %+v", got)
	}
	ordinary := []string{`a"b`, `a'b`, "$(touch x)", "`id`", "; rm -rf .", "a.b.c", `a\b`, "--settings=x", "été"}
	for _, name := range ordinary {
		mustSet(t, dir, blockA, "claude", server(name), true)
	}
	got := mustLoad(t, dir, blockA, "claude")
	if len(got) != len(ordinary) {
		t.Fatalf("read back %d of %d", len(got), len(ordinary))
	}
	for i, it := range got {
		if it.Name != ordinary[i] || it.Keys[0] != ordinary[i] {
			t.Errorf("%q came back as %q", ordinary[i], it.Name)
		}
	}
}

func TestABlockIdNeverLeavesTheFolder(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	for _, id := range []string{"", "..", "../x", "a/b", ".hidden", "a.b", strings.Repeat("a", 65)} {
		if _, err := Set(dir, id, "claude", server("docs"), true); err == nil {
			t.Errorf("block %q was written", id)
		}
		if _, err := Load(dir, id, "claude"); err == nil {
			t.Errorf("block %q was read", id)
		}
	}
	if _, err := Set("relative", blockA, "claude", server("docs"), true); err == nil {
		t.Error("a relative data folder was used")
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Errorf("something was written: %v", entries)
	}
}

// A file that cannot be read is an error for the start, which must say so, and is written again by the next choice.
func TestAnUnreadableFileIsSaidThenReplaced(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	mustSet(t, dir, blockA, "claude", server("docs"), true)
	path := filepath.Join(dir, "molten", dirName, blockA+".json")
	if err := os.WriteFile(path, []byte("{broken"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir, blockA, "claude"); err == nil {
		t.Error("a broken file read as nothing off")
	}
	if got := names(mustSet(t, dir, blockA, "claude", skill("tests"), true)); got != "skill:tests" {
		t.Errorf("after a broken file: %q", got)
	}
}

// Names a file holds that MoltenTerm would never write are left out when it is read.
func TestAFileWrittenByAnotherHandIsCleaned(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	mustSet(t, dir, blockA, "claude", server("docs"), true)
	path := filepath.Join(dir, "molten", dirName, blockA+".json")
	doc := `{"off":{"claude":[{"kind":"server","name":"ok","keys":["ok"]},{"kind":"hook","name":"x","keys":["x"]},` +
		`{"kind":"server","name":"nokeys"},{"kind":"skill","name":"k","keys":["a\nb"]},{"kind":"server","name":"ok","keys":["other"]}]}}`
	if err := os.WriteFile(path, []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
	want := []Item{server("ok")}
	if got := mustLoad(t, dir, blockA, "claude"); !reflect.DeepEqual(got, want) {
		t.Errorf("read %+v, want %+v", got, want)
	}
}

func TestChoicesMadeAtOnceAreAllKept(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	var wg sync.WaitGroup
	for _, name := range strings.Split("abcdefghijklmnop", "") {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := Set(dir, blockA, "claude", server(name), true); err != nil {
				t.Errorf("%s: %v", name, err)
			}
		}()
	}
	wg.Wait()
	if got := mustLoad(t, dir, blockA, "claude"); len(got) != 16 {
		t.Errorf("%d kept of 16", len(got))
	}
}

func TestSkillItem(t *testing.T) {
	t.Parallel()
	plain := agenttoolkit.Skill{Name: "tests", Folder: "tests", Path: "/s/tests/SKILL.md"}
	renamed := agenttoolkit.Skill{Name: "tests", Folder: "my-tests", Path: "/s/my-tests/SKILL.md"}
	other := agenttoolkit.Skill{Name: "my-tests", Folder: "other", Path: "/s/other/SKILL.md"}
	plugin := agenttoolkit.Skill{Name: "review", Folder: "review", Plugin: "kit", Path: "/p/review/SKILL.md"}
	off := plain
	off.State = agenttoolkit.StateOff
	for _, tc := range []struct {
		name   string
		agent  string
		skill  agenttoolkit.Skill
		all    []agenttoolkit.Skill
		keys   []string
		reason string
	}{
		{"claude", "claude", plain, nil, []string{"tests"}, ""},
		{"claude, by its folder too", "claude", renamed, []agenttoolkit.Skill{renamed}, []string{"tests", "my-tests"}, ""},
		{"claude, the folder's name is another skill's", "claude", renamed, []agenttoolkit.Skill{renamed, other}, []string{"tests"}, ""},
		{"claude's plugins", "claude", plugin, nil, nil, ReasonPlugin},
		{"off in the configuration", "claude", off, nil, nil, ReasonConfig},
		{"codex", "codex", renamed, nil, []string{"tests"}, ""},
		{"codex's plugins", "codex", plugin, nil, []string{"kit:review"}, ""},
		{"kimi", "kimi", plain, nil, nil, ReasonAgent},
		{"a name no agent can be given", "claude", agenttoolkit.Skill{Name: "a\nb", Folder: "a"}, nil, nil, ReasonName},
		{"nothing says whether it is there", "codex", agenttoolkit.Skill{Name: "x", Plugin: "kit", State: agenttoolkit.StateUnknown}, nil, nil, ReasonUnknown},
		{"claude, an alias of its own", "claude", agenttoolkit.Skill{Name: "review", Folder: "review"}, nil, nil, ReasonAlias},
		{"claude, a folder named as one", "claude", agenttoolkit.Skill{Name: "my-checks", Folder: "checkup"}, nil, nil, ReasonAlias},
		{"claude, that folder's name being another skill's", "claude", agenttoolkit.Skill{Name: "my-checks", Folder: "checkup", Path: "/a"},
			[]agenttoolkit.Skill{{Name: "checkup", Folder: "b", Path: "/b"}}, []string{"my-checks"}, ""},
		{"codex has no such alias", "codex", agenttoolkit.Skill{Name: "review", Folder: "review"}, nil, []string{"review"}, ""},
	} {
		it, reason := SkillItem(tc.agent, tc.skill, tc.all)
		if reason != tc.reason {
			t.Errorf("%s: reason %q, want %q", tc.name, reason, tc.reason)
		}
		if tc.reason == "" && !reflect.DeepEqual(it.Keys, tc.keys) {
			t.Errorf("%s: keys %q, want %q", tc.name, it.Keys, tc.keys)
		}
		if it.Kind != molten.AgentPartSkill || it.Name != tc.skill.Name || it.Plugin != tc.skill.Plugin {
			t.Errorf("%s: part %+v", tc.name, it.AgentPart)
		}
	}
}

func TestServerItem(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		agent  string
		server agenttoolkit.McpServer
		want   Item
		reason string
	}{
		{"claude", "claude", agenttoolkit.McpServer{Name: "docs"}, server("docs"), ""},
		{"claude's plugin", "claude", agenttoolkit.McpServer{Name: "docs", Plugin: "kit"}, Item{Keys: []string{"plugin:kit:docs"}}, ""},
		{"codex's plugin", "codex", agenttoolkit.McpServer{Name: "docs", Plugin: "kit", PluginKey: "kit@shop"}, Item{Keys: []string{"docs"}, PluginKey: "kit@shop"}, ""},
		{"off in the configuration", "codex", agenttoolkit.McpServer{Name: "docs", State: agenttoolkit.StateOff}, Item{}, ReasonConfig},
		{"not approved yet", "claude", agenttoolkit.McpServer{Name: "docs", State: agenttoolkit.StateNeedsApproval}, Item{}, ReasonApproval},
		{"nothing says whether it runs", "codex", agenttoolkit.McpServer{Name: "docs", State: agenttoolkit.StateUnknown}, Item{}, ReasonUnknown},
		{"kimi", "kimi", agenttoolkit.McpServer{Name: "docs"}, Item{}, ReasonAgent},
	} {
		it, reason := ServerItem(tc.agent, tc.server)
		if reason != tc.reason {
			t.Errorf("%s: reason %q, want %q", tc.name, reason, tc.reason)
		}
		if !reflect.DeepEqual(it.Keys, tc.want.Keys) || it.PluginKey != tc.want.PluginKey {
			t.Errorf("%s: %+v, want %+v", tc.name, it, tc.want)
		}
	}
}
