// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The tree of the source is walked, checked and removed through the folders the engine opened, so a folder that is swapped
// for a link while it is walked is never followed (review of #2899, finding 5). On the platforms where that cannot be
// promised (neither unix nor Windows) a folder is refused.

// The walk of a folder opens each of its folders four times at most, in this order: the look before anything is written
// (scan, which a copy makes of the entry itself only), the copy, the check of the source that a move makes, and its
// removal. A test swaps the folder at the open it wants to try.
const (
	openOfTheScan    = 1
	openOfTheCopy    = 2
	openOfTheCheck   = 3
	openOfTheRemoval = 4
	// openOfACopy: a copy looks at the entry itself only, so the first time it opens a folder of the tree is the copy.
	openOfACopy = 1
)

// swapForALink makes the engine meet a link, to where, at the open-th time it opens the folder sub of the entry.
func swapForALink(t *testing.T, f *fixture, open int, to string) *dirFS {
	t.Helper()
	sub := filepath.Join(f.src, "sub")
	opens := 0
	return &dirFS{FS: volumeFS{FS: OSFS(), roots: []string{f.from, f.to, f.outside}}, beforeOpen: func(path string) {
		if path != sub {
			return
		}
		opens++
		if opens != open {
			return
		}
		if err := os.Rename(sub, filepath.Join(f.root, "sub-moved-away")); err != nil {
			t.Fatal(err)
		}
		mustLink(t, to, sub)
	}}
}

func TestAFolderSwappedForALinkWhileTheTreeIsWalkedIsNeverFollowed(t *testing.T) {
	t.Parallel()
	for _, move := range []bool{false, true} {
		opens := []int{openOfACopy}
		if move {
			opens = []int{openOfTheScan, openOfTheCopy, openOfTheCheck}
		}
		for _, open := range opens {
			for _, where := range []string{"outside", "inside"} {
				name := map[bool]string{false: "copy", true: "move"}[move] + " open " + string(rune('0'+open)) + " link " + where
				t.Run(name, func(t *testing.T) {
					t.Parallel()
					f := newFixture(t)
					to := f.outside
					if where == "inside" {
						to = "empty-folder"
					}
					e := MakeEngine(swapForALink(t, f, open, to))

					res := transfer(t, e, f.src, f.to, move, "")

					mustStatus(t, res, StatusFailed, CodeChanged)
					if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
						t.Fatalf("the destination holds %d entries", len(entries))
					}
					if !present(filepath.Join(f.outside, "secret.txt")) || !present(filepath.Join(f.root, "sub-moved-away", "a.txt")) {
						t.Fatal("the walk touched what the link led to, or what was swapped away")
					}
				})
			}
		}
	}
}

// After the publication the removal meets the link: it removes nothing through it, leaves the link and lists it.
func TestTheRemovalOfAMoveNeverFollowsAFolderSwappedForALink(t *testing.T) {
	t.Parallel()
	for _, where := range []string{"outside", "inside"} {
		t.Run(where, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			twin := filepath.Join(f.outside, "twin")
			mustWrite(t, filepath.Join(twin, "a.txt"), "alpha", 0o644)
			mustWrite(t, filepath.Join(twin, "deeper", "b.txt"), "bravo bravo", 0o644)
			freeze(t, twin)
			to := twin
			if where == "inside" {
				to = "empty-folder"
			}
			e := MakeEngine(swapForALink(t, f, openOfTheRemoval, to))

			res := transfer(t, e, f.src, f.to, true, "")

			mustDone(t, res)
			if !present(filepath.Join(twin, "a.txt")) || !present(filepath.Join(twin, "deeper", "b.txt")) {
				t.Fatal("the removal unlinked files of the folder the link led to")
			}
			sub := filepath.Join(f.src, "sub")
			if info, err := os.Lstat(sub); err != nil || info.Mode()&fs.ModeSymlink == 0 {
				t.Fatalf("the link is gone: %v", err)
			}
			if res.LeftoverCount != 1 || res.Leftovers[0] != sub {
				t.Fatalf("leftovers %v (%d)", res.Leftovers, res.LeftoverCount)
			}
			if got := readFile(t, filepath.Join(res.Dest, "sub", "a.txt")); got != "alpha" {
				t.Fatalf("the copy holds %q", got)
			}
		})
	}
}

