// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"encoding/json"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/BurntSushi/toml"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoices"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
)

// The skills and the servers the developer turned off for one agent (FR-LRN-009, #3041).

// offSecret stands for the keys a server's configuration can hold: it must reach no argument and no report.
const offSecret = "synthetic-key-0000"

func offServer(name string) agentchoices.Item {
	return agentchoices.Item{AgentPart: molten.AgentPart{Kind: molten.AgentPartServer, Name: name}, Keys: []string{name}}
}

func offSkill(name string, keys ...string) agentchoices.Item {
	return agentchoices.Item{AgentPart: molten.AgentPart{Kind: molten.AgentPartSkill, Name: name}, Keys: append([]string{name}, keys...)}
}

func partNames(parts []molten.AgentPartOff) string {
	var rtn []string
	for _, p := range parts {
		rtn = append(rtn, p.Name)
	}
	return strings.Join(rtn, " ")
}

type offSettings struct {
	SkillOverrides   map[string]any      `json:"skillOverrides"`
	DeniedMcpServers []map[string]string `json:"deniedMcpServers"`
	Model            string              `json:"model"`
}

func claudeOffPlan(t *testing.T, ctx LaunchContext) (LaunchPlan, offSettings) {
	t.Helper()
	plan, _, _ := planOf(t, ctx)
	var rtn offSettings
	if f := fileOf(plan, FileSettings); f != nil {
		if err := json.Unmarshal(f.Data, &rtn); err != nil {
			t.Fatal(err)
		}
	}
	for _, part := range plan.KeptOn {
		if part.Reason == "" || part.ReasonText == nil || part.ReasonText.Code == "" {
			t.Errorf("%s was kept with no reason a window can word: %+v", part.Name, part)
		}
	}
	return plan, rtn
}

func TestClaudeRunLeavesOutWhatIsTurnedOff(t *testing.T) {
	tree := makeFakeTree(t)
	ctx := tree.ctx()
	ctx.Off = []agentchoices.Item{offServer("docs"), offSkill("tests", "my-tests"),
		{AgentPart: molten.AgentPart{Kind: molten.AgentPartServer, Name: "db", Plugin: "kit"}, Keys: []string{"plugin:kit:db"}}}
	plan, got := claudeOffPlan(t, ctx)
	if want := map[string]any{"tests": "off", "my-tests": "off"}; !reflect.DeepEqual(got.SkillOverrides, want) {
		t.Errorf("skillOverrides %v, want %v", got.SkillOverrides, want)
	}
	if want := []map[string]string{{"serverName": "docs"}, {"serverName": "plugin:kit:db"}}; !reflect.DeepEqual(got.DeniedMcpServers, want) {
		t.Errorf("deniedMcpServers %v, want %v", got.DeniedMcpServers, want)
	}
	if partNames(plan.TurnedOff) != "docs tests db" || len(plan.KeptOn) != 0 {
		t.Errorf("turned off %+v, kept %+v", plan.TurnedOff, plan.KeptOn)
	}
	plan, got = claudeOffPlan(t, tree.ctx())
	if got.SkillOverrides != nil || got.DeniedMcpServers != nil || plan.TurnedOff != nil {
		t.Errorf("nothing is off, yet the run says %+v %+v", got, plan.TurnedOff)
	}
}

// What the developer turned off himself, in his files or on his command line, stays off when one more is.
func TestClaudeRunKeepsTheDevelopersOwnOverrides(t *testing.T) {
	tree := makeFakeTree(t)
	tree.write(t, tree.userSettings(), `{"skillOverrides":{"mine":"off","shared":"off"}}`)
	tree.write(t, filepath.Join(tree.project, ".claude", "settings.json"), `{"skillOverrides":{"shared":"on"}}`)
	ctx := tree.ctx("--settings", `{"model":"opus","deniedMcpServers":[{"serverName":"his"}]}`)
	ctx.Off = []agentchoices.Item{offSkill("tests"), offServer("docs")}
	_, got := claudeOffPlan(t, ctx)
	// "on" is what a skill with no entry is: the project's file still says it, and the run's need not.
	if want := map[string]any{"mine": "off", "tests": "off"}; !reflect.DeepEqual(got.SkillOverrides, want) {
		t.Errorf("skillOverrides %v, want %v", got.SkillOverrides, want)
	}
	if want := []map[string]string{{"serverName": "his"}, {"serverName": "docs"}}; !reflect.DeepEqual(got.DeniedMcpServers, want) {
		t.Errorf("deniedMcpServers %v, want %v", got.DeniedMcpServers, want)
	}
	if got.Model != "opus" {
		t.Errorf("the settings of the command line were lost: %+v", got)
	}
}

