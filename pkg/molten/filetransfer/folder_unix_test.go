// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// existingAlbum makes the folder that already holds the name "album" at the destination: older versions of two of the
// files of the entry, and files and folders that only it has.
func existingAlbum(t *testing.T, f *fixture) string {
	t.Helper()
	dest := filepath.Join(f.to, "album")
	mustWrite(t, filepath.Join(dest, "notes.md"), "older notes", 0o600)
	mustWrite(t, filepath.Join(dest, "only-here.txt"), "only the destination has this", 0o644)
	mustWrite(t, filepath.Join(dest, "sub", "a.txt"), "older alpha", 0o644)
	mustWrite(t, filepath.Join(dest, "sub", "other.txt"), "only the destination has this too", 0o644)
	mustWrite(t, filepath.Join(dest, "kept-folder", "x.txt"), "x", 0o644)
	mustLink(t, "only-here.txt", filepath.Join(dest, "sub", "link-in-dest"))
	if err := os.Chmod(dest, 0o710); err != nil {
		t.Fatal(err)
	}
	return dest
}

// A folder over a folder is a merge: it is what destroys the least, and the result says so.
func TestReplaceOfAFolderMergesAndKeepsWhatOnlyTheDestinationHolds(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"copy", "move", "move across volumes"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			dest := existingAlbum(t, f)
			destInfo, _ := os.Lstat(dest)
			srcSnap := snapshot(t, f.src, true)
			e := Local
			if how == "move across volumes" {
				e = otherVolume(f)
			}

			res := transfer(t, e, f.src, f.to, strings.HasPrefix(how, "move"), ClashReplace)

			mustDone(t, res)
			if !res.Merged || res.Dest != dest {
				t.Fatalf("merged %v, dest %q", res.Merged, res.Dest)
			}
			got := snapshot(t, dest, false)
			// what the entry holds wins
			for rel := range srcSnap {
				if _, ok := got[rel]; !ok {
					t.Errorf("%s is missing from the merged folder", rel)
				}
			}
			if readFile(t, filepath.Join(dest, "notes.md")) != "# notes\nfirst line\n" || readFile(t, filepath.Join(dest, "sub", "a.txt")) != "alpha" {
				t.Fatal("a file of the entry did not replace the one of the same name")
			}
			// what only the destination holds is still there
			if readFile(t, filepath.Join(dest, "only-here.txt")) != "only the destination has this" ||
				readFile(t, filepath.Join(dest, "sub", "other.txt")) != "only the destination has this too" ||
				readFile(t, filepath.Join(dest, "kept-folder", "x.txt")) != "x" {
				t.Fatal("the merge removed what only the destination held")
			}
			if target, err := os.Readlink(filepath.Join(dest, "sub", "link-in-dest")); err != nil || target != "only-here.txt" {
				t.Fatalf("a link of the destination was lost: %q %v", target, err)
			}
			// the folder that was there keeps its own mode; the entry's folders that were new keep theirs
			after, _ := os.Lstat(dest)
			if after.Mode().Perm() != destInfo.Mode().Perm() || !os.SameFile(after, destInfo) {
				t.Fatalf("the destination folder was replaced or changed: %v", after.Mode())
			}
			emptyFolder, err := os.Lstat(filepath.Join(dest, "empty-folder"))
			if err != nil || emptyFolder.Mode().Perm() != 0o750 || !emptyFolder.ModTime().Equal(frozen) {
				t.Fatalf("a new folder lost its mode or time: %v %v", emptyFolder, err)
			}
			noLeftoversUnder(t, f.to)
			if strings.HasPrefix(how, "move") {
				if _, err := os.Lstat(f.src); !errors.Is(err, fs.ErrNotExist) {
					t.Fatal("the source of a move is still there")
				}
			} else {
				sameSnapshot(t, "the source", snapshot(t, f.src, true), srcSnap)
			}
		})
	}
}

// Whatever stops a merge puts everything back: the files that were swapped, the ones that were moved in.
func TestAMergeThatFailsPutsEverythingBack(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := existingAlbum(t, f)
	beforeDest := snapshot(t, dest, true)
	beforeSrc := snapshot(t, f.src, true)
	swaps := 0
	e := MakeEngine(&faultFS{
		FS: OSFS(),
		beforeRename: func(oldpath string, newpath string) error {
			// let the first swaps and creations happen, then fail one
			if strings.HasPrefix(newpath, dest+string(filepath.Separator)) && !strings.Contains(oldpath, backupPrefix) {
				swaps++
				if swaps == 5 {
					return syscall.EIO
				}
			}
			return nil
		},
	})

	res := transfer(t, e, f.src, f.to, true, ClashReplace)

	mustStatus(t, res, StatusFailed, CodeIO)
	if swaps < 5 {
		t.Fatalf("the failure came too early to prove anything: %d renames", swaps)
	}
	sameSnapshot(t, "the destination folder", snapshot(t, dest, true), beforeDest)
	sameSnapshot(t, "the source", snapshot(t, f.src, true), beforeSrc)
	noLeftoversUnder(t, f.to)
}

