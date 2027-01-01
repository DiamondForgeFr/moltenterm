// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
)

// What Claude Code gives its editor (#3197): a file that holds the whole text of the prompt, the long pastes written out and
// a mark in the place of each image.

// With externalEditorContext on, Claude Code writes its last answer before the prompt, each line after a "#", and takes only
// what follows the line that says so (code.claude.com/docs/en/interactive-mode).
const (
	promptContextStart = "# ─── Claude's last response"
	promptContextEnd   = "Write your reply below this line"
)

// splitPromptFile takes the prompt's own text out of the file. head is what comes before it, which a rewrite keeps; false: the
// file starts with that context, and where it ends is not found.
func splitPromptFile(content string) (head string, text string, ok bool) {
	if !strings.HasPrefix(content, promptContextStart) {
		return "", content, true
	}
	at, last := 0, ""
	for strings.HasPrefix(content[at:], "#") {
		line, _, more := strings.Cut(content[at:], "\n")
		last = line
		at += len(line)
		if !more {
			break
		}
		at++
	}
	if !strings.Contains(last, promptContextEnd) {
		return "", "", false
	}
	if strings.HasPrefix(content[at:], "\n") {
		at++
	}
	return content[:at], content[at:], true
}

// heldBack is what the prompt holds once Claude Code took text back from its editor: it drops a final line break that is the
// only one, read or rewritten, and keeps two or more (measured on 2.1.358). So no prompt can be given exactly one.
func heldBack(text string) string {
	if strings.HasSuffix(text, "\n") && !strings.HasSuffix(text, "\n\n") {
		return text[:len(text)-1]
	}
	return text
}

// promptMark matches what stands in the text for a thing the prompt holds apart: an image, or a paste Claude Code folded.
var promptMark = regexp.MustCompile(`\[(Image|Pasted text|\.\.\.Truncated text) #(\d+)[^\]\n]*\]`)

func countMarks(text string) map[string]int {
	rtn := map[string]int{}
	for _, m := range promptMark.FindAllStringSubmatch(text, -1) {
		rtn[m[1]+" #"+m[2]]++
	}
	return rtn
}

// rewriteRefusal tells why text cannot take the place of expected, whatever the prompt holds: "" when it can. A mark taken
// out is the caller's choice, since it knew of it; one the prompt does not hold would stand for nothing.
func rewriteRefusal(expected string, text string) string {
	if !utf8.ValidString(text) {
		return PromptReasonBadText
	}
	if len(text) > agenteditor.MaxTextBytes {
		return InputReasonTooLong
	}
	for _, r := range text {
		// A control character would reach the terminal when the agent draws its prompt.
		if unicode.IsControl(r) && r != '\n' && r != '\t' && !strings.ContainsRune(expected, r) {
			return PromptReasonBadText
		}
	}
	held := countMarks(expected)
	for mark, n := range countMarks(text) {
		// A draft may name an image of the prompt more often than the prompt does now (#3197): it is the same image.
		if again := held[mark] > 0 && strings.HasPrefix(mark, "Image "); n > held[mark] && !again {
			return PromptReasonUnknownMark
		}
	}
	return ""
}