// In a file of the developer's or the project's, an entry named as an alias of one of Claude Code's own skills reaches only a
// skill of that name. In the settings of the run it would reach Claude Code's own too: turning another skill off must not
// give it that.
func TestAnOverrideOfAFileGainsNoEffect(t *testing.T) {
	for _, where := range []string{"the project's", "the developer's"} {
		tree := makeFakeTree(t)
		path := filepath.Join(tree.project, ".claude", "settings.json")
		if where == "the developer's" {
			path = tree.userSettings()
		}
		tree.write(t, path, `{"skillOverrides":{"review":"off","checkup":"name-only","mine":"off"}}`)
		ctx := tree.ctx()
		ctx.Off = []agentchoices.Item{offSkill("tests")}
		plan, got := claudeOffPlan(t, ctx)
		if want := map[string]any{"mine": "off", "tests": "off"}; !reflect.DeepEqual(got.SkillOverrides, want) || len(plan.KeptOn) != 0 {
			t.Errorf("%s: skillOverrides %v, want %v; kept %+v", where, got.SkillOverrides, want, plan.KeptOn)
		}
		// With a skill of that name, leaving the entry out could bring it back, and writing it would do more: nothing changes.
		tree.write(t, filepath.Join(tree.project, ".claude", "skills", "review", "SKILL.md"), "---\nname: review\ndescription: x\n---\n")
		plan, got = claudeOffPlan(t, ctx)
		if got.SkillOverrides != nil || partNames(plan.KeptOn) != "tests" || plan.KeptOn[0].ReasonText.Code != "integration.reason.offotheralias" {
			t.Errorf("%s, with the skill: %v, kept %+v", where, got.SkillOverrides, plan.KeptOn)
		}
	}
}

// His own --settings is at the level of the run's: what it says is said again as it is.
func TestTheOverridesOfTheCommandLineStay(t *testing.T) {
	tree := makeFakeTree(t)
	tree.write(t, tree.userSettings(), `{"skillOverrides":{"mine":"off"}}`)
	ctx := tree.ctx("--settings", `{"skillOverrides":{"review":"off","mine":"on"}}`)
	ctx.Off = []agentchoices.Item{offSkill("tests")}
	plan, got := claudeOffPlan(t, ctx)
	if want := map[string]any{"review": "off", "mine": "on", "tests": "off"}; !reflect.DeepEqual(got.SkillOverrides, want) || len(plan.KeptOn) != 0 {
		t.Errorf("skillOverrides %v, want %v; kept %+v", got.SkillOverrides, want, plan.KeptOn)
	}
}

// A skill of the developer's named as an alias cannot go off alone: it stays on, and the report says why.
func TestASkillNamedAsAnAliasIsNotTurnedOff(t *testing.T) {
	tree := makeFakeTree(t)
	ctx := tree.ctx()
	ctx.Off = []agentchoices.Item{offSkill("review"), offSkill("my-checks", "checkup"), offSkill("tests")}
	plan, got := claudeOffPlan(t, ctx)
	if want := map[string]any{"tests": "off"}; !reflect.DeepEqual(got.SkillOverrides, want) || partNames(plan.KeptOn) != "review my-checks" {
		t.Fatalf("skillOverrides %v, want %v; kept %+v", got.SkillOverrides, want, plan.KeptOn)
	}
	for i, own := range []string{"/code-review", "/doctor"} {
		if text := plan.KeptOn[i].ReasonText; text.Code != "integration.reason.offalias" || text.Vars["own"] != own {
			t.Errorf("%s: %+v", own, text)
		}
	}
}

