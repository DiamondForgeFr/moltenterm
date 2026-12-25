// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"context"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// Two operations into the same destination folder never run their publications at once, and the undo of a merge that
// fails takes out only what that merge put there (review of #2899, finding 1).

// The second operation merges its file into the folder the first one moved in, removes its source, and then the first one
// fails and takes its folder back out: without the lock, the file of the second operation was deleted with it.
func TestTwoOperationsIntoOneFolderWaitForEachOther(t *testing.T) {
	t.Parallel()
	root := newRoot(t)
	src1 := filepath.Join(root, "from1", "A")
	src2 := filepath.Join(root, "from2", "A")
	dest := filepath.Join(root, "D")
	mustWrite(t, filepath.Join(src1, "new", "x.txt"), "x of the first", 0o644)
	mustWrite(t, filepath.Join(src1, "zz"), "a file where the destination has a folder", 0o644)
	mustWrite(t, filepath.Join(src2, "new", "y.txt"), "the only copy of y", 0o644)
	mustMkdir(t, filepath.Join(dest, "A", "zz"), 0o755)

	waiting := make(chan struct{}, 1)
	second := make(chan Result, 1)
	e2 := MakeEngine(OSFS())
	e2.hook = func(point string) {
		if point == pointWaiting {
			select {
			case waiting <- struct{}{}:
			default:
			}
		}
	}
	started := false
	e1 := MakeEngine(&afterFS{FS: OSFS(), after: func(oldpath string, newpath string) {
		if newpath != filepath.Join(dest, "A", "new") || started {
			return
		}
		started = true
		go func() {
			second <- e2.Transfer(context.Background(), Request{Src: src2, DestDir: dest, Move: true, OnClash: ClashReplace})
		}()
		// The first operation is half way through its merge. The second one waits for the lock, which is the rule; one
		// that runs to its end meanwhile merged into a folder that the first one is about to take out again.
		select {
		case <-waiting:
		case res := <-second:
			second <- res
			t.Error("the second operation ran to its end while the first one was half way through its merge")
		case <-time.After(generous):
			t.Error("the second operation neither waited nor finished")
		}
	}})

	first := transfer(t, e1, src1, dest, false, ClashReplace)

	if !started {
		t.Fatal("the second operation never started")
	}
	mustStatus(t, first, StatusFailed, CodeTypeMismatch)
	var res2 Result
	select {
	case res2 = <-second:
	case <-time.After(generous):
		t.Fatal("the second operation never ended")
	}
	mustDone(t, res2)
	if got := readFile(t, filepath.Join(dest, "A", "new", "y.txt")); got != "the only copy of y" {
		t.Fatalf("the file of the second operation is %q", got)
	}
	if present(filepath.Join(dest, "A", "new", "x.txt")) {
		t.Fatal("the first operation left a file behind after it failed")
	}
	if present(src2) {
		t.Fatal("the move of the second operation left its source")
	}
	noLeftoversUnder(t, root)
}

// A lock excludes the locks of the paths above and below it, whatever the case or the Unicode form of the names, and none
// other.
func TestALockExcludesTheLocksAboveAndBelowIt(t *testing.T) {
	t.Parallel()
	l := makePathLocks()
	held := foldPath("/d/A")
	if _, ok := l.tryHold(held); !ok {
		t.Fatal("a free path was refused")
	}
	for path, excluded := range map[string]bool{
		"/d/A":            true,
		"/d/A/new":        true,
		"/d/A/new/deeper": true,
		"/d":              true,
		"/d/a":            true,
		"/D/a/NEW":        true,
		"/d/B":            false,
		"/d/AB":           false,
		"/d/Another":      false,
		"/e":              false,
	} {
		_, ok := l.tryHold(foldPath(path))
		if ok == excluded {
			t.Errorf("%s: free %v, want %v", path, ok, !excluded)
		}
		if ok {
			l.release(foldPath(path))
		}
	}
	l.release(held)
	// the same name in two Unicode forms is one name
	composed, decomposed := "/d/caf\u00e9", "/d/cafe\u0301/inside"
	if _, ok := l.tryHold(foldPath(composed)); !ok {
		t.Fatal("a free path was refused")
	}
	if _, ok := l.tryHold(foldPath(decomposed)); ok {
		t.Fatal("two forms of one name did not exclude each other")
	}
}

