// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"regexp"
	"strconv"
	"strings"
)

// The report of Claude Code's /context (FR-LRN-009, #3041): the only place where an agent tells the room each part of its
// context takes. Its transcript keeps the command's output, in one of two forms its public issues show: tables of Markdown
// ("| Memory files | 3.1k | 1.6% |"), or the lines of its screen ("Memory files: 3.1k tokens (1.6%)"). Which of the two a
// version writes is not documented, so both are read, and strictly: a record is a report only when it starts with the
// report's title and names both the total and the window. Anything else tells nothing, and the companion says so.
//
// Every figure is the agent's own. Nothing is counted, estimated or completed here.

const (
	contextReportTitle   = "Context Usage"
	maxContextReportSize = 512 * 1024
	maxContextRows       = 200
	maxContextName       = 512
)

// ContextRow is one thing the report lists, with its tokens.
type ContextRow struct {
	Name   string `json:"name"`
	Source string `json:"source,omitempty"`
	Tokens int64  `json:"tokens"`
}

// ContextReport is a report as the agent wrote it. The parts are its categories, joined as the companion shows them; Own is
// what is left of the used ones: the agent's instructions, its own tools and its sub-agents' descriptions.
type ContextReport struct {
	At           int64        `json:"at,omitempty"`
	Used         int64        `json:"used"`
	Window       int64        `json:"window"`
	Conversation int64        `json:"conversation"`
	Instructions int64        `json:"instructions"`
	Skills       int64        `json:"skills"`
	Servers      int64        `json:"servers"`
	Own          int64        `json:"own"`
	Files        []ContextRow `json:"files,omitempty"`
	SkillRows    []ContextRow `json:"skillrows,omitempty"`
	ToolRows     []ContextRow `json:"toolrows,omitempty"`
}

const contextFigure = `~?\s*([0-9][0-9.,]*\s*[kKmM]?)`

var (
	contextAnsiRegex     = regexp.MustCompile("\x1b\\[[0-9;:?]*[ -/]*[@-~]|\x1b\\][^\x07\x1b]*(?:\x07|\x1b\\\\)")
	contextTotalRegex    = regexp.MustCompile(contextFigure + `\s*/\s*` + contextFigure + `(?:\s*tokens)?\s*\(`)
	contextCategoryRegex = regexp.MustCompile(`([A-Z][A-Za-z][A-Za-z ()/-]*?):\s*` + contextFigure + `(?:\s*tokens)?\s*\(\s*[0-9.,]+\s*%\s*\)`)
	contextItemRegex     = regexp.MustCompile(`^[├└│─\s]+(.+?):\s*` + contextFigure + `\s*tokens\s*$`)
	contextSectionRegex  = regexp.MustCompile(`^(MCP tools|Memory files|Skills|Custom agents)\s*(?:·.*)?$`)
)

// parseContextFigure reads "3.2k", "1m" or "104" as tokens. -1: not a figure.
func parseContextFigure(s string) int64 {
	s = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(s), "~")))
	s = strings.TrimSpace(strings.TrimSuffix(s, "tokens"))
	unit := 1.0
	switch {
	case strings.HasSuffix(s, "k"):
		unit, s = 1e3, s[:len(s)-1]
	case strings.HasSuffix(s, "m"):
		unit, s = 1e6, s[:len(s)-1]
	}
	value, err := strconv.ParseFloat(strings.TrimSpace(strings.ReplaceAll(s, ",", "")), 64)
	if err != nil || !(value >= 0 && value <= 1e10) {
		return -1
	}
	return int64(value*unit + 0.5)
}

// addCategory puts a category in the part the companion shows. The deferred ones are named by the agent and left out of its
// window, and the free space and the reserve kept for a compaction hold nothing.
func (r *ContextReport) addCategory(name string, tokens int64) bool {
	lower := strings.ToLower(strings.TrimSpace(name))
	switch {
	case tokens < 0:
		return false
	case strings.Contains(lower, "deferred"), strings.Contains(lower, "free"), strings.Contains(lower, "buffer"):
	case lower == "messages":
		r.Conversation += tokens
	case lower == "memory files":
		r.Instructions += tokens
	case lower == "skills":
		r.Skills += tokens
	case lower == "mcp tools":
		r.Servers += tokens
	default:
		r.Own += tokens
	}
	return true
}

