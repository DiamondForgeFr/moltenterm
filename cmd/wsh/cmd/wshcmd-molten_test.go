// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentdocs"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
)

func TestFormatMoltenModListEmpty(t *testing.T) {
	out := formatMoltenModList(&MoltenModList{ModsDir: "/cfg/mods"})
	if out != "no mods in /cfg/mods\n" {
		t.Fatalf("unexpected output: %q", out)
	}
}

func TestFormatMoltenModListSafeMode(t *testing.T) {
	out := formatMoltenModList(&MoltenModList{ModsDir: "/cfg/mods", SafeMode: true})
	if !strings.HasPrefix(out, "safe mode: no mod is loaded, and no Claude Code part\n") {
		t.Fatalf("safe mode not reported: %q", out)
	}
}

func TestFormatMoltenModListRows(t *testing.T) {
	list := &MoltenModList{
		ModsDir: "/cfg/mods",
		Mods: []MoltenModStatus{
			{Id: "good", Version: "1.0.0", State: "active", Commands: []string{"hello", "bye"}},
			{Id: "broken", Version: "0.1.0", State: "failed", Error: "activate: boom\nsecond line"},
			{Id: "future", State: "refused", Error: "apiVersion 2 is not supported; supported versions: 1"},
		},
	}
	lines := strings.Split(strings.TrimRight(formatMoltenModList(list), "\n"), "\n")
	if len(lines) != 4 {
		t.Fatalf("expected a header and 3 rows, got %d lines: %q", len(lines), lines)
	}
	if !strings.HasPrefix(lines[0], "ID") || !strings.Contains(lines[0], "ERROR") {
		t.Fatalf("unexpected header: %q", lines[0])
	}
	if !strings.Contains(lines[1], "active") || !strings.Contains(lines[1], "hello,bye") {
		t.Fatalf("unexpected active row: %q", lines[1])
	}
	if !strings.Contains(lines[2], "activate: boom second line") {
		t.Fatalf("error must stay on one line: %q", lines[2])
	}
	if !strings.Contains(lines[3], "refused") || !strings.Contains(lines[3], " - ") {
		t.Fatalf("unexpected refused row: %q", lines[3])
	}
}

func TestFormatMoltenModListUsage(t *testing.T) {
	reason := "4.8 % CPU while idle over the last 30 s (budget 2 %)"
	list := &MoltenModList{
		ModsDir: "/cfg/mods",
		Mods: []MoltenModStatus{
			{Id: "calm", State: "active", Usage: &MoltenModUsage{CpuPct: 0.04}},
			{Id: "heavy", State: "active", Usage: &MoltenModUsage{CpuPct: 4.8, Timers: 1, Over: true, Reason: reason}},
			{Id: "off", State: "disabled"},
		},
	}
	out := formatMoltenModList(list)
	lines := strings.Split(out, "\n")
	if !strings.Contains(lines[0], "CPU") || !strings.Contains(lines[1], "0.0%") || !strings.Contains(lines[3], " - ") {
		t.Fatalf("unexpected table: %q", out)
	}
	if !strings.Contains(lines[2], "4.8% (over budget)") {
		t.Fatalf("over budget not marked: %q", lines[2])
	}
	if !strings.Contains(out, "over budget: heavy: "+reason+" (molten mod disable heavy)") {
		t.Fatalf("reason not given: %q", out)
	}
}

// The tab's usage numbers decode into MoltenModUsage (frontend/molten/molten-budget.ts).
func TestMoltenModListDecodesUsage(t *testing.T) {
	var list MoltenModList
	err := json.Unmarshal([]byte(`{"mods":[{"id":"h","state":"active","commands":[],"background":true,
		"usage":{"activatems":1.5,"scriptms":30,"cpupct":4.8,"timers":2,"heapmb":null,"over":true,"reason":"r"}}]}`), &list)
	if err != nil {
		t.Fatal(err)
	}
	u := list.Mods[0].Usage
	if u == nil || u.CpuPct != 4.8 || u.Timers != 2 || u.HeapMB != nil || !u.Over || u.Reason != "r" || !list.Mods[0].Background {
		t.Fatalf("unexpected usage: %+v", list.Mods[0])
	}
}

