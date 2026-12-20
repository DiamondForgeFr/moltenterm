// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
)

// #3044: the mt-browser skill is how every agent, with or without the molten-browser MCP server, learns to drive the
// browser from the command line.

func renderedBrowserGuides(t *testing.T) map[string]string {
	t.Helper()
	guide, err := FindGuide(BrowserGuideName)
	if err != nil {
		t.Fatal(err)
	}
	rtn := map[string]string{}
	for _, profile := range AgentProfiles {
		content, err := profile.RenderGuide(guide, "1")
		if err != nil {
			t.Fatalf("%s: %v", profile.Id, err)
		}
		rtn[profile.Id] = content
	}
	return rtn
}

// Every command of the group is in the guide of every agent, written from the same bindings the command line is built
// from, so a tool that gains a command shows up in the guide by itself and the guide cannot name a flag that is not there.
func TestBrowserGuideTeachesEveryCommandOfTheBindings(t *testing.T) {
	for id, content := range renderedBrowserGuides(t) {
		if strings.Contains(content, browserCommandsPlaceholder) {
			t.Errorf("%s: the command list was not expanded", id)
		}
		for _, b := range mcpbrowser.CliBindings() {
			if b.Existing {
				continue
			}
			if want := "molten " + mcpbrowser.CliSyntax(b); !strings.Contains(content, want) {
				t.Errorf("%s: the mt-browser guide does not teach `%s`", id, want)
			}
		}
		for _, only := range mcpbrowser.CliOnlyCommands() {
			if want := "molten " + mcpbrowser.CliOnlySyntax(only); !strings.Contains(content, want) {
				t.Errorf("%s: the mt-browser guide does not teach `%s`", id, want)
			}
		}
	}
}

// The hand-off tools and the instructions of the molten-browser server also reach an agent whose server dropped: the
// guide names the commands that do what each one told the agent (the first name, signing, materials, files, bookmarks,
// guided workflows, settling a stop, handing work over).
func TestBrowserGuideCarriesWhatTheServerInstructionsTell(t *testing.T) {
	commands := regexp.MustCompile("`(molten [a-z][^`]*)`")
	var want []string
	for _, name := range []string{"", "Olivia"} {
		for _, match := range commands.FindAllStringSubmatch(mcpbrowser.AgentInstructions(name), -1) {
			var words []string
			for _, word := range strings.Fields(match[1]) {
				if word[0] < 'a' || word[0] > 'z' {
					break
				}
				words = append(words, word)
			}
			if len(words) >= 2 {
				want = append(want, strings.Join(words, " "))
			}
		}
	}
	if len(want) < 8 {
		t.Fatalf("read only %v from the server's instructions", want)
	}
	for id, raw := range renderedBrowserGuides(t) {
		content := strings.Join(strings.Fields(raw), " ")
		for _, command := range want {
			if command == "molten docs" || strings.HasPrefix(command, "molten browser") || strings.HasPrefix(command, "molten open") {
				continue
			}
			if !strings.Contains(content, "`"+command) {
				t.Errorf("%s: the server's instructions tell an agent `%s`, the mt-browser guide does not", id, command)
			}
		}
		for _, line := range []string{"molten agent whoami", "molten agent whoami --trailer", "molten agent sign-pr", "molten agent list --active", "molten agent send",
			"never invent one"} {
			if !strings.Contains(content, line) {
				t.Errorf("%s: the mt-browser guide lacks %q", id, line)
			}
		}
	}
}

// The state of the browser server is read with `molten agent integration status`: an agent's own list of servers starts
// each one to test it and knows nothing of what MoltenTerm stopped.
func TestBrowserGuidePointsAtIntegrationStatusNotAtTheAgentsServerList(t *testing.T) {
	for id, content := range renderedBrowserGuides(t) {
		if !strings.Contains(content, "molten agent integration status") {
			t.Errorf("%s: the guide must point at molten agent integration status", id)
		}
		for _, line := range strings.Split(content, "\n") {
			if strings.Contains(line, "mcp list") && !strings.Contains(line, "Never trust") {
				t.Errorf("%s: the guide advises an agent's server list: %s", id, line)
			}
		}
	}
}

// Claude Code and Grok Build keep a skill to the slash command unless it says otherwise: the browser guide is the
// agent's own reference, so it loads when the work calls for it, and the user's guides stay requests the user makes.
func TestOnlyTheBrowserGuideIsOfferedToTheModel(t *testing.T) {
	for _, id := range []string{"claude-code", AgentIdGrok} {
		profile, err := FindAgent(id)
		if err != nil {
			t.Fatal(err)
		}
		for _, guide := range AgentGuides {
			content, err := profile.RenderGuide(guide, "1")
			if err != nil {
				t.Fatal(err)
			}
			blocked := strings.Contains(content, "disable-model-invocation: true")
			if guide.Name == BrowserGuideName && blocked {
				t.Errorf("%s: %s must load when the agent's work calls for it", id, guide.Name)
			}
			if guide.Name != BrowserGuideName && !blocked {
				t.Errorf("%s: %s is a request the user makes, not a reference the agent loads", id, guide.Name)
			}
		}
	}
}

// The description is what an agent reads to decide to load the skill, written into the front matter as it is: a colon
// followed by a space would make it a YAML mapping and the skill would not load.
func TestBrowserGuideDescriptionIsAPlainYamlScalar(t *testing.T) {
	guide, err := FindGuide(BrowserGuideName)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(guide.Description, ": ") || strings.Contains(guide.Description, " #") || strings.Contains(guide.Description, "\n") {
		t.Errorf("the description is not a plain YAML scalar: %q", guide.Description)
	}
	for id, content := range renderedBrowserGuides(t) {
		if id != "claude-code" && id != "codex" {
			continue
		}
		if !strings.Contains(content, "description: "+guide.Description+"\n") {
			t.Errorf("%s: the front matter does not carry the description as written", id)
		}
	}
}

// `molten docs` writes the guide beside the other pages, with its commands written out.
func TestDocsHoldTheBrowserGuideWithItsCommands(t *testing.T) {
	dir := t.TempDir()
	if err := WriteDocs(dir); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, BrowserGuideName+".md"))
	if err != nil {
		t.Fatal(err)
	}
	for _, b := range mcpbrowser.CliBindings() {
		if b.Existing {
			continue
		}
		if want := "molten " + mcpbrowser.CliSyntax(b); !strings.Contains(string(data), want) {
			t.Errorf("molten docs: mt-browser.md does not teach `%s`", want)
		}
	}
}
