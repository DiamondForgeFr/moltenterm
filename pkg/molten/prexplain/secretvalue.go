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

	// A secret word that follows a lowercase prefix with no separator ("clientsecret", "rootpassword") still says it is a
	// secret; a bare "pass" or "pwd" does not ("bypass", "compass"). The words are written without their separators.
	gluedSecretWords = map[string]bool{
		"secret": true, "token": true, "password": true, "passwd": true, "passphrase": true, "passcode": true, "apikey": true,
		"accesskey": true, "privatekey": true, "signingkey": true, "encryptionkey": true, "authkey": true,
		"credential": true, "credentials": true,
	}
	// What a secret word can be followed by when it is the start of another word: "secretary", "tokenizer", "tokenise",
	// "secretive", "secretly".
	otherWordTails = []string{"ary", "ariat", "iz", "ise", "isi", "isa", "ive", "ly"}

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

	// What comes before a name on a line of settings, in a shell or a Dockerfile: it is still a line of settings.
	aloneRegex = regexp.MustCompile("(?i)^[\\s\\-*+#>\"'`]*(?:(?:export|env|arg|set|setenv|declare(?:\\s+-x)?|local|readonly)\\s+)?[\\s\"'`]*$")

	plainValues = map[string]bool{
		"string": true, "number": true, "boolean": true, "bool": true, "integer": true, "int": true, "float": true,
		"object": true, "array": true, "any": true, "null": true, "nil": true, "none": true, "undefined": true,
		"true": true, "false": true, "required": true, "optional": true,
	}
	// A reference to another value: ${VAR}, $VAR, $(cmd), {{ value }}, #{value}, %{value}, %(name)s, <placeholder>.
	referenceRegex = regexp.MustCompile(`^(?:\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$\([^)]*\)|\{\{.*\}\}|#\{.*\}|%\{.*\}|%\([A-Za-z_]+\)s|<[^<>]*>)$`)
	// A path or an address that holds no login (one that does is judged by the address rule).
	locationRegex = regexp.MustCompile(`^(?:/|\./|\.\./|~/|[A-Za-z][A-Za-z0-9+.-]*://)`)
	// What code is made of: an identifier, or a path of identifiers (a.b, a::b, a->b), then calls, indexes and generics of
	// them (codeLike). No digit, so "example123" and "f00ba4b4z" are values.
	codeHeadRegex = regexp.MustCompile(`^[$@&*!]?[A-Za-z_][A-Za-z_]*(?:(?:\.|::|->)[A-Za-z_][A-Za-z_]*)*`)
	pathStepRegex = regexp.MustCompile(`^(?:\.|::|->)[A-Za-z_][A-Za-z_]*`)
	// A lower case word of a passphrase's length is no identifier of code.
	longWordRegex = regexp.MustCompile(`^[a-z]{16,}$`)
	// A bare word: what a login looks like in a line of settings when it is made of letters ("changeme", "MySecret").
	bareWordRegex = regexp.MustCompile(`^[A-Za-z_]+$`)

	// "the password is hunter2", "the key 0f3a…" in a text.
	proseRegex = regexp.MustCompile(`(?i)\b(pass(?:word|wd|phrase|code)|secret|token|api[ _-]?key|key|credentials?)\b\s*(?:(is|are|was|were)\s+|[:=]\s*)?["'` + "`" + `]?([^\s"'` + "`" + `,;()<>]{6,})`)
	// The same in French: « le mot de passe est x », « mot de passe : x » (a no-break space before the colon).
	frenchProseRegex = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(mots?[\s\x{a0}\x{202f}]+de[\s\x{a0}\x{202f}]+passe|mdp|jeton|cl[ée]f?|identifiants?|code[\s\x{a0}\x{202f}]+secret)(?:[\s\x{a0}\x{202f}]+(?:(est|sont|était|etait)[\s\x{a0}\x{202f}]+)?|[\s\x{a0}\x{202f}]*([:=])[\s\x{a0}\x{202f}]*)["'«»` + "`" + `]?([^\s"'«»` + "`" + `,;()<>]{6,})`)
	// A key given as hex or base64 right after its name.
	keyLikeRegex = regexp.MustCompile(`^[A-Za-z0-9+/=_-]{16,}$`)

	// The words a sentence says about a secret ("the password is required", "le jeton est expiré"), as opposed to a word
	// given as the secret itself ("the password is swordfish"). A word that ends like these is a state or a quality.
	ordinaryTails = map[string][]string{
		"en": {"ed", "ing", "ly", "able", "ible", "ion", "ions", "ness", "ment", "ful", "less", "ive"},
		"fr": {"er", "ir", "é", "ée", "és", "ées", "ment", "tion", "tions", "able", "eux", "euse", "ique", "if", "ive", "aire", "oire"},
	}
	ordinaryWords = map[string]map[string]bool{
		"en": {
			"incorrect": true, "invalid": true, "valid": true, "correct": true, "wrong": true, "empty": true, "unknown": true,
			"unset": true, "public": true, "private": true, "default": true, "hidden": true, "optional": true, "blank": true,
			"random": true, "unique": true, "strong": true, "simple": true, "mandatory": true, "relevant": true, "irrelevant": true,
			"enough": true, "always": true, "secret": true, "important": true, "different": true, "identical": true,
			"present": true, "absent": true, "unavailable": true, "sensitive": true, "already": true, "another": true,
			"between": true, "inside": true, "outside": true, "within": true, "without": true, "before": true, "after": true,
			"during": true, "through": true, "against": true, "around": true, "because": true, "whether": true,
			"either": true, "neither": true, "rather": true, "useful": true, "unused": true, "bound": true, "linked": true,
		},
		"fr": {
			"requis": true, "requise": true, "obligatoire": true, "invalide": true, "valide": true, "incorrect": true,
			"correct": true, "inconnu": true, "inconnue": true, "absent": true, "absente": true, "public": true,
			"publique": true, "optionnel": true, "optionnelle": true, "secret": true, "unique": true, "identique": true,
			"différent": true, "nécessaire": true, "aléatoire": true, "fort": true, "faible": true, "vide": true,
		},
	}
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
	// closed: what closes a value in code ("," ";" ")" "}") came right after it, so the word is part of code.
	closed bool
	// more: the words that follow an unquoted value on the line.
	more []string
	// alone: nothing but the name comes before it on the line, as in a file of settings, not in a sentence.
	alone bool
}

func (v nameValue) secret() bool {
	if literalSecret(v.text, v.quoted) {
		return true
	}
	if !v.alone || v.quoted {
		return false
	}
	if len(v.more) >= 2 && passphraseWords(v.text, v.more) {
		return true
	}
	return len(v.more) == 0 && !v.closed && settingsWord(v.text)
}

// valueAfterName reads what a name gives to its value: the rest of the name, a closing quote or bracket, the delimiter, then
// the value.
func valueAfterName(line string, start int, end int) (nameValue, bool) {
	if !nameWord(line, start, end) {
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
	alone := aloneRegex.MatchString(line[:from])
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

// readValue reads a quoted text, to its closing quote or to the end of the line, or an unquoted run: to the next space, or
// to the end of the call, the index or the generic that is open in it ("Field(..., min_length=8)").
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
	end := runEnd(rest)
	token, after := strings.TrimSpace(rest[:end]), rest[end:]
	// What closes the value in code (a parameter's ")", an object's "}", a type's ":") is no part of it: "(token: string)".
	text, closed := trimClosers(token)
	value := nameValue{text: text, closed: closed}
	if !strings.HasPrefix(strings.TrimSpace(after), "#") && !strings.HasPrefix(strings.TrimSpace(after), "//") {
		value.more = strings.Fields(after)
	}
	return value, after
}

// brackets follows what a value holds open: a call, an index, a block or a generic, and a quote inside one.
type brackets struct {
	open  []byte
	quote byte
}

// step reads the byte of s at i and returns where to read next.
func (b *brackets) step(s string, i int) int {
	c := s[i]
	if b.quote != 0 {
		switch c {
		case '\\':
			return i + 2
		case b.quote:
			b.quote = 0
		}
		return i + 1
	}
	switch c {
	case '"', '\'', '`':
		if len(b.open) > 0 {
			b.quote = c
		}
	case '(':
		b.open = append(b.open, ')')
	case '[':
		b.open = append(b.open, ']')
	case '{':
		b.open = append(b.open, '}')
	case '<':
		if genericOpens(s, i) {
			b.open = append(b.open, '>')
		}
	case ')', ']', '}', '>':
		if c == '>' && i > 0 && (s[i-1] == '=' || s[i-1] == '-') {
			break
		}
		for k := len(b.open) - 1; k >= 0; k-- {
			if b.open[k] == c {
				b.open = b.open[:k]
				break
			}
		}
	}
	return i + 1
}

