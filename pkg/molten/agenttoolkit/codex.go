// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenttoolkit

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"

	"github.com/BurntSushi/toml"
)

// Codex's files (developers.openai.com/codex/config-reference, mcp, skills, plugins; read 2026-10-30):
//   - $CODEX_HOME/config.toml (~/.codex): [mcp_servers.<name>] with command or url and enabled, and
//     [plugins."<name>@<marketplace>"] with enabled. A project's .codex/config.toml is merged over it when Codex trusts
//     the project (codexlayers.go).
//   - skills: $CODEX_HOME/skills (its .system folder holds Codex's own), ~/.agents/skills, and a project's
//     .agents/skills and .codex/skills.
//   - plugins/cache/<marketplace>/<name>/<version>/: a plugin's .mcp.json and skills/, the newest version used.
// auth.json, beside config.toml, holds the credentials: it is never opened.

const codexSystemSkills = ".system"

type codexServer struct {
	Command any   `toml:"command"`
	Url     any   `toml:"url"`
	Enabled *bool `toml:"enabled"`
}

func (s codexServer) transport() string {
	if s.Url != nil {
		return TransportHttp
	}
	if s.Command != nil {
		return TransportStdio
	}
	return ""
}

type codexPlugin struct {
	Enabled *bool `toml:"enabled"`
	// McpServers: what the settings restrict of the servers the plugin declares.
	McpServers map[string]struct {
		Enabled *bool `toml:"enabled"`
	} `toml:"mcp_servers"`
}

type codexConfig struct {
	McpServers map[string]codexServer `toml:"mcp_servers"`
	Plugins    map[string]codexPlugin `toml:"plugins"`
	Skills     struct {
		// Config: rules by name or by path, the last that matches a skill wins (codex-rs/config/src/skills_config.rs).
		Config []codexSkillRule `toml:"config"`
	} `toml:"skills"`
	Projects    map[string]codexProject `toml:"projects"`
	RootMarkers *[]string               `toml:"project_root_markers"`
}

type codexSkillRule struct {
	Name    string `toml:"name"`
	Path    string `toml:"path"`
	Enabled *bool  `toml:"enabled"`
}

// codexSkillName is the name Codex gives a skill: a plugin's is under the plugin's (plugin:skill).
func codexSkillName(s Skill) string {
	if s.Plugin == "" {
		return s.Name
	}
	return s.Plugin + ":" + s.Name
}

func codexSkillState(s Skill, rules []codexSkillRule) string {
	state := ""
	for _, rule := range rules {
		if rule.Enabled == nil || (rule.Name == "") == (rule.Path == "") {
			continue
		}
		if (rule.Name != "" && rule.Name == codexSkillName(s)) || (rule.Path != "" && filepath.Clean(rule.Path) == filepath.Clean(s.Path)) {
			state = offWhen(rule.Enabled)
		}
	}
	return state
}

func codexHome(env Env) string {
	return envOr(env, "CODEX_HOME", filepath.Join(env.Home, ".codex"))
}

func decodeToml(path string) (codexConfig, bool) {
	var c codexConfig
	data := readConfig(path)
	if data == nil {
		return c, false
	}
	if _, err := toml.Decode(string(data), &c); err != nil {
		return c, false
	}
	return c, true
}

func offWhen(enabled *bool) string {
	if enabled != nil && !*enabled {
		return StateOff
	}
	return ""
}

// ReadCodex lists Codex's servers, skills and plugins for a session started in cwd.
func ReadCodex(env Env, cwd string) Toolkit {
	home := codexHome(env)
	config, _ := decodeToml(filepath.Join(home, codexConfigFile))
	dirs := codexDirs(cwd, config.RootMarkers)
	layers := codexLayers(home, config, dirs)
	known, all := readCodexLayers(layers, false), readCodexLayers(layers, true)
	var tk Toolkit
	for name, s := range all.servers {
		tk.Servers = append(tk.Servers, McpServer{Name: name, Transport: s.transport, Scope: s.scope, State: agreed(known.servers[name].state(), s.state())})
	}

	tk.Skills = append(tk.Skills, readSkills(filepath.Join(home, "skills"), ScopeUser, "")...)
	tk.Skills = append(tk.Skills, readSkills(filepath.Join(env.Home, ".agents", "skills"), ScopeUser, "")...)
	// A project's skills are loaded whether it is trusted or not (codex-rs/ext/skills/src/host_roots.rs).
	for _, dir := range slices.Backward(dirs) {
		tk.Skills = append(tk.Skills, readSkills(filepath.Join(dir, ".agents", "skills"), ScopeProject, "")...)
		tk.Skills = append(tk.Skills, readSkills(filepath.Join(dir, codexProjectDir, "skills"), ScopeProject, "")...)
	}
	tk.Skills = append(tk.Skills, readSkills(filepath.Join(home, "skills", codexSystemSkills), ScopeSystem, "")...)

	unsure := map[string]bool{}
	for key, p := range all.plugins {
		name, source := splitPluginKey(key)
		enabled := known.plugins[key].state() != StateOff
		tk.Plugins = append(tk.Plugins, Plugin{Name: name, Source: source, Scope: p.scope, Enabled: enabled})
		if (!enabled && p.state() == StateOff) || source == "" {
			continue
		}
		root := newestDir(filepath.Join(home, "plugins", "cache", source, name))
		if root == "" {
			continue
		}
		if m, ok := decodeCodexMcpJson(filepath.Join(root, claudeMcpJson)); ok {
			for srvName, s := range m.McpServers {
				state := agreed(known.pluginServerState(key, srvName, s.Enabled), all.pluginServerState(key, srvName, s.Enabled))
				tk.Servers = append(tk.Servers, McpServer{Name: srvName, Transport: s.transport(), Scope: ScopePlugin, Plugin: name, State: state, PluginKey: key})
			}
		}
		tk.Skills = append(tk.Skills, readSkills(filepath.Join(root, "skills"), ScopePlugin, name)...)
		unsure[name] = agreed(known.plugins[key].state(), p.state()) == StateUnknown
	}
	for i, s := range tk.Skills {
		tk.Skills[i].State = codexSkillState(s, config.Skills.Config)
		if s.Plugin != "" && unsure[s.Plugin] && tk.Skills[i].State == "" {
			tk.Skills[i].State = StateUnknown
		}
	}
	return finish(tk)
}

func decodeCodexMcpJson(path string) (mcpJson, bool) {
	var m mcpJson
	data := readConfig(path)
	if data == nil || json.Unmarshal(data, &m) != nil {
		return m, false
	}
	return m, true
}

// newestDir is the most recently changed sub-folder of dir: the plugin version Codex installed last.
func newestDir(dir string) string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	best := ""
	var bestAt int64
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		if at := info.ModTime().UnixNano(); best == "" || at > bestAt {
			best, bestAt = filepath.Join(dir, e.Name()), at
		}
	}
	return best
}
