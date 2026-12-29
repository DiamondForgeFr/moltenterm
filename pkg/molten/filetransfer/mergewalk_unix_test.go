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

// A merge walks its destination as a copy walks its source: through the folders it opens, one from the other by name,
// each one compared with what was seen, so a folder swapped for a link while the merge runs is never followed, and what
// the merge did is taken back through the same folders (review of #2899, third round, finding B).

// awayAndLink moves folder to away and puts a link to target in its place, as another program or the developer would.
func awayAndLink(t *testing.T, folder string, away string, target string) {
	t.Helper()
	if err := os.Rename(folder, away); err != nil {
		t.Error(err)
		return
	}
	if err := os.Symlink(target, folder); err != nil {
		t.Error(err)
	}
}

// without drops from a snapshot the entry rel and everything under it.
func without(snap map[string]string, rel string) map[string]string {
	rtn := map[string]string{}
	for k, v := range snap {
		if k == rel || strings.HasPrefix(k, rel+"/") {
			continue
		}
		rtn[k] = v
	}
	return rtn
}

// swapTargets are the two places a swapped folder may lead to: a folder outside the bound, which an absolute link names,
// and a folder of the destination's own parent, which a relative link names and which a walk that only looks at where a
// link leads would let through.
func swapTargets(t *testing.T, f *fixture) map[string]string {
	t.Helper()
	victim := filepath.Join(f.outside, "victim")
	mustWrite(t, filepath.Join(victim, "kept.txt"), "outside the bound", 0o644)
	mustWrite(t, filepath.Join(f.to, "neighbour", "kept.txt"), "inside the bound, but not the folder that was merged", 0o644)
	return map[string]string{"outside": victim, "inside": "neighbour"}
}

// The folder the merge goes into is swapped for a link once the lock is held and the guard has judged the destination
// folder: the second look at the bound judges that folder, not the one below it, so only the merge's own walk stops it.
func TestTheFolderAMergeGoesIntoSwappedForALinkIsNeverWrittenThrough(t *testing.T) {
	t.Parallel()
	for _, move := range []bool{false, true} {
		for _, where := range []string{"outside", "inside"} {
			name := map[bool]string{false: "copy", true: "move"}[move] + " link " + where
			t.Run(name, func(t *testing.T) {
				t.Parallel()
				f := newFixture(t)
				dest := existingAlbum(t, f)
				target := swapTargets(t, f)[where]
				away := filepath.Join(f.root, "album-moved-away")
				beforeFrom := snapshot(t, f.from, true)
				beforeAway := snapshot(t, dest, true)
				beforeOutside := snapshot(t, f.outside, true)
				beforeNeighbour := snapshot(t, filepath.Join(f.to, "neighbour"), true)
				e := MakeEngine(OSFS())
				e.hook = func(point string) {
					if point == pointLocked {
						awayAndLink(t, dest, away, target)
					}
				}
				guard := func(destReal string) (string, string) {
					if destReal != f.to {
						return CodeOutside, "outside the bound"
					}
					return "", ""
				}

				res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, Move: move, OnClash: ClashReplace, Guard: guard})

				mustStatus(t, res, StatusFailed, CodeChanged)
				sameSnapshot(t, "the folder outside the bound", snapshot(t, f.outside, true), beforeOutside)
				sameSnapshot(t, "the neighbour folder", snapshot(t, filepath.Join(f.to, "neighbour"), true), beforeNeighbour)
				sameSnapshot(t, "the folder that was moved away", snapshot(t, away, true), beforeAway)
				sameSnapshot(t, "the source", snapshot(t, f.from, true), beforeFrom)
				if info, err := os.Lstat(dest); err != nil || info.Mode()&fs.ModeSymlink == 0 {
					t.Fatalf("the link is gone: %v", err)
				}
				noLeftoversUnder(t, f.to)
			})
		}
	}
}