// genericOpens: a "<" right after an identifier and before its argument ("Map<String>"), not a comparison.
func genericOpens(s string, i int) bool {
	if i == 0 || i+1 >= len(s) || !identChar(s[i-1]) {
		return false
	}
	return s[i+1] != ' ' && s[i+1] != '=' && s[i+1] != '<'
}

// runEnd: where an unquoted value ends, at the first space that no call, index or generic holds open.
func runEnd(rest string) int {
	var b brackets
	for i := 0; i < len(rest); {
		if (rest[i] == ' ' || rest[i] == '\t') && len(b.open) == 0 && b.quote == 0 {
			return i
		}
		i = b.step(rest, i)
	}
	return len(rest)
}

// closing: the index just after the group that s opens at from, -1 when the line ends first.
func closing(s string, from int) int {
	var b brackets
	for i := from; i < len(s); {
		i = b.step(s, i)
		if len(b.open) == 0 {
			return i
		}
	}
	return -1
}

// trimClosers takes off what closes a value in code, and says whether it took any: the commas and the like that nothing
// holds open, and a bracket that no opener of the value matches.
func trimClosers(token string) (string, bool) {
	text, closed := token, false
	for text != "" {
		c := text[len(text)-1]
		switch c {
		case ',', ';', ':':
			if openCount(text) > 0 {
				return text, closed
			}
		case ')', ']', '}', '>':
			if strings.Count(text, string(c)) <= strings.Count(text, string(openerOf(c))) {
				return text, closed
			}
		default:
			return text, closed
		}
		text, closed = text[:len(text)-1], true
	}
	return text, closed
}

