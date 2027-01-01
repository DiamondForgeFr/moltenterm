// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"regexp"
	"strings"
)

// Claude Code 2.1.358 records a text that was pasted between two tags of its own, each alone on its line (#3197):
//
//	\n\n<pasted_content id="8cef">\n…\n</pasted_content id="8cef">\n
//
// and with an empty line after the closing tag too when words follow it.
// The closing one repeats the id, and the next message of the session may have the same one. Earlier versions write none.
var (
	pasteOpens  = regexp.MustCompile(`^<pasted_content id="([^"]+)">$`)
	pasteCloses = regexp.MustCompile(`^</pasted_content id="([^"]+)">$`)
)

const pasteTag = "<pasted_content "

// WithoutPasteTags is the text of a record as the developer wrote it: a pair of tags goes, with the line breaks Claude Code puts
// round it, and what it holds stays as it is. A tag with no pair, or in the middle of a line, is the developer's own text.
func WithoutPasteTags(text string) string {
	if !strings.Contains(text, pasteTag) {
		return text
	}
	lines := strings.Split(text, "\n")
	// closes: the lines that close a block, by its id, for a text full of openings to cost one look.
	closes := map[string][]int{}
	for i, line := range lines {
		if m := pasteCloses.FindStringSubmatch(line); m != nil {
			closes[m[1]] = append(closes[m[1]], i)
		}
	}
	var b strings.Builder
	from := 0
	for i := 0; i < len(lines); i++ {
		m := pasteOpens.FindStringSubmatch(lines[i])
		if m == nil {
			continue
		}
		ends := closes[m[1]]
		for len(ends) > 0 && ends[0] <= i {
			ends = ends[1:]
		}
		if closes[m[1]] = ends; len(ends) == 0 {
			continue
		}
		// One empty line on each side of the block is Claude Code's; any other is the developer's.
		before := lines[from:i]
		if len(before) > 0 && before[len(before)-1] == "" {
			before = before[:len(before)-1]
		}
		addLines(&b, before)
		addLines(&b, lines[i+1:ends[0]])
		i = ends[0]
		if from = i + 1; from < len(lines) && lines[from] == "" {
			from++
		}
	}
	if from == 0 {
		return text
	}
	addLines(&b, lines[from:])
	return b.String()
}

// addLines puts lines after what b has. A line break stays between two texts: nothing tells that they were one word.
func addLines(b *strings.Builder, lines []string) {
	text := strings.Join(lines, "\n")
	if len(lines) == 0 || (text == "" && b.Len() == 0) {
		return
	}
	if b.Len() > 0 {
		b.WriteString("\n")
	}
	b.WriteString(text)
}
