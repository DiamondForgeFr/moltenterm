// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"testing"
)

func readFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestATakenNameWritesNothingWithoutAnAnswer(t *testing.T) {
	t.Parallel()
	for _, move := range []bool{false, true} {
		name := "copy"
		if move {
			name = "move"
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			mustWrite(t, filepath.Join(f.to, "notes.md"), "older notes", 0o644)
			mustMkdir(t, filepath.Join(f.to, "album"), 0o755)
			mustWrite(t, filepath.Join(f.to, "album", "mine.txt"), "mine", 0o644)
			mustLink(t, "nowhere", filepath.Join(f.to, "link-inside-file"))
			beforeTo := snapshot(t, f.to, false)
			beforeFrom := snapshot(t, f.from, true)

			file := transfer(t, otherVolume(f), filepath.Join(f.src, "notes.md"), f.to, move, "")
			mustStatus(t, file, StatusClash, "")
			if file.ClashKind != KindFile || file.Path != filepath.Join(f.to, "notes.md") {
				t.Fatalf("%+v", file)
			}
			folder := transfer(t, otherVolume(f), f.src, f.to, move, "")
			mustStatus(t, folder, StatusClash, "")
			if folder.ClashKind != KindFolder {
				t.Fatalf("%+v", folder)
			}
			link := transfer(t, otherVolume(f), filepath.Join(f.src, "link-inside-file"), f.to, move, "")
			mustStatus(t, link, StatusClash, "")
			if link.ClashKind != KindLink {
				t.Fatalf("%+v", link)
			}

			sameSnapshot(t, "the destination", snapshot(t, f.to, false), beforeTo)
			sameSnapshot(t, "the source", snapshot(t, f.from, true), beforeFrom)
			noLeftoversUnder(t, f.to)
		})
	}
}

func TestSkipWritesNothingAndOnlyWhenTheNameIsTaken(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	mustWrite(t, filepath.Join(f.to, "notes.md"), "older notes", 0o644)
	res := transfer(t, Local, filepath.Join(f.src, "notes.md"), f.to, true, ClashSkip)
	mustStatus(t, res, StatusSkipped, "")
	if readFile(t, filepath.Join(f.to, "notes.md")) != "older notes" {
		t.Fatal("skip overwrote the file")
	}
	if _, err := os.Lstat(filepath.Join(f.src, "notes.md")); err != nil {
		t.Fatal("skip removed the source")
	}
	free := transfer(t, Local, filepath.Join(f.src, "run.sh"), f.to, false, ClashSkip)
	mustDone(t, free)
}

func TestReplaceSwapsAFileForTheNewOne(t *testing.T) {
	t.Parallel()
	for _, move := range []bool{false, true} {
		name := "copy"
		if move {
			name = "move"
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			mustWrite(t, filepath.Join(f.to, "notes.md"), "older notes", 0o600)
			res := transfer(t, Local, filepath.Join(f.src, "notes.md"), f.to, move, ClashReplace)
			mustDone(t, res)
			if got := readFile(t, filepath.Join(f.to, "notes.md")); got != "# notes\nfirst line\n" {
				t.Fatalf("the destination holds %q", got)
			}
			info, _ := os.Lstat(filepath.Join(f.to, "notes.md"))
			if info.Mode().Perm() != 0o640 {
				t.Fatalf("mode %v", info.Mode().Perm())
			}
			noLeftovers(t, f.to)
			_, srcErr := os.Lstat(filepath.Join(f.src, "notes.md"))
			if move == (srcErr == nil) {
				t.Fatalf("move %v, source error %v", move, srcErr)
			}
		})
	}
}

// Replace writes beside and swaps: when it fails the destination still holds the old version, whole.
func TestAFailedReplaceLeavesTheOldVersion(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	existing := filepath.Join(f.to, "notes.md")
	mustWrite(t, existing, "older notes", 0o600)
	e := MakeEngine(&faultFS{
		FS: OSFS(),
		beforeRename: func(oldpath string, newpath string) error {
			if newpath == existing {
				return syscall.EIO
			}
			return nil
		},
	})
	res := transfer(t, e, filepath.Join(f.src, "notes.md"), f.to, true, ClashReplace)
	mustStatus(t, res, StatusFailed, CodeIO)
	if readFile(t, existing) != "older notes" {
		t.Fatal("the old version was lost")
	}
	if _, err := os.Lstat(filepath.Join(f.src, "notes.md")); err != nil {
		t.Fatal("the source was removed")
	}
	noLeftovers(t, f.to)
}

