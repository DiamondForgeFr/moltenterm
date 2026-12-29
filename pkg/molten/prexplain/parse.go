// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"encoding/json"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten/milestones"
)

// What the agent answers is text from a model that read text anyone can write. It is read as data: one JSON object of
// strings, found in the answer, then every field is checked, cut and cleaned. No hidden character survives (zero-width,
// bidirectional and tag characters, line separators): they go before any check, so one cannot split a word the checks look
// for. A link, an address, a markdown link or image or an HTML tag in any field is not repaired: the answer is refused, a
// failure. A bare web domain in a plain field empties that field, which the ticket's own text stands in for. A mention loses its at sign and
// the markup marks (emphasis, backticks, list marks) go. The plain part must not look like code. A field that is empty or
// says "none" is a row that is not shown. The answer carries nothing but these fields: a count of files or lines the
// agent adds is dropped, those come from GitHub.

const (
	maxTitleOut = 100
	// Three short sentences: the plain fields; the technical rows are a little longer.
	maxPlainRunes   = 420
	maxTechRunes    = 600
	maxSentences    = 3
	minTitleRunes   = 3
	minPlainRunes   = 8
	minTechRunes    = 3
	maxAnswerRunes  = 8000
	maxFieldInRunes = 4000
)

type rawTech struct {
	Cause    string `json:"cause"`
	Fix      string `json:"fix"`
	Approach string `json:"approach"`
	Changes  string `json:"changes"`
	Tests    string `json:"tests"`
	Left     string `json:"left"`
}

type rawAnswer struct {
	Title string   `json:"title"`
	Goal  string   `json:"goal"`
	Done  string   `json:"done"`
	Tech  *rawTech `json:"tech"`
}

var (
	refusedLinkRegex  = regexp.MustCompile(`(?i)\bhttps?:|\b(?:ftp|file)://|\b(?:mailto|javascript|vbscript):|\bwww\.|\]\([^)]*\)|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|app|ai|fr|co|uk|de|xyz|info|ly|me)/\S`)
	refusedEmailRegex = regexp.MustCompile(`[\w.+-]+@[\w-]+(?:\.[\w-]+)+`)
	// A web address with no scheme ("example.com", "docs.example.dev"): a link all the same. Only the plain part empties its
	// field for it, since the technical part names packages and files ("socket.io"); isBareDomain judges what this finds.
	bareDomainRegex = regexp.MustCompile(`(?i)\b(?:[a-z0-9][a-z0-9-]*\.)+(?:com|org|net|io|dev|app|ai|fr|co|uk|de|xyz|info|ly|me|ru|cn|jp|us|eu|ch|be|nl|it|es|pl|tv|cc|to|gg|sh|in|br|au|ca|nz|se|no|fi|dk|at|gl|cloud|online|site|tech|store|shop|page|link|click|top|biz|ws|sx|so|gov|edu|mil|int|name|pro|club|live|world|news|today|space|website|email|network|digital|zone|fun|icu|vip)\b(?:[^\w-]|$)`)
	refusedTagRegex = regexp.MustCompile(`(?i)<!--|</?(?:a|abbr|b|big|blockquote|body|br|button|center|code|dd|details|div|dl|dt|em|embed|font|footer|form|h[1-6]|head|header|hr|html|i|iframe|img|input|label|li|link|main|marquee|meta|nav|object|ol|p|pre|s|script|section|small|span|strike|strong|style|sub|summary|sup|svg|table|tbody|td|textarea|th|thead|title|tr|tt|u|ul|video)\b[^>]*>`)
	mentionAtRegex  = regexp.MustCompile(`(^|[^\w@])@([\w-]+)`)
	markupRegex     = regexp.MustCompile("[*`]+|~~|__")
	leadMarkRegex   = regexp.MustCompile(`^\s*(?:#{1,6}\s+|>\s*|[-*+•]\s+|\d+[.)]\s+)`)

	// The plain part names no file, function, library or branch: these are what a name looks like.
	codeLikeRegexes = []*regexp.Regexp{
		regexp.MustCompile("`"),
		regexp.MustCompile(`(?i)\b[\w-]+\.(?:go|ts|tsx|js|jsx|mjs|cjs|json|md|py|rs|css|scss|html|yml|yaml|sh|toml|java|kt|swift|sql|lock|txt|mod|sum)\b`),
		regexp.MustCompile(`\w\(\)|[a-z]+[A-Z]\w*\(`),
		regexp.MustCompile(`[A-Za-z_.-]+/[\w.-]+/[\w.-]+`),
		regexp.MustCompile(`\b[a-z0-9]+(?:_[a-z0-9]+)+\b`),
		regexp.MustCompile(`::|->|=>`),
		regexp.MustCompile(`\b[a-z]{2,}[A-Z][a-z]+[A-Za-z]*\b`),
	}

	addressOnlyEndings = map[string]bool{"com": true, "org": true, "net": true, "dev": true, "app": true, "xyz": true, "info": true}

	emptyWords = map[string]bool{
		"": true, "...": true, "…": true, "n/a": true, "na": true, "none": true, "null": true, "nil": true, "unknown": true,
		"-": true, "—": true, "aucun": true, "aucune": true, "néant": true, "s/o": true, "not applicable": true,
		"non applicable": true, "nothing": true, "rien": true,
	}
)