// The renderer answers with the JSON of MoltenModList in frontend/molten/molten-host.ts; the field names must match.
func TestMoltenModListDecodesRendererAnswer(t *testing.T) {
	var answer any
	err := json.Unmarshal([]byte(`{"apiversions":[1],"safemode":false,"modsdir":"/cfg/mods",
		"mods":[{"id":"good","name":"Good","version":"1.0.0","path":"/cfg/mods/good","state":"active","commands":["hello"]}]}`), &answer)
	if err != nil {
		t.Fatal(err)
	}
	var list MoltenModList
	if err := utilfn.ReUnmarshal(&list, answer); err != nil {
		t.Fatal(err)
	}
	if len(list.ApiVersions) != 1 || list.ApiVersions[0] != 1 || list.ModsDir != "/cfg/mods" {
		t.Fatalf("unexpected list: %+v", list)
	}
	if len(list.Mods) != 1 || list.Mods[0].Name != "Good" || list.Mods[0].Commands[0] != "hello" {
		t.Fatalf("unexpected mods: %+v", list.Mods)
	}
}

func TestMoltenRewriteArgs(t *testing.T) {
	cases := []struct {
		in   []string
		want []string
	}{
		{[]string{"/data/bin/molten", "mod", "list"}, []string{"/data/bin/molten", "molten", "mod", "list"}},
		{[]string{`C:\data\bin\molten.exe`, "hello"}, []string{`C:\data\bin\molten.exe`, "molten", "hello"}},
		{[]string{"/data/bin/wsh", "molten", "help"}, []string{"/data/bin/wsh", "molten", "help"}},
		{[]string{"molten"}, []string{"molten", "molten"}},
		{[]string{}, []string{}},
		{[]string{"/data/bin/molten-open", "https://example.com"}, []string{"/data/bin/molten-open", "molten", "open", "--from-browser-env", "--", "https://example.com"}},
		{[]string{`C:\data\bin\molten-open.exe`, "https://example.com"}, []string{`C:\data\bin\molten-open.exe`, "molten", "open", "--from-browser-env", "--", "https://example.com"}},
	}
	for _, c := range cases {
		got := moltenRewriteArgs(c.in)
		if strings.Join(got, "|") != strings.Join(c.want, "|") {
			t.Errorf("moltenRewriteArgs(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestMoltenCommandRouting(t *testing.T) {
	cases := map[string]string{
		"molten mod list --json":     "list",
		"molten mod enable x":        "enable",
		"molten help":                "help",
		"molten hello --json world":  "molten",
		"molten --timeout 5 hello":   "molten",
		"molten mod validate a b":    "validate",
		"molten mod remove some-mod": "remove",
	}
	for line, want := range cases {
		found, _, err := rootCmd.Find(strings.Fields(line))
		if err != nil {
			t.Fatalf("%q: %v", line, err)
		}
		if found.Name() != want {
			t.Errorf("%q routes to %q, want %q", line, found.Name(), want)
		}
	}
}

func TestMoltenParseRunOptions(t *testing.T) {
	opts, err := moltenParseRunOptions([]string{"--json", "--timeout", "5", "deploy", "--json", "-x", "arg"})
	if err != nil {
		t.Fatal(err)
	}
	if !opts.Json || opts.TimeoutSec != 5 || opts.Command != "deploy" || strings.Join(opts.Args, " ") != "--json -x arg" {
		t.Fatalf("unexpected options: %+v", opts)
	}
	opts, err = moltenParseRunOptions([]string{"--version"})
	if err != nil || !opts.Version || opts.Command != "" {
		t.Fatalf("unexpected options: %+v, %v", opts, err)
	}
	opts, err = moltenParseRunOptions([]string{"--timeout=9", "x"})
	if err != nil || opts.TimeoutSec != 9 || opts.Json {
		t.Fatalf("unexpected options: %+v, %v", opts, err)
	}
	opts, err = moltenParseRunOptions(nil)
	if err != nil || opts.Command != "" || opts.TimeoutSec != MoltenRunDefaultTimeoutSec {
		t.Fatalf("unexpected options: %+v, %v", opts, err)
	}
	for _, bad := range [][]string{{"--timeout"}, {"--timeout", "0", "x"}, {"--timeout=abc"}, {"--verbose", "x"}} {
		if _, err := moltenParseRunOptions(bad); err == nil {
			t.Errorf("%q should be refused", bad)
		}
	}
}

func TestMoltenStateFile(t *testing.T) {
	configDir := t.TempDir()
	state, err := moltenReadState(moltenStateFile(configDir))
	if err != nil || len(state.Enabled) != 0 {
		t.Fatalf("a missing state file means nothing enabled: %+v, %v", state, err)
	}
	changed, err := moltenSetEnabled(configDir, "b", true)
	if err != nil || !changed {
		t.Fatalf("enable b: %v %v", changed, err)
	}
	moltenSetEnabled(configDir, "a", true)
	changed, err = moltenSetEnabled(configDir, "a", true)
	if err != nil || changed {
		t.Fatalf("enabling twice must report no change: %v %v", changed, err)
	}
	state, _ = moltenReadState(moltenStateFile(configDir))
	if strings.Join(state.Enabled, ",") != "a,b" || state.EnabledAt["a"] == "" || state.EnabledAt["b"] == "" {
		t.Fatalf("unexpected state: %+v", state)
	}
	moltenSetEnabled(configDir, "a", false)
	state, _ = moltenReadState(moltenStateFile(configDir))
	if strings.Join(state.Enabled, ",") != "b" {
		t.Fatalf("unexpected enabled list: %q", state.Enabled)
	}
	if _, ok := state.EnabledAt["a"]; ok {
		t.Fatalf("a disabled mod keeps no enable time: %+v", state.EnabledAt)
	}
	os.WriteFile(moltenStateFile(configDir), []byte("{oops"), 0644)
	if _, err := moltenSetEnabled(configDir, "c", true); err == nil {
		t.Fatal("an invalid state file must be reported, not overwritten")
	}
}

func TestMoltenNewMod(t *testing.T) {
	configDir := t.TempDir()
	dir, err := moltenNewMod(configDir, "3d.view_x", "", "Test mod", "")
	if err != nil {
		t.Fatal(err)
	}
	var manifest MoltenTemplateManifest
	data, _ := os.ReadFile(filepath.Join(dir, "mod.json"))
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	if manifest.Id != "3d.view_x" || manifest.Name != "3d.view_x" || manifest.ApiVersion != 1 || manifest.Main != "main.js" {
		t.Fatalf("unexpected manifest: %+v", manifest)
	}
	main, _ := os.ReadFile(filepath.Join(dir, "main.js"))
	if !strings.Contains(string(main), `"mod-3d-view-x"`) || !strings.Contains(string(main), "export function activate(api)") {
		t.Fatalf("unexpected main.js:\n%s", main)
	}
	state, _ := moltenReadState(moltenStateFile(configDir))
	if len(state.Enabled) != 0 {
		t.Fatal("a new mod must stay disabled")
	}
	if _, err := moltenNewMod(configDir, "3d.view_x", "", "", ""); err == nil {
		t.Fatal("creating an existing mod must fail")
	}
	for _, bad := range []string{"../evil", "Upper", "", "a/b", ".hidden"} {
		if _, err := moltenNewMod(configDir, bad, "", "", ""); err == nil {
			t.Errorf("id %q should be refused", bad)
		}
	}
}

func TestMoltenExistingModDir(t *testing.T) {
	configDir := t.TempDir()
	os.MkdirAll(filepath.Join(configDir, "mods", "real"), 0755)
	os.WriteFile(filepath.Join(configDir, "mods", "file"), []byte("x"), 0644)
	if _, err := moltenExistingModDir(configDir, "real"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"missing", "file", "..", "../mods"} {
		if _, err := moltenExistingModDir(configDir, id); err == nil {
			t.Errorf("%q should be refused", id)
		}
	}
}

func TestMoltenRemoveMod(t *testing.T) {
	configDir := t.TempDir()
	dataDir := t.TempDir()
	trashDir := t.TempDir()
	now := time.Date(2026, 10, 1, 12, 30, 0, 0, time.UTC)
	for i := 0; i < 2; i++ {
		if _, err := moltenNewMod(configDir, "gone", "", "", ""); err != nil {
			t.Fatal(err)
		}
		moltenSetEnabled(configDir, "gone", true)
		moltenSetTrusted(dataDir, "gone", "Gone", now)
		dest, err := moltenRemoveMod(configDir, dataDir, trashDir, "gone", now)
		if err != nil {
			t.Fatal(err)
		}
		want := filepath.Join(trashDir, "gone")
		if i == 1 {
			want = filepath.Join(trashDir, "gone 2026-10-01 12.30.00")
		}
		if dest != want {
			t.Fatalf("removal %d went to %q, want %q", i, dest, want)
		}
		if _, err := os.Stat(filepath.Join(dest, "mod.json")); err != nil {
			t.Fatalf("the removed mod must be kept whole: %v", err)
		}
	}
	state, _ := moltenReadState(moltenStateFile(configDir))
	if len(state.Enabled) != 0 {
		t.Fatal("a removed mod must be disabled")
	}
	if trusted, _ := moltenIsTrusted(dataDir, "gone"); trusted {
		t.Fatal("removing a mod must forget that it was trusted")
	}
	moltenNewMod(configDir, "other", "", "", "")
	dest, err := moltenRemoveMod(configDir, dataDir, "", "other", now)
	if err != nil || dest != filepath.Join(dataDir, "molten", "removed", "other") {
		t.Fatalf("without a trash the mod goes under data: %q, %v", dest, err)
	}
	if _, err := moltenRemoveMod(configDir, dataDir, trashDir, "other", now); err == nil {
		t.Fatal("removing a missing mod must fail")
	}
}

func TestFormatMoltenValidation(t *testing.T) {
	out := formatMoltenValidation([]MoltenValidationResult{
		{Id: "good", Ok: true},
		{Id: "bad", Problems: []MoltenValidationProblem{
			{File: "main.js", Line: 3, Column: 7, Message: "Unexpected token"},
			{File: "mod.json", Message: "\"name\" must be a non-empty string"},
		}},
	})
	want := "good: ok\nbad: main.js:3:7: Unexpected token\nbad: mod.json: \"name\" must be a non-empty string\n"
	if out != want {
		t.Fatalf("got %q, want %q", out, want)
	}
	if formatMoltenValidation(nil) != "no mods to validate\n" {
		t.Fatal("empty validation output")
	}
}

func TestFormatMoltenHelpAndUnknown(t *testing.T) {
	out := formatMoltenHelp(&MoltenModList{Commands: []MoltenCommandInfo{{Name: "hello", ModId: "greet", Description: "Say hello"}}})
	if !strings.Contains(out, "mod validate [id...]") || !strings.Contains(out, "hello") || !strings.Contains(out, "(greet)") {
		t.Fatalf("unexpected help:\n%s", out)
	}
	if !strings.Contains(formatMoltenHelp(nil), "(none: enable a mod") {
		t.Fatal("help without mod commands")
	}
	if msg := formatMoltenUnknownCommand("x", []string{"a", "b"}); !strings.Contains(msg, "available: a, b") {
		t.Fatalf("unexpected message: %s", msg)
	}
}

// `molten --json history` puts the options before the subcommand; moltenRunSubcommand finds it on moltenCmd.
func TestMoltenSubcommandAfterOptions(t *testing.T) {
	cases := map[string]*cobra.Command{
		"--json mod validate a b": moltenModValidateCmd,
		"--json history":          moltenHistoryCmd,
		"--json undo":             moltenUndoCmd,
		"--json help":             moltenHelpCmd,
	}
	for line, want := range cases {
		opts, err := moltenParseRunOptions(strings.Fields(line))
		if err != nil || !moltenIsBuiltinSubcommand(opts.Command) {
			t.Fatalf("%q: %+v, %v", line, opts, err)
		}
		sub, _, err := moltenCmd.Find(append([]string{opts.Command}, opts.Args...))
		if err != nil || sub != want {
			t.Errorf("%q found %q (%v)", line, sub.Name(), err)
		}
	}
	if moltenIsBuiltinSubcommand("greet") {
		t.Fatal("a mod command is not a built-in subcommand")
	}
}

func TestMoltenUnknownModSubcommandFails(t *testing.T) {
	saved := WshExitCode
	defer func() { WshExitCode = saved }()
	WshExitCode = 0
	moltenModRun(moltenModCmd, []string{"nope"})
	if WshExitCode != 1 {
		t.Fatalf("an unknown mod subcommand must exit 1, got %d", WshExitCode)
	}
}

func TestMoltenTrustFile(t *testing.T) {
	dataDir := t.TempDir()
	now := time.Date(2026, 10, 1, 12, 30, 0, 0, time.FixedZone("CEST", 2*3600))
	if trusted, err := moltenIsTrusted(dataDir, "a"); err != nil || trusted {
		t.Fatalf("a missing trust file trusts nothing: %v %v", trusted, err)
	}
	if err := moltenSetTrusted(dataDir, "a", "Mod A", now); err != nil {
		t.Fatal(err)
	}
	moltenSetTrusted(dataDir, "b", "Mod B", now)
	trust, err := moltenReadTrust(moltenTrustFile(dataDir))
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(trust.Trusted["a"], MoltenTrustEntry{Name: "Mod A", TrustedAt: "2026-10-01T10:30:00Z"}) || len(trust.Trusted) != 2 {
		t.Fatalf("unexpected trust file: %+v", trust)
	}
	forgotten, err := moltenForgetTrust(dataDir, "a")
	if err != nil || !forgotten {
		t.Fatalf("forget a: %v %v", forgotten, err)
	}
	forgotten, _ = moltenForgetTrust(dataDir, "a")
	if forgotten {
		t.Fatal("forgetting twice must report no change")
	}
	if trusted, _ := moltenIsTrusted(dataDir, "b"); !trusted {
		t.Fatal("other mods keep their trust")
	}
	os.WriteFile(moltenTrustFile(dataDir), []byte("{oops"), 0644)
	if err := moltenSetTrusted(dataDir, "c", "C", now); err == nil {
		t.Fatal("an invalid trust file must be reported, not overwritten")
	}
}

func untrustFixture(t *testing.T) (string, string) {
	t.Helper()
	configDir := t.TempDir()
	dataDir := t.TempDir()
	now := time.Date(2026, 11, 2, 10, 30, 0, 0, time.UTC)
	for _, id := range []string{"band", "clock"} {
		if _, err := moltenSetEnabledAt(configDir, id, true, now); err != nil {
			t.Fatal(err)
		}
		if err := moltenSetTrusted(dataDir, id, id, now); err != nil {
			t.Fatal(err)
		}
	}
	return configDir, dataDir
}

func TestMoltenUntrustMod(t *testing.T) {
	configDir, dataDir := untrustFixture(t)

	changed, err := moltenUntrustMod(configDir, dataDir, "band")
	if err != nil || !changed {
		t.Fatalf("untrust band: %v %v", changed, err)
	}
	if trusted, _ := moltenIsTrusted(dataDir, "band"); trusted {
		t.Fatal("the trust record must be gone")
	}
	state, err := moltenReadState(moltenStateFile(configDir))
	if err != nil {
		t.Fatal(err)
	}
	if moltenIsEnabled(state, "band") {
		t.Fatal("the mod must no longer be enabled")
	}
	if _, stamped := state.EnabledAt["band"]; stamped {
		t.Fatal("the enabled stamp goes with the mod")
	}
	if trusted, _ := moltenIsTrusted(dataDir, "clock"); !trusted || !moltenIsEnabled(state, "clock") {
		t.Fatalf("other mods keep their trust and their state: %+v", state)
	}

	changed, err = moltenUntrustMod(configDir, dataDir, "band")
	if err != nil || changed {
		t.Fatalf("untrust twice must report no change: %v %v", changed, err)
	}
}

func TestMoltenUntrustModStopsAnEnabledModWithoutTrust(t *testing.T) {
	configDir, dataDir := untrustFixture(t)
	if _, err := moltenForgetTrust(dataDir, "clock"); err != nil {
		t.Fatal(err)
	}
	changed, err := moltenUntrustMod(configDir, dataDir, "clock")
	if err != nil || !changed {
		t.Fatalf("an enabled mod without a trust record is still stopped: %v %v", changed, err)
	}
	state, _ := moltenReadState(moltenStateFile(configDir))
	if moltenIsEnabled(state, "clock") {
		t.Fatal("the mod must no longer be enabled")
	}
}

func TestMoltenUntrustModKeepsTheFilesWhenTheTrustFileIsInvalid(t *testing.T) {
	configDir, dataDir := untrustFixture(t)
	if err := os.WriteFile(moltenTrustFile(dataDir), []byte("{oops"), 0644); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(moltenStateFile(configDir))

	changed, err := moltenUntrustMod(configDir, dataDir, "band")
	if err == nil || changed {
		t.Fatalf("an invalid trust file must be reported: %v %v", changed, err)
	}
	after, _ := os.ReadFile(moltenStateFile(configDir))
	if string(before) != string(after) {
		t.Fatalf("the mod must stay enabled when its trust could not be read:\n%s\n%s", before, after)
	}
	if raw, _ := os.ReadFile(moltenTrustFile(dataDir)); string(raw) != "{oops" {
		t.Fatalf("an invalid trust file must be left as it is: %q", raw)
	}
}

func TestMoltenUntrustMessage(t *testing.T) {
	if got := moltenUntrustMessage("band", true); got != `mod "band" is stopped and no longer trusted; enabling it again asks you first` {
		t.Errorf("changed: %q", got)
	}
	if got := moltenUntrustMessage("band", false); got != `mod "band" was not trusted` {
		t.Errorf("unchanged: %q", got)
	}
}

func TestMoltenUntrustJson(t *testing.T) {
	out, err := json.Marshal(MoltenModChange{Id: "band", Action: "untrust", Changed: true, Trust: MoltenTrustNone})
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != `{"id":"band","action":"untrust","changed":true,"trust":"none"}` {
		t.Fatalf("unexpected JSON: %s", out)
	}
}

func TestMoltenUntrustIsDocumented(t *testing.T) {
	if moltenModUntrustCmd.Use != "untrust <id>" || moltenModUntrustCmd.Parent() != moltenModCmd {
		t.Fatalf("untrust must be a mod subcommand: %q", moltenModUntrustCmd.Use)
	}
	if moltenModUntrustCmd.Flags().Lookup("json") == nil {
		t.Fatal("untrust must take --json")
	}
	found := false
	for _, entry := range moltenBuiltinHelp {
		if entry[0] == "mod untrust <id>" {
			found = true
		}
	}
	if !found {
		t.Fatal("molten help must list mod untrust")
	}
	doc, err := agentdocs.Files.ReadFile("mod-format.md")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"molten mod untrust <id>", "Revoke trust", "is stopped and no longer trusted; enabling it again asks you first", "was not trusted"} {
		if !strings.Contains(string(doc), want) {
			t.Errorf("molten docs (mod-format.md) must document untrust: %q is missing", want)
		}
	}
}

func TestMoltenModListDecodesTrust(t *testing.T) {
	var list MoltenModList
	answer := `{"apiversions":[1],"safemode":false,"modsdir":"/cfg/mods","commands":[],"mods":[
		{"id":"band","path":"/cfg/mods/band","state":"active","commands":[],"trusted":true,"trustedat":"2026-11-02T10:30:00Z"},
		{"id":"ghost","path":"/cfg/mods/ghost","state":"untrusted","commands":[],"trusted":false},
		{"id":"copy-box","path":"builtin:copy-box","state":"active","commands":[],"builtin":true}]}`
	if err := json.Unmarshal([]byte(answer), &list); err != nil {
		t.Fatal(err)
	}
	if list.Mods[0].Trusted == nil || !*list.Mods[0].Trusted || list.Mods[0].TrustedAt != "2026-11-02T10:30:00Z" {
		t.Errorf("trusted mod: %+v", list.Mods[0])
	}
	if list.Mods[1].Trusted == nil || *list.Mods[1].Trusted {
		t.Errorf("a mod that is not trusted must say so, not stay silent: %+v", list.Mods[1])
	}
	if list.Mods[2].Trusted != nil {
		t.Errorf("a built-in mod needs no trust: %+v", list.Mods[2])
	}
	out, err := json.Marshal(list.Mods[1])
	if err != nil || !strings.Contains(string(out), `"trusted":false`) {
		t.Errorf("trusted:false must survive molten mod list --json: %s %v", out, err)
	}
	out, _ = json.Marshal(list.Mods[2])
	if strings.Contains(string(out), "trusted") {
		t.Errorf("a built-in mod prints no trust: %s", out)
	}
}

func TestMoltenTrustAnswerError(t *testing.T) {
	if err := moltenTrustAnswerError("m", "trusted"); err != nil {
		t.Fatal(err)
	}
	cases := map[string]string{
		"declined": "was not trusted: it stays disabled",
		"timeout":  "no answer within 5 minutes",
		"maybe":    "unexpected answer",
	}
	for answer, want := range cases {
		err := moltenTrustAnswerError("m", answer)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("answer %q: got %v, want %q", answer, err, want)
		}
	}
}

func TestMoltenBuiltinState(t *testing.T) {
	configDir := t.TempDir()
	moltenSetEnabled(configDir, "mine", true)
	changed, err := moltenSetBuiltinEnabled(configDir, "copy-box", false)
	if err != nil || !changed {
		t.Fatalf("disable a built-in: %v %v", changed, err)
	}
	changed, _ = moltenSetBuiltinEnabled(configDir, "copy-box", false)
	if changed {
		t.Fatal("disabling twice must report no change")
	}
	state, _ := moltenReadState(moltenStateFile(configDir))
	if strings.Join(state.Disabled, ",") != "copy-box" || strings.Join(state.Enabled, ",") != "mine" {
		t.Fatalf("unexpected state: %+v", state)
	}
	moltenSetBuiltinEnabled(configDir, "copy-box", true)
	data, _ := os.ReadFile(moltenStateFile(configDir))
	if strings.Contains(string(data), "disabled") {
		t.Fatalf("an empty disabled list must not be written: %s", data)
	}
}

func TestFormatMoltenModListMarksBuiltins(t *testing.T) {
	out := formatMoltenModList(&MoltenModList{Mods: []MoltenModStatus{{Id: "copy-box", State: "active", Builtin: true, Commands: []string{"copy"}}}})
	if !strings.Contains(out, "copy-box (built-in)") {
		t.Fatalf("built-in mods must be marked:\n%s", out)
	}
}

func TestFormatMoltenHistory(t *testing.T) {
	entries := []molten.HistoryEntry{
		{Seq: 1, Time: "2026-10-01T10:00:00Z", Kind: "start", Ids: []string{}},
		{Seq: 2, Time: "2026-10-01T10:01:00Z", Kind: "change", Ids: []string{"greet"}},
		{Seq: 3, Time: "2026-10-01T10:02:00Z", Kind: "undo", Ids: []string{"greet"}, Target: 1},
	}
	lines := strings.Split(strings.TrimRight(formatMoltenHistory(entries, 1), "\n"), "\n")
	if len(lines) != 4 || !strings.Contains(lines[1], "undo (back to #1)") || !strings.HasPrefix(strings.TrimSpace(lines[3]), "-> ") {
		t.Fatalf("unexpected history output:\n%s", strings.Join(lines, "\n"))
	}
	if formatMoltenHistory(nil, 0) != "no recorded change yet\n" {
		t.Fatal("empty history output")
	}
	for line, want := range map[string]string{"molten undo": "undo", "molten history --json": "history"} {
		found, _, err := rootCmd.Find(strings.Fields(line))
		if err != nil || found.Name() != want {
			t.Errorf("%q routes to %v (%v)", line, found.Name(), err)
		}
	}
}

func TestMoltenAgentCommands(t *testing.T) {
	for line, want := range map[string]*cobra.Command{
		"molten agent list --json":         moltenAgentListCmd,
		"molten agent install codex --yes": moltenAgentInstallCmd,
		"molten agent remove kimi":         moltenAgentRemoveCmd,
		"molten docs":                      moltenDocsCmd,
	} {
		found, _, err := rootCmd.Find(strings.Fields(line))
		if err != nil || found != want {
			t.Errorf("%q routes to %q (%v)", line, found.Name(), err)
		}
	}
	out := formatMoltenAgents([]molten.AgentStatus{
		{Id: "claude-code", Installed: true, Version: "0.14.5", Format: "skill", Path: "/h/.claude/skills/mt-morph/SKILL.md"},
		{Id: "codex", Foreign: true, Format: "skill", Path: "/h/.agents/skills/mt-morph/SKILL.md"},
		{Id: "kimi", Format: "skill", Path: "/k", Guides: []molten.AgentGuideStatus{{Name: "mt-morph"}, {Name: "mt-pipeline", Installed: true, Version: "0.15.0"}}},
		{Id: "qwen-code", Declined: true, Format: "custom command", Path: "/h/.qwen/commands/mt-morph.md"},
	})
	for _, want := range []string{"v0.14.5", "no (path taken)", "no (removed)", "installs and updates them at start", "molten agent install <agent>", "MT-PIPELINE", "v0.15.0", "/h/.claude/skills\n"} {
		if !strings.Contains(out, want) {
			t.Errorf("agent list misses %q:\n%s", want, out)
		}
	}
}
