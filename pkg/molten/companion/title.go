// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

const maxCommandRunes = 60

// Claude Code's internal markup, removed by tag name only: a prompt that holds other angle brackets (code, HTML)
// is kept as typed. These blocks carry no prompt of the user, so their content goes with the tags.
var titleMarkupTags = []string{
	"command-name", "command-message", "command-args",
	"local-command-stdout", "local-command-stderr", "local-command-caveat",
	"system-reminder", "user-prompt-submit-hook",
}

var (
	titleBlockRegexes = makeTitleBlockRegexes()
	titleStrayTag     = regexp.MustCompile(`</?(?:` + strings.Join(titleMarkupTags, "|") + `)>`)
	commandNameRegex  = regexp.MustCompile(`(?s)<command-name>(.*?)</command-name>`)
	titleNoisePrompt  = regexp.MustCompile(`^(?:\[Image[^\]]*\]\s*)+$|^\[Request interrupted by user[^\]]*\]$`)
)

func makeTitleBlockRegexes() []*regexp.Regexp {
	var rtn []*regexp.Regexp
	for _, tag := range titleMarkupTags {
		rtn = append(rtn, regexp.MustCompile(`(?s)<`+tag+`>.*?</`+tag+`>`))
	}
	return rtn
}

// cleanTitleText is the user's own text of a message: Claude Code's markup blocks removed, on one line.
func cleanTitleText(text string) string {
	for _, re := range titleBlockRegexes {
		text = re.ReplaceAllString(text, " ")
	}
	text = titleStrayTag.ReplaceAllString(text, " ")
	return oneLine(text)
}

// cleanUserText is the user's own text of a message with its lines kept: Claude Code's markup blocks removed.
func cleanUserText(text string) string {
	for _, re := range titleBlockRegexes {
		text = re.ReplaceAllString(text, "")
	}
	return strings.TrimSpace(titleStrayTag.ReplaceAllString(text, ""))
}

var commandArgsRegex = regexp.MustCompile(`(?s)<command-args>(.*?)</command-args>`)

// commandLine is a slash command as the developer typed it ("/review 123"), "" when the record is not a command.
func commandLine(text string) string {
	name := commandName(text)
	if name == "" {
		return ""
	}
	if m := commandArgsRegex.FindStringSubmatch(text); m != nil {
		if args := oneLine(m[1]); args != "" {
			return name + " " + args
		}
	}
	return name
}

// commandName is the slash command a record records ("/clear"), or "" when the record is not a command.
func commandName(text string) string {
	m := commandNameRegex.FindStringSubmatch(text)
	if m == nil {
		return ""
	}
	name := oneLine(m[1])
	if utf8.RuneCountInString(name) > maxCommandRunes {
		name = string([]rune(name)[:maxCommandRunes-1]) + "…"
	}
	return name
}

// isCommandRecord tells a record that only records a slash command (and its output) from a prompt of the user.
func isCommandRecord(text string) bool {
	return commandName(text) != "" || strings.Contains(text, "<local-command-stdout>") || strings.Contains(text, "<local-command-stderr>")
}

var commandOutputRegex = regexp.MustCompile(`(?s)<local-command-std(?:out|err)>(.*?)</local-command-std(?:out|err)>`)

// commandOutputEmpty tells the output record of a slash command that printed nothing (what /clear leaves): there is
// nothing to show, in the conversation or in the terminal.
func commandOutputEmpty(text string) bool {
	matches := commandOutputRegex.FindAllStringSubmatch(text, -1)
	if len(matches) == 0 {
		return false
	}
	for _, m := range matches {
		if strings.TrimSpace(m[1]) != "" {
			return false
		}
	}
	return strings.TrimSpace(commandOutputRegex.ReplaceAllString(text, "")) == ""
}

// titleOf names a session by what its first prompt asks. The opening of a line MoltenTerm wrote (#2149) is left out: it is
// the same for every session MoltenTerm starts, and would take most of the title.
func titleOf(prompt string) string {
	return preview(agentrequest.WithoutOpening(prompt))
}

// titlePrompt is the text of a record fit to name a session: empty for commands, caveats, hook output, an
// interruption or an image alone.
func titlePrompt(text string) string {
	if isCommandRecord(text) {
		return ""
	}
	clean := cleanTitleText(text)
	if titleNoisePrompt.MatchString(clean) {
		return ""
	}
	return clean
}
