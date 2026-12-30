// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoices"
	"github.com/wavetermdev/waveterm/pkg/molten/agenttoolkit"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The skills and the MCP servers the developer turned off for this terminal's agent (FR-LRN-009, #3041), left out of the
// run through the agent's own per-run settings. Claude Code: skillOverrides "off" (/docs/en/skills) and deniedMcpServers
// (/docs/en/managed-mcp: "a server that matches an entry in [...] the --settings flag is blocked") in the generated
// --settings file. Codex: skills.config rules and mcp_servers.<name>.enabled=false, as -c overrides (config-reference).
//
// The names come from files anyone may write (a repository's .mcp.json): they are written as JSON strings or as quoted TOML
// strings inside one argument of the process, and no shell ever reads them. What a run could not leave out is said, with
// its reason: the companion never shows a switch as applied when it is not.

const (
	claudeSkillOverridesKey = "skillOverrides"
	claudeDeniedServersKey  = "deniedMcpServers"
	claudeSkillOff          = "off"
	claudeSkillOn           = "on"

	codexSkillsKey       = "skills"
	codexSkillsConfigKey = "skills.config"
	codexPluginsKey      = "plugins"
	codexEnabledKey      = "enabled"
	// Codex refuses a server with no command and no url, and reads a project's servers only when it trusts the project: the
	// entry that turns one of those off says its kind too. A server that is off is never started, so neither is ever used.
	codexOffCommand = "moltenterm-off"
	codexOffUrl     = "http://127.0.0.1/moltenterm-off"
)

var (
	offReasonOwnFlag = func(flag string) phrase {
		return say(uimsg.Make("integration.reason.offownflag", "flag", flag), "you passed your own "+flag+": it runs as you set it")
	}
	offReasonManaged = say(uimsg.Make("integration.reason.offmanaged"), "your organization's settings keep it on")
	offReasonGone    = say(uimsg.Make("integration.reason.offgone"), "it is no longer in the agent's configuration")
	// offReasonAlias: Claude Code would turn off its own skill with it (agenttoolkit.ClaudeAliasOf).
	offReasonAlias = func(own string) phrase {
		return say(uimsg.Make("integration.reason.offalias", "own", "/"+own), "Claude Code also gives this name to its own /"+own+", which would go off with it")
	}
	// offReasonOtherAlias: writing the settings of another skill again would do that.
	offReasonOtherAlias = func(name string, own string) phrase {
		return say(uimsg.Make("integration.reason.offotheralias", "name", name, "own", "/"+own),
			"your settings already set "+name+", which Claude Code also takes for its own /"+own+": /"+own+" would go off too")
	}
	// browserTurnedOff is why the browser server is not added.
	browserTurnedOff = say(uimsg.Make("integration.reason.turnedoff"), "turned off for this agent")
)

func partOff(part molten.AgentPart, reason phrase) molten.AgentPartOff {
	return molten.AgentPartOff{AgentPart: part, Reason: reason.english, ReasonText: reason.text}
}

func (p *LaunchPlan) turnOff(it agentchoices.Item) {
	p.TurnedOff = append(p.TurnedOff, molten.AgentPartOff{AgentPart: it.AgentPart})
}

func (p *LaunchPlan) keepOn(it agentchoices.Item, reason phrase) {
	p.KeptOn = append(p.KeptOn, partOff(it.AgentPart, reason))
}

// browserIsOff tells whether the developer turned MoltenTerm's own browser server off for this agent: it is then not added.
func browserIsOff(off []agentchoices.Item) bool {
	return agentchoices.Has(off, molten.AgentPart{Kind: molten.AgentPartServer, Name: mcpbrowser.ServerName})
}

// claudeOff is what the generated settings turn off. nil fields: nothing to write.
type claudeOff struct {
	skills  map[string]any
	servers []any
}

func (o claudeOff) empty() bool {
	return len(o.skills) == 0 && len(o.servers) == 0
}

// planClaudeOff makes the skillOverrides and the deniedMcpServers of the run. A list merges across Claude Code's settings
// files, but a key of a higher level replaces the same key below (/docs/en/settings), and nothing says that an object such
// as skillOverrides merges: what the developer's and the project's files restrict is therefore written again
// (claudeOwnOverrides), so that turning one skill off never brings back another one.
func planClaudeOff(off []agentchoices.Item, managed settingsSource, sources []settingsSource, hasSkill func(name string) bool, plan *LaunchPlan) claudeOff {
	var rtn claudeOff
	overrides, unable := claudeOwnOverrides(sources, hasSkill)
	held := claudeOverridesOf(managed)
	for _, it := range off {
		if it.Kind == molten.AgentPartServer {
			for _, key := range it.Keys {
				rtn.servers = append(rtn.servers, map[string]any{"serverName": key})
			}
			plan.turnOff(it)
			continue
		}
		if own := claudeAliasIn(it.Keys); own != "" {
			plan.keepOn(it, offReasonAlias(own))
			continue
		}
		if unable.english != "" {
			plan.keepOn(it, unable)
			continue
		}
		if claudeHeldOn(held, it.Keys) {
			plan.keepOn(it, offReasonManaged)
			continue
		}
		if rtn.skills == nil {
			rtn.skills = overrides
		}
		for _, key := range it.Keys {
			rtn.skills[key] = claudeSkillOff
		}
		plan.turnOff(it)
	}
	return rtn
}

