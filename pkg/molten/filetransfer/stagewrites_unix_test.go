// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// The staging copy is written, given its modes and taken away through the folders the engine opens, by names alone
// (review of #2899, fifth round): a folder of it swapped for a link, or for another folder, while the entry runs is never
// followed, and nothing outside the destination folder is created, changed or removed. Every test makes the swap with a
// hook of the engine or of the file system, at the moment that matters, never with a sleep.

// inStage tells whether a path is the staging copy or lies in it.
func inStage(path string) bool {
	return strings.Contains(path, stagePrefix)
}

// stageIn is the one staging copy a folder holds.
func stageIn(t *testing.T, dir string) string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var found []string
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), stagePrefix) {
			found = append(found, filepath.Join(dir, entry.Name()))
		}
	}
	if len(found) != 1 {
		t.Fatalf("%s holds %d staging copies, want 1: %v", dir, len(found), found)
	}
	return found[0]
}

// leftoverIsListed tells whether the result names a staging copy among what it could not remove.
func leftoverIsListed(res Result) bool {
	for _, left := range res.Leftovers {
		if inStage(left) {
			return true
		}
	}
	return false
}

// decoyFolder is a folder of the destination that holds a file the engine must never touch.
func decoyFolder(t *testing.T, f *fixture) (folder string, file string) {
	t.Helper()
	folder = filepath.Join(f.to, "precious")
	file = filepath.Join(folder, "keep.txt")
	mustWrite(t, file, "not part of any staging copy", 0o644)
	return folder, file
}

// closeThen runs a function once the file is closed, as another program would between two steps of the engine.
type closeThen struct {
	WriteFile
	after func()
}

func (c *closeThen) Close() error {
	err := c.WriteFile.Close()
	c.after()
	return err
}

// listFS runs the function of a dirFS before a folder is listed by its path as well as before one is opened: the moment
// between a folder's Lstat and its use is the same moment whether the engine goes by path or by an opened folder.
type listFS struct {
	*dirFS
}

func (l listFS) ReadDir(path string) ([]fs.DirEntry, error) {
	if l.beforeOpen != nil {
		l.beforeOpen(path)
	}
	return l.FS.ReadDir(path)
}

// P1. After a merge the staging copy still holds the folders that were merged into folders of the destination (empty now),
// and it is taken away through the opened destination: one of them swapped for a link to a folder outside the bound,
// between the moment it is listed and the moment it is entered, is refused, never listed through the link.
func TestTheStagingCopyIsNotRemovedThroughAFolderSwappedForALink(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	existingAlbum(t, f)
	victim := filepath.Join(f.outside, "victim")
	mustWrite(t, filepath.Join(victim, "kept.txt"), "outside the project", 0o644)
	var armed atomic.Bool
	var once sync.Once
	e := MakeEngine(listFS{&dirFS{FS: OSFS(), beforeOpen: func(path string) {
		if !armed.Load() || filepath.Base(path) != "sub" || !inStage(path) {
			return
		}
		once.Do(func() { awayAndLink(t, path, filepath.Join(f.root, "sub-moved-away"), victim) })
	}}})
	e.hook = func(point string) {
		if point == pointReleased {
			armed.Store(true)
		}
	}

	res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, OnClash: ClashReplace})

	mustDone(t, res)
	if !present(filepath.Join(victim, "kept.txt")) {
		t.Fatalf("the removal of the staging copy went through the link and removed kept.txt of %s", victim)
	}
	if !leftoverIsListed(res) {
		t.Fatalf("the staging copy that could not be removed is not listed: %v", res.Leftovers)
	}
}

// A folder of the staging copy swapped for another folder (one that lies in the destination, which no link check can tell
// from the staged one by where it leads) is refused too: each folder is entered with the identity it was listed with.
func TestTheStagingCopyIsNotRemovedThroughAFolderSwappedForAnotherFolder(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	existingAlbum(t, f)
	decoy, kept := decoyFolder(t, f)
	var armed atomic.Bool
	var once sync.Once
	var swapped string
	e := MakeEngine(listFS{&dirFS{FS: OSFS(), beforeOpen: func(path string) {
		if !armed.Load() || filepath.Base(path) != "sub" || !inStage(path) {
			return
		}
		once.Do(func() {
			swapped = path
			if err := os.Rename(path, filepath.Join(f.root, "sub-moved-away")); err != nil {
				t.Error(err)
				return
			}
			if err := os.Rename(decoy, path); err != nil {
				t.Error(err)
			}
		})
	}}})
	e.hook = func(point string) {
		if point == pointReleased {
			armed.Store(true)
		}
	}

	res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, OnClash: ClashReplace})

	mustDone(t, res)
	if swapped == "" {
		t.Fatal("the folder of the staging copy was never entered")
	}
	if !present(filepath.Join(swapped, filepath.Base(kept))) {
		t.Fatalf("the removal of the staging copy entered a folder that is not the one it listed and removed %s", filepath.Base(kept))
	}
	if !leftoverIsListed(res) {
		t.Fatalf("the staging copy that could not be removed is not listed: %v", res.Leftovers)
	}
}

