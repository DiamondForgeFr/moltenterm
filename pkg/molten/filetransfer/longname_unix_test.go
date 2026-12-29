// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

// Keep both of a name that is close to the longest a file system takes shortens the stem, never in the middle of a
// character and never the extension, and the entry is copied (review of #2899, finding 7).

func TestKeepBothShortensTheStemOfAVeryLongName(t *testing.T) {
	t.Parallel()
	for name, parts := range map[string][2]string{
		"ascii":      {strings.Repeat("n", 250), ".md"},
		"two bytes":  {strings.Repeat("\u00e9", 125), ".md"},
		"four bytes": {strings.Repeat("\U0001F600", 62), ".md"},
		"double":     {strings.Repeat("n", 245), ".tar.gz"},
		"no ext":     {strings.Repeat("n", 255), ""},
		"dotfile":    {"." + strings.Repeat("n", 254), ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			stem, ext := parts[0], parts[1]
			full := stem + ext
			root := newRoot(t)
			src := filepath.Join(root, "from", full)
			dest := filepath.Join(root, "to")
			mustWrite(t, src, "the entry", 0o644)
			mustWrite(t, filepath.Join(dest, full), "taken", 0o644)
			e := MakeEngine(OSFS())

			// five numbers, so that a number that grows a digit is met as well
			for n := 2; n <= 6; n++ {
				res := e.Transfer(t.Context(), Request{Src: src, DestDir: dest, OnClash: ClashKeepBoth})
				mustDone(t, res)
				got := filepath.Base(res.Dest)
				if len(got) > maxNameBytes || !utf8.ValidString(got) {
					t.Fatalf("the name is %d bytes, valid %v", len(got), utf8.ValidString(got))
				}
				if !strings.HasSuffix(got, " ("+string(rune('0'+n))+")"+ext) {
					t.Fatalf("the number or the extension is lost: %q", got)
				}
				cut := strings.TrimSuffix(got, " ("+string(rune('0'+n))+")"+ext)
				if cut == "" || !strings.HasPrefix(stem, cut) {
					t.Fatalf("the stem is not the start of the original: %q", cut)
				}
				if readFile(t, res.Dest) != "the entry" {
					t.Fatal("the entry was not copied")
				}
			}
			if readFile(t, filepath.Join(dest, full)) != "taken" {
				t.Fatal("the name that was taken was written")
			}
		})
	}
}

func TestTheCheckSaysTheShortenedNameKeepBothWouldUse(t *testing.T) {
	t.Parallel()
	root := newRoot(t)
	full := strings.Repeat("n", 250) + ".md"
	src := filepath.Join(root, "from", full)
	dest := filepath.Join(root, "to")
	mustWrite(t, src, "the entry", 0o644)
	mustWrite(t, filepath.Join(dest, full), "taken", 0o644)

	check := Local.Check(t.Context(), CheckRequest{Srcs: []string{src}, DestDir: dest})

	want := strings.Repeat("n", 248) + " (2).md"
	if got := check.Entries[0].KeepName; got != want {
		t.Fatalf("keep both would use %q", got)
	}
}

func TestANumberedNameKeepsItsStemWhenItFits(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name string
		dir  bool
		n    int
		want string
	}{
		{"glossary.md", false, 2, "glossary (2).md"},
		{"glossary (2).md", false, 3, "glossary (3).md"},
		{"archive.tar.gz", false, 2, "archive (2).tar.gz"},
		{".env", false, 2, ".env (2)"},
		{"photos", true, 12, "photos (12)"},
		{"v1.2", true, 2, "v1.2 (2)"},
	} {
		if got := numberedName(c.name, c.dir, c.n); got != c.want {
			t.Errorf("%q %d: %q, want %q", c.name, c.n, got, c.want)
		}
	}
	for _, c := range []struct{ s, want string }{
		{"abc", "abc"},
		{"\u00e9\u00e9\u00e9", "\u00e9"},
		{"a\u00e9\u00e9", "a"},
		{"\U0001F600\U0001F600", "\U0001F600"},
	} {
		n := map[string]int{"abc": 5, "\u00e9\u00e9\u00e9": 3, "a\u00e9\u00e9": 2, "\U0001F600\U0001F600": 6}[c.s]
		if got := cutAtRune(c.s, n); got != c.want {
			t.Errorf("%q cut at %d bytes: %q, want %q", c.s, n, got, c.want)
		}
	}
}
