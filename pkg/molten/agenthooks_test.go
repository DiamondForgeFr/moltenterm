// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentdocs"
	"github.com/wavetermdev/waveterm/pkg/molten/agenthook"
)

const moltenClaudeSettings = `{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"[ -n \"$WAVETERM_BLOCKID\" ] && molten agent state done --agent claude || true"}]}]}}`

func writeTestFile(t *testing.T, path string, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
}

func hookTestEnv(t *testing.T) AgentEnv {
	managed := filepath.Join(t.TempDir(), "managed-settings.json")
	previous := claudeManagedSettings
	claudeManagedSettings = func() string { return managed }
	t.Cleanup(func() { claudeManagedSettings = previous })
	return testAgentEnv(t)
}

func TestHookSnippetsAreTheDocumentedOnes(t *testing.T) {
	doc, err := agentdocs.Files.ReadFile(agentStatesDocFile)
	if err != nil {
		t.Fatal(err)
	}
	for agent, setup := range agentHookSetups {
		if !strings.Contains(string(doc), setup.snippet) {
			t.Fatalf("the %s snippet differs from %s", agent, agentStatesDocFile)
		}
	}
}

func TestKimiHooksDetection(t *testing.T) {
	env := hookTestEnv(t)
	config := filepath.Join(env.Home, ".kimi-code", "config.toml")
	if kimiHooksConfigured(env, "") {
		t.Fatal("no config: not set up")
	}
	writeTestFile(t, config, "[[hooks]]\nevent = \"Stop\"\ncommand = \"afplay done.wav\"\n")
	if kimiHooksConfigured(env, "") {
		t.Fatal("a hook that does not run MoltenTerm is not set up")
	}
	writeTestFile(t, config, kimiHooksSnippet)
	if !kimiHooksConfigured(env, "") {
		t.Fatal("the documented TOML hooks are set up")
	}
	writeTestFile(t, config, "not = [valid")
	if kimiHooksConfigured(env, "") {
		t.Fatal("an invalid TOML file is not set up")
	}
	alt := filepath.Join(env.Home, "kimi-home")
	writeTestFile(t, filepath.Join(alt, "config.toml"), kimiHooksSnippet)
	env.Getenv = func(name string) string {
		if name == "KIMI_CODE_HOME" {
			return alt
		}
		return ""
	}
	if !kimiHooksConfigured(env, "") {
		t.Fatal("KIMI_CODE_HOME's config is read")
	}
}