// The swap is one rename: the name is never missing, and there is no step in which the old version is gone and the new
// one is not in place.
func TestReplaceNeverRemovesTheOldVersionBeforeTheNewOneIsInPlace(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	existing := filepath.Join(f.to, "notes.md")
	mustWrite(t, existing, "older notes", 0o600)
	var calls []string
	e := MakeEngine(&faultFS{
		FS: OSFS(),
		beforeRename: func(oldpath string, newpath string) error {
			calls = append(calls, filepath.Base(oldpath)[:min(len(filepath.Base(oldpath)), len(stagePrefix))]+" -> "+filepath.Base(newpath))
			return nil
		},
		beforeRemove: func(path string) error {
			if path == existing {
				t.Errorf("the old version was removed")
			}
			return nil
		},
	})
	mustDone(t, transfer(t, e, filepath.Join(f.src, "notes.md"), f.to, false, ClashReplace))
	if len(calls) != 1 || calls[0] != stagePrefix+" -> notes.md" {
		t.Fatalf("the replacement is not one rename of the staged file over the name: %v", calls)
	}
}

func TestKeepBothUsesTheNextFreeNumberBeforeTheExtension(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	for name, want := range map[string][]string{
		"glossary.md":    {"glossary (2).md", "glossary (3).md", "glossary (4).md"},
		".env":           {".env (2)", ".env (3)", ".env (4)"},
		"archive.tar.gz": {"archive (2).tar.gz", "archive (3).tar.gz", "archive (4).tar.gz"},
		"README":         {"README (2)", "README (3)", "README (4)"},
	} {
		src := filepath.Join(f.from, name)
		mustWrite(t, src, "from "+name, 0o644)
		mustWrite(t, filepath.Join(f.to, name), "already there", 0o644)
		for _, expected := range want {
			res := transfer(t, Local, src, f.to, false, ClashKeepBoth)
			mustDone(t, res)
			if res.Dest != filepath.Join(f.to, expected) {
				t.Fatalf("%s: written at %q, want %q", name, res.Dest, expected)
			}
			if readFile(t, res.Dest) != "from "+name || readFile(t, filepath.Join(f.to, name)) != "already there" {
				t.Fatalf("%s: a file was overwritten", name)
			}
		}
	}
	noLeftovers(t, f.to)
}

func TestKeepBothSkipsNumbersThatAreTakenAndNumbersAgainACopy(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	mustWrite(t, filepath.Join(f.to, "glossary.md"), "1", 0o644)
	mustWrite(t, filepath.Join(f.to, "glossary (2).md"), "2", 0o644)
	mustLink(t, "nowhere", filepath.Join(f.to, "glossary (3).md"))
	src := filepath.Join(f.from, "glossary.md")
	mustWrite(t, src, "new", 0o644)
	res := transfer(t, Local, src, f.to, false, ClashKeepBoth)
	mustDone(t, res)
	if res.Dest != filepath.Join(f.to, "glossary (4).md") {
		t.Fatalf("written at %q: a link holds its name too", res.Dest)
	}
	again := filepath.Join(f.from, "glossary (2).md")
	mustWrite(t, again, "copy of two", 0o644)
	res = transfer(t, Local, again, f.to, false, ClashKeepBoth)
	mustDone(t, res)
	if res.Dest != filepath.Join(f.to, "glossary (5).md") {
		t.Fatalf("written at %q: a name that ends in a number is numbered again, not nested", res.Dest)
	}
}

func TestKeepBothOfAFolderNumbersTheFolderName(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	mustMkdir(t, filepath.Join(f.to, "album"), 0o755)
	mustMkdir(t, filepath.Join(f.to, "v1.2"), 0o755)
	res := transfer(t, Local, f.src, f.to, false, ClashKeepBoth)
	mustDone(t, res)
	if res.Dest != filepath.Join(f.to, "album (2)") {
		t.Fatalf("%q", res.Dest)
	}
	dotted := filepath.Join(f.from, "v1.2")
	mustMkdir(t, dotted, 0o755)
	res = transfer(t, Local, dotted, f.to, true, ClashKeepBoth)
	mustDone(t, res)
	if res.Dest != filepath.Join(f.to, "v1.2 (2)") {
		t.Fatalf("a folder has no extension: %q", res.Dest)
	}
}

// Keep both of an entry into its own folder is a duplicate: the clash is with the entry itself.
func TestCopyIntoTheFolderItIsInMakesADuplicateWithKeepBothAndNothingWithReplace(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	notes := filepath.Join(f.src, "notes.md")
	mustStatus(t, transfer(t, Local, notes, f.src, false, ""), StatusClash, "")
	mustStatus(t, transfer(t, Local, notes, f.src, false, ClashReplace), StatusRefused, CodeOnItself)
	if got := readFile(t, notes); got != "# notes\nfirst line\n" {
		t.Fatalf("replace on itself damaged the file: %q", got)
	}
	res := transfer(t, Local, notes, f.src, false, ClashKeepBoth)
	mustDone(t, res)
	if res.Dest != filepath.Join(f.src, "notes (2).md") || readFile(t, res.Dest) != readFile(t, notes) {
		t.Fatalf("%+v", res)
	}
	folder := transfer(t, Local, filepath.Join(f.src, "sub"), f.src, false, ClashKeepBoth)
	mustDone(t, folder)
	if folder.Dest != filepath.Join(f.src, "sub (2)") {
		t.Fatalf("%q", folder.Dest)
	}
}

