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

// A link is an entry of its own too: one replaced by another link of the same text is another link.
func TestARemovalLeavesALinkThatWasReplacedByAnotherOne(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	e := otherVolume(f)
	link := filepath.Join(f.src, "link-inside-file")
	e.hook = func(point string) {
		if point != pointPublished {
			return
		}
		if err := os.Remove(link); err != nil {
			t.Fatal(err)
		}
		mustLink(t, "notes.md", link)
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