// An operation takes one lock, whole, and holds nothing while it waits: a crowd of them on paths that overlap in every
// way all finish.
func TestOperationsThatTakeOneLockEachNeverWaitForEachOther(t *testing.T) {
	t.Parallel()
	l := makePathLocks()
	paths := []string{"/d", "/d/A", "/d/A/new", "/d/B", "/d/A/new/x"}
	ctx, cancel := context.WithTimeout(t.Context(), generous)
	defer cancel()
	var wg sync.WaitGroup
	for worker := 0; worker < 8; worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rng := rand.New(rand.NewSource(int64(worker)))
			for i := 0; i < 100; i++ {
				release, err := l.acquire(ctx, paths[rng.Intn(len(paths))], nil)
				if err != nil {
					t.Errorf("worker %d: %v", worker, err)
					return
				}
				release()
			}
		}()
	}
	wg.Wait()
}

// mergeThatFailsAtTheEnd is the merge of the fixture's album into the existing one, with a file of the entry where the
// destination has a folder, so that it fails after it moved things in and swapped files. It returns the destination.
func mergeThatFailsAtTheEnd(t *testing.T, f *fixture) string {
	t.Helper()
	dest := existingAlbum(t, f)
	mustWrite(t, filepath.Join(f.src, "zz-file"), "a file where the destination has a folder", 0o644)
	mustWrite(t, filepath.Join(dest, "zz-file", "inside.txt"), "kept", 0o644)
	freeze(t, f.src)
	return dest
}

// The undo takes out of a folder it moved in what the merge put there, and nothing that someone wrote into it since: the
// folder stays with it, listed.
func TestTheUndoOfAMergeKeepsWhatSomeoneWroteIntoAFolderItMovedIn(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := mergeThatFailsAtTheEnd(t, f)
	before := snapshot(t, dest, false)
	foreign := filepath.Join(dest, "empty-folder", "written-by-the-developer.txt")
	e := MakeEngine(&afterFS{FS: OSFS(), after: func(oldpath string, newpath string) {
		if newpath == filepath.Join(dest, "empty-folder") {
			mustWrite(t, foreign, "the developer's own file", 0o644)
		}
	}})

	res := transfer(t, e, f.src, f.to, false, ClashReplace)

	mustStatus(t, res, StatusFailed, CodeTypeMismatch)
	if got := readFile(t, foreign); got != "the developer's own file" {
		t.Fatalf("the undo took the developer's file: %q", got)
	}
	if res.LeftoverCount != 1 || len(res.Leftovers) != 1 || res.Leftovers[0] != filepath.Join(dest, "empty-folder") {
		t.Fatalf("the folder that stays is not listed: %v (%d)", res.Leftovers, res.LeftoverCount)
	}
	after := snapshot(t, dest, false)
	delete(after, "empty-folder")
	delete(after, "empty-folder/written-by-the-developer.txt")
	sameSnapshot(t, "the rest of the destination", after, before)
	noLeftovers(t, f.to)
}