// fieldKind tells how strict a field is.
type fieldKind int

const (
	fieldTitle fieldKind = iota
	fieldPlain
	fieldTech
)

// cleanField checks one field. ok is false when it must be refused (the whole answer fails); an empty result is a row
// that is not shown.
func cleanField(raw string, kind fieldKind) (string, bool) {
	raw = stripInvisible(strings.ToValidUTF8(raw, ""))
	if utf8.RuneCountInString(raw) > maxFieldInRunes {
		return "", false
	}
	raw = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return ' '
		}
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, raw)
	if refusedLinkRegex.MatchString(raw) || refusedEmailRegex.MatchString(raw) || refusedTagRegex.MatchString(raw) {
		return "", false
	}
	if kind != fieldTech {
		for _, re := range codeLikeRegexes {
			if re.MatchString(raw) {
				return "", false
			}
		}
		// The field goes, not the answer: what the ticket says stands in for it. After the code check, since "release.sh"
		// is a file and not a web address.
		if hasBareDomain(raw) {
			return "", true
		}
	}
	text := mentionAtRegex.ReplaceAllString(raw, "${1}${2}")
	text = leadMarkRegex.ReplaceAllString(text, "")
	text = milestones.OneLine(markupRegex.ReplaceAllString(text, ""))
	text = strings.Trim(text, "\"'“”«» ")
	if emptyWords[strings.ToLower(strings.TrimRight(text, ".! "))] {
		return "", true
	}
	switch kind {
	case fieldTitle:
		text = milestones.CutRunes(strings.TrimRight(firstSentence(text), ". "), maxTitleOut)
		if utf8.RuneCountInString(text) < minTitleRunes {
			return "", true
		}
	case fieldPlain:
		text = limitSentences(text, maxSentences, maxPlainRunes)
		if utf8.RuneCountInString(text) < minPlainRunes {
			return "", true
		}
	default:
		text = limitSentences(text, maxSentences, maxTechRunes)
		if utf8.RuneCountInString(text) < minTechRunes {
			return "", true
		}
	}
	return text, true
}

// sentencesOf splits a text after ".", "!", "?" and "…" that end a word, so "v1.2" and "a.b" stay whole.
func sentencesOf(text string) []string {
	var rtn []string
	runes := []rune(text)
	start := 0
	for i := 0; i < len(runes); i++ {
		r := runes[i]
		if r != '.' && r != '!' && r != '?' && r != '…' && r != '。' {
			continue
		}
		j := i + 1
		for j < len(runes) && (runes[j] == '.' || runes[j] == '!' || runes[j] == '?' || strings.ContainsRune("\"')]»”", runes[j])) {
			j++
		}
		if j < len(runes) && !unicode.IsSpace(runes[j]) && r != '。' {
			i = j - 1
			continue
		}
		if s := strings.TrimSpace(string(runes[start:j])); s != "" {
			rtn = append(rtn, s)
		}
		start = j
		i = j - 1
	}
	if tail := strings.TrimSpace(string(runes[start:])); tail != "" {
		rtn = append(rtn, tail)
	}
	return rtn
}

func firstSentence(text string) string {
	if all := sentencesOf(text); len(all) > 0 {
		return all[0]
	}
	return text
}

// limitSentences keeps the first sentences, at most maxSentences and maxRunes together; the first one is cut at a word
// when it alone is longer.
func limitSentences(text string, count int, maxRunes int) string {
	all := sentencesOf(text)
	if len(all) == 0 {
		return ""
	}
	var kept []string
	used := 0
	for _, s := range all {
		size := utf8.RuneCountInString(s)
		if len(kept) == count || used+size+len(kept) > maxRunes {
			break
		}
		kept = append(kept, s)
		used += size
	}
	if len(kept) == 0 {
		return milestones.CutRunes(all[0], maxRunes)
	}
	return strings.Join(kept, " ")
}

