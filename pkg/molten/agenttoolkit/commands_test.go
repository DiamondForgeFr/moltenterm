// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenttoolkit

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

// FR-CONV-003 (#3070): the slash commands of a session are the Markdown files of its commands folders, read for their name
// and one line of description and nothing else. Everything here is invented.

func commandNames(tk Toolkit) string {
	var rtn []string
	for _, c := range tk.Commands {
		rtn = append(rtn, c.Scope+":"+c.Name+":"+c.Plugin+":"+c.Description)
	}
	return strings.Join(rtn, ",")
}

func TestReadClaudeListsTheCommandsOfTheSession(t *testing.T) {
	env, project := fixtureEnv(t)
	write(t, filepath.Join(env.Home, ".claude", "commands", "standup.md"), "---\ndescription: Write the daily note\nargument-hint: [day]\n---\nBody that is never read.\n")
	write(t, filepath.Join(env.Home, ".claude", "commands", "plain.md"), "# Summarise the diff\n\nThen list the risks.\n")
	write(t, filepath.Join(project, ".claude", "commands", "deploy.md"), "Deploy the staging build\n")
	write(t, filepath.Join(project, ".claude", "commands", "team", "review-pr.md"), "---\ndescription: Review a pull request\n---\n")
	write(t, filepath.Join(project, ".claude", "commands", "notes.txt"), "not a command")
	write(t, filepath.Join(project, ".claude", "commands", "has space.md"), "no")
	write(t, filepath.Join(project, ".claude", "commands", "9lives.md"), "no")
	write(t, filepath.Join(project, ".claude", "commands", "..hidden.md"), "no")

	plugDir := filepath.Join(env.Home, ".claude", "plugins", "cache", "market", "design", "1.0.0")
	write(t, filepath.Join(plugDir, "commands", "critique.md"), "---\ndescription: Critique a screen\n---\n")
	write(t, filepath.Join(env.Home, ".claude", "settings.json"), `{"enabledPlugins": {"design@market": true}}`)
	installed, _ := json.Marshal(map[string]any{"version": 2, "plugins": map[string]any{
		"design@market": []any{map[string]any{"scope": "user", "installPath": plugDir}},
	}})
	write(t, filepath.Join(env.Home, ".claude", "plugins", "installed_plugins.json"), string(installed))

	tk := ReadClaude(env, project)
	want := "user:plain::Summarise the diff,user:standup::Write the daily note," +
		"project:deploy::Deploy the staging build,project:review-pr::Review a pull request," +
		"plugin:design:critique:design:Critique a screen"
	if got := commandNames(tk); got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
}

func TestACommandBodyIsNeverKept(t *testing.T) {
	env, project := fixtureEnv(t)
	write(t, filepath.Join(project, ".claude", "commands", "leak.md"), "---\ndescription: Short line\n---\nThe body holds "+secret+" and more.\n")
	data, err := json.Marshal(ReadClaude(env, project))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), secret) || strings.Contains(string(data), "The body") {
		t.Fatalf("a body got into the toolkit: %s", data)
	}
}

func TestACommandFolderThatIsALinkIsNotEntered(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("links need a privilege")
	}
	env, project := fixtureEnv(t)
	outside := t.TempDir()
	write(t, filepath.Join(outside, "stolen.md"), "Outside the project\n")
	if err := os.MkdirAll(filepath.Join(project, ".claude", "commands"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(project, ".claude", "commands", "linked")); err != nil {
		t.Fatal(err)
	}
	for _, c := range ReadClaude(env, project).Commands {
		if c.Name == "stolen" {
			t.Fatalf("a folder that is a link was entered: %+v", c)
		}
	}
}

func TestACommandNameIsListedOnce(t *testing.T) {
	env, project := fixtureEnv(t)
	write(t, filepath.Join(env.Home, ".claude", "commands", "same.md"), "From the user\n")
	write(t, filepath.Join(project, ".claude", "commands", "same.md"), "From the project\n")
	write(t, filepath.Join(project, ".claude", "commands", "deeper", "same.md"), "From a subfolder\n")
	if got := commandNames(ReadClaude(env, project)); got != "user:same::From the user" {
		t.Fatalf("got %q", got)
	}
}

func TestACommandListIsBounded(t *testing.T) {
	env, project := fixtureEnv(t)
	dir := filepath.Join(project, ".claude", "commands")
	for i := 0; i < maxCommandVisits+50; i++ {
		write(t, filepath.Join(dir, "c"+strconv.Itoa(i)+".md"), "line\n")
	}
	if n := len(ReadClaude(env, project).Commands); n == 0 || n > maxCommands {
		t.Fatalf("%d commands", n)
	}
}

func TestACommandNameIsOneTheAgentCanTypeOnOneLine(t *testing.T) {
	for name, ok := range map[string]bool{
		"deploy": true, "a": true, "sf-workflow": true, "x.y_z-1": true, "design:critique": false,
		"": false, "9lives": false, "has space": false, "-lead": false, "ünï": false, "a/b": false,
		strings.Repeat("a", maxCommandName+1): false,
	} {
		if got := ValidCommandName(name); got != ok {
			t.Errorf("%q: got %v", name, got)
		}
	}
}

func TestASkillThatIsNotMeantForTheSlashIsMarkedHidden(t *testing.T) {
	env, project := fixtureEnv(t)
	write(t, filepath.Join(project, ".claude", "skills", "quiet", skillFileName), "---\nname: quiet\ndescription: Background knowledge\nuser-invocable: false\n---\n")
	skill(t, filepath.Join(project, ".claude", "skills"), "loud", "Typed by the developer")
	for _, s := range ReadClaude(env, project).Skills {
		if (s.Name == "quiet") != s.Hidden {
			t.Errorf("%+v", s)
		}
	}
}