// The old file is kept beside until the whole entry is in place, so that the name always holds a version.
func TestAMergeNeverLeavesANameWithoutAVersion(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := existingAlbum(t, f)
	target := filepath.Join(dest, "notes.md")
	checked := 0
	e := MakeEngine(&faultFS{
		FS: OSFS(),
		beforeRename: func(oldpath string, newpath string) error {
			if _, err := os.Lstat(target); err != nil {
				t.Errorf("notes.md is missing during a rename to %s: %v", newpath, err)
			}
			checked++
			return nil
		},
		beforeRemove: func(path string) error {
			if path == target {
				t.Errorf("the old version was removed before it was replaced")
			}
			return nil
		},
	})
	mustDone(t, transfer(t, e, f.src, f.to, false, ClashReplace))
	if checked == 0 {
		t.Fatal("nothing was observed")
	}
}

func TestACancelledMergePutsEverythingBack(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := existingAlbum(t, f)
	beforeDest := snapshot(t, dest, true)
	beforeSrc := snapshot(t, f.src, true)
	e := MakeEngine(OSFS())
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	e.hook = func(point string) {
		if point == pointStaged {
			cancel()
		}
	}
	res := e.Transfer(ctx, Request{Src: f.src, DestDir: f.to, OnClash: ClashReplace})
	mustStatus(t, res, StatusCanceled, CodeCanceled)
	sameSnapshot(t, "the destination folder", snapshot(t, dest, true), beforeDest)
	sameSnapshot(t, "the source", snapshot(t, f.src, true), beforeSrc)
	noLeftoversUnder(t, f.to)
}

// A folder and a file never replace each other: replace would destroy a tree or hide one. Nothing is written.
func TestReplaceRefusesAFolderOverAFileAndAFileOverAFolder(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	mustWrite(t, filepath.Join(f.to, "album"), "a plain file named like the folder", 0o644)
	mustWrite(t, filepath.Join(f.to, "notes.md", "inside.txt"), "inside", 0o644)
	// a link is not a folder, even when it points to one, and the other way round
	mustWrite(t, filepath.Join(f.to, "link-inside-folder", "inside.txt"), "inside too", 0o644)
	mustLink(t, f.outside, filepath.Join(f.to, "sub"))
	before := snapshot(t, f.to, true)
	beforeSrc := snapshot(t, f.src, true)

	for _, name := range []string{"", "notes.md", "link-inside-folder", "sub"} {
		for _, move := range []bool{false, true} {
			res := transfer(t, Local, filepath.Join(f.src, name), f.to, move, ClashReplace)
			mustStatus(t, res, StatusRefused, CodeTypeMismatch)
		}
	}

	sameSnapshot(t, "the destination", snapshot(t, f.to, true), before)
	sameSnapshot(t, "the source", snapshot(t, f.src, true), beforeSrc)
	noLeftoversUnder(t, f.to)
}

// Inside a merge a folder that meets a file (or the other way round) stops the merge and puts everything back.
func TestAMergeStopsOnAFolderThatMeetsAFile(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := existingAlbum(t, f)
	// "sub" is a folder in the entry and a file in the destination
	if err := os.RemoveAll(filepath.Join(dest, "sub")); err != nil {
		t.Fatal(err)
	}
	mustWrite(t, filepath.Join(dest, "sub"), "a file where the entry has a folder", 0o644)
	beforeDest := snapshot(t, dest, true)
	beforeSrc := snapshot(t, f.src, true)

	res := transfer(t, Local, f.src, f.to, true, ClashReplace)

	mustStatus(t, res, StatusFailed, CodeTypeMismatch)
	if res.Path != filepath.Join(dest, "sub") {
		t.Fatalf("the failure is about %q", res.Path)
	}
	sameSnapshot(t, "the destination folder", snapshot(t, dest, true), beforeDest)
	sameSnapshot(t, "the source", snapshot(t, f.src, true), beforeSrc)
	noLeftoversUnder(t, f.to)
}

