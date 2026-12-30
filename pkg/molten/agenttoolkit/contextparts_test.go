// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenttoolkit

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

// What the companion's Context block reads of the agents' files besides the agent window (FR-LRN-009, #3041).

func skillStates(tk Toolkit) string {
	var rtn []string
	for _, s := range tk.Skills {
		rtn = append(rtn, s.Name+":"+s.State)
	}
	return strings.Join(rtn, ",")
}

func TestClaudeSkillsTurnedOffByTheDeveloper(t *testing.T) {
	env, project := fixtureEnv(t)
	user := filepath.Join(env.Home, ".claude", "skills")
	skill(t, user, "alpha", "A.")
	skill(t, user, "beta", "B.")
	skill(t, user, "gamma", "C.")
	write(t, filepath.Join(user, "folder-name", skillFileName), "---\nname: delta\ndescription: D.\n---\n")
	write(t, filepath.Join(env.Home, ".claude", "settings.json"), `{"skillOverrides":{"alpha":"off","beta":"off","gamma":"name-only","folder-name":"off"}}`)
	write(t, filepath.Join(project, ".claude", "settings.json"), `{"skillOverrides":{"beta":"on"}}`)
	tk := ReadClaude(env, project)
	if got := skillStates(tk); got != "alpha:off,beta:,delta:off,gamma:" {
		t.Errorf("states: %s", got)
	}
	for _, s := range tk.Skills {
		if s.Path == "" || s.Folder == "" || filepath.Base(filepath.Dir(s.Path)) != s.Folder {
			t.Errorf("%s: folder %q, path %q", s.Name, s.Folder, s.Path)
		}
	}
}

// A project's file must not name a server as denied on the developer's behalf: Claude Code reads that from his settings.
func TestClaudeServersDeniedByTheDeveloper(t *testing.T) {
	env, project := fixtureEnv(t)
	write(t, filepath.Join(env.Home, ".claude.json"), `{"mcpServers":{"docs":{"command":"d"},"db":{"command":"b"}}}`)
	write(t, filepath.Join(env.Home, ".claude", "settings.json"), `{"deniedMcpServers":[{"serverName":"docs"},{"serverCommand":["x"]}]}`)
	write(t, filepath.Join(project, ".claude", "settings.json"), `{"deniedMcpServers":[{"serverName":"db"}]}`)
	if got := serverNames(ReadClaude(env, project)); got != "user:db:stdio::,user:docs:stdio:off:" {
		t.Errorf("servers: %s", got)
	}
}

func TestCodexSkillsTurnedOffByTheDeveloper(t *testing.T) {
	env, project := fixtureEnv(t)
	skills := filepath.Join(env.Home, ".codex", "skills")
	for _, name := range []string{"alpha", "beta", "gamma"} {
		skill(t, skills, name, "S.")
	}
	write(t, filepath.Join(env.Home, ".codex", "config.toml"), fmt.Sprintf(`
[[skills.config]]
name = "alpha"
enabled = false

[[skills.config]]
path = %q
enabled = false

[[skills.config]]
name = "gamma"
enabled = false

[[skills.config]]
name = "gamma"
enabled = true
`, filepath.Join(skills, "beta", skillFileName)))
	if got := skillStates(ReadCodex(env, project)); got != "alpha:off,beta:off,gamma:" {
		t.Errorf("states: %s", got)
	}
}

func TestReadKimi(t *testing.T) {
	env, project := fixtureEnv(t)
	home := filepath.Join(env.Home, ".kimi-code")
	write(t, filepath.Join(home, "mcp.json"), `{"mcpServers":{
		"docs":{"url":"https://mcp.example.com","headers":{"Authorization":"Bearer `+secret+`"}},
		"db":{"command":"db-server","env":{"KEY":"`+secret+`"}},
		"quiet":{"command":"q","enabled":false}}}`)
	write(t, filepath.Join(project, ".kimi-code", "mcp.json"), `{"mcpServers":{"db":{"enabled":false},"local":{"command":"l"},"nothing":{"enabled":true}}}`)
	// The account's keys are in config.toml: it is never read, whatever it says.
	write(t, filepath.Join(home, "config.toml"), "api_key = \""+secret+"\"\n")
	skill(t, filepath.Join(home, "skills"), "alpha", "A.")
	write(t, filepath.Join(home, "skills", "single.md"), "---\nname: single\ndescription: One file.\n---\n")
	skill(t, filepath.Join(project, ".agents", "skills"), "repo", "R.")

	tk := ReadKimi(env, filepath.Join(project))
	if got := serverNames(tk); got != "user:db:stdio:off:,user:docs:http::,user:quiet:stdio:off:,project:local:stdio::" {
		t.Errorf("servers: %s", got)
	}
	if got := skillNames(tk); got != "user:alpha:,user:single:,project:repo:" {
		t.Errorf("skills: %s", got)
	}
	data, err := json.Marshal(tk)
	if err != nil {
		t.Fatal(err)
	}
	for _, leak := range []string{secret, "mcp.example.com", "db-server"} {
		if strings.Contains(string(data), leak) {
			t.Errorf("the list carries %q: %s", leak, data)
		}
	}
	if ReaderFor("kimi") != nil {
		t.Error("the agent window's row for Kimi Code changed with the companion's list")
	}
}

// The plugin's key, a skill's folder and its path are the companion's: the agent window's answer does not carry them.
func TestTheAgentWindowDoesNotGetThePaths(t *testing.T) {
	env, project := fixtureEnv(t)
	skill(t, filepath.Join(env.Home, ".claude", "skills"), "alpha", "A.")
	data, err := json.Marshal(ReadClaude(env, project))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), env.Home) || strings.Contains(strings.ToLower(string(data)), "folder") {
		t.Errorf("a path is in the answer: %s", data)
	}
}