// The name of the staging copy itself is taken by something else while the entry is stopped: a link to a folder of the
// destination, or that folder. Neither is the copy the engine made, so neither is removed, and the copy is listed.
func TestAStagingCopyThatWasReplacedIsNeverRemoved(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"link", "folder"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			decoy, kept := decoyFolder(t, f)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			var stage string
			e := MakeEngine(OSFS())
			e.hook = func(point string) {
				if point != pointVerified {
					return
				}
				stage = stageIn(t, f.to)
				away := filepath.Join(f.root, "stage-moved-away")
				if err := os.Rename(stage, away); err != nil {
					t.Error(err)
					return
				}
				switch how {
				case "link":
					if err := os.Symlink(decoy, stage); err != nil {
						t.Error(err)
					}
				default:
					if err := os.Rename(decoy, stage); err != nil {
						t.Error(err)
					}
				}
				cancel()
			}

			res := e.Transfer(ctx, Request{Src: f.src, DestDir: f.to})

			mustStatus(t, res, StatusCanceled, CodeCanceled)
			if how == "link" && !present(kept) {
				t.Fatalf("the removal followed the link in place of the staging copy and removed %s", kept)
			}
			if how == "folder" && !present(filepath.Join(stage, filepath.Base(kept))) {
				t.Fatalf("the removal took away a folder that is not the staging copy it made")
			}
			if !leftoverIsListed(res) {
				t.Fatalf("the staging copy that could not be removed is not listed: %v", res.Leftovers)
			}
		})
	}
}

// P2. The folders of an entry published under a free name get their source's mode and time through the destination
// folder opened for the entry: a folder of it swapped for a link to a file outside the bound once it is in place leaves
// that file as it was.
func TestTheModesOfAFreshFolderNeverGoThroughALink(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	secret := filepath.Join(f.outside, "secret.txt")
	if err := os.Chmod(secret, 0o600); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(secret)
	if err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(f.to, "album", "sub")
	e := MakeEngine(OSFS())
	e.hook = func(point string) {
		if point == pointPublished {
			awayAndLink(t, sub, filepath.Join(f.root, "sub-moved-away"), secret)
		}
	}

	res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to})

	mustDone(t, res)
	after, err := os.Stat(secret)
	if err != nil {
		t.Fatal(err)
	}
	if after.Mode().Perm() != before.Mode().Perm() || !after.ModTime().Equal(before.ModTime()) {
		t.Fatalf("the modes of the fresh folder went through the link: secret.txt is %v %v, it was %v %v", after.Mode().Perm(), after.ModTime(), before.Mode().Perm(), before.ModTime())
	}
	if res.WarningCount == 0 {
		t.Fatal("the folder whose modes were not given is not told")
	}
}

// The folder swapped in is another folder of the destination: its mode and its time are not the entry's to give.
func TestTheModesOfAFreshFolderNeverGoToAnotherFolder(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	decoy, _ := decoyFolder(t, f)
	if err := os.Chmod(decoy, 0o700); err != nil {
		t.Fatal(err)
	}
	later := frozen.Add(48 * time.Hour)
	if err := os.Chtimes(decoy, later, later); err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(f.to, "album", "sub")
	e := MakeEngine(OSFS())
	e.hook = func(point string) {
		if point != pointPublished {
			return
		}
		if err := os.Rename(sub, filepath.Join(f.root, "sub-moved-away")); err != nil {
			t.Error(err)
			return
		}
		if err := os.Rename(decoy, sub); err != nil {
			t.Error(err)
		}
	}

	res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to})

	mustDone(t, res)
	info, err := os.Stat(sub)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o700 || !info.ModTime().Equal(later) {
		t.Fatalf("the folder that took the place of a staged folder was given its modes: %v %v", info.Mode().Perm(), info.ModTime())
	}
	if res.WarningCount == 0 {
		t.Fatal("the folder whose modes were not given is not told")
	}
}

