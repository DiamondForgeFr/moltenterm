// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// A value given to a name that says it is a secret ("DB_PASS=s3cr3t-Pa55", `"password": "hunter2"`, "the staging password is
// hunter2") is left out for any literal of six characters or more, quoted or not. What stays is what is plainly no secret: a
// type, null or a boolean, a reference to the environment or to another value, a path, an identifier or a call in code.
// When in doubt the line is left out.

const minSecretValue = 6

var (
	// The words of a name that says what it holds. A word is judged where it stands in the name (nameWord), so "compass",
	// "bypass" or "passenger" is no password.
	secretNameRegex = regexp.MustCompile(`(?i)pass(?:word|wd|phrase|code)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|signing[_-]?key|encryption[_-]?key|auth[_-]?key|credentials?`)

	// A name with one of these words in it says what the value is, not that it is a secret: "token_type", "secret_file",
	// "password_min_length", "max_tokens".
	notTheValueWords = map[string]bool{
		"type": true, "url": true, "uri": true, "endpoint": true, "file": true, "path": true, "dir": true, "name": true,
		"header": true, "label": true, "prefix": true, "suffix": true, "placeholder": true, "hint": true, "title": true,
		"text": true, "message": true, "msg": true, "error": true, "description": true, "desc": true, "format": true,
		"policy": true, "mode": true, "enabled": true, "enable": true, "required": true, "optional": true, "length": true,
		"len": true, "count": true, "limit": true, "limits": true, "max": true, "min": true, "budget": true, "usage": true,
		"ttl": true, "expires": true, "expiry": true, "expiration": true, "expire": true, "size": true, "version": true,
		"tokens": true, "id": true, "ids": true, "kind": true, "scope": true, "scopes": true,
	}
	nameSegmentRegex = regexp.MustCompile(`[A-Z]+[a-z0-9]*|[a-z0-9]+`)

	plainValues = map[string]bool{
		"string": true, "number": true, "boolean": true, "bool": true, "integer": true, "int": true, "float": true,
		"object": true, "array": true, "any": true, "null": true, "nil": true, "none": true, "undefined": true,
		"true": true, "false": true, "required": true, "optional": true,
	}
	// A reference to another value: ${VAR}, $VAR, $(cmd), {{ value }}, #{value}, %{value}, %(name)s, <placeholder>.
	referenceRegex = regexp.MustCompile(`^(?:\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$\([^)]*\)|\{\{.*\}\}|#\{.*\}|%\{.*\}|%\([A-Za-z_]+\)s|<[^<>]*>)$`)
	// A path or an address that holds no login (one that does is judged by the address rule).
	locationRegex = regexp.MustCompile(`^(?:/|\./|\.\./|~/|[A-Za-z][A-Za-z0-9+.-]*://)`)
	// What code is made of: an identifier, a path of identifiers (a.b, a::b, a->b), a call or an index of them. No digit, so
	// "example123" and "f00ba4b4z" are values.
	codeRegex = regexp.MustCompile(`^[$@&*!]?[A-Za-z_][A-Za-z_]*(?:(?:\.|::|->)[A-Za-z_][A-Za-z_]*)*(?:[\[(].*)?$`)
	// A lower case word of a passphrase's length is no identifier of code.
	longWordRegex = regexp.MustCompile(`^[a-z]{16,}$`)

	// "the password is hunter2", "the key 0f3a…" in a text.
	proseRegex = regexp.MustCompile(`(?i)\b(pass(?:word|wd|phrase|code)|secret|token|api[ _-]?key|key|credentials?)\b\s*(?:(is|are|was|were)\s+|[:=]\s*)?["'` + "`" + `]?([^\s"'` + "`" + `,;()<>]{6,})`)
	// A key given as hex or base64 right after its name.
	keyLikeRegex = regexp.MustCompile(`^[A-Za-z0-9+/=_-]{16,}$`)
)

// namedSecret: a line that gives a literal value to a name that says it is a secret, by ":", "=", ":=" or "=>".
func namedSecret(line string) bool {
	for _, loc := range secretNameRegex.FindAllStringIndex(line, -1) {
		if value, ok := valueAfterName(line, loc[0], loc[1]); ok && value.secret() {
			return true
		}
	}
	return false
}

type nameValue struct {
	text   string
	quoted bool
	// more: the words that follow an unquoted value on the line.
	more []string
	// alone: nothing but the name comes before it on the line, as in a file of settings, not in a sentence.
	alone bool
}

func (v nameValue) secret() bool {
	if literalSecret(v.text, v.quoted) {
		return true
	}
	return v.alone && !v.quoted && len(v.more) >= 2 && passphraseWords(v.text, v.more)
}

