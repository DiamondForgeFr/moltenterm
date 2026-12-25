// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func otherVolume(f *fixture) *Engine {
	return MakeEngine(volumeFS{FS: OSFS(), roots: []string{f.from, f.to, f.outside}})
}

// On one volume a move is a rename: the entry keeps its identity, nothing is copied.
func TestMoveOnOneVolumeIsARename(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	before := snapshot(t, f.src, true)
	srcInfo, err := os.Lstat(f.src)
	if err != nil {
		t.Fatal(err)
	}

	res := transfer(t, Local, f.src, f.to, true, "")

	mustDone(t, res)
	if res.Method != MethodRename {
		t.Fatalf("method %q", res.Method)
	}
	if _, err := os.Lstat(f.src); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("the source is still there")
	}
	moved, err := os.Lstat(res.Dest)
	if err != nil || !os.SameFile(srcInfo, moved) {
		t.Fatalf("the destination is not the same folder: %v", err)
	}
	sameSnapshot(t, "the moved entry", snapshot(t, res.Dest, true), before)
	noLeftovers(t, f.to)
}

// Across volumes a move is a copy, a check, then the removal of the source, and the result is what a rename would give.
func TestMoveAcrossVolumesCopiesChecksThenRemoves(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	before := snapshot(t, f.src, true)

	res := transfer(t, otherVolume(f), f.src, f.to, true, "")

	mustDone(t, res)
	if res.Method != MethodCopyRemove {
		t.Fatalf("method %q", res.Method)
	}
	if res.LeftoverCount != 0 || res.WarningCount != 0 {
		t.Fatalf("leftovers %v, warnings %v", res.Leftovers, res.Warnings)
	}
	if _, err := os.Lstat(f.src); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("the source is still there")
	}
	sameSnapshot(t, "the moved entry", snapshot(t, res.Dest, true), before)
	// what the links pointed to is not part of the entry
	if _, err := os.Stat(filepath.Join(f.outside, "tree", "deep.txt")); err != nil {
		t.Fatal("a link carried the move to its target")
	}
	noLeftovers(t, f.to)
	noLeftovers(t, f.from)
}

// The order is the rule: the check comes before the removal, and a move that cannot finish its copy removes nothing.
func TestMoveAcrossVolumesNeverRemovesTheSourceBeforeTheCopyIsWhole(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	var removedBeforePublish []string
	var published bool
	e := MakeEngine(&faultFS{
		FS: volumeFS{FS: OSFS(), roots: []string{f.from, f.to}},
		beforeRemove: func(path string) error {
			if strings.HasPrefix(path, f.from) && !published {
				removedBeforePublish = append(removedBeforePublish, path)
			}
			return nil
		},
	})
	e.hook = func(point string) {
		if point == pointPublished {
			published = true
		}
	}
	res := transfer(t, e, f.src, f.to, true, "")
	mustDone(t, res)
	if len(removedBeforePublish) != 0 {
		t.Fatalf("the source was touched before the copy was in place: %v", removedBeforePublish)
	}
}

func TestMoveAcrossVolumesOfAFolderThatHoldsAReadOnlyFolderKeepsWhatItCannotRemove(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root removes anything")
	}
	f := newFixture(t)
	f.withLocked(t)
	before := snapshot(t, f.src, true)

	res := transfer(t, otherVolume(f), f.src, f.to, true, "")

	mustDone(t, res)
	locked := filepath.Join(f.src, "locked", "inside.txt")
	if res.LeftoverCount != 1 || len(res.Leftovers) != 1 || res.Leftovers[0] != locked {
		t.Fatalf("leftovers %v (%d)", res.Leftovers, res.LeftoverCount)
	}
	if _, err := os.Lstat(locked); err != nil {
		t.Fatal("a file that could not be removed is gone")
	}
	sameSnapshot(t, "the copy", snapshot(t, res.Dest, true), before)
	// everything else of the source was removed
	left := snapshot(t, f.src, false)
	if len(left) != 3 {
		t.Fatalf("the source still holds %v", left)
	}
}

func TestMoveAcrossVolumesThatFailsKeepsTheSourceWhole(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	before := snapshot(t, f.src, true)
	e := MakeEngine(&faultFS{
		FS: volumeFS{FS: OSFS(), roots: []string{f.from, f.to}},
		beforeCreate: func(n int, path string) error {
			if n == 4 {
				return syscall.EIO
			}
			return nil
		},
	})
	res := transfer(t, e, f.src, f.to, true, "")
	mustStatus(t, res, StatusFailed, CodeIO)
	sameSnapshot(t, "the source", snapshot(t, f.src, true), before)
	if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
		t.Fatalf("the destination holds %d entries", len(entries))
	}
}