func TestClaudeHooksDetection(t *testing.T) {
	env := hookTestEnv(t)
	repo := filepath.Join(env.Home, "work", "repo")
	sub := filepath.Join(repo, "pkg", "deep")
	if err := os.MkdirAll(filepath.Join(repo, ".git"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(sub, 0755); err != nil {
		t.Fatal(err)
	}
	if claudeHooksConfigured(env, sub) {
		t.Fatalf("no settings at all: not set up")
	}

	other := `{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"afplay done.wav"}]}]},"model":"opus"}`
	writeTestFile(t, filepath.Join(env.Home, ".claude", "settings.json"), other)
	if claudeHooksConfigured(env, sub) {
		t.Fatalf("hooks that do not run molten agent state: not set up")
	}

	above := filepath.Join(env.Home, "work", ".claude", "settings.json")
	writeTestFile(t, above, moltenClaudeSettings)
	if claudeHooksConfigured(env, sub) {
		t.Fatalf("settings above the repository's root are not the project's")
	}
	os.Remove(above)

	cases := map[string]string{
		"user":          filepath.Join(env.Home, ".claude", "settings.json"),
		"project":       filepath.Join(repo, ".claude", "settings.json"),
		"local":         filepath.Join(repo, ".claude", "settings.local.json"),
		"subfolder":     filepath.Join(sub, ".claude", "settings.local.json"),
		"managed":       claudeManagedSettings(),
		"invalid JSON":  filepath.Join(repo, ".claude", "settings.local.json"),
		"user override": filepath.Join(env.Home, "alt", "settings.json"),
	}
	for name, path := range cases {
		content := moltenClaudeSettings
		if name == "invalid JSON" {
			content = "{ // molten agent state done\n"
		}
		caseEnv := env
		if name == "user override" {
			caseEnv.Getenv = func(key string) string {
				if key == "CLAUDE_CONFIG_DIR" {
					return filepath.Join(env.Home, "alt")
				}
				return ""
			}
		}
		writeTestFile(t, path, content)
		if !claudeHooksConfigured(caseEnv, sub) {
			t.Fatalf("%s settings (%s) hold the hooks", name, path)
		}
		if name == "user" {
			writeTestFile(t, path, other)
		} else {
			os.Remove(path)
		}
	}
}

func TestCodexHooksDetection(t *testing.T) {
	env := hookTestEnv(t)
	config := filepath.Join(env.Home, ".codex", "config.toml")
	writeTestFile(t, config, "model = \"o4\"\n# "+codexNotifySnippet+"\n")
	if codexHooksConfigured(env, "") {
		t.Fatalf("a commented-out notify is not set up")
	}
	writeTestFile(t, config, "model = \"o4\"\n"+codexNotifySnippet+"\n")
	if !codexHooksConfigured(env, "") {
		t.Fatalf("the documented notify is set up")
	}
	alt := filepath.Join(env.Home, "codexhome")
	writeTestFile(t, filepath.Join(alt, "config.toml"), codexNotifySnippet)
	os.Remove(config)
	env.Getenv = func(key string) string {
		if key == "CODEX_HOME" {
			return alt
		}
		return ""
	}
	if !codexHooksConfigured(env, "") {
		t.Fatalf("CODEX_HOME's config is read")
	}
	os.Remove(filepath.Join(alt, "config.toml"))
	hooks := filepath.Join(alt, "hooks.json")
	writeTestFile(t, hooks, `{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"afplay done.wav"}]}]}}`)
	if codexHooksConfigured(env, "") {
		t.Fatalf("a hooks.json that does not run molten: not set up")
	}
	// #988: the documented hooks.json snippet.
	writeTestFile(t, hooks, codexHooksSnippet)
	if !codexHooksConfigured(env, "") {
		t.Fatalf("the documented hooks.json is set up")
	}
}

// #988: one handler for every event of both agents; the snippets are valid hooks files of the shape both agents read.
func TestAgentStateHooksShareOneHandler(t *testing.T) {
	for agent, command := range map[string]string{AgentIdClaude: ClaudeStateHookCommand, AgentIdCodex: CodexStateHookCommand, AgentIdKimi: KimiStateHookCommand} {
		for _, h := range AgentStateHooks(agent) {
			if h.Command != command || !IsAgentStateHookCommand(h.Command) || !IsAgentSessionHookCommand(h.Command) {
				t.Errorf("%s %s: %q", agent, h.Event, h.Command)
			}
			if agent == AgentIdCodex && (h.Event == "Notification" || h.Timeout != CodexStateHookTimeout) {
				t.Errorf("codex %s: %+v (Codex has no Notification event; a fixed timeout)", h.Event, h)
			}
		}
	}
	if len(AgentStateHooks(AgentIdKimi)) != 11 || !strings.Contains(kimiHooksSnippet, "[[hooks]]\nevent = \"PermissionRequest\"") ||
		!strings.Contains(kimiHooksSnippet, "command = \"[ -n \\\"$WAVETERM_BLOCKID\\\" ] && molten agent hook --agent kimi || true\"") {
		t.Errorf("kimi TOML snippet: %q", kimiHooksSnippet)
	}
	if AgentStateHooks("gemini") != nil {
		t.Error("no hooks for an agent MoltenTerm does not integrate")
	}
	for name, snippet := range map[string]string{"claude": claudeHooksSnippet, "codex": codexHooksSnippet} {
		var parsed claudeSettingsHooks
		if err := json.Unmarshal([]byte(snippet), &parsed); err != nil {
			t.Fatalf("%s snippet: %v", name, err)
		}
		if len(parsed.Hooks) != len(AgentStateHooks(name)) {
			t.Errorf("%s snippet events: %v", name, parsed.Hooks)
		}
	}
	// Hooks pasted from an earlier agent-states.md still count.
	for _, old := range []string{"molten agent state done --agent claude", "molten agent session --agent claude --stdin"} {
		if !IsAgentStateHookCommand(old) && !IsAgentSessionHookCommand(old) {
			t.Errorf("%q no longer recognised", old)
		}
	}
}

// #2790: the plan reminder after a compaction or a resume rides on the SessionStart hook every agent already gets, so it
// is installed and refreshed with the others: that hook runs the handler, with no matcher that would leave out a
// compaction or a resume, in the launcher's hooks, the Hooks offer's snippets and Kimi Code's block alike; and every
// agent MoltenTerm gives hooks has its reminder. The same hook tells the agent who it is at every start (#3044): that is
// how an agent that never opens a page, with no MCP server and no skill, learns that it has a first name and signs.
func TestSessionStartHookCarriesThePlanReminder(t *testing.T) {
	for _, agent := range []string{AgentIdClaude, AgentIdCodex, AgentIdKimi} {
		i := slices.IndexFunc(AgentStateHooks(agent), func(e AgentHookEntry) bool { return e.Event == agenthook.HookEventSessionStart })
		if i < 0 {
			t.Fatalf("%s: no SessionStart hook", agent)
		}
		if h := AgentStateHooks(agent)[i]; h.Matcher != "" || !IsAgentHookCommand(h.Command) {
			t.Errorf("%s SessionStart: %+v", agent, h)
		}
		if agenthook.PlanReminder(agent) == "" {
			t.Errorf("%s: no plan reminder", agent)
		}
		if got := agenthook.SessionStartText("startup", agent); got != agenthook.IdentityReminder {
			t.Errorf("%s: a startup says %q, not who the agent is", agent, got)
		}
	}
	for name, snippet := range map[string]string{"claude": claudeHooksSnippet, "codex": codexHooksSnippet} {
		var parsed struct {
			Hooks map[string][]map[string]any `json:"hooks"`
		}
		if err := json.Unmarshal([]byte(snippet), &parsed); err != nil {
			t.Fatalf("%s snippet: %v", name, err)
		}
		groups := parsed.Hooks[agenthook.HookEventSessionStart]
		if len(groups) != 1 || groups[0]["matcher"] != nil {
			t.Errorf("%s snippet SessionStart: %v", name, groups)
		}
	}
	block := kimiHooksSnippet[strings.Index(kimiHooksSnippet, "event = \"SessionStart\""):]
	if next := strings.Index(block, "[[hooks]]"); next >= 0 {
		block = block[:next]
	}
	if strings.Contains(block, "matcher") || !strings.Contains(block, "molten agent hook --agent kimi") {
		t.Errorf("kimi SessionStart block: %q", block)
	}
}

func TestHookOfferRules(t *testing.T) {
	env := hookTestEnv(t)
	cwd := filepath.Join(env.Home, "proj")

	offer := MakeAgentHookOffer(env, "claude", cwd, false)
	if !offer.Show || offer.File != "~/.claude/settings.json" || offer.Language != "json" || offer.Snippet != claudeHooksSnippet || offer.AgentName != "Claude Code" {
		t.Fatalf("a Claude Code without hooks gets the offer: %+v", offer)
	}
	if offer := MakeAgentHookOffer(env, "codex", cwd, false); !offer.Show || offer.File != "~/.codex/hooks.json" || offer.Language != "json" || offer.Snippet != codexHooksSnippet {
		t.Fatalf("a Codex without hooks gets the hooks.json offer: %+v", offer)
	}
	if offer := MakeAgentHookOffer(env, "kimi", cwd, false); !offer.Show || offer.File != "~/.kimi-code/config.toml" || offer.Language != "toml" || offer.Snippet != kimiHooksSnippet {
		t.Fatalf("a Kimi Code without hooks gets the TOML offer: %+v", offer)
	}
	for _, agent := range []string{"gemini", "opencode", "my-agent"} {
		if offer := MakeAgentHookOffer(env, agent, cwd, false); offer.Show || offer.Reason != HookOfferUnsupported {
			t.Fatalf("%s has no documented snippet: %+v", agent, offer)
		}
	}
	if offer := MakeAgentHookOffer(env, "claude", cwd, true); offer.Show || offer.Reason != HookOfferHooked {
		t.Fatalf("hooks that reported: no offer: %+v", offer)
	}

	writeTestFile(t, filepath.Join(cwd, ".claude", "settings.json"), moltenClaudeSettings)
	if offer := MakeAgentHookOffer(env, "claude", cwd, false); offer.Show || offer.Reason != HookOfferConfigured {
		t.Fatalf("set up in the project: no offer: %+v", offer)
	}
	if offer := MakeAgentHookOffer(env, "claude", filepath.Join(env.Home, "elsewhere"), false); !offer.Show {
		t.Fatalf("another project without hooks still gets it: %+v", offer)
	}

	if err := SetAgentDeclined(env.DataDir, "claude-code", true); err != nil {
		t.Fatal(err)
	}
	if offer := MakeAgentHookOffer(env, "claude", "", false); offer.Show || offer.Reason != HookOfferRemoved {
		t.Fatalf("molten agent remove claude-code refuses the offer too: %+v", offer)
	}
	if offer := MakeAgentHookOffer(env, "codex", "", false); !offer.Show {
		t.Fatalf("removing Claude Code's guides leaves Codex alone: %+v", offer)
	}

	if err := DeclineAgentHooksOffer(env.DataDir, "codex"); err != nil {
		t.Fatal(err)
	}
	if offer := MakeAgentHookOffer(env, "codex", "", false); offer.Show || offer.Reason != HookOfferDeclined {
		t.Fatalf("a dismissed offer does not come back: %+v", offer)
	}
	if err := MarkAgentHooksSeen(env.DataDir, "claude"); err != nil {
		t.Fatal(err)
	}
	if offer := MakeAgentHookOffer(env, "claude", "", false); offer.Show || offer.Reason != HookOfferSeen {
		t.Fatalf("hooks seen in an earlier run: no offer: %+v", offer)
	}
}

func TestHookOfferMemoryKeepsTheGuidesRecord(t *testing.T) {
	env := testAgentEnv(t)
	if err := SetAgentDeclined(env.DataDir, "gemini-cli", true); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := DeclineAgentHooksOffer(env.DataDir, "claude"); err != nil {
			t.Fatal(err)
		}
		if err := MarkAgentHooksSeen(env.DataDir, "codex"); err != nil {
			t.Fatal(err)
		}
	}
	state, err := readAgentGuidesState(env.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(state.Declined, ",") != "gemini-cli" || strings.Join(state.HooksDeclined, ",") != "claude" || strings.Join(state.HooksSeen, ",") != "codex" {
		t.Fatalf("record %+v", state)
	}
	if !IsAgentDeclined(env.DataDir, "gemini-cli") || IsAgentHooksOfferDeclined(env.DataDir, "codex") || !AgentHooksSeen(env.DataDir, "codex") {
		t.Fatalf("lookups disagree with the record %+v", state)
	}

	writeTestFile(t, agentGuidesFile(env.DataDir), "{broken")
	if err := DeclineAgentHooksOffer(env.DataDir, "codex"); err == nil {
		t.Fatalf("an unreadable record is not overwritten")
	}
	if IsAgentHooksOfferDeclined(env.DataDir, "claude") {
		t.Fatalf("an unreadable record remembers nothing")
	}
}

func TestAgentStatesDocPath(t *testing.T) {
	dataDir := t.TempDir()
	path, err := AgentStatesDocPath(dataDir, "9.9.9")
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil || !strings.Contains(string(data), claudeHooksSnippet) {
		t.Fatalf("doc at %s: %v", path, err)
	}
	if filepath.Dir(path) != DocsDir(dataDir, "9.9.9") {
		t.Fatalf("written where molten docs writes: %s", path)
	}
}

// FR-SHELL-040: the companion opens agent-integrations.md the same way; other names are refused.
func TestAgentDocPath(t *testing.T) {
	dataDir := t.TempDir()
	path, err := AgentDocPath(dataDir, "9.9.9", AgentIntegrationsDocFile)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil || !strings.Contains(string(data), "agent:integrateoff") {
		t.Fatalf("guide at %s: %v", path, err)
	}
	if def, err := AgentDocPath(dataDir, "9.9.9", ""); err != nil || filepath.Base(def) != agentStatesDocFile {
		t.Fatalf("default guide %s: %v", def, err)
	}
	if _, err := AgentDocPath(dataDir, "9.9.9", "../secret.md"); err == nil {
		t.Fatalf("an unknown guide is refused")
	}
}

// #2543, #2595: Claude Code and Codex user files holding older MoltenTerm hooks get the update offer with the
// differences, which Apply writes, even once hooks reported; the current recipe, or a dismissed revision, offers
// nothing.
func TestManualHookUpdateShowsDifferences(t *testing.T) {
	for _, tc := range []struct {
		agent string
		file  func(env AgentEnv) string
	}{
		{AgentIdClaude, func(env AgentEnv) string { return filepath.Join(env.Home, ".claude", "settings.json") }},
		{AgentIdCodex, func(env AgentEnv) string { return filepath.Join(env.Home, ".codex", "hooks.json") }},
	} {
		t.Run(tc.agent, func(t *testing.T) {
			env := hookTestEnv(t)
			setup := agentHookSetups[tc.agent]
			writeTestFile(t, tc.file(env), setup.snippet)
			if offer := MakeAgentHookOffer(env, tc.agent, "", true); offer.Show || offer.UpdateKind != "" || len(offer.Changes) != 0 {
				t.Fatalf("the current recipe offers nothing: %+v", offer)
			}
			older := `{"model":"x","hooks":{"Stop":[{"hooks":[{"type":"command","command":"[ -n \"$WAVETERM_BLOCKID\" ] && molten agent state done --agent ` + tc.agent + ` || true"}]}],` +
				`"PreCompact":[{"hooks":[{"type":"command","command":"molten agent hook --agent ` + tc.agent + `"}]}]}}`
			writeTestFile(t, tc.file(env), older)
			offer := MakeAgentHookOffer(env, tc.agent, "", true)
			if !offer.Show || offer.Status != HookStatusDefinitionUpdate || offer.UpdateKind != HookUpdateDefinition || offer.UpdateKey == "" || !offer.CanApply || !offer.CanRemove || !offer.Persistent || offer.Action != HookActionUpdate {
				t.Fatalf("older hooks: %+v", offer)
			}
			stop := AgentStateHooks(tc.agent)[slices.IndexFunc(AgentStateHooks(tc.agent), func(e AgentHookEntry) bool { return e.Event == "Stop" })]
			for _, want := range []AgentHookChange{
				{Kind: HookChangeChanged, Event: "Stop", Field: HookFieldCommand, Installed: `[ -n "$WAVETERM_BLOCKID" ] && molten agent state done --agent ` + tc.agent + ` || true`, Available: stop.Command},
				{Kind: HookChangeAdded, Event: "SessionStart"},
				{Kind: HookChangeRemoved, Event: "PreCompact"},
			} {
				if !slices.Contains(offer.Changes, want) {
					t.Fatalf("missing %+v in %+v", want, offer.Changes)
				}
			}
			if again := MakeAgentHookOffer(env, tc.agent, "", true); again.UpdateKey != offer.UpdateKey || !slices.Equal(again.Changes, offer.Changes) {
				t.Fatalf("the revision is stable: %+v vs %+v", again, offer)
			}
			if err := DeclineAgentHookUpdate(env.DataDir, tc.agent, offer.UpdateKey); err != nil {
				t.Fatal(err)
			}
			if dismissed := MakeAgentHookOffer(env, tc.agent, "", true); dismissed.Show || dismissed.Reason != HookOfferDeclined {
				t.Fatalf("a dismissed revision: %+v", dismissed)
			}
		})
	}
}
