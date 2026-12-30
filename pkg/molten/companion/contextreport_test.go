// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"reflect"
	"strings"
	"testing"
)

// Synthetic reports in the two forms of Claude Code's public issues (contextreport.go).

const contextMarkdown = `## Context Usage

**Model:** claude-opus-5-6
**Tokens:** 76k / 200k (38%)

### Estimated usage by category

| Category | Tokens | Percentage |
|----------|--------|------------|
| System prompt | 3.2k | 1.6% |
| System tools | 11k | 5.5% |
| MCP tools | 12k | 6.0% |
| MCP tools (deferred) | 30k | 15.0% |
| Memory files | 6.8k | 3.4% |
| Skills | 3k | 1.5% |
| Messages | 40k | 20.0% |
| Free space | 91k | 45.5% |
| Autocompact buffer | 33k | 16.5% |

### MCP Tools

| Tool | Server | Tokens |
|------|--------|--------|
| mcp__docs__search | docs | 7k |
| mcp__docs__read | docs | 5k |

### Memory Files

| Type | Path | Tokens |
|------|------|--------|
| User | ~/.claude/CLAUDE.md | 1.8k |
| Project | /work/demo/CLAUDE \| old.md | 5k |

### Skills

| Skill | Source | Tokens |
|-------|--------|--------|
| tests | User | 104 |
| kit:review | Plugin | 1.2k |
`

const contextScreen = "\x1b[1mContext Usage\x1b[0m\r\n" +
	"⛁ ⛁ ⛁ ⛁  Opus 5.6\r\n" +
	"⛁ ⛀ ⛶ ⛶  278.9k/1m tokens (28%)\r\n" +
	"⛶ ⛶ ⛶ ⛶  Estimated usage by category\r\n" +
	"⛶ ⛶ ⛶ ⛶  \x1b[38;5;1m⛁\x1b[0m System prompt: 3.2k tokens (0.3%)\r\n" +
	"⛶ ⛶ ⛶ ⛶  ⛁ Custom agents: 700 tokens (0.1%)\r\n" +
	"⛶ ⛶ ⛶ ⛶  ⛁ Memory files: 5.1k tokens (0.5%)\r\n" +
	"⛶ ⛶ ⛶ ⛶  ⛁ Messages: 269.9k tokens (27%)\r\n" +
	"⛶ ⛶ ⛶ ⛶  ⛶ Free space: 688k (68.8%)\r\n" +
	"⛶ ⛶ ⛶ ⛶  ⛝ Autocompact buffer: 33k tokens (3.3%)\r\n" +
	"\r\n" +
	"Memory files · /memory\r\n" +
	"└ CLAUDE.md: 5.1k tokens\r\n" +
	"\r\n" +
	"Skills · /skills\r\n" +
	"└ tests: ~50 tokens\r\n"

func mustReport(t *testing.T, text string) *ContextReport {
	t.Helper()
	r, ok := parseContextReport(text)
	if !ok {
		t.Fatalf("not read as a report:\n%s", text)
	}
	return r
}

func TestContextReportTables(t *testing.T) {
	t.Parallel()
	got := mustReport(t, contextMarkdown)
	want := &ContextReport{
		Used: 76000, Window: 200000, Conversation: 40000, Instructions: 6800, Skills: 3000, Servers: 12000, Own: 14200,
		Files:     []ContextRow{{Name: "~/.claude/CLAUDE.md", Source: "User", Tokens: 1800}, {Name: "/work/demo/CLAUDE | old.md", Source: "Project", Tokens: 5000}},
		SkillRows: []ContextRow{{Name: "tests", Source: "User", Tokens: 104}, {Name: "kit:review", Source: "Plugin", Tokens: 1200}},
		ToolRows:  []ContextRow{{Name: "mcp__docs__search", Source: "docs", Tokens: 7000}, {Name: "mcp__docs__read", Source: "docs", Tokens: 5000}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got  %+v\nwant %+v", got, want)
	}
	if sum := got.Conversation + got.Instructions + got.Skills + got.Servers + got.Own; sum != got.Used {
		t.Errorf("the parts add up to %d of %d", sum, got.Used)
	}
}

func TestContextReportScreen(t *testing.T) {
	t.Parallel()
	got := mustReport(t, contextScreen)
	want := &ContextReport{
		Used: 278900, Window: 1000000, Conversation: 269900, Instructions: 5100, Own: 3900,
		Files:     []ContextRow{{Name: "CLAUDE.md", Tokens: 5100}},
		SkillRows: []ContextRow{{Name: "tests", Tokens: 50}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got  %+v\nwant %+v", got, want)
	}
}

// Whatever is not a report tells nothing: a figure is never guessed from a text that looks like one.
func TestContextReportRefusesAnythingElse(t *testing.T) {
	t.Parallel()
	for name, text := range map[string]string{
		"empty":            "",
		"another output":   "Compacted. Context Usage went down.",
		"no total":         "## Context Usage\n\n| Category | Tokens | Percentage |\n|---|---|---|\n| Messages | 4k | 2% |\n",
		"no category":      "## Context Usage\n\n**Tokens:** 76k / 200k (38%)\n",
		"a title inside":   "The report:\n" + contextMarkdown,
		"other categories": "## Context Usage\n\n**Tokens:** 76k / 200k (38%)\n\n| Category | Tokens | Percentage |\n|---|---|---|\n| Messages | many | 2% |\n",
		"too large":        contextMarkdown + strings.Repeat("x", maxContextReportSize),
	} {
		if r, ok := parseContextReport(text); ok {
			t.Errorf("%s: read as %+v", name, r)
		}
	}
}

func TestContextFigures(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]int64{
		"3.2k": 3200, "1m": 1000000, "1.5M": 1500000, "104": 104, "~50 tokens": 50, "12,345": 12345, "0": 0,
		"": -1, "k": -1, "many": -1, "-4": -1, "1e30": -1, "NaN": -1,
	} {
		if got := parseContextFigure(text); got != want {
			t.Errorf("%q: %d, want %d", text, got, want)
		}
	}
}

func FuzzContextReport(f *testing.F) {
	f.Add(contextMarkdown)
	f.Add(contextScreen)
	f.Add("## Context Usage\n|")
	f.Fuzz(func(t *testing.T, text string) {
		r, ok := parseContextReport(text)
		if ok && (r.Used < 0 || r.Window <= 0 || r.Conversation < 0 || r.Own < 0 || r.rows() > 3*maxContextRows) {
			t.Errorf("%+v", r)
		}
	})
}
