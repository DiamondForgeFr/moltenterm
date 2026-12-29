// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"regexp"
	"strings"
	"unicode"
)

// Everything the agent reads is text other people wrote, and a secret can sit in any of it: a title, a description, a
// commit message, a ticket, a part's title, a branch, a file's name as well as a changed line. So one filter runs on every
// line of every source, before the markup of a text is stripped (stripping a mark can join or cut what a secret is made
// of: an underscore of a token is an emphasis mark to a markdown reader). When in doubt a line is left out: the agent
// explains a pull request without it, which costs a sentence, where a secret that reaches it leaves the computer.

const (
	secretLineMark = "[line left out: it looks like a secret]"
	keyMark        = "[a private key was left out]"
	nameMark       = "[a name that looks like a secret was left out]"

	minOpaqueRun = 40
)

var (
	// What a secret looks like inside a line: a provider's token, a key's header, credentials in an address, a value given
	// to a name that says it is a secret, a long opaque string.
	secretLineRegexes = []*regexp.Regexp{
		regexp.MustCompile(`gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}`),
		regexp.MustCompile(`(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA)[A-Z0-9]{16}`),
		regexp.MustCompile(`xox[abprs]-[A-Za-z0-9-]{10,}`),
		// A prefix that starts a word: "task-…" or "disk_…" is no key of "sk-" or "sk_".
		regexp.MustCompile(`(?:^|[^A-Za-z0-9])[spr]k_(?:live|test)_[A-Za-z0-9]{10,}`),
		regexp.MustCompile(`(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}`),
		regexp.MustCompile(`AIza[0-9A-Za-z_-]{35}`),
		regexp.MustCompile(`npm_[A-Za-z0-9]{30,}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}`),
		regexp.MustCompile(`eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*`),
		keyBeginRegex,
		keyEndRegex,
		regexp.MustCompile(`(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{16,}`),
		// A password in an address, with a user or without ("redis://:pw@host").
		regexp.MustCompile(`[A-Za-z][A-Za-z0-9+.-]*://[^\s/:@]*:[^\s/@]+@`),
		// The headers and the files that hold a login: docker's `"auth": "…"`, `Authorization: …`. "Basic" is a word of
		// prose and of code: it is a credential only after "Authorization".
		regexp.MustCompile(`(?i)"(?:auth|authorization|identitytoken|registrytoken)"\s*:\s*"[^"\s]{6,}"`),
		regexp.MustCompile("(?i)\\bauthorization\\s*(?::=|=>|[:=])\\s*[\"'`]?\\S{12,}"),
		regexp.MustCompile("(?i)\\bauthorization\\b[^\\n]{0,20}?\\bbasic\\s+[A-Za-z0-9+/=]{8,}"),
		// A long literal given to a call whose name says it takes a secret: setPassword("…"), getSecret('…').
		regexp.MustCompile("(?i)\\b[\\w.]*(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)\\w*\\s*\\(\\s*[\"'`][^\"'`\\s]{12,}[\"'`]"),
	}
	// -----BEGIN … PRIVATE KEY-----, ENCRYPTED, OPENSSH, PGP PRIVATE KEY BLOCK; the END line alike.
	keyBeginRegex = regexp.MustCompile(`-----BEGIN [A-Z0-9 ]*PRIVATE KEY`)
	keyEndRegex   = regexp.MustCompile(`-----END [A-Z0-9 ]*PRIVATE KEY`)
	// An opaque string is a run of the characters base64 and base64url are made of.
	opaqueRegex = regexp.MustCompile(`[A-Za-z0-9+/_=-]{40,}`)
	// A line that is only the body of a key: base64 of a key's width, or a short last line of it.
	keyBodyRegex = regexp.MustCompile(`^\s*[A-Za-z0-9+/]{2,}={0,2}\s*$`)
	// An address is dropped from a text further on, so a long path in it is not taken for a secret.
	addressRegex = regexp.MustCompile(`(?i)\b(?:https?|ftp|file)://[^\s"'<>)\]]+|\bwww\.\S+`)

	// The lines of a commit or a text that name a person: the known trailers (Signed-off-by, Co-authored-by, Reviewed-by,
	// Acked-by, Tested-by, Reported-by, Suggested-by, Helped-by, Cc…), and, without the colon, the words that claim an
	// approval ("Reviewed by Sam"). Any other "… by:" is a sentence of the text and stays, as does "Tested by adding a case".
	trailerRegex = regexp.MustCompile(`(?i)^\s*(?:(?:signed[- ]off|co-?authored|reviewed|acked|tested|reported|suggested|helped)[- ]by\s*:|(?:cc|bcc|reviewed-on|molten-agent)\s*:|(?:reviewed|approved|acked|signed[- ]off|co-?authored)[ -]by\b)`)
)

// stripInvisible drops what cannot be read and can carry a hidden word: the format characters (zero-width, bidirectional
// marks and isolates, tags), the line and paragraph separators, the variation selectors, and the control characters but
// the line and the tab. Letters, accents and every other mark stay.
func stripInvisible(s string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '\t':
			return r
		case unicode.IsControl(r), unicode.Is(unicode.Cf, r), r == '\u2028', r == '\u2029', unicode.Is(unicode.Variation_Selector, r):
			return -1
		}
		return r
	}, s)
}