func TestAFolderNeverGoesIntoItselfOrItsChildren(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	before := snapshot(t, f.from, true)
	child := filepath.Join(f.src, "sub", "deeper")
	for name, dest := range map[string]string{
		"itself":       f.src,
		"a child":      filepath.Join(f.src, "sub"),
		"a grandchild": child,
		"with dots":    filepath.Join(f.src, "sub", "..", "sub", "deeper"),
	} {
		for _, onClash := range []string{"", ClashReplace, ClashKeepBoth, ClashSkip} {
			for _, move := range []bool{false, true} {
				res := transfer(t, Local, f.src, dest, move, onClash)
				if res.Status != StatusRefused || res.Code != CodeIntoItself {
					t.Errorf("%s (move %v, clash %q): %q %q", name, move, onClash, res.Status, res.Code)
				}
			}
		}
	}
	sameSnapshot(t, "the tree", snapshot(t, f.from, true), before)
	noLeftoversUnder(t, f.from)
}

// The refusal is about the files, not the text: a link into the folder, a link to a link, and another name for the same
// folder are the folder.
func TestAFolderNeverGoesIntoItselfThroughALink(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	door := filepath.Join(f.root, "door")
	mustLink(t, f.src, door)
	door2 := filepath.Join(f.root, "door-to-door")
	mustLink(t, door, door2)
	inner := filepath.Join(f.root, "inner-door")
	mustLink(t, filepath.Join(f.src, "sub", "deeper"), inner)
	before := snapshot(t, f.from, true)
	for _, dest := range []string{door, door2, inner, filepath.Join(door, "sub"), filepath.Join(f.src, "link-inside-folder")} {
		res := transfer(t, Local, f.src, dest, false, ClashKeepBoth)
		if res.Status != StatusRefused || res.Code != CodeIntoItself {
			t.Errorf("%s: %q %q", dest, res.Status, res.Code)
		}
	}
	sameSnapshot(t, "the tree", snapshot(t, f.from, true), before)
	// the entry is the link: a link to a folder may go into that folder, it is not the folder
	res := transfer(t, Local, door, f.src, false, "")
	mustDone(t, res)
	if target, err := os.Readlink(filepath.Join(f.src, "door")); err != nil || target != f.src {
		t.Fatalf("the link was not copied as a link: %q %v", target, err)
	}
}

// Another case of the name is the same folder on a file system that ignores case; the test makes one when the volume
// does, and checks the refusal.
func TestAFolderNeverGoesIntoItselfUnderAnotherCaseOfItsName(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	upper := filepath.Join(f.from, "ALBUM")
	if _, err := os.Lstat(upper); err != nil {
		t.Skip("this volume tells ALBUM from album: another case of a name is another folder here")
	}
	for _, dest := range []string{upper, filepath.Join(upper, "sub")} {
		res := transfer(t, Local, f.src, dest, false, ClashKeepBoth)
		if res.Status != StatusRefused || res.Code != CodeIntoItself {
			t.Errorf("%s: %q %q", dest, res.Status, res.Code)
		}
	}
}

// The entry is the one that is already there when the files are the same, whatever the text of the path says.
func TestAnEntryIsOnItselfByTheIdentityOfTheFilesNotByTheirText(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	door := filepath.Join(f.root, "door")
	mustLink(t, f.src, door)
	notes := filepath.Join(f.src, "notes.md")
	mustStatus(t, transfer(t, Local, notes, door, true, ""), StatusRefused, CodeOnItself)
	mustStatus(t, transfer(t, Local, notes, filepath.Join(f.src, "sub", ".."), true, ClashKeepBoth), StatusRefused, CodeOnItself)
	if _, err := os.Lstat(filepath.Join(f.from, "ALBUM")); err == nil {
		mustStatus(t, transfer(t, Local, notes, filepath.Join(f.from, "ALBUM"), true, ClashReplace), StatusRefused, CodeOnItself)
	}
	// a copy onto itself through the link is a duplicate under keep both, a clash otherwise
	if res := transfer(t, Local, notes, door, false, ""); res.Status != StatusClash {
		t.Fatalf("%+v", res)
	}
	res := transfer(t, Local, notes, door, false, ClashKeepBoth)
	mustDone(t, res)
	if res.Dest != filepath.Join(f.src, "notes (2).md") {
		t.Fatalf("%q", res.Dest)
	}
}