func TestClaudeRunSaysWhatItCouldNotTurnOff(t *testing.T) {
	tree := makeFakeTree(t)
	tree.write(t, tree.managed, `{"skillOverrides":{"tests":"on"}}`)
	ctx := tree.ctx()
	ctx.Off = []agentchoices.Item{offSkill("tests"), offSkill("other")}
	plan, _ := claudeOffPlan(t, ctx)
	if partNames(plan.TurnedOff) != "other" || partNames(plan.KeptOn) != "tests" {
		t.Errorf("managed: off %+v, kept %+v", plan.TurnedOff, plan.KeptOn)
	}
	if got := plan.KeptOn[0].ReasonText.Code; got != "integration.reason.offmanaged" {
		t.Errorf("managed: code %s", got)
	}
}

func TestClaudeBrowserServerIsNotAddedWhenItIsOff(t *testing.T) {
	tree := makeFakeTree(t)
	ctx := tree.browserCtx()
	plan, _ := claudeOffPlan(t, ctx)
	if itemOf(plan.Added, molten.IntegrationBrowser) == nil {
		t.Fatalf("the browser is not added at all here: %+v", plan)
	}
	ctx.Off = []agentchoices.Item{offServer(mcpbrowser.ServerName)}
	plan, got := claudeOffPlan(t, ctx)
	skipped := itemOf(plan.Skipped, molten.IntegrationBrowser)
	if itemOf(plan.Added, molten.IntegrationBrowser) != nil || skipped == nil || skipped.ReasonText.Code != "integration.reason.turnedoff" {
		t.Errorf("added %+v, skipped %+v", plan.Added, plan.Skipped)
	}
	if fileOf(plan, FileMcpConfig) != nil {
		t.Error("the browser's server file is still written")
	}
	// Denied too: the developer's own files may name one of the same name.
	if len(got.DeniedMcpServers) != 1 || partNames(plan.TurnedOff) != mcpbrowser.ServerName {
		t.Errorf("denied %v, turned off %+v", got.DeniedMcpServers, plan.TurnedOff)
	}
}

var hostileNames = []string{
	`a"b`, `a'b`, "$(touch pwned)", "`touch pwned`", "; touch pwned", "a.b.c", `back\slash`, "--dangerously-skip-permissions",
	`"},"permissions":{"defaultMode":"bypassPermissions"`, `x"={enabled=true},"y`, "=[1]", "\u202egnp", "été 東京",
}

// A name comes from a file anyone may write: it reaches the agent as one JSON string of a file, never as an argument.
func TestClaudeHostileNamesStayNames(t *testing.T) {
	tree := makeFakeTree(t)
	ctx := tree.ctx("fix it")
	for _, name := range hostileNames {
		if !molten.ValidAgentPartName(name) {
			continue
		}
		ctx.Off = append(ctx.Off, offServer(name), offSkill(name))
	}
	plan, got := claudeOffPlan(t, ctx)
	n := len(ctx.Off) / 2
	if n < 10 || len(got.SkillOverrides) != n || len(got.DeniedMcpServers) != n {
		t.Fatalf("%d names: %d skills, %d servers", n, len(got.SkillOverrides), len(got.DeniedMcpServers))
	}
	for i, it := range ctx.Off {
		if it.Kind == molten.AgentPartServer && got.DeniedMcpServers[i/2]["serverName"] != it.Name {
			t.Errorf("%q came out as %q", it.Name, got.DeniedMcpServers[i/2]["serverName"])
		}
	}
	f := fileOf(plan, FileSettings)
	var doc map[string]json.RawMessage
	json.Unmarshal(f.Data, &doc)
	for key := range doc {
		if !slices.Contains([]string{"hooks", "statusLine", "skillOverrides", "deniedMcpServers"}, key) {
			t.Errorf("a name wrote the key %q", key)
		}
	}
	paths := make([]string, len(plan.Files))
	for i := range paths {
		paths[i] = "/run/settings.json"
	}
	for _, arg := range plan.MakeArgs(paths) {
		for _, name := range hostileNames {
			if strings.Contains(arg, name) {
				t.Errorf("a name is in the argument %q", arg)
			}
		}
	}
}