func openCount(text string) int {
	return strings.Count(text, "(") + strings.Count(text, "[") + strings.Count(text, "{") -
		strings.Count(text, ")") - strings.Count(text, "]") - strings.Count(text, "}")
}

func openerOf(closer byte) byte {
	switch closer {
	case ')':
		return '('
	case ']':
		return '['
	case '}':
		return '{'
	}
	return '<'
}

// nameWord: the word of a name stands where a word of a name does: after a separator or at the start, as a capitalised
// word of a camel case name, or glued after a lowercase prefix when it is a whole word of a secret ("clientsecret"). A bare
// "pass" or "pwd" ends there ("passenger", "bypass"), and so does a word that goes on as another one ("tokenizer").
func nameWord(line string, start int, end int) bool {
	if continuesAsAnotherWord(line, end) {
		return false
	}
	word := strings.ToLower(line[start:end])
	if start > 0 && isLetter(line[start-1]) && !isUpper(line[start]) {
		return gluedSecretWords[strings.NewReplacer("_", "", "-", "").Replace(word)]
	}
	if (word == "pass" || word == "pwd") && end < len(line) && isLower(line[end]) {
		return false
	}
	return true
}

// continuesAsAnotherWord: the letters that follow the word, in the same case, start another word ("ary" in "secretary").
func continuesAsAnotherWord(line string, end int) bool {
	if end >= len(line) || !isLetter(line[end]) {
		return false
	}
	lower := isLower(line[end])
	stop := end
	for stop < len(line) && isLetter(line[stop]) && isLower(line[stop]) == lower {
		stop++
	}
	tail := strings.ToLower(line[end:stop])
	for _, other := range otherWordTails {
		if strings.HasPrefix(tail, other) {
			return true
		}
	}
	return false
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

func identChar(c byte) bool { return isLetter(c) || (c >= '0' && c <= '9') || c == '_' }
func isLetter(c byte) bool  { return isLower(c) || isUpper(c) }
func isLower(c byte) bool   { return c >= 'a' && c <= 'z' }
func isUpper(c byte) bool   { return c >= 'A' && c <= 'Z' }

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
	return !codeLike(value)
}