// A folder of the destination below the one the merge started in is swapped for a link just before the merge opens it:
// it is refused, and the merge puts back what it did before that, through the folders it opened.
func TestAFolderBelowTheOneAMergeGoesIntoSwappedForALinkIsRefusedAndTheMergeTakenBack(t *testing.T) {
	t.Parallel()
	for _, move := range []bool{false, true} {
		for _, where := range []string{"outside", "inside"} {
			name := map[bool]string{false: "copy", true: "move"}[move] + " link " + where
			t.Run(name, func(t *testing.T) {
				t.Parallel()
				f := newFixture(t)
				dest := existingAlbum(t, f)
				sub := filepath.Join(dest, "sub")
				target := swapTargets(t, f)[where]
				if where == "inside" {
					// A link is read from the folder that holds it: this one leads to a folder of the same album, which the opened
					// folder follows without leaving itself, so only the identity comparison stops it.
					target = "kept-folder"
				}
				away := filepath.Join(f.root, "sub-moved-away")
				beforeFrom := snapshot(t, f.from, true)
				beforeDest := snapshot(t, dest, true)
				beforeSub := snapshot(t, sub, true)
				beforeOutside := snapshot(t, f.outside, true)
				beforeNeighbour := snapshot(t, filepath.Join(f.to, "neighbour"), true)
				swapped := false
				e := MakeEngine(&dirFS{FS: OSFS(), beforeOpen: func(path string) {
					if path != sub || swapped {
						return
					}
					swapped = true
					awayAndLink(t, sub, away, target)
				}})

				res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, Move: move, OnClash: ClashReplace})

				if !swapped {
					t.Fatal("the swap never happened")
				}
				mustStatus(t, res, StatusFailed, CodeChanged)
				sameSnapshot(t, "the folder outside the bound", snapshot(t, f.outside, true), beforeOutside)
				sameSnapshot(t, "the neighbour folder", snapshot(t, filepath.Join(f.to, "neighbour"), true), beforeNeighbour)
				sameSnapshot(t, "the folder that was moved away", snapshot(t, away, true), beforeSub)
				sameSnapshot(t, "the rest of the destination", without(snapshot(t, dest, true), "sub"), without(beforeDest, "sub"))
				sameSnapshot(t, "the source", snapshot(t, f.from, true), beforeFrom)
				if res.LeftoverCount != 0 {
					t.Fatalf("leftovers %v", res.Leftovers)
				}
				noLeftoversUnder(t, f.to)
			})
		}
	}
}

// The destination folder is opened once the lock is held and the guard has judged it, and the folder that is opened must
// hold the staging copy this entry made: a folder that took the place of a folder above the destination in the moment
// between the guard and the open is another folder that looks the same, and it does not hold that copy.
func TestTheMergeOpensTheFolderThatHoldsItsOwnStagingCopyAndNoOther(t *testing.T) {
	t.Parallel()
	for _, decoyStage := range []bool{false, true} {
		name := map[bool]string{false: "a folder without the staging copy", true: "a folder with a staging copy of its own"}[decoyStage]
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			area := filepath.Join(f.root, "area")
			destDir := filepath.Join(area, "to")
			mustWrite(t, filepath.Join(destDir, "album", "notes.md"), "older notes", 0o644)
			decoyArea := filepath.Join(f.root, "decoy-area")
			mustWrite(t, filepath.Join(decoyArea, "to", "album", "notes.md"), "the decoy's notes", 0o644)
			beforeDecoy := snapshot(t, filepath.Join(decoyArea, "to", "album"), true)
			swapped := false
			e := MakeEngine(&dirFS{FS: OSFS(), beforeOpen: func(path string) {
				if path != destDir || swapped {
					return
				}
				swapped = true
				if decoyStage {
					entries, err := os.ReadDir(destDir)
					if err != nil {
						t.Error(err)
						return
					}
					for _, entry := range entries {
						if strings.HasPrefix(entry.Name(), stagePrefix) {
							mustMkdir(t, filepath.Join(decoyArea, "to", entry.Name()), 0o755)
						}
					}
				}
				awayAndLink(t, area, filepath.Join(f.root, "area-moved-away"), "decoy-area")
			}})

			res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: destDir, OnClash: ClashReplace})

			if !swapped {
				t.Fatal("the swap never happened")
			}
			mustStatus(t, res, StatusFailed, CodeChanged)
			sameSnapshot(t, "the decoy's album", snapshot(t, filepath.Join(decoyArea, "to", "album"), true), beforeDecoy)
			entries, err := os.ReadDir(filepath.Join(decoyArea, "to"))
			if err != nil {
				t.Fatal(err)
			}
			for _, entry := range entries {
				if !strings.HasPrefix(entry.Name(), stagePrefix) {
					continue
				}
				if inside, _ := os.ReadDir(filepath.Join(decoyArea, "to", entry.Name())); len(inside) != 0 {
					t.Fatalf("the merge wrote %d entries into the decoy's staging folder", len(inside))
				}
			}
		})
	}
}

