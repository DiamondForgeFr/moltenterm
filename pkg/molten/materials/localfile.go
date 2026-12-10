// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The longest address a local file is read from: the window's limit for an address.
const localFileMaxAddress = 2048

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
// which writes the address the bookmarks keep.
func LocalFile(raw string) (LocalAddress, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > localFileMaxAddress || hasHiddenRune(raw) || strings.Contains(raw, "\\") {
		return LocalAddress{}, false
	}
	if len(raw) < len("file://") || !strings.EqualFold(raw[:len("file://")], "file://") {
		return LocalAddress{}, false
	}
	if hasDotSegment(raw[len("file://"):]) {
		return LocalAddress{}, false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "file" || u.Opaque != "" || u.User != nil {
		return LocalAddress{}, false
	}
	if u.Host != "" && !strings.EqualFold(u.Host, "localhost") {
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
