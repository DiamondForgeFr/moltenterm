// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"strings"
	"testing"
)

func TestLocalFileReadsAFileOfThisComputer(t *testing.T) {
	t.Parallel()
	cases := []struct {
		raw     string
		url     string
		path    string
		trimmed bool
	}{
		{"file:///home/dev/project/page.html", "file:///home/dev/project/page.html", "/home/dev/project/page.html", false},
		{"  file:///home/dev/page.html  ", "file:///home/dev/page.html", "/home/dev/page.html", false},
		{"FILE:///home/dev/page.html", "file:///home/dev/page.html", "/home/dev/page.html", false},
		{"file://localhost/home/dev/page.html", "file:///home/dev/page.html", "/home/dev/page.html", false},
		{"file://LocalHost/home/dev/page.html", "file:///home/dev/page.html", "/home/dev/page.html", false},
		{"file:///home/dev/my%20page.html", "file:///home/dev/my%20page.html", "/home/dev/my page.html", false},
		{"file:///home/dev/caf%C3%A9.html", "file:///home/dev/caf%C3%A9.html", "/home/dev/café.html", false},
		{"file:///C:/Users/dev/page.html", "file:///C:/Users/dev/page.html", "C:/Users/dev/page.html", false},
		{"file:///home/dev/page.html?token=abc", "file:///home/dev/page.html", "/home/dev/page.html", true},
		{"file:///home/dev/page.html#access_token=abc", "file:///home/dev/page.html", "/home/dev/page.html", true},
		{"file:///home/dev/page.html?", "file:///home/dev/page.html", "/home/dev/page.html", true},
		{"file://localhost", "file:///", "/", false},
		{"file:///", "file:///", "/", false},
	}
	for _, c := range cases {
		got, ok := LocalFile(c.raw)
		if !ok {
			t.Errorf("%q: refused", c.raw)
			continue
		}
		if got.Url != c.url || got.Path != c.path || got.Trimmed != c.trimmed {
			t.Errorf("%q: got %+v, want url %q path %q trimmed %v", c.raw, got, c.url, c.path, c.trimmed)
		}
	}
}

// Each refusal is a way to make this computer reach what the developer did not open: another computer, a path that is not
// the one written, a spelling a parser reads differently from the text, or text that hides what it says.
func TestLocalFileRefuses(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"empty":                  "",
		"spaces":                 "   ",
		"a bare absolute path":   "/etc/passwd",
		"a relative path":        "docs/page.html",
		"a windows path":         "C:\\Users\\dev\\page.html",
		"a web address":          "https://example.test/page.html",
		"javascript":             "javascript:alert(1)",
		"an inline page":         "data:text/html,<b>x</b>",
		"another scheme":         "ftp://example.test/page.html",
		"a file with no slashes": "file:/home/dev/page.html",
		"a server":               "file://server/share/page.html",
		"a server with a dot":    "file://server.example.test/share/page.html",
		"an address of a host":   "file://127.0.0.1/home/dev/page.html",
		"a lookalike host":       "file://localhost.example.test/home/dev/page.html",
		"a network share":        "file:////server/share/page.html",
		"a share after a host":   "file://localhost//server/share/page.html",
		"a user":                 "file://user@localhost/home/dev/page.html",
		"a user and a password":  "file://user:secret@localhost/home/dev/page.html",
		"a port":                 "file://localhost:8080/home/dev/page.html",
		"only a host":            "file://server",
		"a backslash":            "file:///home/dev\\page.html",
		"an encoded backslash":   "file:///home/dev/%5Cserver%5Cshare",
		"an encoded slash":       "file:///home/dev%2F..%2Fsecret/page.html",
		"a lowercase encoded /":  "file:///home/dev%2fsecret/page.html",
		"a dot segment":          "file:///home/dev/./page.html",
		"a climb":                "file:///home/dev/../secret/page.html",
		"a climb at the end":     "file:///home/dev/..",
		"an encoded dot":         "file:///home/dev/%2e%2e/secret/page.html",
		"a half encoded dot":     "file:///home/dev/.%2e/secret/page.html",
		"an encoded single dot":  "file:///home/dev/%2E/page.html",
		"a climb before a query": "file:///home/dev/../secret?x=1",
		"a control character":    "file:///home/dev/pa\u0007ge.html",
		"a new line":             "file:///home/dev/page.html\nfile:///etc/passwd",
		"an encoded control":     "file:///home/dev/pa%07ge.html",
		"an encoded new line":    "file:///home/dev/page%0Aevil.html",
		"a direction override":   "file:///home/dev/\u202eml.egap",
		"an encoded override":    "file:///home/dev/%E2%80%AEml.egap",
		"a zero width space":     "file:///home/dev/pa\u200bge.html",
		"a line separator":       "file:///home/dev/pa\u2028ge.html",
		"invalid utf-8":          "file:///home/dev/%FF%FEpage.html",
		"a bad escape":           "file:///home/dev/%zzpage.html",
		"too long":               "file:///" + strings.Repeat("a", localFileMaxAddress),
	}
	for name, raw := range cases {
		if got, ok := LocalFile(raw); ok {
			t.Errorf("%s: %q was read as %+v", name, raw, got)
		}
	}
}

// What an agent is given has no query and no fragment: the fragment may hold a token, and the page never needed either.
func TestLocalFileGivesNoQueryAndNoFragment(t *testing.T) {
	t.Parallel()
	got, ok := LocalFile("file:///home/dev/report.html?access_token=SECRET#id_token=SECRET2")
	if !ok {
		t.Fatal("refused")
	}
	if strings.Contains(got.Url+got.Path, "SECRET") || strings.ContainsAny(got.Url, "?#") || !got.Trimmed {
		t.Errorf("%+v", got)
	}
}

func TestLocalAddressNameIsTheLastNameOfThePath(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"file:///home/dev/report.html":  "report.html",
		"file:///home/dev/folder/":      "folder",
		"file:///home/dev/my%20doc.pdf": "my doc.pdf",
		"file:///":                      "",
		"file:///C:/Users/dev/a.svg":    "a.svg",
	}
	for raw, want := range cases {
		got, ok := LocalFile(raw)
		if !ok {
			t.Errorf("%q: refused", raw)
			continue
		}
		if got.Name() != want {
			t.Errorf("%q: name %q, want %q", raw, got.Name(), want)
		}
	}
}