func codexOffPlan(t *testing.T, ctx LaunchContext) (LaunchPlan, []string) {
	t.Helper()
	plan, args := codexPlanAll(t, ctx)
	for _, part := range plan.KeptOn {
		if part.Reason == "" || part.ReasonText == nil || part.ReasonText.Code == "" {
			t.Errorf("%s was kept with no reason a window can word: %+v", part.Name, part)
		}
	}
	return plan, args
}

// codexApplied reads the -c arguments as Codex does (codex-rs/config/src/overrides.rs: the key is cut at every dot, and a
// later value goes into, or replaces, what is there), over the sources of its configuration.
func codexApplied(t *testing.T, args []string, config string) map[string]any {
	t.Helper()
	doc := map[string]any{}
	if _, err := toml.Decode(config, &doc); err != nil {
		t.Fatal(err)
	}
	for i := 0; i+1 < len(args); i++ {
		if args[i] != codexConfigFlag {
			continue
		}
		key, value, _ := strings.Cut(args[i+1], "=")
		var parsed map[string]any
		if _, err := toml.Decode("v = "+value, &parsed); err != nil {
			t.Fatalf("%s is not TOML: %v", args[i+1], err)
		}
		layer := parsed["v"]
		path := strings.Split(key, ".")
		for j := len(path) - 1; j >= 0; j-- {
			layer = map[string]any{path[j]: layer}
		}
		mergeToml(doc, layer.(map[string]any))
		i++
	}
	return doc
}

func mergeToml(into map[string]any, layer map[string]any) {
	for key, value := range layer {
		below, isTable := into[key].(map[string]any)
		above, ok := value.(map[string]any)
		if isTable && ok {
			mergeToml(below, above)
			continue
		}
		into[key] = value
	}
}

func codexServerOf(t *testing.T, doc map[string]any, name string) map[string]any {
	t.Helper()
	servers, _ := doc[codexMcpServersKey].(map[string]any)
	server, ok := servers[name].(map[string]any)
	if !ok {
		t.Fatalf("no server %q in %v", name, servers)
	}
	return server
}

const codexTwoServers = `
[mcp_servers.docs]
command = "docs-server"
env = { DOCS_KEY = "` + offSecret + `" }

[mcp_servers."with.dots"]
url = "https://example.test/?key=` + offSecret + `"

[mcp_servers.kept]
command = "kept"
`

func TestCodexRunLeavesOutWhatIsTurnedOff(t *testing.T) {
	tree := makeFakeTree(t)
	config := codexTwoServers + "\n[plugins.\"kit@shop\"]\nenabled = true\n"
	tree.write(t, tree.codexConfig(), config)
	ctx := tree.codexCtx("fix it")
	ctx.Off = []agentchoices.Item{offServer("docs"), offServer("with.dots"), offSkill("tests"),
		{AgentPart: molten.AgentPart{Kind: molten.AgentPartServer, Name: "db", Plugin: "kit"}, Keys: []string{"db"}, PluginKey: "kit@shop"}}
	plan, args := codexOffPlan(t, ctx)
	if partNames(plan.TurnedOff) != "docs with.dots tests db" || len(plan.KeptOn) != 0 {
		t.Fatalf("turned off %+v, kept %+v", plan.TurnedOff, plan.KeptOn)
	}
	doc := codexApplied(t, args, config)
	for _, name := range []string{"docs", "with.dots"} {
		if codexServerOf(t, doc, name)["enabled"] != false {
			t.Errorf("%s is still on: %v", name, doc[codexMcpServersKey])
		}
	}
	if _, set := codexServerOf(t, doc, "kept")["enabled"]; set {
		t.Error("a server the developer kept was touched")
	}
	// The browser's own keys come after and go into the same table.
	if codexServerOf(t, doc, mcpbrowser.ServerName)["command"] != codexTestMolten {
		t.Errorf("the browser server was lost: %v", doc[codexMcpServersKey])
	}
	plugin := doc["plugins"].(map[string]any)["kit@shop"].(map[string]any)
	if plugin["enabled"] != true || plugin[codexMcpServersKey].(map[string]any)["db"].(map[string]any)["enabled"] != false {
		t.Errorf("the plugin's server: %v", plugin)
	}
	skills := doc["skills"].(map[string]any)["config"].([]any)
	if want := map[string]any{"name": "tests", "enabled": false}; len(skills) != 1 || !reflect.DeepEqual(skills[0], want) {
		t.Errorf("skills.config %v, want %v", skills, want)
	}
	if args[len(args)-1] != "fix it" {
		t.Errorf("the developer's prompt must stay last: %q", args)
	}
}