// A file that the developer saved over one the merge moved in is another file even when it has the same name, the same
// size and the same time: only its identity tells it from the one that came in.
func TestTheUndoOfAMergeKeepsAFileThatReplacedOneItMovedIn(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := mergeThatFailsAtTheEnd(t, f)
	script := filepath.Join(dest, "run.sh")
	e := MakeEngine(&afterFS{FS: OSFS(), after: func(oldpath string, newpath string) {
		if newpath != script {
			return
		}
		tmp := filepath.Join(dest, ".saved-by-the-editor")
		mustWrite(t, tmp, "saved by developer", 0o755)
		if err := os.Chtimes(tmp, frozen, frozen); err != nil {
			t.Error(err)
		}
		if err := os.Rename(tmp, script); err != nil {
			t.Error(err)
		}
	}})

	res := transfer(t, e, f.src, f.to, false, ClashReplace)

	mustStatus(t, res, StatusFailed, CodeTypeMismatch)
	if got := readFile(t, script); got != "saved by developer" {
		t.Fatalf("the undo took the file that was saved over the one it moved in: %q", got)
	}
	if res.LeftoverCount != 1 || res.Leftovers[0] != script {
		t.Fatalf("the file that stays is not listed: %v (%d)", res.Leftovers, res.LeftoverCount)
	}
}

// A file of the merge that was written to since is not the file the merge moved in: it stays, listed.
func TestTheUndoOfAMergeKeepsAFileThatWasChangedSinceItCameIn(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := mergeThatFailsAtTheEnd(t, f)
	edited := filepath.Join(dest, "run.sh")
	later := frozen.Add(48 * time.Hour)
	e := MakeEngine(&afterFS{FS: OSFS(), after: func(oldpath string, newpath string) {
		if newpath == edited {
			if err := os.Chtimes(edited, later, later); err != nil {
				t.Error(err)
			}
		}
	}})

	res := transfer(t, e, f.src, f.to, false, ClashReplace)

	mustStatus(t, res, StatusFailed, CodeTypeMismatch)
	if !present(edited) {
		t.Fatal("the undo removed a file that is not the one the merge moved in")
	}
	if res.LeftoverCount != 1 || res.Leftovers[0] != edited {
		t.Fatalf("the file that stays is not listed: %v (%d)", res.Leftovers, res.LeftoverCount)
	}
}

// The old version of a file goes back only while the name holds the file the merge put there: when the developer saved
// over it, their file stays and the old version stays beside it, listed.
func TestTheUndoOfAMergeKeepsWhatWasSavedOverASwappedFile(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := mergeThatFailsAtTheEnd(t, f)
	notes := filepath.Join(dest, "notes.md")
	e := MakeEngine(&afterFS{FS: OSFS(), after: func(oldpath string, newpath string) {
		if newpath == notes && strings.Contains(oldpath, stagePrefix) {
			// an editor saves by writing a new file and renaming it over the name
			tmp := filepath.Join(dest, ".saved-by-the-editor")
			mustWrite(t, tmp, "saved by the developer", 0o644)
			if err := os.Rename(tmp, notes); err != nil {
				t.Error(err)
			}
		}
	}})

	res := transfer(t, e, f.src, f.to, false, ClashReplace)

	mustStatus(t, res, StatusFailed, CodeTypeMismatch)
	if got := readFile(t, notes); got != "saved by the developer" {
		t.Fatalf("the undo put the old version over the developer's file: %q", got)
	}
	if res.LeftoverCount != 1 || !strings.HasPrefix(filepath.Base(res.Leftovers[0]), backupPrefix) {
		t.Fatalf("the old version that stays is not listed: %v (%d)", res.Leftovers, res.LeftoverCount)
	}
	if got := readFile(t, res.Leftovers[0]); got != "older notes" {
		t.Fatalf("the old version is %q", got)
	}
}

// With nothing else in the way the same merge is undone whole, as before.
func TestTheUndoOfAMergeThatNobodyDisturbedPutsEverythingBack(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := mergeThatFailsAtTheEnd(t, f)
	before := snapshot(t, dest, true)

	res := transfer(t, Local, f.src, f.to, false, ClashReplace)

	mustStatus(t, res, StatusFailed, CodeTypeMismatch)
	if res.LeftoverCount != 0 {
		t.Fatalf("leftovers %v", res.Leftovers)
	}
	sameSnapshot(t, "the destination", snapshot(t, dest, true), before)
	noLeftoversUnder(t, f.to)
}