// opaqueRun: a long run of the characters of a token that is not a word. A digit is needed (a secret of this length with
// none is a chance of one in thousands), and a run joined by "-", "_" or "/" must also be mixed case, or it is a path or
// a name.
func opaqueRun(run string) bool {
	var digit, lower, upper, joined bool
	for i := 0; i < len(run); i++ {
		c := run[i]
		switch {
		case c >= '0' && c <= '9':
			digit = true
		case c >= 'a' && c <= 'z':
			lower = true
		case c >= 'A' && c <= 'Z':
			upper = true
		case c == '-' || c == '_' || c == '/':
			joined = true
		}
	}
	if !digit || !(lower || upper) {
		return false
	}
	return !joined || (lower && upper)
}

// secretLine: a line that looks like a secret. A patch's own markers (+, -, a space) are not part of it.
func secretLine(line string) bool {
	for _, re := range secretLineRegexes {
		if re.MatchString(line) {
			return true
		}
	}
	if namedSecret(line) || proseSecret(line) {
		return true
	}
	for _, run := range opaqueRegex.FindAllString(addressRegex.ReplaceAllString(line, " "), -1) {
		if opaqueRun(run) {
			return true
		}
	}
	return false
}

// trailerLine: a line that names a person, which is no part of what a pull request does.
func trailerLine(line string) bool {
	return trailerRegex.MatchString(line)
}

// safeText is a text other people wrote, as the agent may read it: no hidden character, no trailer that names a person, no
// line that looks like a secret and no private key, from its header to its end or to the end of the text. The lines are
// judged as they came, before any markup goes.
func safeText(raw string) string {
	raw = stripInvisible(strings.ToValidUTF8(strings.ReplaceAll(raw, "\r\n", "\n"), ""))
	var out []string
	inKey := false
	for _, line := range strings.Split(raw, "\n") {
		switch {
		case inKey:
			if keyEndRegex.MatchString(line) {
				inKey = false
			}
		case trailerLine(line):
		case keyBeginRegex.MatchString(line):
			out = append(out, keyMark)
			inKey = !keyEndRegex.MatchString(line)
		case secretLine(line):
			out = append(out, secretLineMark)
		default:
			out = append(out, line)
		}
	}
	return strings.Join(out, "\n")
}

// safeLine is safeText for a field that holds one line (a title, a name, a label): a secret leaves the whole of it out.
func safeLine(raw string) string {
	return oneLine(safeText(raw))
}

func oneLine(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

// knownState is a state as GitHub names it, and nothing a text could have put there.
func knownState(state string, known ...string) string {
	state = strings.ToLower(strings.TrimSpace(state))
	for _, k := range known {
		if state == k {
			return state
		}
	}
	return ""
}

// patchBody is a line of a patch without its marker.
func patchBody(line string) string {
	if line != "" && (line[0] == '+' || line[0] == '-' || line[0] == ' ') {
		return line[1:]
	}
	return line
}

// patchMarker is a line's marker ("+", "-" or " "), "" when it has none.
func patchMarker(line string) string {
	if line == patchBody(line) {
		return ""
	}
	return line[:1]
}

func hunkHeader(line string) bool {
	return strings.HasPrefix(line, "@@")
}

// keyLines marks the lines of a patch that belong to a private key: from its BEGIN line to its END line, to the end of
// the hunk when there is no END, and, for a hunk that starts inside a key, the body lines before its END (or, with no END
// either, the lines of a key's width and the lines next to them).
func keyLines(lines []string) []bool {
	left := make([]bool, len(lines))
	inKey := false
	for i, line := range lines {
		if hunkHeader(line) {
			inKey = false
			continue
		}
		body := patchBody(line)
		switch {
		case keyEndRegex.MatchString(body):
			left[i] = true
			if !inKey && !keyBeginRegex.MatchString(body) {
				for j := i - 1; j >= 0 && !hunkHeader(lines[j]) && keyBodyRegex.MatchString(patchBody(lines[j])); j-- {
					left[j] = true
				}
			}
			inKey = false
		case keyBeginRegex.MatchString(body):
			left[i], inKey = true, true
		case inKey:
			left[i] = true
		}
	}
	for i, line := range lines {
		if left[i] || hunkHeader(line) || !keyWidthLine(patchBody(line)) {
			continue
		}
		left[i] = true
		for j := i - 1; j >= 0 && !hunkHeader(lines[j]) && keyBodyRegex.MatchString(patchBody(lines[j])); j-- {
			left[j] = true
		}
		for j := i + 1; j < len(lines) && !hunkHeader(lines[j]) && keyBodyRegex.MatchString(patchBody(lines[j])); j++ {
			left[j] = true
		}
	}
	return left
}

// keyWidthLine: a whole line of base64 as wide as a key's (a PEM body is 64 or 76 characters wide).
func keyWidthLine(body string) bool {
	body = strings.TrimSpace(body)
	return len(body) >= 40 && keyBodyRegex.MatchString(body) && opaqueRun(body)
}