// P3. A folder of the staging copy swapped for a link to a folder outside the bound while the entry is being written
// receives nothing: each file, folder and link is made in the folder that was opened for it, wherever its path leads now.
func TestAStagedEntryIsNeverMadeThroughAFolderSwappedForALink(t *testing.T) {
	t.Parallel()
	for _, what := range []string{"file", "folder", "link"} {
		t.Run(what, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			victim := filepath.Join(f.outside, "victim")
			mustMkdir(t, victim, 0o755)
			var once sync.Once
			swapFolderOf := func(path string, name string) {
				if folder := filepath.Dir(path); filepath.Base(folder) == name && inStage(folder) {
					once.Do(func() { awayAndLink(t, folder, filepath.Join(f.root, "moved-away"), victim) })
				}
			}
			fault := &faultFS{FS: OSFS()}
			switch what {
			case "file":
				fault.beforeCreate = func(n int, path string) error {
					swapFolderOf(path, "sub")
					return nil
				}
			case "folder":
				fault.beforeMkdir = func(path string) { swapFolderOf(path, "sub") }
			case "link":
				fault.beforeSymlink = func(path string) { swapFolderOf(path, "empty-folder") }
			}
			e := MakeEngine(fault)

			res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to})

			if res.Status == StatusDone {
				t.Fatalf("an entry whose staged folder was swapped was published: %+v", res)
			}
			if entries, err := os.ReadDir(victim); err != nil || len(entries) != 0 {
				t.Fatalf("%s holds %d entries made through the link, want none (%v)", victim, len(entries), err)
			}
			noLeftovers(t, f.to)
		})
	}
}

// A folder of the staging copy is swapped for a link between its creation and the moment it is entered to be filled:
// the open is refused, nothing is written through the link, and the staging copy is taken away.
func TestAStagedFolderSwappedBeforeItIsFilledIsRefused(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	victim := filepath.Join(f.outside, "victim")
	mustMkdir(t, victim, 0o755)
	var once sync.Once
	e := MakeEngine(&dirFS{FS: OSFS(), beforeOpen: func(path string) {
		if filepath.Base(path) != "sub" || !inStage(path) {
			return
		}
		once.Do(func() { awayAndLink(t, path, filepath.Join(f.root, "sub-moved-away"), victim) })
	}})

	res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to})

	mustStatus(t, res, StatusFailed, CodeChanged)
	if entries, err := os.ReadDir(victim); err != nil || len(entries) != 0 {
		t.Fatalf("%s holds %d entries made through the link, want none (%v)", victim, len(entries), err)
	}
	noLeftovers(t, f.to)
	if res.LeftoverCount != 0 {
		t.Fatalf("a copy that was taken away is listed as a leftover: %v", res.Leftovers)
	}
}

// A staged file replaced by a link to a file outside the bound, once it is written and closed, keeps that file's mode and
// time: the mode and the time of a staged file are given through its folder, by its name.
func TestTheModeOfAStagedFileNeverGoesThroughALink(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	secret := filepath.Join(f.outside, "secret.txt")
	if err := os.Chmod(secret, 0o600); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(secret)
	if err != nil {
		t.Fatal(err)
	}
	var once sync.Once
	fault := &faultFS{FS: OSFS()}
	fault.wrapWriter = func(path string, w WriteFile) WriteFile {
		if filepath.Base(path) != "notes.md" || !inStage(path) {
			return w
		}
		return &closeThen{WriteFile: w, after: func() {
			once.Do(func() { awayAndLink(t, path, filepath.Join(f.root, "notes-moved-away"), secret) })
		}}
	}
	e := MakeEngine(fault)

	res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to})

	if res.Status == StatusDone {
		t.Fatalf("an entry whose staged file was swapped was published: %+v", res)
	}
	after, err := os.Stat(secret)
	if err != nil {
		t.Fatal(err)
	}
	if after.Mode().Perm() != before.Mode().Perm() || !after.ModTime().Equal(before.ModTime()) {
		t.Fatalf("the mode of a staged file went through the link: secret.txt is %v %v, it was %v %v", after.Mode().Perm(), after.ModTime(), before.Mode().Perm(), before.ModTime())
	}
}

// The destination folder is swapped for a link to another folder after the guard judged it and before the entry is
// written: the folder opened is not the one that was planned, so nothing is staged there.
func TestNothingIsStagedInADestinationThatWasSwappedAfterTheGuard(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	elsewhere := filepath.Join(f.outside, "elsewhere")
	mustMkdir(t, elsewhere, 0o755)
	var once sync.Once
	e := MakeEngine(OSFS())
	// the publication looks at the destination again and would refuse it too, but only after the staging copy was written
	// there: the entry must not get as far as being staged
	e.hook = func(point string) {
		if point == pointStaged {
			t.Error("the entry was staged in a destination that is not the folder that was planned")
		}
	}
	guard := func(destReal string) (string, string) {
		once.Do(func() { awayAndLink(t, f.to, filepath.Join(f.root, "to-moved-away"), elsewhere) })
		return "", ""
	}

	res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, Guard: guard})

	mustStatus(t, res, StatusFailed, CodeChanged)
	if entries, err := os.ReadDir(elsewhere); err != nil || len(entries) != 0 {
		t.Fatalf("%s holds %d entries, want none (%v)", elsewhere, len(entries), err)
	}
}
