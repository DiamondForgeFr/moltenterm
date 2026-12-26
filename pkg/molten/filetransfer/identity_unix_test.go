// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"os"
	"path/filepath"
	"testing"
)

// A move removes an entry of its source only when it is still the file that was copied: the same device and inode, not
// just the same kind, size and time (review of #2899, finding 3).

// replaceKeepingSizeAndTime puts another file of the same size and time where the file was, the way an editor or a sync
// tool that keeps the time does: a new inode.
func replaceKeepingSizeAndTime(t *testing.T, target string, content string) {
	t.Helper()
	tmp := filepath.Join(filepath.Dir(target), ".saved-by-another-program")
	mustWrite(t, tmp, content, 0o644)
	if err := os.Chtimes(tmp, frozen, frozen); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, target); err != nil {
		t.Fatal(err)
	}
}

// Between the publication and the removal the file is replaced: the removal leaves the new one, and lists it.
func TestARemovalLeavesAFileThatWasReplacedWithTheSameSizeAndTime(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	e := otherVolume(f)
	target := filepath.Join(f.src, "sub", "a.txt")
	e.hook = func(point string) {
		if point == pointPublished {
			replaceKeepingSizeAndTime(t, target, "ALPHA")
		}
	}

	res := transfer(t, e, f.src, f.to, true, "")

	mustDone(t, res)
	if got := readFile(t, target); got != "ALPHA" {
		t.Fatalf("the removal took the file that replaced the copied one: %q", got)
	}
	if res.LeftoverCount != 1 || res.Leftovers[0] != target {
		t.Fatalf("leftovers %v (%d)", res.Leftovers, res.LeftoverCount)
	}
	if got := readFile(t, filepath.Join(res.Dest, "sub", "a.txt")); got != "alpha" {
		t.Fatalf("the copy holds %q", got)
	}
}

// Between the copy and its check the same happens: the source is no longer what was copied, so nothing is published and
// nothing is removed.
func TestAMoveStopsWhenAFileOfTheSourceIsReplacedWithTheSameSizeAndTime(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	e := otherVolume(f)
	target := filepath.Join(f.src, "sub", "a.txt")
	e.hook = func(point string) {
		if point == pointStaged {
			replaceKeepingSizeAndTime(t, target, "ALPHA")
		}
	}

	res := transfer(t, e, f.src, f.to, true, "")

	mustStatus(t, res, StatusFailed, CodeChanged)
	if got := readFile(t, target); got != "ALPHA" {
		t.Fatalf("the source file is %q", got)
	}
	if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
		t.Fatalf("the destination holds %d entries", len(entries))
	}
}

// A folder of the source that is replaced by another one with the same names, sizes and times is not the folder that was
// copied either.
func TestAMoveStopsWhenAFolderOfTheSourceIsReplacedByAnotherWithTheSameContents(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	e := otherVolume(f)
	deeper := filepath.Join(f.src, "sub", "deeper")
	e.hook = func(point string) {
		if point != pointStaged {
			return
		}
		if err := os.Rename(deeper, filepath.Join(f.root, "deeper-moved-away")); err != nil {
			t.Fatal(err)
		}
		mustWrite(t, filepath.Join(deeper, "b.txt"), "bravo bravo", 0o644)
		freeze(t, deeper)
		if err := os.Chtimes(filepath.Join(f.src, "sub"), frozen, frozen); err != nil {
			t.Fatal(err)
		}
	}

	res := transfer(t, e, f.src, f.to, true, "")

	mustStatus(t, res, StatusFailed, CodeChanged)
	if !present(filepath.Join(deeper, "b.txt")) {
		t.Fatal("the source was touched")
	}
	if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
		t.Fatalf("the destination holds %d entries", len(entries))
	}
}

// replaceLink puts another link of the given text where the link was. It is made under another name first and renamed
// over the old one, so both exist at once and the new one cannot be given the inode the old one frees.
func replaceLink(t *testing.T, link string, text string) {
	t.Helper()
	tmp := filepath.Join(filepath.Dir(link), ".linked-by-another-program")
	mustLink(t, text, tmp)
	if err := os.Rename(tmp, link); err != nil {
		t.Fatal(err)
	}
}

// A link is an entry of its own too: one replaced by another link of the same text is another link.
func TestARemovalLeavesALinkThatWasReplacedByAnotherOne(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	e := otherVolume(f)
	link := filepath.Join(f.src, "link-inside-file")
	e.hook = func(point string) {
		if point == pointPublished {
			replaceLink(t, link, "notes.md")
		}
	}

	res := transfer(t, e, f.src, f.to, true, "")

	mustDone(t, res)
	if res.LeftoverCount != 1 || res.Leftovers[0] != link {
		t.Fatalf("leftovers %v (%d)", res.Leftovers, res.LeftoverCount)
	}
	if !present(link) {
		t.Fatal("the removal took a link that is not the one that was copied")
	}
}

// A link that was retargeted while keeping its identity (a Linux file system can give the new link the inode the old
// one freed) is not the one that was copied or merged in: the removal of a move and the undo of a merge read its text.
// The file system is made to report the old identity, so the test does not depend on whether this one reuses inodes.
func TestALinkRetargetedWithTheSameIdentityIsNotTheSameLink(t *testing.T) {
	t.Parallel()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link")
	mustLink(t, "notes.md", link)
	was, err := os.Lstat(link)
	if err != nil {
		t.Fatal(err)
	}
	replaceLink(t, link, "elsewhere.md")
	d, err := OSFS().OpenDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	src := source{dir: d, name: "link", path: link}

	for _, tc := range []struct {
		copied string
		want   bool
	}{{"notes.md", false}, {"elsewhere.md", true}} {
		it := &item{rel: "link", kind: KindLink, target: tc.copied, ident: was}
		if got := sameAsCopied(it, src, was); got != tc.want {
			t.Errorf("sameAsCopied of a link copied as %q, which reads elsewhere.md: %v, want %v", tc.copied, got, tc.want)
		}
		if got := sameEntry(was, tc.copied, d, "link", was); got != tc.want {
			t.Errorf("sameEntry of a link recorded as %q, which reads elsewhere.md: %v, want %v", tc.copied, got, tc.want)
		}
	}
	gone := source{dir: d, name: "gone", path: filepath.Join(dir, "gone")}
	if sameAsCopied(&item{rel: "gone", kind: KindLink, target: "notes.md", ident: was}, gone, was) {
		t.Error("a link that cannot be read is taken for the copied one")
	}
}