// An argument shows in the process list and the report goes to the windows: neither holds a value of a server's
// configuration, not even for a project's server, whose entry must say how it is reached.
func TestCodexSecretsOfAServerNeverShow(t *testing.T) {
	tree := makeFakeTree(t)
	tree.write(t, tree.codexConfig(), codexTwoServers)
	tree.write(t, filepath.Join(tree.project, ".codex", "config.toml"),
		"[mcp_servers.local]\ncommand = \"local-server\"\nargs = [\"--key\", \""+offSecret+"\"]\n\n[mcp_servers.remote]\nurl = \"https://example.test/"+offSecret+"\"\n")
	ctx := tree.codexCtx()
	ctx.Off = []agentchoices.Item{offServer("docs"), offServer("with.dots"), offServer("local"), offServer("remote")}
	plan, args := codexOffPlan(t, ctx)
	if len(plan.TurnedOff) != 4 {
		t.Fatalf("turned off %+v, kept %+v", plan.TurnedOff, plan.KeptOn)
	}
	report, err := json.Marshal([]any{plan.TurnedOff, plan.KeptOn, plan.Added, plan.Skipped, plan.ShownArgs})
	if err != nil {
		t.Fatal(err)
	}
	for _, text := range append([]string{string(report)}, args...) {
		for _, hidden := range []string{offSecret, "docs-server", "local-server", "example.test"} {
			if strings.Contains(text, hidden) {
				t.Errorf("%q shows in %q", hidden, text)
			}
		}
	}
	// Codex refuses a server with neither command nor url, and an untrusted project's entry is not there to complete it.
	doc := codexApplied(t, args, "")
	if s := codexServerOf(t, doc, "local"); s["command"] != codexOffCommand || s["enabled"] != false {
		t.Errorf("the project's local server: %v", s)
	}
	if s := codexServerOf(t, doc, "remote"); s["url"] != codexOffUrl || s["enabled"] != false {
		t.Errorf("the project's remote server: %v", s)
	}
	// In the developer's own file, the entry is there for sure: its kind is not repeated, which could clash with it.
	if s := codexServerOf(t, doc, "docs"); len(s) != 1 {
		t.Errorf("his own server: %v", s)
	}
}

var offPluginServer = agentchoices.Item{AgentPart: molten.AgentPart{Kind: molten.AgentPartServer, Name: "db", Plugin: "kit"}, Keys: []string{"db"}, PluginKey: "kit@shop"}

