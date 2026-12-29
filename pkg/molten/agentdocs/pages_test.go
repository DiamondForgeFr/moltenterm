// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentdocs

import (
	"io/fs"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
)

// pages.md is what the instructions of the molten-browser server point to for a page shown to the developer (#1812).
func TestPagesGuideSendsPagesToMoltenTermsBrowser(t *testing.T) {
	data, err := fs.ReadFile(Files, "pages.md")
	if err != nil {
		t.Fatalf("pages.md is not embedded: %v", err)
	}
	text := string(data)
	for _, want := range []string{"tabs_create", "navigate", "molten open", "--browser installed", "xdg-open", "BROWSER", "keyboard focus", "360"} {
		if !strings.Contains(text, want) {
			t.Errorf("pages.md does not mention %q", want)
		}
	}
}

// pages.md tells an agent that a local or inline page waits for the developer's answer (#1978).
func TestPagesGuideSaysLocalPagesAsk(t *testing.T) {
	data, err := fs.ReadFile(Files, "pages.md")
	if err != nil {
		t.Fatalf("pages.md is not embedded: %v", err)
	}
	text := string(data)
	for _, want := range []string{"`file:` or `data:` page", "confirms it in the", "http://localhost", "if they decline"} {
		if !strings.Contains(text, want) {
			t.Errorf("pages.md does not mention %q", want)
		}
	}
}

// pages.md tells an agent to look at what is open before opening a page, and that an open page is reused (#2333).
func TestPagesGuideExplainsReusingAnOpenPage(t *testing.T) {
	data, err := fs.ReadFile(Files, "pages.md")
	if err != nil {
		t.Fatalf("pages.md is not embedded: %v", err)
	}
	text := string(data)
	for _, want := range []string{
		"`tabs_context`", "`otherPages`", "Reuse an open page", "reused tab N", "opened tab N", "like to use this page",
		"Allow and Open another tab", "waiting for the developer", "`newTab: true`", "`reload: true`", "molten open --new-tab",
		"hands nothing to you",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("pages.md does not mention %q", want)
		}
	}
}

// pages.md leads with `molten browser` (#2596, #3044): every command of the group, what it is the command of, the rules it
// keeps, how pictures go, and that the MCP server is an adapter of the same commands. The rendered mt-browser guide lists
// every command from the bindings (pkg/molten tests); this page names each one beside its tool.
func TestPagesGuideLeadsWithTheCommandLineForEveryAgent(t *testing.T) {
	data, err := fs.ReadFile(Files, "pages.md")
	if err != nil {
		t.Fatalf("pages.md is not embedded: %v", err)
	}
	text := string(data)
	for _, b := range mcpbrowser.CliBindings() {
		if !strings.Contains(text, "`"+b.Tool+"`") {
			t.Errorf("pages.md does not say which tool %s runs", b.Command)
		}
		if b.Existing {
			if !strings.Contains(text, "molten "+b.Command) {
				t.Errorf("pages.md does not show `molten %s`", b.Command)
			}
			continue
		}
		words := strings.Fields(b.Command)
		if name := words[len(words)-1]; !strings.Contains(text, "`"+name+"`") && !strings.Contains(text, "molten "+b.Command) {
			t.Errorf("pages.md does not name the command `molten %s`", b.Command)
		}
	}
	for _, only := range mcpbrowser.CliOnlyCommands() {
		if !strings.Contains(text, "molten "+only.Command) {
			t.Errorf("pages.md does not show `molten %s`", only.Command)
		}
	}
	for _, want := range []string{"From the command line", "every agent", "whether or not an MCP server runs", "mt-browser", "--json", "--new-tab", "--reload",
		"once the developer confirms", "untrusted-page-content", "asks the developer", "connections menu", "molten agent send", "molten agent list --active",
		"molten agent whoami", "exits 1", "adapter of the same commands", "never pile up", "--forget-after-read", "10 minutes", "`files`"} {
		if !strings.Contains(text, want) {
			t.Errorf("pages.md does not mention %q", want)
		}
	}
	if strings.Index(text, "From the command line") > strings.Index(text, "With the molten-browser tools") {
		t.Errorf("pages.md leads with the command line, the MCP server comes after it")
	}
}

// The browser instructions of the MCP server and the guides never send an agent to `claude mcp list` to know whether the
// browser server is there: it starts each server to test it and says nothing of what MoltenTerm stopped. They point at
// `molten agent integration status` (#3044).
func TestNoGuideTellsAnAgentToTrustTheAgentsOwnServerList(t *testing.T) {
	err := fs.WalkDir(Files, ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".md") {
			return err
		}
		data, err := fs.ReadFile(Files, path)
		if err != nil {
			return err
		}
		for _, banned := range []string{"claude mcp list", "codex mcp list", "mcp get "} {
			for _, line := range strings.Split(string(data), "\n") {
				if strings.Contains(line, banned) && !strings.Contains(line, "Never trust") {
					t.Errorf("%s tells an agent to run %q: it points at molten agent integration status instead: %s", path, banned, line)
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	data, _ := fs.ReadFile(Files, BrowserGuideFile)
	if !strings.Contains(string(data), "molten agent integration status") {
		t.Errorf("mt-browser.md must point at molten agent integration status for the state of the browser server")
	}
}

// pages.md tells an agent how to bring a page it already has back in front of the developer (#1994).
func TestPagesGuideExplainsShowingAPageAgain(t *testing.T) {
	data, err := fs.ReadFile(Files, "pages.md")
	if err != nil {
		t.Fatalf("pages.md is not embedded: %v", err)
	}
	text := string(data)
	for _, want := range []string{"`tabs_show`", "grid view", "magnif", "is showing you this page", "never moves"} {
		if !strings.Contains(text, want) {
			t.Errorf("pages.md does not mention %q", want)
		}
	}
}
