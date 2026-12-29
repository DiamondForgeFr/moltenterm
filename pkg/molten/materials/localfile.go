// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The longest address a local file is read from, in bytes: the window's limit for an address. Bytes on both sides
// (localFileOf counts the UTF-8 bytes too), so no address is long for one and short for the other.
const localFileMaxAddress = 2048

const localFileScheme = "file://"

// LocalAddress is a file of this computer as a comment or a bookmark names it (FR-BRW-027, #2932).
//
// Url is the address written out: file:// and the escaped path, without the query and the fragment (an agent never needs
// them, and the fragment may hold a token). Path is the absolute path, decoded, as the window's question for a local
// file shows it. Trimmed says the address had a query or a fragment that Url leaves out.
type LocalAddress struct {
	Url     string
	Path    string
	Trimmed bool
}

// Name is the last name of the path, "" for a path that has none (the root).
func (a LocalAddress) Name() string {
	parts := strings.Split(a.Path, "/")
	for i := len(parts) - 1; i >= 0; i-- {
		if parts[i] != "" {
			return parts[i]
		}
	}
	return ""
}

// hiddenRune is a character that can make a path read as another, or end the line of a brief that quotes it: the control
// and format characters (the direction marks and overrides among them) and the line and paragraph separators.
func hiddenRune(r rune) bool {
	return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Zl, r) || unicode.Is(unicode.Zp, r)
}

func hasHiddenRune(text string) bool {
	return strings.IndexFunc(text, hiddenRune) >= 0
}

// LocalFile reads an address as a file of this computer: file:// then an empty host or localhost, then an absolute path.
// ok is false for anything else, and the refusals are the point (a comment or a bookmark names a place the developer saw):
// another scheme, a path without file://, a host that is not this computer (file://server/share/..., which would make this
// computer reach another one), a path that starts with two slashes (read as a network share by some systems), a user,
// a port, a backslash, an encoded slash or backslash, a path that climbs or stays (a dot segment), invalid text, and a
// control or direction character anywhere. It must match localFileOf in frontend/moltenterm-shell/browser/local-page.ts,
// which writes the address the bookmarks keep; both read testdata/localfile-cases.json, and an address either side
// reads another way than the other is refused.
func LocalFile(raw string) (LocalAddress, bool) {
	// Only the space is stripped: String.prototype.trim and TrimSpace strip different sets (U+FEFF, U+0085), so any
	// other character at an end is judged, and refused when it is hidden.
	raw = strings.Trim(raw, " ")
	if raw == "" || len(raw) > localFileMaxAddress || hasHiddenRune(raw) || strings.Contains(raw, "\\") {
		return LocalAddress{}, false
	}
	if len(raw) < len(localFileScheme) || !equalASCIIFold(raw[:len(localFileScheme)], localFileScheme) {
		return LocalAddress{}, false
	}
	written := raw[len(localFileScheme):]
	host := writtenHost(written)
	if !isThisComputer(host) || hasPipeDrive(written[len(host):]) || hasDotSegment(written[len(host):]) {
		return LocalAddress{}, false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "file" || u.Opaque != "" || u.User != nil {
		return LocalAddress{}, false
	}
	if u.Host != "" && !equalASCIIFold(u.Host, "localhost") {
		return LocalAddress{}, false
	}
	escaped := u.EscapedPath()
	lower := strings.ToLower(escaped)
	if strings.Contains(lower, "%2f") || strings.Contains(lower, "%5c") {
		return LocalAddress{}, false
	}
	path := u.Path
	// The window's URL parser reads file://localhost as the root: the same address, so the same answer.
	if path == "" {
		path, escaped = "/", "/"
	}
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") || !utf8.ValidString(path) || hasHiddenRune(path) || strings.Contains(path, "\\") {
		return LocalAddress{}, false
	}
	if isDriveLetterPath(path) {
		path = path[1:]
	}
	return LocalAddress{
		Url:     "file://" + escaped,
		Path:    path,
		Trimmed: u.RawQuery != "" || u.Fragment != "" || u.ForceQuery,
	}, true
}

// equalASCIIFold compares letters of the ASCII range only: EqualFold also folds "ſ" with "s", which the window's parser
// does not, and a host or a scheme is judged the same way on both sides.
func equalASCIIFold(text, lower string) bool {
	if len(text) != len(lower) {
		return false
	}
	for i := 0; i < len(text); i++ {
		c := text[i]
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		if c != lower[i] {
			return false
		}
	}
	return true
}

// writtenHost is what stands between file:// and the first slash, question mark or hash, as it is written: the window's
// URL parser would map a spelling of "localhost" (an encoded letter, full-width letters) or a drive ("C:") to something
// else than what was written, so the host is judged before any parser reads it.
func writtenHost(written string) string {
	if i := strings.IndexAny(written, "/?#"); i >= 0 {
		return written[:i]
	}
	return written
}

func isThisComputer(host string) bool {
	return host == "" || equalASCIIFold(host, "localhost")
}

// hasPipeDrive: a path that starts with a drive written "C|" (or its %7C spelling), which the window's URL parser turns
// into "C:" while a Go parser keeps the bar.
func hasPipeDrive(written string) bool {
	if i := strings.IndexAny(written, "?#"); i >= 0 {
		written = written[:i]
	}
	decoded, err := url.PathUnescape(written)
	if err != nil {
		return false
	}
	return len(decoded) >= 3 && decoded[0] == '/' && isASCIILetter(decoded[1]) && decoded[2] == '|' &&
		(len(decoded) == 3 || decoded[3] == '/')
}

func isASCIILetter(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}

// hasDotSegment: a segment of the written path that climbs or stays ("..", ".", and their %2e spellings), which the
// window's URL parser would resolve without a word, so that the path shown would not be the path typed.
func hasDotSegment(written string) bool {
	if i := strings.IndexAny(written, "?#"); i >= 0 {
		written = written[:i]
	}
	for _, segment := range strings.Split(written, "/") {
		decoded, err := url.PathUnescape(segment)
		if err != nil {
			continue
		}
		if decoded == "." || decoded == ".." {
			return true
		}
	}
	return false
}

// isDriveLetterPath: "/C:/..." is the path "C:/..." of a drive.
func isDriveLetterPath(path string) bool {
	return len(path) >= 4 && path[0] == '/' && path[2] == ':' && path[3] == '/' &&
		(path[1] >= 'a' && path[1] <= 'z' || path[1] >= 'A' && path[1] <= 'Z')
}