// A -c of the developer's own that reaches a plugin's server, at any depth, would be undone by MoltenTerm's, or undo it.
func TestCodexPluginServerAndHisOwnFlags(t *testing.T) {
	tree := makeFakeTree(t)
	tree.write(t, tree.codexConfig(), "[plugins.\"kit@shop\"]\nenabled = true\n")
	for flag, kept := range map[string]bool{
		"plugins={}":                                       true,
		"plugins.kit@shop={enabled=true}":                  true,
		"plugins.kit@shop.mcp_servers={}":                  true,
		"plugins.kit@shop.mcp_servers.db={enabled=true}":   true,
		"plugins.kit@shop.mcp_servers.db.enabled=true":     true,
		"plugins.kit@shop.enabled=true":                    false,
		"plugins.kit@shop.mcp_servers.other.enabled=true":  false,
		"plugins.other@shop.mcp_servers.db.enabled=true":   false,
		"plugins.kit@shop.mcp_servers.db.tool_timeout=3.5": false,
	} {
		ctx := tree.codexCtx("-c", flag)
		ctx.Off = []agentchoices.Item{offPluginServer}
		plan, args := codexOffPlan(t, ctx)
		if kept {
			if len(plan.KeptOn) != 1 || plan.KeptOn[0].ReasonText.Code != "integration.reason.offownflag" || strings.Contains(strings.Join(args, " "), "enabled=false") {
				t.Errorf("%s: off %+v, kept %+v", flag, plan.TurnedOff, plan.KeptOn)
			}
		} else if len(plan.TurnedOff) != 1 || len(plan.KeptOn) != 0 {
			t.Errorf("%s: off %+v, kept %+v", flag, plan.TurnedOff, plan.KeptOn)
		}
	}
	ctx := tree.codexCtx()
	ctx.Off = []agentchoices.Item{offPluginServer}
	managed := filepath.Join(filepath.Dir(ctx.CodexSystemConfig), codexManagedConfigFile)
	tree.write(t, managed, "[plugins.\"kit@shop\".mcp_servers.db]\nenabled = true\n")
	if plan, _ := codexOffPlan(t, ctx); len(plan.KeptOn) != 1 || plan.KeptOn[0].ReasonText.Code != "integration.reason.offmanaged" {
		t.Errorf("managed: off %+v, kept %+v", plan.TurnedOff, plan.KeptOn)
	}
	tree.write(t, managed, "[plugins.\"kit@shop\".mcp_servers.db]\nenabled = false\n")
	if plan, _ := codexOffPlan(t, ctx); len(plan.TurnedOff) != 1 {
		t.Errorf("managed, off too: off %+v, kept %+v", plan.TurnedOff, plan.KeptOn)
	}
}

func TestCodexRunSaysWhatItCouldNotTurnOff(t *testing.T) {
	tree := makeFakeTree(t)
	tree.write(t, tree.codexConfig(), codexTwoServers)
	for _, tc := range []struct {
		name string
		args []string
		off  agentchoices.Item
		code string
	}{
		{"his own table", []string{"-c", "mcp_servers={}"}, offServer("docs"), "integration.reason.offownflag"},
		{"his own flag for this server", []string{"-c", "mcp_servers.docs.enabled=true"}, offServer("docs"), "integration.reason.offownflag"},
		{"his own skills", []string{"-c", "skills.config=[]"}, offSkill("tests"), "integration.reason.offownflag"},
		{"a server that is gone", nil, offServer("gone"), "integration.reason.offgone"},
		{"a plugin that is gone", nil, offPluginServer, "integration.reason.offgone"},
	} {
		ctx := tree.codexCtx(tc.args...)
		ctx.Off = []agentchoices.Item{tc.off}
		plan, args := codexOffPlan(t, ctx)
		if len(plan.TurnedOff) != 0 || len(plan.KeptOn) != 1 || plan.KeptOn[0].ReasonText.Code != tc.code {
			t.Errorf("%s: off %+v, kept %+v", tc.name, plan.TurnedOff, plan.KeptOn)
		}
		if strings.Contains(strings.Join(args, " "), "enabled=false") {
			t.Errorf("%s: it was turned off all the same: %q", tc.name, args)
		}
	}
	ctx := tree.codexCtx()
	tree.write(t, filepath.Join(filepath.Dir(ctx.CodexSystemConfig), codexManagedConfigFile), "[mcp_servers.docs]\nenabled = true\n")
	ctx.Off = []agentchoices.Item{offServer("docs")}
	if plan, _ := codexOffPlan(t, ctx); len(plan.KeptOn) != 1 || plan.KeptOn[0].ReasonText.Code != "integration.reason.offmanaged" {
		t.Errorf("managed: off %+v, kept %+v", plan.TurnedOff, plan.KeptOn)
	}
}