// codeLike: an identifier or a path of identifiers, then calls, indexes and generics of them, each closed. A call that the
// line leaves open to go on the next one ("getPassword(", "Field(a,") is code too; a tail that is no argument
// ("Tr(0ub4dor&3", "hunter(2)x") is not.
func codeLike(value string) bool {
	head := codeHeadRegex.FindString(value)
	if head == "" {
		return false
	}
	for i := len(head); i < len(value); {
		switch value[i] {
		case '(', '[':
			end := closing(value, i)
			if end < 0 {
				return openOnTheNextLine(value)
			}
			i = end
		case '<':
			if !genericOpens(value, i) {
				return false
			}
			end := closing(value, i)
			if end < 0 {
				return false
			}
			i = end
		default:
			step := pathStepRegex.FindString(value[i:])
			if step == "" {
				return false
			}
			i += len(step)
		}
	}
	return true
}

func openOnTheNextLine(value string) bool {
	value = strings.TrimSpace(value)
	return strings.HasSuffix(value, "(") || strings.HasSuffix(value, "[") || strings.HasSuffix(value, "{") || strings.HasSuffix(value, ",")
}

// settingsWord: a bare word of letters, in a line of settings that holds nothing else, given to a name that says it is a
// secret ("DB_PASSWORD=supersecret"): the login of a test database is often a plain word.
func settingsWord(value string) bool {
	return utf8.RuneCountInString(value) >= minSecretValue && bareWordRegex.MatchString(value) && !plainValues[strings.ToLower(value)]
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

// proseSecret: a sentence that gives a secret ("the staging password is hunter2", "use the key 0f3a…", "le mot de passe
// est x").
func proseSecret(line string) bool {
	for _, m := range proseRegex.FindAllStringSubmatch(line, -1) {
		verb, token := strings.ToLower(m[2]), strings.TrimRight(m[3], ".:!?")
		if verb != "" && givenSecret(token, "en") {
			return true
		}
		if keyLikeRegex.MatchString(token) && hasDigit(token) && hasLetter(token) {
			return true
		}
	}
	for _, m := range frenchProseRegex.FindAllStringSubmatch(line, -1) {
		given, token := m[2] != "" || m[3] != "", strings.TrimRight(m[4], ".:!?")
		if given && givenSecret(token, "fr") {
			return true
		}
		if keyLikeRegex.MatchString(token) && hasDigit(token) && hasLetter(token) {
			return true
		}
	}
	return false
}

// givenSecret: what a sentence gives after "the password is": a word of letters is judged as a word (a sentence says "the
// password is required" as well as "the password is swordfish"), anything else as a literal.
func givenSecret(token string, lang string) bool {
	if strings.ContainsFunc(token, func(r rune) bool { return !unicode.IsLetter(r) }) {
		return literalSecret(token, false)
	}
	return givenWord(token, lang)
}

// givenWord: a plain word that a sentence gives as the secret ("the password is swordfish"), not one it says of it ("the
// password is required").
func givenWord(token string, lang string) bool {
	if utf8.RuneCountInString(token) < minSecretValue || plainValues[strings.ToLower(token)] {
		return false
	}
	word := strings.ToLower(token)
	if ordinaryWords[lang][word] {
		return false
	}
	for _, tail := range ordinaryTails[lang] {
		if strings.HasSuffix(word, tail) {
			return false
		}
	}
	return true
}

func hasDigit(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return r >= '0' && r <= '9' })
}

func hasLetter(s string) bool {
	return strings.ContainsFunc(s, unicode.IsLetter)
}
