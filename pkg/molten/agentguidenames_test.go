// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"io/fs"
	"path"
	"regexp"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentdocs"
)

// #2796: every skill MoltenTerm installs into an agent starts with `mt-`, as SaaSFoundryAI's start with `sf-`. A new
// guide that does not fails here, before a user sees a bare `/something` in their agent's list.
var guideNameRegex = regexp.MustCompile(`^mt-[a-z][a-z0-9-]*$`)

func TestEveryGuideNameStartsWithTheMtPrefix(t *testing.T) {
	if len(AgentGuides) == 0 {
		t.Fatal("no guide")
	}
	seen := map[string]bool{}
	for _, guide := range AgentGuides {
		if !strings.HasPrefix(guide.Name, GuideNamePrefix) {
			t.Errorf("guide %q: its name must start with %q, as the skills of SaaSFoundryAI start with sf-", guide.Name, GuideNamePrefix)
		}
		if !guideNameRegex.MatchString(guide.Name) {
			t.Errorf("guide %q: its name must be %s, the shape an agent accepts for a skill and the marker finds", guide.Name, guideNameRegex)
		}
		if seen[guide.Name] {
			t.Errorf("guide %q listed twice", guide.Name)
		}
		seen[guide.Name] = true
		if guide.File != guide.Name+".md" {
			t.Errorf("guide %q: its embedded file is %q, want %q", guide.Name, guide.File, guide.Name+".md")
		}
		if guide.ReplacedBy != "" {
			t.Errorf("guide %q is current and carries ReplacedBy %q", guide.Name, guide.ReplacedBy)
		}
	}
	for _, name := range []string{AgentGuideName, PipelineGuideName, BugGuideName, BrowserGuideName} {
		if !seen[name] {
			t.Errorf("%s is not in AgentGuides", name)
		}
	}
}

// The marker of every guide, whatever its future name, is read back as that name: a guide molten wrote is found, and a
// retired one is found by its own name only.
func TestAgentMarkerRegexReadsEveryGuideName(t *testing.T) {
	var names []string
	for _, guide := range AgentGuides {
		names = append(names, guide.Name)
	}
	for _, guide := range RetiredGuides {
		names = append(names, guide.Name)
	}
	for _, name := range names {
		match := agentMarkerRegex.FindStringSubmatch("<!-- " + agentMarker(name, "1.2.3", "claude-code") + " -->")
		if match == nil || match[1] != name || match[2] != "1.2.3" {
			t.Errorf("the marker of %s reads back as %v", name, match)
		}
	}
	for _, text := range []string{
		"<!-- mt-morph 1.2.3, installed by molten agent install claude-code -->",
		"<!-- mt-morph v1.2.3, made by hand -->",
		"mt-morph v1.2.3",
		"# my own morph skill",
	} {
		if match := agentMarkerRegex.FindStringSubmatch(text); match != nil {
			t.Errorf("%q is not a molten marker, read as %v", text, match)
		}
	}
}

// Nothing molten installs or documents tells the user to type a retired name: `/morph`, `$molten-pipeline`,
// `/skill:molten-bug`.
func TestNoGuideOrDocTellsToTypeARetiredName(t *testing.T) {
	var names []string
	for _, guide := range RetiredGuides {
		if guide.Name != "molten-feature" {
			names = append(names, regexp.QuoteMeta(guide.Name))
		}
	}
	typed := regexp.MustCompile("(?:^|[\\s`\"'(])(?:/skill:|/|\\$)(?:" + strings.Join(names, "|") + ")(?:[\\s`\"'<).,:;]|$)")
	err := fs.WalkDir(agentdocs.Files, ".", func(file string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || path.Ext(file) != ".md" {
			return err
		}
		data, err := agentdocs.Files.ReadFile(file)
		if err != nil {
			return err
		}
		for number, line := range strings.Split(string(data), "\n") {
			if match := typed.FindString(line); match != "" {
				t.Errorf("%s:%d tells the user to type %q: %s", file, number+1, strings.TrimSpace(match), strings.TrimSpace(line))
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, profile := range AgentProfiles {
		for _, guide := range AgentGuides {
			content, err := profile.RenderGuide(guide, "1")
			if err != nil {
				t.Fatal(err)
			}
			if match := typed.FindString(content); match != "" {
				t.Errorf("%s %s tells the user to type %q", profile.Id, guide.Name, strings.TrimSpace(match))
			}
		}
	}
}