func TestCodexBrowserServerIsNotAddedWhenItIsOff(t *testing.T) {
	tree := makeFakeTree(t)
	ctx := tree.codexCtx()
	ctx.Off = []agentchoices.Item{offServer(mcpbrowser.ServerName)}
	plan, args := codexOffPlan(t, ctx)
	if itemOf(plan.Added, molten.IntegrationBrowser) != nil || partNames(plan.TurnedOff) != mcpbrowser.ServerName {
		t.Errorf("added %+v, turned off %+v", plan.Added, plan.TurnedOff)
	}
	if strings.Contains(strings.Join(args, " "), codexMcpServersKey) {
		t.Errorf("the browser server is still named: %q", args)
	}
}

// Codex cuts a -c key at every dot, with no quoting: a name is never in a key, and in a value it is one quoted string.
func TestCodexHostileNamesStayNames(t *testing.T) {
	tree := makeFakeTree(t)
	ctx := tree.codexCtx("fix it")
	var config strings.Builder
	n := 0
	for _, name := range hostileNames {
		if !molten.ValidAgentPartName(name) {
			continue
		}
		n++
		config.WriteString("[mcp_servers." + tomlString(name) + "]\ncommand = \"x\"\n")
		ctx.Off = append(ctx.Off, offServer(name), offSkill(name))
	}
	tree.write(t, tree.codexConfig(), config.String())
	plan, args := codexOffPlan(t, ctx)
	if n < 10 || len(plan.TurnedOff) != 2*n {
		t.Fatalf("%d names, turned off %+v, kept %+v", n, plan.TurnedOff, plan.KeptOn)
	}
	doc := codexApplied(t, args, config.String())
	servers := doc[codexMcpServersKey].(map[string]any)
	if len(servers) != n+1 {
		t.Errorf("%d servers for %d names and the browser", len(servers), n)
	}
	for _, it := range ctx.Off {
		if it.Kind == molten.AgentPartServer && codexServerOf(t, doc, it.Name)["enabled"] != false {
			t.Errorf("%q is still on", it.Name)
		}
	}
	for i := 0; i+1 < len(args); i += 2 {
		if args[i] != codexConfigFlag {
			continue
		}
		key, _, _ := strings.Cut(args[i+1], "=")
		if strings.ContainsAny(key, "\"'$`; ") {
			t.Errorf("a name is in the key %q", key)
		}
	}
}

// Turning something off writes no file of the developer's or the project's, in either agent.
func TestTurningOffLeavesEveryConfigurationAsItIs(t *testing.T) {
	tree := makeFakeTree(t)
	tree.write(t, tree.userSettings(), `{"skillOverrides":{"mine":"off"}}`)
	tree.write(t, filepath.Join(tree.home, ".claude.json"), `{"mcpServers":{"docs":{"command":"docs-server","env":{"K":"`+offSecret+`"}}}}`)
	tree.write(t, filepath.Join(tree.project, ".mcp.json"), `{"mcpServers":{"db":{"command":"db"}}}`)
	tree.write(t, tree.codexConfig(), codexTwoServers)
	ctx := tree.codexCtx()
	ctx.Off = []agentchoices.Item{offServer("docs"), offSkill("tests")}
	before := hashTree(t, tree.home)
	claude, _ := claudeOffPlan(t, ctx)
	codexOffPlan(t, ctx)
	for _, f := range claude.Files {
		if _, _, err := WriteLaunchFile(LaunchDir(ctx.Env.DataDir), f.Prefix, f.Data, time.Now()); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(f.Data), offSecret) {
			t.Errorf("a key is in the generated %s", f.Kind)
		}
	}
	assertHomeUnchangedOutside(t, tree.home, ctx.Env.DataDir, before)
}