// The folders a merge brought in get their source's mode and time through the folder the entry was published into: a
// folder of the destination that is swapped for a link once the entry is in place leads nowhere.
func TestTheModesOfAMergedEntryAreGivenThroughTheOpenedFolderNotThroughAPath(t *testing.T) {
	t.Parallel()
	for _, where := range []string{"outside", "inside"} {
		t.Run(where, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			dest := existingAlbum(t, f)
			sub := filepath.Join(dest, "sub")
			twin := filepath.Join(f.outside, "twin")
			kept := filepath.Join(dest, "kept-folder")
			for _, folder := range []string{filepath.Join(twin, "deeper"), filepath.Join(kept, "deeper")} {
				mustWrite(t, filepath.Join(folder, "b.txt"), "a folder with a mode of its own", 0o644)
				if err := os.Chmod(folder, 0o700); err != nil {
					t.Fatal(err)
				}
			}
			target := map[string]string{"outside": twin, "inside": "kept-folder"}[where]
			beforeOutside := snapshot(t, f.outside, true)
			beforeKept := snapshot(t, kept, true)
			e := MakeEngine(OSFS())
			e.hook = func(point string) {
				if point == pointPublished {
					awayAndLink(t, sub, filepath.Join(f.root, "sub-moved-away"), target)
				}
			}

			res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, OnClash: ClashReplace})

			mustDone(t, res)
			if res.WarningCount == 0 {
				t.Fatal("the modes that could not be given are not told")
			}
			sameSnapshot(t, "the folder outside the bound", snapshot(t, f.outside, true), beforeOutside)
			sameSnapshot(t, "the folder the link leads to", snapshot(t, kept, true), beforeKept)
		})
	}
}

// The undo of a merge reaches the folders it undoes by the names that led to them, compared with the identity they had:
// a folder that is a link now is not entered, and the entries the merge put there stay where they are, listed, instead of
// being looked for through the link.
func TestTheUndoOfAMergeNeverGoesThroughAFolderThatBecameALink(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	mustWrite(t, filepath.Join(f.src, "sub", "new.txt"), "a file the destination does not have", 0o644)
	dest := mergeThatFailsAtTheEnd(t, f)
	sub := filepath.Join(dest, "sub")
	lookalike := filepath.Join(dest, "lookalike")
	mustWrite(t, filepath.Join(lookalike, "keep.txt"), "the lookalike folder", 0o644)
	swapped := false
	e := MakeEngine(&afterFS{FS: OSFS(), after: func(oldpath string, newpath string) {
		if newpath != filepath.Join(sub, "new.txt") || swapped {
			return
		}
		swapped = true
		// a second name for the files the merge moved in, in a folder that has the same shape: an undo that went through the
		// link, which the folder it started in follows without leaving itself, would take them for the merge's own files,
		// whose identity they have, and remove them
		mustMkdir(t, filepath.Join(lookalike, "deeper"), 0o755)
		for _, name := range []string{"deeper/b.txt", "new.txt"} {
			if err := os.Link(filepath.Join(sub, name), filepath.Join(lookalike, name)); err != nil {
				t.Error(err)
			}
		}
		awayAndLink(t, sub, filepath.Join(f.root, "sub-moved-away"), "lookalike")
	}})

	res := transfer(t, e, f.src, f.to, false, ClashReplace)

	if !swapped {
		t.Fatal("the swap never happened")
	}
	mustStatus(t, res, StatusFailed, CodeTypeMismatch)
	if got := readFile(t, filepath.Join(lookalike, "deeper", "b.txt")); got != "bravo bravo" {
		t.Fatalf("the undo went through the link and touched the lookalike folder: %q", got)
	}
	if got := readFile(t, filepath.Join(lookalike, "new.txt")); got != "a file the destination does not have" {
		t.Fatalf("the undo went through the link and took a file out of the lookalike folder: %q", got)
	}
	if res.LeftoverCount == 0 {
		t.Fatal("what the merge could not take back is not listed")
	}
}