// The write looks again: a name that was free when the question was asked and is taken when the entry is written is a
// clash, whatever the answer was, and nothing that is there is overwritten.
func TestANameThatAppearsAfterTheCheckIsNeverOverwritten(t *testing.T) {
	t.Parallel()
	for _, how := range []struct {
		name    string
		move    bool
		onClash string
		cross   bool
		status  string
	}{
		{"copy", false, "", false, StatusClash},
		{"move across volumes", true, "", true, StatusClash},
		{"move by rename", true, "", false, StatusClash},
		{"skip", false, ClashSkip, false, StatusSkipped},
		{"keepboth", false, ClashKeepBoth, false, StatusDone},
	} {
		t.Run(how.name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			appeared := filepath.Join(f.to, "album")
			e := MakeEngine(OSFS())
			if how.cross {
				e = otherVolume(f)
			}
			if how.name == "move by rename" {
				e = MakeEngine(&faultFS{FS: OSFS(), beforeRename: func(oldpath string, newpath string) error {
					// the name appears between the plan and the rename
					if newpath == appeared {
						mustWrite(t, appeared, "written by someone else", 0o644)
					}
					return nil
				}})
			} else {
				e.hook = func(point string) {
					if point == pointVerified {
						mustWrite(t, appeared, "written by someone else", 0o644)
					}
				}
			}
			before := snapshot(t, f.src, true)
			res := transfer(t, e, f.src, f.to, how.move, how.onClash)
			mustStatus(t, res, how.status, "")
			if readFile(t, appeared) != "written by someone else" {
				t.Fatal("a file that appeared meanwhile was overwritten")
			}
			noLeftovers(t, f.to)
			if how.status == StatusDone {
				if res.Dest != filepath.Join(f.to, "album (2)") {
					t.Fatalf("written at %q", res.Dest)
				}
				return
			}
			sameSnapshot(t, "the source", snapshot(t, f.src, true), before)
		})
	}
}

// Many entries with the same name written at once never overwrite each other: each gets a name of its own.
func TestKeepBothInParallelNeverOverwrites(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	src := filepath.Join(f.from, "report.txt")
	mustWrite(t, src, "report", 0o644)
	mustWrite(t, filepath.Join(f.to, "report.txt"), "the first one", 0o644)
	const n = 8
	var wg sync.WaitGroup
	dests := make([]string, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res := Local.Transfer(t.Context(), Request{Src: src, DestDir: f.to, OnClash: ClashKeepBoth})
			if res.Status != StatusDone {
				t.Errorf("status %q: %s", res.Status, res.Message)
			}
			dests[i] = res.Dest
		}()
	}
	wg.Wait()
	seen := map[string]bool{}
	for _, d := range dests {
		if seen[d] {
			t.Fatalf("%s was written twice", d)
		}
		seen[d] = true
	}
	entries, _ := os.ReadDir(f.to)
	if len(entries) != n+1 {
		names := []string{}
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Fatalf("the destination holds %v", names)
	}
	for i := 2; i <= n+1; i++ {
		if readFile(t, filepath.Join(f.to, fmt.Sprintf("report (%d).txt", i))) != "report" {
			t.Fatalf("report (%d).txt is wrong", i)
		}
	}
	if readFile(t, filepath.Join(f.to, "report.txt")) != "the first one" {
		t.Fatal("the first file was overwritten")
	}
}

func TestRenameNoReplaceNeverReplaces(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	a, b := filepath.Join(f.to, "a"), filepath.Join(f.to, "b")
	mustWrite(t, a, "a", 0o644)
	mustWrite(t, b, "b", 0o644)
	if err := OSFS().RenameNoReplace(a, b); !isExist(err) {
		t.Fatalf("a file over a file: %v", err)
	}
	if readFile(t, a) != "a" || readFile(t, b) != "b" {
		t.Fatal("a refused rename changed a file")
	}
	dirA, dirB := filepath.Join(f.to, "dirA"), filepath.Join(f.to, "dirB")
	mustMkdir(t, dirA, 0o755)
	mustMkdir(t, dirB, 0o755)
	if err := OSFS().RenameNoReplace(dirA, dirB); !isExist(err) {
		t.Fatalf("a folder over an empty folder: %v", err)
	}
	if err := OSFS().RenameNoReplace(a, filepath.Join(f.to, "c")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(a); err == nil {
		t.Fatal("the renamed file is still at its old name")
	}
}

func isExist(err error) bool {
	return err != nil && (os.IsExist(err) || errors.Is(err, fs.ErrExist))
}