// cleanFields checks the fields of an answer: a refused field fails the whole, a missing one is not shown. The plain part
// needs a title and at least a goal or what was done, unless the web domain that emptied a field is what is missing: the
// ticket's own text stands in for it (the title in the work, the goal in the window), and only an answer with nothing left
// at all fails.
func cleanFields(title string, goal string, done string, tech Tech) (Entry, bool) {
	e, ok := cleanParts(title, goal, done, tech)
	if !ok {
		return Entry{}, false
	}
	titleCut, goalCut, doneCut := hasBareDomain(title), hasBareDomain(goal), hasBareDomain(done)
	if (e.Title == "" && !titleCut) || (e.Goal == "" && e.Done == "" && !goalCut && !doneCut) {
		return Entry{}, false
	}
	if e.Title == "" && e.Goal == "" && e.Done == "" {
		return Entry{}, false
	}
	return e, true
}

func cleanParts(title string, goal string, done string, tech Tech) (Entry, bool) {
	var e Entry
	var ok bool
	if e.Title, ok = cleanField(title, fieldTitle); !ok {
		return Entry{}, false
	}
	if e.Goal, ok = cleanField(goal, fieldPlain); !ok {
		return Entry{}, false
	}
	if e.Done, ok = cleanField(done, fieldPlain); !ok {
		return Entry{}, false
	}
	rows := []struct {
		from string
		to   *string
	}{
		{tech.Cause, &e.Tech.Cause}, {tech.Fix, &e.Tech.Fix}, {tech.Approach, &e.Tech.Approach},
		{tech.Changes, &e.Tech.Changes}, {tech.Tests, &e.Tech.Tests}, {tech.Left, &e.Tech.Left},
	}
	for _, row := range rows {
		if *row.to, ok = cleanField(row.from, fieldTech); !ok {
			return Entry{}, false
		}
	}
	return e, true
}

// hasBareDomain: the text names a web address with no scheme. Two things that look like one are not: a capital after the
// full stop is a sentence that lost its space ("done.In the end"), and a capitalised name before a short ending is a
// library ("Socket.io"), unless the ending is one only an address has ("Example.com").
func hasBareDomain(raw string) bool {
	raw = stripInvisible(strings.ToValidUTF8(raw, ""))
	for _, found := range bareDomainRegex.FindAllString(raw, -1) {
		name := strings.TrimRightFunc(found, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
		if name == strings.ToUpper(name) {
			return true
		}
		labels := strings.Split(name, ".")
		glued := false
		for _, label := range labels[1:] {
			glued = glued || label != strings.ToLower(label)
		}
		first := labels[0]
		library := first != strings.ToLower(first) && !addressOnlyEndings[strings.ToLower(labels[len(labels)-1])]
		if !glued && !library {
			return true
		}
	}
	return false
}

// cleanEntryText checks a text read back from the store like an answer: the file is outside wavesrv's control. A stored
// text has a title (the store tells a text from a failure by it), and may lack a goal and a done that a domain emptied.
func cleanEntryText(e Entry) (Entry, bool) {
	clean, ok := cleanParts(e.Title, e.Goal, e.Done, e.Tech)
	if !ok || clean.Title == "" {
		return Entry{}, false
	}
	e.Title, e.Goal, e.Done, e.Tech = clean.Title, clean.Goal, clean.Done, clean.Tech
	return e, true
}

// parseAnswer finds the JSON object in what the agent printed and checks it. ok is false for anything that is not the
// shape: no object, a field that is not a string, a refused field, no title, nothing said.
func parseAnswer(out []byte) (Entry, bool) {
	text := strings.ToValidUTF8(string(out), "")
	if utf8.RuneCountInString(text) > maxAnswerRunes {
		return Entry{}, false
	}
	start := strings.Index(text, "{")
	if start < 0 {
		return Entry{}, false
	}
	var raw rawAnswer
	if err := json.NewDecoder(strings.NewReader(text[start:])).Decode(&raw); err != nil {
		return Entry{}, false
	}
	var tech Tech
	if raw.Tech != nil {
		tech = Tech(*raw.Tech)
	}
	return cleanFields(raw.Title, raw.Goal, raw.Done, tech)
}
