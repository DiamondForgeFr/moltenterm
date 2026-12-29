// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"os"
	"path/filepath"
	"testing"
)

// Replace merges a folder into the folder that holds its name. When that folder holds the entry itself the merge writes
// into the source, and a move then removes what it wrote: replace is refused, by the identity of the folders, for a copy
// as well as a move (review of #2899, finding 2).

// holdsItsSource makes the case: the entry d/X/sub/X lies inside d/X, which is the folder that holds the name X at d.
// Two of its files have the same size and time and different contents.
func holdsItsSource(t *testing.T) (root string, src string, dest string) {
	t.Helper()
	root = newRoot(t)
	dest = filepath.Join(root, "d")
	src = filepath.Join(dest, "X", "sub", "X")
	mustWrite(t, filepath.Join(src, "f"), "AAAAA", 0o644)
	mustWrite(t, filepath.Join(src, "sub", "X", "f"), "BBBBB", 0o644)
	freeze(t, src)
	return root, src, dest
}

func TestReplaceIsRefusedWhenTheFolderThatHoldsTheNameHoldsTheSource(t *testing.T) {
	t.Parallel()
	for _, move := range []bool{false, true} {
		name := "copy"
		if move {
			name = "move"
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			root, src, dest := holdsItsSource(t)
			before := snapshot(t, dest, true)

			res := transfer(t, Local, src, dest, move, ClashReplace)

			mustStatus(t, res, StatusRefused, CodeHoldsSource)
			sameSnapshot(t, "the folders", snapshot(t, dest, true), before)
			noLeftoversUnder(t, root)
		})
	}
}

// The same folder reached through a link, or through a link in the path of the entry, is the same folder.
func TestTheFolderThatHoldsTheSourceIsFoundThroughALink(t *testing.T) {
	t.Parallel()
	root, _, dest := holdsItsSource(t)
	way := filepath.Join(root, "way")
	mustLink(t, filepath.Join(dest, "X", "sub"), way)
	before := snapshot(t, dest, true)

	// the entry named through a link to the folder it lies in
	res := transfer(t, Local, filepath.Join(way, "X"), dest, true, ClashReplace)

	mustStatus(t, res, StatusRefused, CodeHoldsSource)
	sameSnapshot(t, "the folders", snapshot(t, dest, true), before)
}

// The check says so, with its own code, and the other answers still work: keep both and skip never write into the source.
func TestTheCheckSaysThatTheFolderHoldsTheSource(t *testing.T) {
	t.Parallel()
	root, src, dest := holdsItsSource(t)

	check := Local.Check(t.Context(), CheckRequest{Srcs: []string{src}, DestDir: dest, Move: true})

	entry := check.Entries[0]
	if !entry.Clash || entry.ReplaceCode != CodeHoldsSource || entry.ReplaceMerges {
		t.Fatalf("%+v", entry)
	}
	if entry.KeepName != "X (2)" {
		t.Fatalf("keep both would use %q", entry.KeepName)
	}

	kept := transfer(t, Local, src, dest, false, ClashKeepBoth)
	mustDone(t, kept)
	if readFile(t, filepath.Join(dest, "X (2)", "f")) != "AAAAA" || readFile(t, filepath.Join(src, "f")) != "AAAAA" {
		t.Fatal("keep both did not copy the entry whole")
	}
	skipped := transfer(t, Local, src, dest, true, ClashSkip)
	mustStatus(t, skipped, StatusSkipped, "")
	if !present(filepath.Join(src, "sub", "X", "f")) {
		t.Fatal("a skipped move touched its source")
	}
	noLeftoversUnder(t, root)
}

// A folder that merely lies beside the folder that holds the name is merged as it always was.
func TestReplaceStillMergesAFolderThatIsNotInsideTheDestination(t *testing.T) {
	t.Parallel()
	root := newRoot(t)
	src := filepath.Join(root, "from", "X")
	dest := filepath.Join(root, "d")
	mustWrite(t, filepath.Join(src, "f"), "new", 0o644)
	mustWrite(t, filepath.Join(dest, "X", "g"), "kept", 0o644)

	res := transfer(t, Local, src, dest, true, ClashReplace)

	mustDone(t, res)
	if !res.Merged || readFile(t, filepath.Join(dest, "X", "f")) != "new" || readFile(t, filepath.Join(dest, "X", "g")) != "kept" {
		t.Fatalf("%+v", res)
	}
	if _, err := os.Lstat(src); err == nil {
		t.Fatal("the source of the move is still there")
	}
}