// The folder is swapped for a link once the removal has opened it, between its checks and its first unlink: what is
// removed is removed through the folder that was opened, never through the path, which now leads to another tree.
func TestTheRemovalOfAMoveWorksThroughTheFolderItOpenedNotThroughItsPath(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	twin := filepath.Join(f.outside, "twin")
	mustWrite(t, filepath.Join(twin, "a.txt"), "alpha", 0o644)
	mustWrite(t, filepath.Join(twin, "deeper", "b.txt"), "bravo bravo", 0o644)
	freeze(t, twin)
	sub := filepath.Join(f.src, "sub")
	swapped := false
	e := MakeEngine(&dirFS{FS: volumeFS{FS: OSFS(), roots: []string{f.from, f.to, f.outside}}, beforeRemove: func(path string) {
		if swapped || !strings.HasPrefix(path, sub+string(filepath.Separator)) {
			return
		}
		swapped = true
		if err := os.Rename(sub, filepath.Join(f.root, "sub-moved-away")); err != nil {
			t.Error(err)
			return
		}
		mustLink(t, twin, sub)
	}})

	res := transfer(t, e, f.src, f.to, true, "")

	if !swapped {
		t.Fatal("the swap never happened")
	}
	mustDone(t, res)
	if !present(filepath.Join(twin, "a.txt")) || !present(filepath.Join(twin, "deeper", "b.txt")) {
		t.Fatal("the removal unlinked files of the folder the swapped link leads to")
	}
	if got := readFile(t, filepath.Join(res.Dest, "sub", "a.txt")); got != "alpha" {
		t.Fatalf("the copy holds %q", got)
	}
}

// The entry itself, named by its path, is a folder swapped for a link between the plan and the open: not followed either.
func TestTheEntryItselfSwappedForALinkIsNotFollowed(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	e := MakeEngine(&dirFS{FS: OSFS(), beforeOpen: func(path string) {
		if path != f.src {
			return
		}
		if err := os.Rename(f.src, filepath.Join(f.root, "album-moved-away")); err != nil {
			t.Fatal(err)
		}
		mustLink(t, filepath.Join(f.outside, "tree"), f.src)
	}})

	res := transfer(t, e, f.src, f.to, false, "")

	mustStatus(t, res, StatusFailed, CodeChanged)
	if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
		t.Fatalf("the destination holds %d entries", len(entries))
	}
}

// unsafeFS is a platform that cannot walk a folder without following links.
type unsafeFS struct {
	FS
}

func (unsafeFS) OpenDir(path string) (Dir, error) {
	return nil, &fs.PathError{Op: "open", Path: path, Err: errNoSafeWalk}
}

// Such a platform refuses every entry, before anything is written: a folder cannot be walked, and the destination folder
// cannot be written into except through a folder opened for it (a path would follow a link swapped in for one of its
// parts).
func TestAPlatformThatCannotWalkSafelyRefusesEveryEntry(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	e := MakeEngine(unsafeFS{FS: volumeFS{FS: OSFS(), roots: []string{f.from, f.to}}})

	for _, move := range []bool{false, true} {
		res := transfer(t, e, f.src, f.to, move, "")
		mustStatus(t, res, StatusRefused, CodeUnsupported)
		res = transfer(t, e, filepath.Join(f.src, "notes.md"), f.to, move, "")
		mustStatus(t, res, StatusRefused, CodeUnsupported)
		res = transfer(t, e, filepath.Join(f.src, "link-inside-file"), f.to, move, "")
		mustStatus(t, res, StatusRefused, CodeUnsupported)
	}

	if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
		t.Fatalf("the destination holds %d entries", len(entries))
	}
}