// A copy that is not what it was made from is not published, and the source stays.
func TestMoveAcrossVolumesNoticesACopyThatDiffersFromItsSource(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	before := snapshot(t, f.src, true)
	e := MakeEngine(&faultFS{
		FS: volumeFS{FS: OSFS(), roots: []string{f.from, f.to}},
		wrapWriter: func(path string, w WriteFile) WriteFile {
			if strings.HasSuffix(path, "notes.md") {
				return &flipWriter{WriteFile: w}
			}
			return w
		},
	})
	res := transfer(t, e, f.src, f.to, true, "")
	mustStatus(t, res, StatusFailed, CodeNotWhole)
	sameSnapshot(t, "the source", snapshot(t, f.src, true), before)
	if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
		t.Fatalf("the destination holds %d entries", len(entries))
	}
}

// A move removes what it copied. Whatever changed in the source while it was being copied stops the move.
func TestMoveAcrossVolumesStopsWhenTheSourceChangesDuringTheCopy(t *testing.T) {
	t.Parallel()
	changes := map[string]func(t *testing.T, f *fixture){
		"a file is written to": func(t *testing.T, f *fixture) {
			file, err := os.OpenFile(filepath.Join(f.src, "sub", "a.txt"), os.O_APPEND|os.O_WRONLY, 0)
			if err != nil {
				t.Fatal(err)
			}
			file.WriteString(" and more")
			file.Close()
		},
		"a file appears": func(t *testing.T, f *fixture) {
			mustWrite(t, filepath.Join(f.src, "sub", "new.txt"), "new", 0o644)
		},
		"a file goes away": func(t *testing.T, f *fixture) {
			if err := os.Remove(filepath.Join(f.src, "notes.md")); err != nil {
				t.Fatal(err)
			}
		},
		"a folder appears": func(t *testing.T, f *fixture) {
			mustMkdir(t, filepath.Join(f.src, "extra"), 0o755)
		},
		"a link is retargeted": func(t *testing.T, f *fixture) {
			link := filepath.Join(f.src, "link-inside-file")
			os.Remove(link)
			mustLink(t, "sub/a.txt", link)
		},
	}
	for name, change := range changes {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			e := otherVolume(f)
			var during map[string]string
			e.hook = func(point string) {
				if point == pointStaged {
					change(t, f)
					during = snapshot(t, f.src, true)
				}
			}
			res := transfer(t, e, f.src, f.to, true, "")
			mustStatus(t, res, StatusFailed, CodeChanged)
			sameSnapshot(t, "the source", snapshot(t, f.src, true), during)
			if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
				t.Fatalf("the destination holds %d entries", len(entries))
			}
		})
	}
}

// Something that appears in the source after the check is not part of the copy, so it is not removed.
func TestMoveAcrossVolumesNeverRemovesWhatItDidNotCopy(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	before := snapshot(t, f.src, true)
	e := otherVolume(f)
	late := filepath.Join(f.src, "sub", "late.txt")
	e.hook = func(point string) {
		if point == pointVerified {
			mustWrite(t, late, "written after the check", 0o644)
		}
	}
	res := transfer(t, e, f.src, f.to, true, "")
	mustDone(t, res)
	if _, err := os.Stat(late); err != nil {
		t.Fatal("a file that was not copied was removed")
	}
	copied := snapshot(t, res.Dest, true)
	if copied["sub/late.txt"] != "" {
		t.Fatal("the copy holds the late file")
	}
	if res.LeftoverCount != 1 || res.Leftovers[0] != filepath.Join(f.src, "sub") {
		t.Fatalf("the folder that could not be removed is not reported: %v", res.Leftovers)
	}
	for rel, desc := range before {
		if rel != "." && rel != "sub" && copied[rel] != desc {
			t.Fatalf("%s: %q, want %q", rel, copied[rel], desc)
		}
	}
	// the source keeps what was not copied and the folders that hold it, and loses what was
	if left := snapshot(t, f.src, false); len(left) != 3 || left["sub/late.txt"] == "" {
		t.Fatalf("the source holds %v", left)
	}
}

func TestMoveRefusesAnEntryThatIsAlreadyInTheFolder(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	for _, onClash := range []string{"", ClashReplace, ClashKeepBoth, ClashSkip} {
		res := transfer(t, Local, filepath.Join(f.src, "notes.md"), f.src, true, onClash)
		mustStatus(t, res, StatusRefused, CodeOnItself)
	}
	if _, err := os.Stat(filepath.Join(f.src, "notes (2).md")); err == nil {
		t.Fatal("a move into the same folder made a copy")
	}
}

func TestMovesAreRefusedIntoThemselves(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	before := snapshot(t, f.src, true)
	for name, dest := range map[string]string{
		"itself":         f.src,
		"a child":        filepath.Join(f.src, "sub"),
		"a grandchild":   filepath.Join(f.src, "sub", "deeper"),
		"through a link": filepath.Join(f.src, "link-inside-folder"),
	} {
		for _, e := range []*Engine{Local, otherVolume(f)} {
			for _, move := range []bool{true, false} {
				res := transfer(t, e, f.src, dest, move, ClashKeepBoth)
				if res.Status != StatusRefused || res.Code != CodeIntoItself {
					t.Errorf("%s (move %v): status %q code %q", name, move, res.Status, res.Code)
				}
			}
		}
	}
	sameSnapshot(t, "the source", snapshot(t, f.src, true), before)
}