// claudeHeldOn tells whether the organization's settings, which apply above every other, set one of the names to something
// else than off.
func claudeHeldOn(held map[string]any, keys []string) bool {
	for _, key := range keys {
		if value, ok := held[key]; ok && value != claudeSkillOff {
			return true
		}
	}
	return false
}

func claudeOverridesOf(src settingsSource) map[string]any {
	var rtn map[string]any
	if raw, ok := src.keys[claudeSkillOverridesKey]; ok {
		json.Unmarshal(raw, &rtn)
	}
	return rtn
}

func claudeAliasIn(names []string) string {
	for _, name := range names {
		if own := agenttoolkit.ClaudeAliasOf(name); own != "" {
			return own
		}
	}
	return ""
}

// claudeOwnOverrides is what the run's settings must say again of the other skills: what the developer's and the project's
// files restrict, the highest level winning, then his own --settings. unable: why it cannot be said again with the same
// effect, "" when it can.
//
// In MoltenTerm's file an entry has one effect more than in those files: under an alias of a bundled skill, it restricts
// that skill too. Such an entry is left out when no skill has the name, since it then does nothing where it is, and stops
// the whole change when one has. "on" is not written: it is what a skill with no entry is, and the file that says it still
// does.
func claudeOwnOverrides(sources []settingsSource, hasSkill func(name string) bool) (map[string]any, phrase) {
	files, flag := map[string]any{}, map[string]any{}
	for i := len(sources) - 1; i >= 0; i-- {
		if where := sources[i].display; sources[i].unreadable {
			return nil, say(uimsg.Make("integration.reason.fileunreadable", "where", where), where+" could not be read")
		}
		into := files
		if sources[i].flag {
			into = flag
		}
		for name, value := range claudeOverridesOf(sources[i]) {
			into[name] = value
		}
	}
	rtn := map[string]any{}
	for _, name := range slices.Sorted(maps.Keys(files)) {
		if _, his := flag[name]; his || files[name] == claudeSkillOn {
			continue
		}
		if own := agenttoolkit.ClaudeAliasOf(name); own != "" {
			if hasSkill(name) {
				return nil, offReasonOtherAlias(name, own)
			}
			continue
		}
		rtn[name] = files[name]
	}
	maps.Copy(rtn, flag)
	return rtn, phrase{}
}

// writeTo adds what is off to the settings document; flag: the user's own --settings, whose denied servers are kept.
func (o claudeOff) writeTo(doc map[string]any, flag map[string]json.RawMessage) error {
	if len(o.skills) > 0 {
		doc[claudeSkillOverridesKey] = o.skills
	}
	if len(o.servers) == 0 {
		return nil
	}
	var denied []any
	if raw, ok := flag[claudeDeniedServersKey]; ok {
		if err := json.Unmarshal(raw, &denied); err != nil {
			return fmt.Errorf("the %s of your --settings could not be read", claudeDeniedServersKey)
		}
	}
	doc[claudeDeniedServersKey] = append(denied, o.servers...)
	return nil
}

// planCodexOff makes the -c overrides that turn skills and servers off. They come before every other override: a later one
// for a key inside mcp_servers (the browser's) goes into this table, and a later one for the whole table, which only the user
// can pass, replaces it and is reported.
//
// The names are never part of a key: Codex cuts a -c key at every dot, with no quoting (codex-rs/config/src/overrides.rs),
// so a name that holds one would name another setting. They are quoted keys of an inline table, in the value.
func planCodexOff(off []agentchoices.Item, args codexArgs, config codexConfig, plan *LaunchPlan) []string {
	var servers, skills []string
	plugins := map[string][]string{}
	var pluginOrder []string
	for _, it := range off {
		if it.Kind == molten.AgentPartSkill {
			if flag := codexOwnFlag(args, codexSkillsKey, codexSkillsConfigKey); flag != "" {
				plan.keepOn(it, offReasonOwnFlag(flag))
				continue
			}
			for _, key := range it.Keys {
				skills = append(skills, "{name="+tomlString(key)+","+codexEnabledKey+"=false}")
			}
			plan.turnOff(it)
			continue
		}
		if it.Plugin != "" {
			entry, reason := codexPluginServerOff(it, args, config)
			if reason.english != "" {
				plan.keepOn(it, reason)
				continue
			}
			if _, ok := plugins[it.PluginKey]; !ok {
				pluginOrder = append(pluginOrder, it.PluginKey)
			}
			plugins[it.PluginKey] = append(plugins[it.PluginKey], entry)
			plan.turnOff(it)
			continue
		}
		entry, reason := codexServerOff(it, args, config)
		if reason.english != "" {
			plan.keepOn(it, reason)
			continue
		}
		if entry != "" {
			servers = append(servers, entry)
		}
		plan.turnOff(it)
	}
	var rtn []string
	if len(servers) > 0 {
		rtn = append(rtn, codexConfigFlag, codexMcpServersKey+"={"+strings.Join(servers, ",")+"}")
	}
	if len(pluginOrder) > 0 {
		var tables []string
		for _, key := range pluginOrder {
			tables = append(tables, tomlString(key)+"={"+codexMcpServersKey+"={"+strings.Join(plugins[key], ",")+"}}")
		}
		rtn = append(rtn, codexConfigFlag, codexPluginsKey+"={"+strings.Join(tables, ",")+"}")
	}
	if len(skills) > 0 {
		rtn = append(rtn, codexConfigFlag, codexSkillsConfigKey+"=["+strings.Join(skills, ",")+"]")
	}
	return rtn
}