// valueAfterName reads what a name gives to its value: the rest of the name, a closing quote or bracket, the delimiter, then
// the value.
func valueAfterName(line string, start int, end int) (nameValue, bool) {
	if start > 0 && !nameWord(line, start, end) {
		return nameValue{}, false
	}
	i := end
	for i < len(line) && nameChar(line[i]) {
		i++
	}
	from := start
	for from > 0 && nameChar(line[from-1]) {
		from--
	}
	if skippedName(line[from:i]) {
		return nameValue{}, false
	}
	alone := strings.Trim(line[:from], " \t-*+#>\"'`") == ""
	for i < len(line) && (line[i] == '"' || line[i] == '\'' || line[i] == '`' || line[i] == ']') {
		i++
	}
	for j := 0; j < 2; j++ {
		for i < len(line) && (line[i] == ' ' || line[i] == '\t') {
			i++
		}
		rest := line[i:]
		var skip int
		switch {
		case strings.HasPrefix(rest, ":="), strings.HasPrefix(rest, "=>"):
			skip = 2
		case strings.HasPrefix(rest, "==") || strings.HasPrefix(rest, "=~"):
			return nameValue{}, false
		case strings.HasPrefix(rest, "=") || strings.HasPrefix(rest, ":"):
			skip = 1
		default:
			return nameValue{}, false
		}
		value, after := readValue(strings.TrimLeft(rest[skip:], " \t"))
		value.alone = alone
		// A type then a default ("password: str = 'hunter2'") gives its value at the second delimiter.
		if j == 0 && !value.quoted && value.text != "" && !literalSecret(value.text, false) && typeThenDefault(after) {
			i = len(line) - len(after)
			continue
		}
		return value, value.text != ""
	}
	return nameValue{}, false
}

// typeThenDefault: what follows a value is a "=" that gives a default, not the "==" of a test nor the "=>" of an arrow.
func typeThenDefault(after string) bool {
	after = strings.TrimLeft(after, " \t")
	return strings.HasPrefix(after, "=") && !strings.HasPrefix(after, "==") && !strings.HasPrefix(after, "=>")
}

// readValue reads a quoted text, to its closing quote or to the end of the line, or a run to the next space.
func readValue(rest string) (nameValue, string) {
	if rest == "" {
		return nameValue{}, ""
	}
	if q := rest[0]; q == '"' || q == '\'' || q == '`' {
		body := rest[1:]
		if end := strings.IndexByte(body, q); end >= 0 {
			return nameValue{text: body[:end], quoted: true}, body[end+1:]
		}
		return nameValue{text: body, quoted: true}, ""
	}
	if rest[0] == '{' || rest[0] == '[' {
		return nameValue{}, rest
	}
	token, after := rest, ""
	if sp := strings.IndexAny(rest, " \t"); sp >= 0 {
		token, after = rest[:sp], rest[sp:]
	}
	// What closes the value in code (a parameter's ")", an object's "}", a type's ":") is no part of it: "(token: string)".
	value := nameValue{text: strings.TrimRight(token, ",;:)]}>")}
	if !strings.HasPrefix(strings.TrimSpace(after), "#") && !strings.HasPrefix(strings.TrimSpace(after), "//") {
		value.more = strings.Fields(after)
	}
	return value, after
}

// nameWord: the word of a name stands where a word of a name does: after a separator or at the start, or as a capitalised
// word of a camel case name, and a bare "pass" or "pwd" ends there ("passenger", "passed" are no passwords).
func nameWord(line string, start int, end int) bool {
	first, prev := line[start], line[start-1]
	if isLetter(prev) && !isUpper(first) {
		return false
	}
	word := strings.ToLower(line[start:end])
	if (word == "pass" || word == "pwd") && end < len(line) && isLower(line[end]) {
		return false
	}
	return true
}

// skippedName: a name that says what the value is (its type, its file, its limit), not the secret itself.
func skippedName(name string) bool {
	for _, segment := range nameSegmentRegex.FindAllString(name, -1) {
		if notTheValueWords[strings.ToLower(segment)] {
			return true
		}
	}
	return false
}

func nameChar(c byte) bool {
	return isLetter(c) || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-'
}

func isLetter(c byte) bool { return isLower(c) || isUpper(c) }
func isLower(c byte) bool  { return c >= 'a' && c <= 'z' }
func isUpper(c byte) bool  { return c >= 'A' && c <= 'Z' }

// literalSecret: a value of six characters or more that is not plainly something else.
func literalSecret(value string, quoted bool) bool {
	value = strings.TrimSpace(value)
	if utf8.RuneCountInString(value) < minSecretValue || plainValues[strings.ToLower(value)] {
		return false
	}
	if referenceRegex.MatchString(value) || locationRegex.MatchString(value) || strings.Contains(value, "${") || strings.Contains(value, "{{") {
		return false
	}
	if quoted {
		return true
	}
	if longWordRegex.MatchString(value) {
		return true
	}
	return !codeRegex.MatchString(value)
}

// passphraseWords: the words after a name ("passphrase: correct horse battery staple"), plain words, three at least.
func passphraseWords(first string, more []string) bool {
	words := append([]string{first}, more...)
	if len(words) < 3 || len(words) > 12 {
		return false
	}
	for _, w := range words {
		for _, r := range w {
			if !unicode.IsLetter(r) && r != '\'' && r != '-' {
				return false
			}
		}
	}
	return true
}

// proseSecret: a sentence that gives a secret ("the staging password is hunter2", "use the key 0f3a…").
func proseSecret(line string) bool {
	for _, m := range proseRegex.FindAllStringSubmatch(line, -1) {
		verb, token := strings.ToLower(m[2]), strings.TrimRight(m[3], ".:!?")
		if verb != "" && literalSecret(token, false) {
			return true
		}
		if keyLikeRegex.MatchString(token) && hasDigit(token) && hasLetter(token) {
			return true
		}
	}
	return false
}

func hasDigit(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return r >= '0' && r <= '9' })
}

func hasLetter(s string) bool {
	return strings.ContainsFunc(s, unicode.IsLetter)
}
