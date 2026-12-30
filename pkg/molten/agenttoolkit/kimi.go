// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenttoolkit

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// Kimi Code's files (moonshotai.github.io/kimi-code/en/customization/skills and mcp; read 2026-12-30):
//   - skills: $KIMI_CODE_HOME/skills (~/.kimi-code/skills), ~/.agents/skills, and .kimi-code/skills and .agents/skills of
//     the project's root (the nearest folder holding .git, else the session's). A folder with a SKILL.md, or one .md file.
//   - mcp.json of $KIMI_CODE_HOME and of the project's .kimi-code: a project's entry replaces the user's of the same name,
//     or only changes its enabled when it names no connection.
//
// config.toml, which also turns skills off ([[skills.config]]), can hold the account's keys: it is never opened, so a skill
// it turns off is still listed. Plugins and built-in skills are in no documented file: they are not listed.
//
// The companion's Context block reads it (#3041). The agent window does not: its row says what Kimi's adapter supports.

const kimiProjectDir = ".kimi-code"

type kimiServer struct {
	Transport string          `json:"transport"`
	Command   json.RawMessage `json:"command"`
	Url       json.RawMessage `json:"url"`
	Enabled   *bool           `json:"enabled"`
}

func (s kimiServer) kind() string {
	return rawServer{Type: s.Transport, Command: s.Command, Url: s.Url}.transport()
}

func kimiHome(env Env) string {
	return envOr(env, "KIMI_CODE_HOME", filepath.Join(env.Home, ".kimi-code"))
}

// ReadKimi lists Kimi Code's servers and skills for a session started in cwd.
func ReadKimi(env Env, cwd string) Toolkit {
	home := kimiHome(env)
	root := ""
	if dirs := projectDirs(env, cwd); len(dirs) > 0 {
		root = dirs[0]
		if last := dirs[len(dirs)-1]; isRepoRoot(last) {
			root = last
		}
	}
	var tk Toolkit
	user := kimiServers(filepath.Join(home, "mcp.json"))
	project := map[string]kimiServer{}
	if root != "" {
		project = kimiServers(filepath.Join(root, kimiProjectDir, "mcp.json"))
	}
	for name, s := range project {
		scope := ScopeProject
		if s.kind() == "" {
			base, ok := user[name]
			if !ok {
				continue
			}
			s.Transport, s.Command, s.Url, scope = base.Transport, base.Command, base.Url, ScopeUser
			if s.Enabled == nil {
				s.Enabled = base.Enabled
			}
		}
		tk.Servers = append(tk.Servers, McpServer{Name: name, Transport: s.kind(), Scope: scope, State: offWhen(s.Enabled)})
	}
	for name, s := range user {
		if _, ok := project[name]; !ok {
			tk.Servers = append(tk.Servers, McpServer{Name: name, Transport: s.kind(), Scope: ScopeUser, State: offWhen(s.Enabled)})
		}
	}
	if root != "" {
		tk.Skills = append(tk.Skills, kimiSkills(filepath.Join(root, kimiProjectDir, "skills"), ScopeProject)...)
		tk.Skills = append(tk.Skills, kimiSkills(filepath.Join(root, ".agents", "skills"), ScopeProject)...)
	}
	tk.Skills = append(tk.Skills, kimiSkills(filepath.Join(home, "skills"), ScopeUser)...)
	tk.Skills = append(tk.Skills, kimiSkills(filepath.Join(env.Home, ".agents", "skills"), ScopeUser)...)
	return finish(tk)
}

func isRepoRoot(dir string) bool {
	_, err := os.Stat(filepath.Join(dir, ".git"))
	return err == nil
}

func kimiServers(path string) map[string]kimiServer {
	m, _ := decodeJson[struct {
		McpServers map[string]kimiServer `json:"mcpServers"`
	}](path)
	return m.McpServers
}

// kimiSkills lists a skills folder: its folders that hold a SKILL.md, then its .md files, a folder winning over a file of
// the same name.
func kimiSkills(dir string, scope string) []Skill {
	rtn := readSkills(dir, scope, "")
	taken := map[string]bool{}
	for _, s := range rtn {
		taken[s.Folder] = true
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return rtn
	}
	for _, e := range entries {
		base, isMd := strings.CutSuffix(e.Name(), ".md")
		if e.IsDir() || !isMd || base == "" || taken[base] {
			continue
		}
		path := filepath.Join(dir, e.Name())
		head, ok := readSkillHead(path)
		if !ok {
			continue
		}
		name := strings.TrimSpace(head.Name)
		if name == "" {
			name = base
		}
		rtn = append(rtn, Skill{Name: name, Description: oneLine(head.Description), Scope: scope, Folder: base, Path: path})
	}
	return rtn
}
