// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"os"
	"path/filepath"
	"testing"
)

// A tree that is in use changes while it is copied: an editor saves by writing a new file and renaming it over the name,
// a build replaces its outputs. A copy takes the file that is there when it is opened, and only a file that is not a file
// any more stops it; a move removes what it copied, so a file replaced since it was listed stops it (review of #2899,
// third round, finding C1).

// replacedBeforeItIsRead runs swap once, just before the engine opens the file for reading.
func replacedBeforeItIsRead(f *fixture, file string, swap func()) *dirFS {
	done := false
	return &dirFS{FS: volumeFS{FS: OSFS(), roots: []string{f.from, f.to, f.outside}}, beforeRead: func(path string) {
		if path != file || done {
			return
		}
		done = true
		swap()
	}}
}

func TestACopyTakesTheFileThatIsThereWhenItIsOpened(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	file := filepath.Join(f.src, "sub", "a.txt")
	fsys := replacedBeforeItIsRead(f, file, func() {
		saved := filepath.Join(f.src, "sub", ".saved-by-the-editor")
		mustWrite(t, saved, "alpha, saved while the folder was copied", 0o600)
		if err := os.Rename(saved, file); err != nil {
			t.Error(err)
		}
	})

	res := transfer(t, MakeEngine(fsys), f.src, f.to, false, "")

	mustDone(t, res)
	if got := readFile(t, filepath.Join(res.Dest, "sub", "a.txt")); got != "alpha, saved while the folder was copied" {
		t.Fatalf("the copy holds %q", got)
	}
	if got := readFile(t, file); got != "alpha, saved while the folder was copied" {
		t.Fatalf("the copy changed its source: %q", got)
	}
	info, err := os.Lstat(filepath.Join(res.Dest, "sub", "a.txt"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("the copy did not take the mode of the file it read: %v %v", info, err)
	}
	noLeftoversUnder(t, f.to)
}

func TestAMoveStopsWhenAFileWasReplacedSinceItWasListed(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	file := filepath.Join(f.src, "sub", "a.txt")
	fsys := replacedBeforeItIsRead(f, file, func() {
		saved := filepath.Join(f.src, "sub", ".saved-by-the-editor")
		mustWrite(t, saved, "alpha, saved while the folder was moved", 0o644)
		if err := os.Rename(saved, file); err != nil {
			t.Error(err)
		}
	})

	res := transfer(t, MakeEngine(fsys), f.src, f.to, true, "")

	mustStatus(t, res, StatusFailed, CodeChanged)
	if got := readFile(t, file); got != "alpha, saved while the folder was moved" {
		t.Fatalf("the move lost the file that was saved: %q", got)
	}
	if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
		t.Fatalf("the destination holds %d entries", len(entries))
	}
}

// What is not a file any more is refused by the copy as by the move: a file swapped for a link, a folder or a pipe is
// another kind of entry, and the copy does not read it as a file.
func TestACopyStopsWhenAFileIsNotAFileAnyMore(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"link to a file of the folder", "link outside", "folder"} {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			file := filepath.Join(f.src, "sub", "a.txt")
			fsys := replacedBeforeItIsRead(f, file, func() {
				if err := os.Remove(file); err != nil {
					t.Error(err)
					return
				}
				switch kind {
				case "link to a file of the folder":
					mustLink(t, "deeper/b.txt", file)
				case "link outside":
					mustLink(t, filepath.Join(f.outside, "secret.txt"), file)
				case "folder":
					mustMkdir(t, file, 0o755)
				}
			})

			res := transfer(t, MakeEngine(fsys), f.src, f.to, false, "")

			mustStatus(t, res, StatusFailed, CodeChanged)
			if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
				t.Fatalf("the destination holds %d entries", len(entries))
			}
		})
	}
}
