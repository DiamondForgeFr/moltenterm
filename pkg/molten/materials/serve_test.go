// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type servedFixture struct {
	drawer string
	home   string
	work   string
	data   string
	check  func(string) error
}

func makeServedFixture(t *testing.T) servedFixture {
	t.Helper()
	base := t.TempDir()
	f := servedFixture{
		data:   filepath.Join(base, "data"),
		drawer: filepath.Join(base, "data", "molten", "materials"),
		home:   filepath.Join(base, "home"),
		work:   filepath.Join(base, "work"),
	}
	for _, dir := range []string{f.drawer, f.home, f.work} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	f.check = MakeServedCheck(f.home, []string{f.data}, f.drawer)
	return f
}

func writeServed(t *testing.T, path string, text string) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func linkServed(t *testing.T, target string, link string) {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symbolic links are not available here: %v", err)
	}
}

func wantRefused(t *testing.T, check func(string) error, path string, why string) {
	t.Helper()
	err := check(path)
	if err == nil {
		t.Errorf("%s was served", path)
		return
	}
	if !strings.Contains(err.Error(), why) {
		t.Errorf("%s refused for %q, want %q", path, err.Error(), why)
	}
}

func TestServedFileAcceptsTheDrawerAndAnOriginalInPlace(t *testing.T) {
	t.Parallel()
	f := makeServedFixture(t)
	kept := writeServed(t, filepath.Join(f.drawer, "items", "m1", "v1", "page.html"), "<p>kept</p>")
	original := writeServed(t, filepath.Join(f.work, "2969-work-folder", "mockup.html"), "<p>original</p>")
	for _, path := range []string{kept, original} {
		if err := f.check(path); err != nil {
			t.Errorf("%s refused: %v", path, err)
		}
	}
}

func TestServedFileRefusesAPageReplacedByALinkToASecretAfterCapture(t *testing.T) {
	t.Parallel()
	f := makeServedFixture(t)
	secret := writeServed(t, filepath.Join(f.work, ".env"), "TOKEN=hunter2")
	kept := writeServed(t, filepath.Join(f.drawer, "items", "m1", "v1", "page.html"), "<p>kept</p>")
	original := writeServed(t, filepath.Join(f.work, "mockup.html"), "<p>original</p>")
	for _, path := range []string{kept, original} {
		if err := f.check(path); err != nil {
			t.Fatalf("%s refused before it was replaced: %v", path, err)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		linkServed(t, secret, path)
		wantRefused(t, f.check, path, "a link is never served")
	}
	harmless := writeServed(t, filepath.Join(f.work, "notes.txt"), "plain")
	linked := filepath.Join(f.work, "linked.html")
	linkServed(t, harmless, linked)
	wantRefused(t, f.check, linked, "a link is never served")
}

func TestServedFileRefusesWhatLeavesTheDrawer(t *testing.T) {
	t.Parallel()
	f := makeServedFixture(t)
	outside := writeServed(t, filepath.Join(f.work, "elsewhere", "v1", "page.html"), "<p>not kept</p>")
	item := filepath.Join(f.drawer, "items", "m1")
	if err := os.MkdirAll(filepath.Dir(item), 0o755); err != nil {
		t.Fatal(err)
	}
	linkServed(t, filepath.Dir(filepath.Dir(outside)), item)
	wantRefused(t, f.check, filepath.Join(item, "v1", "page.html"), "leaves the drawer")
}

func TestServedFileKeepsTheRuleOfTheCapture(t *testing.T) {
	t.Parallel()
	f := makeServedFixture(t)
	for _, name := range []string{".env", ".env-local", ".envrc", "id_rsa.html", "credentials", "server.pem"} {
		wantRefused(t, f.check, writeServed(t, filepath.Join(f.work, name), "x"), "a key or credentials file")
	}
	wantRefused(t, f.check, writeServed(t, filepath.Join(f.home, ".ssh", "page.html"), "x"), "keys, credentials or agent configuration")
	wantRefused(t, f.check, writeServed(t, filepath.Join(f.data, "other", "page.html"), "x"), "MoltenTerm's own data")

	hidden := filepath.Join(f.home, ".aws")
	writeServed(t, filepath.Join(hidden, "page.html"), "x")
	reached := filepath.Join(f.work, "shortcut")
	linkServed(t, hidden, reached)
	wantRefused(t, f.check, filepath.Join(reached, "page.html"), "keys, credentials or agent configuration")
}

func TestServedFileRefusesWhatIsNotAFileOfThisComputer(t *testing.T) {
	t.Parallel()
	f := makeServedFixture(t)
	for _, path := range []string{"", "page.html", "../page.html", "work/page.html", "/work\x00/page.html"} {
		wantRefused(t, f.check, path, "not an absolute path")
	}
	wantRefused(t, f.check, filepath.Join(f.work, "missing.html"), "no such file")
	wantRefused(t, f.check, f.work, "not a regular file")
}