// codexOwnFlag names the user's own -c for one of the keys, or "": it is read after MoltenTerm's and replaces it.
func codexOwnFlag(args codexArgs, keys ...string) string {
	for _, key := range keys {
		if _, ok := args.overrides[key]; ok {
			return codexConfigFlag + " " + key
		}
	}
	return ""
}

// codexKeyPath lists the -c keys that replace the value at a path: the path's own and each one above it. Codex cuts a key at
// every dot, so a name that holds one is reached by none of the keys below it.
func codexKeyPath(path ...string) []string {
	var rtn []string
	for i, part := range path {
		if strings.Contains(part, ".") {
			break
		}
		rtn = append(rtn, strings.Join(path[:i+1], "."))
	}
	return rtn
}

// codexServerOff is the inline table's entry that turns a server off. "" with no reason: the server is MoltenTerm's own,
// which the launcher simply does not add.
func codexServerOff(it agentchoices.Item, args codexArgs, config codexConfig) (string, phrase) {
	name := it.Keys[0]
	if flag := codexOwnFlag(args, codexKeyPath(codexMcpServersKey, name, codexEnabledKey)...); flag != "" {
		return "", offReasonOwnFlag(flag)
	}
	kind, onlyProject, held := "", true, false
	for _, src := range config.sources {
		servers, _ := src.keys[codexMcpServersKey].(map[string]any)
		server, ok := servers[name].(map[string]any)
		if !ok {
			continue
		}
		if _, set := server[codexEnabledKey]; set && src.managed {
			held = held || server[codexEnabledKey] != false
		}
		if k := codexServerKind(server); k != "" {
			kind = k
			onlyProject = onlyProject && src.project
		}
	}
	switch {
	case kind == "" && name == mcpbrowser.ServerName:
		return "", phrase{}
	case kind == "":
		return "", offReasonGone
	case held:
		return "", offReasonManaged
	case !onlyProject:
		return tomlString(name) + "={" + codexEnabledKey + "=false}", phrase{}
	}
	return tomlString(name) + "={" + kind + "," + codexEnabledKey + "=false}", phrase{}
}

// codexServerKind repeats how a server is reached, never its command or its address: those can hold keys, and an argument
// shows in the process list.
func codexServerKind(server map[string]any) string {
	if _, ok := server["command"]; ok {
		return "command=" + tomlString(codexOffCommand)
	}
	if _, ok := server["url"]; ok {
		return "url=" + tomlString(codexOffUrl)
	}
	return ""
}

func codexPluginServerOff(it agentchoices.Item, args codexArgs, config codexConfig) (string, phrase) {
	name := it.Keys[0]
	if flag := codexOwnFlag(args, codexKeyPath(codexPluginsKey, it.PluginKey, codexMcpServersKey, name, codexEnabledKey)...); flag != "" {
		return "", offReasonOwnFlag(flag)
	}
	found, held := false, false
	for _, src := range config.sources {
		plugins, _ := src.keys[codexPluginsKey].(map[string]any)
		plugin, ok := plugins[it.PluginKey].(map[string]any)
		if !ok || it.PluginKey == "" {
			continue
		}
		found = true
		servers, _ := plugin[codexMcpServersKey].(map[string]any)
		server, _ := servers[name].(map[string]any)
		if enabled, set := server[codexEnabledKey]; set && src.managed {
			held = held || enabled != false
		}
	}
	switch {
	case !found:
		return "", offReasonGone
	case held:
		return "", offReasonManaged
	}
	return tomlString(name) + "={" + codexEnabledKey + "=false}", phrase{}
}
