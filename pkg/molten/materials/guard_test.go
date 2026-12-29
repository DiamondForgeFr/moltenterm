// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3016: the case-insensitive disks of darwin and windows name ~/.ssh in any case; Linux does not.
func TestFoldsCaseBySystem(t *testing.T) {
	for goos, want := range map[string]bool{"darwin": true, "windows": true, "linux": false, "freebsd": false} {
		if got := foldsCase(goos); got != want {
			t.Errorf("foldsCase(%q) = %v, want %v", goos, got, want)
		}
	}
	if g := makeGuard(t.TempDir(), nil); g.foldCase != foldsCase(runtime.GOOS) {
		t.Errorf("makeGuard on %s: foldCase %v", runtime.GOOS, g.foldCase)
	}
}

// #3016: the forbidden folders are matched without regard to case when the guard folds case, exactly otherwise. The
// home folder does not exist, so the rule is checked on the names alone, whatever the disk of the host.
func TestForbiddenFoldersFollowCase(t *testing.T) {
	home := filepath.Join(t.TempDir(), "Home")
	own := filepath.Join(t.TempDir(), "Data")
	in := func(base string, parts ...string) string {
		return filepath.Join(append([]string{base}, parts...)...)
	}
	folded := []string{
		in(home, ".SSH", "x.html"),
		in(home, ".Aws", "x.html"),
		in(home, ".CONFIG", "GH", "x.html"),
		in(home, "library", "keychains", "x.html"),
		in(strings.ToUpper(home), ".ssh", "x.html"),
		in(own, "x.html"),
		in(strings.ToLower(own), "x.html"),
	}
	exact := []string{in(home, ".ssh", "x.html"), in(home, ".aws", "x.html"), in(home, "Library", "Keychains", "x.html"), in(own, "x.html")}
	allowed := []string{in(home, ".sshx", "x.html"), in(home, "notes", ".SSH.html"), in(home, "Documents", "x.html")}

	fold := guard{home: home, own: []string{own}, foldCase: true}
	for _, p := range append(append([]string{}, folded...), exact...) {
		if fold.forbidden(p) == "" {
			t.Errorf("folding case: %s was allowed", p)
		}
	}
	for _, p := range allowed {
		if why := fold.forbidden(p); why != "" {
			t.Errorf("folding case: %s refused (%s)", p, why)
		}
	}

	sensitive := guard{home: home, own: []string{own}, foldCase: false}
	for _, p := range exact {
		if sensitive.forbidden(p) == "" {
			t.Errorf("exact case: %s was allowed", p)
		}
	}
	for _, p := range append(append([]string{}, allowed...), in(home, ".SSH", "x.html"), in(home, ".Aws", "x.html"), in(strings.ToLower(own), "x.html")) {
		if why := sensitive.forbidden(p); why != "" {
			t.Errorf("exact case: %s refused (%s)", p, why)
		}
	}
}

// #3016: a capture of a file under ~/.SSH or ~/.Aws is refused where the disk folds case.
func TestCaptureRefusesCredentialsFolderInAnyCase(t *testing.T) {
	h := makeHarness(t)
	h.r.guard.foldCase = true
	for _, dir := range []string{".SSH", ".Aws"} {
		path := filepath.Join(h.home, dir, "x.html")
		os.MkdirAll(filepath.Dir(path), 0o700)
		if err := os.WriteFile(path, []byte("<title>x</title>"), 0o600); err != nil {
			t.Fatal(err)
		}
		m, err := h.r.Add("block-1", "", path, "", "", false, molten.MaterialSourceNamed)
		if err == nil {
			t.Errorf("%s was kept: %+v", path, m)
			continue
		}
		if !strings.Contains(err.Error(), "credentials") {
			t.Errorf("%s: %v", path, err)
		}
	}
	if list := h.list(); len(list) != 0 {
		t.Errorf("listed: %+v", list)
	}
}