func (r *ContextReport) addRow(section string, name string, source string, tokens int64) {
	name = cutString(strings.TrimSpace(name), maxContextName)
	if name == "" || tokens < 0 {
		return
	}
	row := ContextRow{Name: name, Source: cutString(strings.TrimSpace(source), maxContextName), Tokens: tokens}
	list := &r.ToolRows
	switch section {
	case "Memory files":
		list = &r.Files
	case "Skills":
		list = &r.SkillRows
	case "MCP tools":
	default:
		return
	}
	if len(*list) < maxContextRows {
		*list = append(*list, row)
	}
}

// parseContextReport reads a report from a command's output; false for any other text.
func parseContextReport(text string) (*ContextReport, bool) {
	if len(text) > maxContextReportSize || !strings.Contains(text, contextReportTitle) {
		return nil, false
	}
	text = contextAnsiRegex.ReplaceAllString(text, "")
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	start := 0
	for start < len(lines) && strings.TrimSpace(lines[start]) == "" {
		start++
	}
	if start == len(lines) || strings.TrimSpace(strings.TrimLeft(lines[start], "# \t")) != contextReportTitle {
		return nil, false
	}
	r := &ContextReport{}
	lines = lines[start+1:]
	for _, line := range lines {
		if m := contextTotalRegex.FindStringSubmatch(line); m != nil {
			r.Used, r.Window = parseContextFigure(m[1]), parseContextFigure(m[2])
			break
		}
	}
	if r.Used < 0 || r.Window <= 0 {
		return nil, false
	}
	found := false
	if strings.HasPrefix(strings.TrimSpace(strings.Join(lines, "\n")), "**") || strings.Contains(text, "| Category |") {
		found = r.readTables(lines)
	} else {
		found = r.readScreen(lines)
	}
	if !found {
		return nil, false
	}
	return r, true
}

func (r *ContextReport) readScreen(lines []string) bool {
	found := false
	section := ""
	for _, line := range lines {
		line = strings.TrimRight(line, " \t\r")
		trimmed := strings.TrimSpace(line)
		if m := contextSectionRegex.FindStringSubmatch(trimmed); m != nil {
			section = m[1]
			continue
		}
		if section != "" {
			if m := contextItemRegex.FindStringSubmatch(line); m != nil {
				r.addRow(section, m[1], "", parseContextFigure(m[2]))
			}
			continue
		}
		if m := contextCategoryRegex.FindStringSubmatch(line); m != nil && r.addCategory(m[1], parseContextFigure(m[2])) {
			found = true
		}
	}
	return found
}

// tableCells splits a row of a Markdown table, "\|" being a bar of a cell; nil for any other line.
func tableCells(line string) []string {
	line = strings.TrimSpace(line)
	if len(line) < 3 || line[0] != '|' || line[len(line)-1] != '|' {
		return nil
	}
	var cells []string
	for _, cell := range strings.Split(strings.ReplaceAll(line[1:len(line)-1], `\|`, "\x00"), "|") {
		cells = append(cells, strings.TrimSpace(strings.ReplaceAll(cell, "\x00", "|")))
	}
	return cells
}

func isTableRule(cells []string) bool {
	for _, cell := range cells {
		if strings.Trim(cell, ":-") != "" {
			return false
		}
	}
	return true
}

// readTables reads each table by its own header, so a column a version adds is passed over.
func (r *ContextReport) readTables(lines []string) bool {
	found := false
	var header []string
	column := func(names ...string) int {
		for _, name := range names {
			for i, h := range header {
				if strings.EqualFold(h, name) {
					return i
				}
			}
		}
		return -1
	}
	at := func(cells []string, i int) string {
		if i < 0 || i >= len(cells) {
			return ""
		}
		return cells[i]
	}
	for _, line := range lines {
		cells := tableCells(line)
		if cells == nil {
			header = nil
			continue
		}
		if header == nil {
			header = cells
			continue
		}
		if isTableRule(cells) {
			continue
		}
		tokens := parseContextFigure(at(cells, column("Tokens")))
		switch {
		case column("Category") >= 0:
			if r.addCategory(at(cells, column("Category")), tokens) {
				found = true
			}
		case column("Path") >= 0:
			r.addRow("Memory files", at(cells, column("Path")), at(cells, column("Type")), tokens)
		case column("Skill") >= 0:
			r.addRow("Skills", at(cells, column("Skill")), at(cells, column("Source")), tokens)
		case column("Tool") >= 0:
			r.addRow("MCP tools", at(cells, column("Tool")), at(cells, column("Server")), tokens)
		}
	}
	return found
}
