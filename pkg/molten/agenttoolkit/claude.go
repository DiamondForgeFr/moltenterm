// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenttoolkit

import (
	"encoding/json"
	"path/filepath"
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// Claude Code's files (code.claude.com/docs/en/mcp, settings, skills, plugins; read 2026-10-30):
//   - ~/.claude.json ($CLAUDE_CONFIG_DIR/.claude.json when set): mcpServers (user scope), and projects[<folder>] with
//     the local-scope mcpServers, the .mcp.json approvals and the servers turned off with /mcp. The file also holds
//     account details: only the fields below are decoded.
//   - .mcp.json of the session folder and of each parent up to / (molten.ClaudeMcpJsonDirs): project scope, used once approved (enabledMcpjsonServers,
//     enableAllProjectMcpServers) unless refused (disabledMcpjsonServers).
//   - settings.json (user), then the project's settings.json and settings.local.json (claudeProjectSettings):
//     enabledPlugins and the approvals.
//   - plugins/installed_plugins.json: each plugin's install folder, whose .mcp.json, .claude-plugin/plugin.json
//     mcpServers, skills/ and commands/ the plugin brings.
//   - skills/ and commands/ of the configuration folder (personal) and .claude/skills and .claude/commands of the
//     project (and of each parent up to the repository's root, as the skills are).

const (
	claudePluginsFile   = "installed_plugins.json"
	claudePluginJson    = "plugin.json"
	claudePluginMetaDir = ".claude-plugin"
	claudeMcpJson       = ".mcp.json"
)

// claudeAliases: the other names Claude Code gives its own bundled skills (/docs/en/commands, read 2026-12-30). An entry of
// skillOverrides under one of them reaches the bundled skill from managed settings and from a --settings file, and only a
// skill of that very name from the user's, the project's and the local files (/docs/en/skills).
var claudeAliases = map[string]string{
	"review":       "code-review",
	"ship:review":  "code-review",
	"checkup":      "doctor",
	"proactive":    "loop",
	"ship:steward": "steward",
}

// ClaudeAliasOf is the bundled skill Claude Code also calls by this name, "" for none.
func ClaudeAliasOf(name string) string {
	return claudeAliases[name]
}

// HasClaudeSkill tells whether a session started in cwd has a personal or project skill of this name.
func HasClaudeSkill(env Env, cwd string, name string) bool {
	return slices.ContainsFunc(ReadClaude(env, cwd).Skills, func(s Skill) bool {
		return s.Plugin == "" && (s.Name == name || s.Folder == name)
	})
}

// rawServer is a server's declaration, decoded only as far as its transport: the values are dropped.
type rawServer struct {
	Type    string          `json:"type"`
	Command json.RawMessage `json:"command"`
	Url     json.RawMessage `json:"url"`
	Enabled *bool           `json:"enabled"`
}

func (s rawServer) transport() string {
	switch s.Type {
	case TransportStdio, TransportSse:
		return s.Type
	case TransportHttp, "streamable-http", "streamable_http":
		return TransportHttp
	}
	if len(s.Url) > 0 {
		return TransportHttp
	}
	if len(s.Command) > 0 {
		return TransportStdio
	}
	return ""
}

type claudeProject struct {
	McpServers                 map[string]rawServer `json:"mcpServers"`
	EnabledMcpjsonServers      []string             `json:"enabledMcpjsonServers"`
	DisabledMcpjsonServers     []string             `json:"disabledMcpjsonServers"`
	DisabledMcpServers         []string             `json:"disabledMcpServers"`
	EnableAllProjectMcpServers bool                 `json:"enableAllProjectMcpServers"`
}

type claudeState struct {
	McpServers map[string]rawServer      `json:"mcpServers"`
	Projects   map[string]*claudeProject `json:"projects"`
}

type claudeSettings struct {
	EnabledPlugins             map[string]bool `json:"enabledPlugins"`
	EnabledMcpjsonServers      []string        `json:"enabledMcpjsonServers"`
	DisabledMcpjsonServers     []string        `json:"disabledMcpjsonServers"`
	EnableAllProjectMcpServers *bool           `json:"enableAllProjectMcpServers"`
	// SkillOverrides: how the developer shows each skill (/docs/en/skills); "off" turns it off. The values are kept as they
	// are: an unknown one is not off.
	SkillOverrides map[string]any `json:"skillOverrides"`
	// DeniedMcpServers: servers blocked by name, by command or by address; only a name is read.
	DeniedMcpServers []struct {
		ServerName string `json:"serverName"`
	} `json:"deniedMcpServers"`
}

type claudeInstall struct {
	Scope       string `json:"scope"`
	InstallPath string `json:"installPath"`
	ProjectPath string `json:"projectPath"`
}

type claudeInstalled struct {
	Plugins map[string][]claudeInstall `json:"plugins"`
}

type mcpJson struct {
	McpServers map[string]rawServer `json:"mcpServers"`
}

func claudeConfigDir(env Env) string {
	return envOr(env, "CLAUDE_CONFIG_DIR", filepath.Join(env.Home, ".claude"))
}

func claudeStateFile(env Env) string {
	if dir := envOr(env, "CLAUDE_CONFIG_DIR", ""); dir != "" {
		return filepath.Join(dir, ".claude.json")
	}
	return filepath.Join(env.Home, ".claude.json")
}

func decodeJson[T any](path string) (T, bool) {
	var v T
	data := readConfig(path)
	if data == nil {
		return v, false
	}
	if err := json.Unmarshal(data, &v); err != nil {
		return v, false
	}
	return v, true
}

// ReadClaude lists Claude Code's servers, skills and plugins for a session started in cwd.
func ReadClaude(env Env, cwd string) Toolkit {
	configDir := claudeConfigDir(env)
	if cwd != "" && filepath.IsAbs(cwd) {
		cwd = molten.ClaudeSessionDir(cwd)
	}
	skillEnv := env
	if filepath.IsAbs(env.Home) {
		skillEnv.Home = molten.ClaudeSessionDir(env.Home)
	}
	state, _ := decodeJson[claudeState](claudeStateFile(env))

	// The configuration folder's settings.local.json is not read by Claude Code (2.1.349, #2966): user settings are
	// settings.json only.
	settingsFiles := append([]string{filepath.Join(configDir, "settings.json")}, claudeProjectSettings(cwd)...)
	enabledPlugins := map[string]bool{}
	var approved, refused, turnedOff []string
	approveAll := false
	skillOff := map[string]bool{}
	for i, path := range settingsFiles {
		s, ok := decodeJson[claudeSettings](path)
		if !ok {
			continue
		}
		for name, value := range s.SkillOverrides {
			skillOff[name] = value == StateOff
		}
		// A denied server counts from the user's settings only, never from a project's (/docs/en/managed-mcp).
		for _, denied := range s.DeniedMcpServers {
			if i == 0 && denied.ServerName != "" {
				turnedOff = append(turnedOff, denied.ServerName)
			}
		}
		for k, v := range s.EnabledPlugins {
			enabledPlugins[k] = v
		}
		approved = append(approved, s.EnabledMcpjsonServers...)
		refused = append(refused, s.DisabledMcpjsonServers...)
		if s.EnableAllProjectMcpServers != nil {
			approveAll = *s.EnableAllProjectMcpServers
		}
	}
	var local []*claudeProject
	sessionKey := claudeSessionKey(cwd)
	if p := state.Projects[sessionKey]; sessionKey != "" && p != nil {
		local = append(local, p)
		approved = append(approved, p.EnabledMcpjsonServers...)
		refused = append(refused, p.DisabledMcpjsonServers...)
		turnedOff = append(turnedOff, p.DisabledMcpServers...)
		approveAll = approveAll || p.EnableAllProjectMcpServers
	}
	stateOf := func(name string, fallback string) string {
		if slices.Contains(turnedOff, name) {
			return StateOff
		}
		return fallback
	}

	tk := Toolkit{Online: true}
	for _, p := range local {
		for name, s := range p.McpServers {
			tk.Servers = append(tk.Servers, McpServer{Name: name, Transport: s.transport(), Scope: ScopeLocal, State: stateOf(name, "")})
		}
	}
	for _, dir := range molten.ClaudeMcpJsonDirs(cwd) {
		m, ok := decodeJson[mcpJson](filepath.Join(dir, claudeMcpJson))
		if !ok {
			continue
		}
		for name, s := range m.McpServers {
			st := StateNeedsApproval
			switch {
			case slices.Contains(refused, name):
				st = StateOff
			case approveAll || slices.Contains(approved, name):
				st = ""
			}
			// One name is one server, and the project's definition ranks above the user's (/docs/en/mcp): nothing says
			// whether one that is not approved leaves its place to the user's, which may then be the one that runs.
			if _, own := state.McpServers[name]; own && st != "" {
				st = StateUnknown
			}
			tk.Servers = append(tk.Servers, McpServer{Name: name, Transport: s.transport(), Scope: ScopeProject, State: stateOf(name, st)})
		}
	}
	for name, s := range state.McpServers {
		tk.Servers = append(tk.Servers, McpServer{Name: name, Transport: s.transport(), Scope: ScopeUser, State: stateOf(name, "")})
	}

	tk.Skills = append(tk.Skills, readSkills(filepath.Join(configDir, "skills"), ScopeUser, "")...)
	for _, dir := range projectDirs(skillEnv, cwd) {
		tk.Skills = append(tk.Skills, readSkills(filepath.Join(dir, ".claude", "skills"), ScopeProject, "")...)
	}
	tk.Commands = append(tk.Commands, readCommands(filepath.Join(configDir, "commands"), ScopeUser, "")...)
	for _, dir := range projectDirs(skillEnv, cwd) {
		tk.Commands = append(tk.Commands, readCommands(filepath.Join(dir, ".claude", "commands"), ScopeProject, "")...)
	}

	installed, _ := decodeJson[claudeInstalled](filepath.Join(configDir, "plugins", claudePluginsFile))
	for key, installs := range installed.Plugins {
		install, ok := claudeInstallFor(installs, sessionKey)
		if !ok {
			continue
		}
		name, source := splitPluginKey(key)
		enabled, set := enabledPlugins[key]
		if !set {
			enabled = true
		}
		tk.Plugins = append(tk.Plugins, Plugin{Name: name, Source: source, Scope: pluginScope(install.Scope), Enabled: enabled})
		if !enabled || install.InstallPath == "" {
			continue
		}
		for srvName, s := range claudePluginServers(install.InstallPath) {
			off := stateOf(srvName, stateOf(ClaudePluginServerName(name, srvName), ""))
			tk.Servers = append(tk.Servers, McpServer{Name: srvName, Transport: s.transport(), Scope: ScopePlugin, Plugin: name, State: off, PluginKey: key})
		}
		tk.Skills = append(tk.Skills, readSkills(filepath.Join(install.InstallPath, "skills"), ScopePlugin, name)...)
		tk.Commands = append(tk.Commands, readCommands(filepath.Join(install.InstallPath, "commands"), ScopePlugin, name)...)
	}
	for i, s := range tk.Skills {
		// skillOverrides leaves a plugin's skills alone.
		if s.Plugin == "" && (skillOff[s.Name] || skillOff[s.Folder]) {
			tk.Skills[i].State = StateOff
		}
	}
	return finish(tk)
}

// ClaudePluginServerName is the name Claude Code gives a plugin's server (/docs/en/mcp: plugin:<plugin>:<server>).
func ClaudePluginServerName(plugin string, server string) string {
	return "plugin:" + plugin + ":" + server
}

// claudeSessionKey is the folder Claude Code looks a session started in cwd up by, in the projects of ~/.claude.json
// and the projectPath of a plugin install (#2892): molten.ClaudeProjectKey of the resolved session folder (#2966), with
// its symlinks resolved. Claude Code
// looks it up exactly: an entry under a parent folder, a symlink alias, a trailing slash or another case is not
// loaded, so the entries are never cleaned or resolved here. "" for a relative or empty cwd.
func claudeSessionKey(cwd string) string {
	if cwd == "" || !filepath.IsAbs(cwd) {
		return ""
	}
	return molten.ClaudeSessionDir(molten.ClaudeProjectKey(molten.ClaudeSessionDir(cwd)))
}

// claudeProjectSettings lists the project settings files Claude Code reads for a session started in cwd, lowest
// precedence first (#2966, probed with Claude Code 2.1.349 and `claude mcp get` in a temporary home):
// .claude/settings.json of cwd itself, .claude/settings.local.json of cwd, then .claude/settings.local.json of the
// session's project (molten.ClaudeProjectKey: the main checkout, or cwd outside git), which wins over cwd's. No parent
// folder's settings are read, the repository's root and the home folder included, and a linked worktree's root is
// read only when it is cwd. cwd is the session folder with its symlinks resolved (molten.ClaudeSessionDir). nil for a
// relative or empty cwd.
func claudeProjectSettings(cwd string) []string {
	if cwd == "" || !filepath.IsAbs(cwd) {
		return nil
	}
	cwd = molten.ClaudeSessionDir(cwd)
	rtn := []string{filepath.Join(cwd, ".claude", "settings.json"), filepath.Join(cwd, ".claude", "settings.local.json")}
	if key := molten.ClaudeProjectKey(cwd); key != cwd {
		rtn = append(rtn, filepath.Join(key, ".claude", "settings.local.json"))
	}
	return rtn
}

// claudeInstallFor picks the install a session keyed by key uses: a project's or local one for that project first,
// then the user's.
func claudeInstallFor(installs []claudeInstall, key string) (claudeInstall, bool) {
	for _, in := range installs {
		if in.Scope != ScopeUser && key != "" && in.ProjectPath == key {
			return in, true
		}
	}
	for _, in := range installs {
		if in.Scope == ScopeUser || in.Scope == "" {
			return in, true
		}
	}
	return claudeInstall{}, false
}

func pluginScope(scope string) string {
	switch scope {
	case ScopeProject, ScopeLocal:
		return scope
	}
	return ScopeUser
}

// claudePluginServers reads a plugin's servers: its .mcp.json, and its manifest's mcpServers (an object, or the path
// of a file inside the plugin).
func claudePluginServers(root string) map[string]rawServer {
	rtn := map[string]rawServer{}
	if m, ok := decodeJson[mcpJson](filepath.Join(root, claudeMcpJson)); ok {
		for k, v := range m.McpServers {
			rtn[k] = v
		}
	}
	manifest, ok := decodeJson[struct {
		McpServers json.RawMessage `json:"mcpServers"`
	}](filepath.Join(root, claudePluginMetaDir, claudePluginJson))
	if !ok || len(manifest.McpServers) == 0 {
		return rtn
	}
	var inline map[string]rawServer
	if json.Unmarshal(manifest.McpServers, &inline) == nil {
		for k, v := range inline {
			rtn[k] = v
		}
		return rtn
	}
	var rel string
	if json.Unmarshal(manifest.McpServers, &rel) != nil || rel == "" {
		return rtn
	}
	path := filepath.Clean(filepath.Join(root, rel))
	if !isInside(root, path) {
		return rtn
	}
	if m, ok := decodeJson[mcpJson](path); ok {
		for k, v := range m.McpServers {
			rtn[k] = v
		}
	}
	return rtn
}

func isInside(root string, path string) bool {
	rel, err := filepath.Rel(filepath.Clean(root), path)
	return err == nil && rel != ".." && !filepath.IsAbs(rel) && (len(rel) < 3 || rel[:3] != ".."+string(filepath.Separator))
}