func TestPreflightSaysWhatClashesAndWhatCannotGo(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	existingAlbum(t, f)
	mustWrite(t, filepath.Join(f.to, "notes.md"), "older", 0o644)
	mustWrite(t, filepath.Join(f.to, "run.sh"), "older", 0o644)
	mustMkdir(t, filepath.Join(f.to, "sub"), 0o755)
	mustWrite(t, filepath.Join(f.to, "glossary.md"), "g", 0o644)
	mustWrite(t, filepath.Join(f.to, "glossary (2).md"), "g2", 0o644)
	glossary := filepath.Join(f.from, "glossary.md")
	mustWrite(t, glossary, "new glossary", 0o644)
	other := filepath.Join(f.outside, "glossary.md")
	mustWrite(t, other, "another glossary", 0o644)
	before := snapshot(t, f.root, false)

	res := Local.Check(t.Context(), CheckRequest{
		DestDir: f.to,
		Srcs: []string{
			f.src,                                 // a folder over a folder: replace merges
			filepath.Join(f.src, "notes.md"),      // a file over a file
			filepath.Join(f.src, "sub"),           // a folder over a file? no: a folder over a folder
			filepath.Join(f.src, "run.sh"),        // a file over a file
			filepath.Join(f.src, "empty.bin"),     // free
			filepath.Join(f.from, "gone.txt"),     // missing
			"relative/path.txt",                   // not absolute
			glossary,                              // a file whose name is taken, with a number taken too
			other,                                 // the same name as the entry above
			filepath.Join(f.src, "link-dangling"), // a link, free
		},
	})

	if res.DestCode != "" || res.DestPath != f.to {
		t.Fatalf("destination %q %q", res.DestPath, res.DestCode)
	}
	want := []struct {
		name      string
		kind      string
		clash     bool
		clashKind string
		code      string
		merges    bool
		sameName  bool
		keep      string
	}{
		{"album", KindFolder, true, KindFolder, "", true, false, "album (2)"},
		{"notes.md", KindFile, true, KindFile, "", false, false, "notes (2).md"},
		{"sub", KindFolder, true, KindFolder, "", true, false, "sub (2)"},
		{"run.sh", KindFile, true, KindFile, "", false, false, "run (2).sh"},
		{"empty.bin", KindFile, false, "", "", false, false, ""},
		{"gone.txt", KindMissing, false, "", CodeMissing, false, false, ""},
		{"path.txt", "", false, "", CodeInvalid, false, false, ""},
		{"glossary.md", KindFile, true, KindFile, "", false, true, "glossary (3).md"},
		{"glossary.md", KindFile, true, KindFile, "", false, true, "glossary (3).md"},
		{"link-dangling", KindLink, false, "", "", false, false, ""},
	}
	if len(res.Entries) != len(want) {
		t.Fatalf("%d entries", len(res.Entries))
	}
	for i, w := range want {
		got := res.Entries[i]
		if got.Name != w.name || got.Kind != w.kind || got.Clash != w.clash || got.ClashKind != w.clashKind || got.Code != w.code ||
			got.ReplaceMerges != w.merges || got.SameName != w.sameName || got.KeepName != w.keep {
			t.Errorf("entry %d (%s): %+v", i, w.name, got)
		}
	}
	if res.Clashes != 6 {
		t.Fatalf("%d clashes", res.Clashes)
	}
	sameSnapshot(t, "the tree", snapshot(t, f.root, false), before)
	noLeftoversUnder(t, f.root)
}

func TestPreflightSaysWhatCannotGoAndWhyReplaceIsNotOffered(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	mustWrite(t, filepath.Join(f.to, "album"), "a file", 0o644)
	mustMkdir(t, filepath.Join(f.to, "notes.md"), 0o755)

	res := Local.Check(t.Context(), CheckRequest{DestDir: f.to, Srcs: []string{f.src, filepath.Join(f.src, "notes.md"), filepath.Join(f.src, "sub")}})
	if res.Entries[0].ReplaceCode != CodeTypeMismatch || res.Entries[1].ReplaceCode != CodeTypeMismatch || res.Entries[2].ReplaceCode != "" {
		t.Fatalf("%+v", res.Entries)
	}

	into := Local.Check(t.Context(), CheckRequest{DestDir: filepath.Join(f.src, "sub"), Srcs: []string{f.src, filepath.Join(f.src, "notes.md")}, Move: true})
	if into.Entries[0].Code != CodeIntoItself || into.Entries[1].Code != "" {
		t.Fatalf("%+v", into.Entries)
	}

	here := Local.Check(t.Context(), CheckRequest{DestDir: f.src, Srcs: []string{filepath.Join(f.src, "notes.md")}, Move: true})
	if here.Entries[0].Code != CodeOnItself {
		t.Fatalf("a move into its own folder: %+v", here.Entries[0])
	}
	copyHere := Local.Check(t.Context(), CheckRequest{DestDir: f.src, Srcs: []string{filepath.Join(f.src, "notes.md")}})
	if e := copyHere.Entries[0]; !e.Clash || !e.Self || e.ReplaceCode != CodeOnItself || e.KeepName != filepath.Join("notes (2).md") {
		t.Fatalf("a copy into its own folder: %+v", e)
	}

	missing := Local.Check(t.Context(), CheckRequest{DestDir: filepath.Join(f.to, "nowhere"), Srcs: []string{f.src}})
	if missing.DestCode != CodeDestMissing || missing.Entries[0].Code != CodeDestMissing {
		t.Fatalf("%+v", missing)
	}
}
