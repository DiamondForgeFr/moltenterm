// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"testing"
	"time"
)

// Entries of one operation that are sent at the same time are planned before any of them is published, so what the plan
// finds says nothing about the others' work: the lock orders their publications, and what the operation wrote is looked
// up and recorded under it (review of #2899, third round, findings A and C3).

// holdTheFirstUntilTheSecondWaits makes the first entry that takes the lock wait inside it until another entry is
// waiting for that lock, so that both were planned while the name still held the file that was there before. Closing
// ended tells the first one that the second ended without waiting, which only a wrong run does.
//
// The first entry then stops again once it has given up the lock and before it ends, until the second entry has ended: the
// second one takes the lock at that moment and finds what the first one wrote only if it was recorded under the lock, not
// when the first entry returns.
func holdTheFirstUntilTheSecondWaits(t *testing.T) (hook func(point string), locked <-chan struct{}, ended chan struct{}) {
	t.Helper()
	lockedCh := make(chan struct{})
	waiting := make(chan struct{})
	ended = make(chan struct{})
	var lockedOnce, waitingOnce, releasedOnce sync.Once
	hook = func(point string) {
		switch point {
		case pointLocked:
			first := false
			lockedOnce.Do(func() {
				first = true
				close(lockedCh)
			})
			if !first {
				return
			}
			select {
			case <-waiting:
			case <-ended:
				t.Error("the second entry ended without waiting for the lock the first one held")
			case <-time.After(generous):
				t.Error("the second entry never waited for the lock")
			}
		case pointWaiting:
			waitingOnce.Do(func() { close(waiting) })
		case pointReleased:
			releasedOnce.Do(func() {
				select {
				case <-ended:
				case <-time.After(generous):
					t.Error("the second entry never ended while the first one had given up the lock")
				}
			})
		}
	}
	return hook, lockedCh, ended
}

func TestTwoEntriesOfOneOperationSentAtOnceNeverReplaceEachOther(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"file", "folder"} {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()
			root := newRoot(t)
			a := filepath.Join(root, "one", "A")
			b := filepath.Join(root, "two", "A")
			dest := filepath.Join(root, "dest")
			taken := filepath.Join(dest, "A")
			if kind == "file" {
				mustWrite(t, a, "the first", 0o644)
				mustWrite(t, b, "the second", 0o644)
				mustWrite(t, taken, "the one that was there", 0o644)
			} else {
				mustWrite(t, filepath.Join(a, "first.txt"), "the first", 0o644)
				mustWrite(t, filepath.Join(b, "second.txt"), "the second", 0o644)
				mustWrite(t, filepath.Join(taken, "old.txt"), "the one that was there", 0o644)
			}
			hook, locked, ended := holdTheFirstUntilTheSecondWaits(t)
			e := MakeEngine(OSFS())
			e.hook = hook
			request := func(src string) Request {
				return Request{Src: src, DestDir: dest, Move: true, OnClash: ClashReplace, Op: "paste"}
			}
			first := make(chan Result, 1)
			go func() { first <- e.Transfer(context.Background(), request(a)) }()
			select {
			case <-locked:
			case <-time.After(generous):
				t.Fatal("the first entry never took the lock")
			}

			second := e.Transfer(context.Background(), request(b))
			close(ended)
			r1 := <-first

			mustDone(t, r1)
			mustStatus(t, second, StatusClash, CodeSameOperation)
			if second.Path != taken {
				t.Fatalf("the clash is about %q", second.Path)
			}
			if kind == "file" {
				if got := readFile(t, taken); got != "the first" {
					t.Fatalf("the second entry replaced the first one, whose source a move removed: %q", got)
				}
				if got := readFile(t, b); got != "the second" {
					t.Fatalf("the second source is %q", got)
				}
			} else {
				if got := readFile(t, filepath.Join(taken, "first.txt")); got != "the first" {
					t.Fatalf("the work of the first entry is %q", got)
				}
				if !present(filepath.Join(taken, "old.txt")) || present(filepath.Join(taken, "second.txt")) {
					t.Fatal("the second entry was merged into the first one's work")
				}
				if got := readFile(t, filepath.Join(b, "second.txt")); got != "the second" {
					t.Fatalf("the second source is %q", got)
				}
			}
			if present(a) {
				t.Fatal("the first move left its source")
			}
			noLeftoversUnder(t, root)
		})
	}
}

// A move on one volume is one rename that takes a free name: it is done under the lock of that name and recorded before
// the lock is released, so an entry of the same operation that replaces the name next finds it written.
func TestAMoveThatRenamedIsRecordedBeforeAnotherEntryOfTheOperationCanReplaceIt(t *testing.T) {
	t.Parallel()
	root := newRoot(t)
	a := filepath.Join(root, "one", "A.txt")
	b := filepath.Join(root, "two", "A.txt")
	dest := filepath.Join(root, "dest")
	taken := filepath.Join(dest, "A.txt")
	mustWrite(t, a, "the first", 0o644)
	mustWrite(t, b, "the second", 0o644)
	mustMkdir(t, dest, 0o755)

	waiting := make(chan struct{})
	ended := make(chan struct{})
	var waitingOnce, startOnce, releasedOnce sync.Once
	var e *Engine
	second := make(chan Result, 1)
	e = MakeEngine(&afterFS{FS: OSFS(), after: func(oldpath string, newpath string) {
		if newpath != taken {
			return
		}
		startOnce.Do(func() {
			// the first move is done and still holds the lock: the second entry is planned now, finds the name taken by a
			// file that is not recorded yet, and has to wait for the lock
			go func() {
				second <- e.Transfer(context.Background(), Request{Src: b, DestDir: dest, Move: true, OnClash: ClashReplace, Op: "paste"})
				close(ended)
			}()
			select {
			case <-waiting:
			case <-ended:
				t.Error("the second entry ended without waiting for the first move")
			case <-time.After(generous):
				t.Error("the second entry never waited")
			}
		})
	}})
	e.hook = func(point string) {
		switch point {
		case pointWaiting:
			waitingOnce.Do(func() { close(waiting) })
		case pointReleased:
			// the first move gave the lock up and has not ended: the second entry takes the lock now, and finds the name
			// recorded only if the move recorded it under the lock
			releasedOnce.Do(func() {
				select {
				case <-ended:
				case <-time.After(generous):
					t.Error("the second entry never ended while the first move had given up the lock")
				}
			})
		}
	}

	first := e.Transfer(context.Background(), Request{Src: a, DestDir: dest, Move: true, OnClash: ClashReplace, Op: "paste"})

	mustDone(t, first)
	var res2 Result
	select {
	case res2 = <-second:
	case <-time.After(generous):
		t.Fatal("the second entry never ended")
	}
	mustStatus(t, res2, StatusClash, CodeSameOperation)
	if got := readFile(t, taken); got != "the first" {
		t.Fatalf("the second entry replaced the first one: %q", got)
	}
	if got := readFile(t, b); got != "the second" {
		t.Fatalf("the second source is %q", got)
	}
}

// What the folding of two names says is only that they may be the same file: the file that holds the name now must be the
// very file the operation wrote under one of them. The folding alone would take the old README.md for the work of the entry
// that wrote Readme.md on a volume that keeps them apart, whatever the volume of the test does.
func TestAFileIsTheOperationsWorkOnlyWhenItIsTheFileTheOperationWrote(t *testing.T) {
	t.Parallel()
	root := newRoot(t)
	written := filepath.Join(root, "Readme.md")
	elder := filepath.Join(root, "other.md")
	mustWrite(t, written, "written by the operation", 0o644)
	mustWrite(t, elder, "there before the operation", 0o644)
	writtenInfo, err := os.Lstat(written)
	if err != nil {
		t.Fatal(err)
	}
	elderInfo, err := os.Lstat(elder)
	if err != nil {
		t.Fatal(err)
	}
	e := MakeEngine(OSFS())
	e.ops.record("paste", written)
	asked := filepath.Join(root, "README.md")

	if e.heldByOp("paste", asked, elderInfo) {
		t.Fatal("a file that is not the one the operation wrote was taken for its work")
	}
	if !e.heldByOp("paste", asked, writtenInfo) {
		t.Fatal("the file the operation wrote was not recognised under another case of its name")
	}
	if e.heldByOp("another", asked, writtenInfo) || e.heldByOp("", asked, writtenInfo) {
		t.Fatal("the work of an operation was taken for the work of another, or of none")
	}
}

// Two names are the same name when the destination reaches the same file by both, not when they fold alike: Readme.md and
// README.md are one file on a volume that does not tell the cases apart and two on one that does, and the second entry may
// replace the old README.md there, which no entry of the operation wrote.
func TestTheOperationJudgesNamesAsTheVolumeDoes(t *testing.T) {
	t.Parallel()
	root := newRoot(t)
	mustWrite(t, filepath.Join(root, "probe"), "p", 0o644)
	oneFile := present(filepath.Join(root, "PROBE"))
	dest := filepath.Join(root, "dest")
	a := filepath.Join(root, "one", "Readme.md")
	b := filepath.Join(root, "two", "README.md")
	mustWrite(t, a, "the first readme", 0o644)
	mustWrite(t, b, "the second readme", 0o644)
	mustWrite(t, filepath.Join(dest, "README.md"), "the readme that was there", 0o644)
	e := MakeEngine(OSFS())

	mustDone(t, e.Transfer(t.Context(), Request{Src: a, DestDir: dest, OnClash: ClashReplace, Op: "paste"}))
	res := e.Transfer(t.Context(), Request{Src: b, DestDir: dest, OnClash: ClashReplace, Op: "paste"})

	if oneFile {
		mustStatus(t, res, StatusClash, CodeSameOperation)
		if got := readFile(t, filepath.Join(dest, "README.md")); got != "the first readme" {
			t.Fatalf("the second entry replaced the first one's work: %q", got)
		}
		return
	}
	mustDone(t, res)
	if got := readFile(t, filepath.Join(dest, "README.md")); got != "the second readme" {
		t.Fatalf("README.md holds %q", got)
	}
	if got := readFile(t, filepath.Join(dest, "Readme.md")); got != "the first readme" {
		t.Fatalf("the first entry's own file holds %q", got)
	}
}

// Full case folding takes "straße" and "strasse" for one name; most volumes keep them apart, and then the old "strasse"
// is no entry's work: the operation's second entry replaces it and leaves "straße" alone.
func TestTwoNamesThatOnlyFoldAlikeAreTwoFilesWhereTheVolumeKeepsThemApart(t *testing.T) {
	t.Parallel()
	root := newRoot(t)
	mustWrite(t, filepath.Join(root, "probe", "stra\u00dfe"), "p", 0o644)
	if present(filepath.Join(root, "probe", "strasse")) {
		t.Skip("this volume takes them for one name")
	}
	dest := filepath.Join(root, "dest")
	a := filepath.Join(root, "one", "stra\u00dfe")
	b := filepath.Join(root, "two", "strasse")
	mustWrite(t, a, "the first", 0o644)
	mustWrite(t, b, "the second", 0o644)
	mustWrite(t, filepath.Join(dest, "strasse"), "the one that was there", 0o644)
	e := MakeEngine(OSFS())

	mustDone(t, e.Transfer(t.Context(), Request{Src: a, DestDir: dest, OnClash: ClashReplace, Op: "paste"}))
	mustDone(t, e.Transfer(t.Context(), Request{Src: b, DestDir: dest, OnClash: ClashReplace, Op: "paste"}))

	if got := readFile(t, filepath.Join(dest, "strasse")); got != "the second" {
		t.Fatalf("strasse holds %q", got)
	}
	if got := readFile(t, filepath.Join(dest, "stra\u00dfe")); got != "the first" {
		t.Fatalf("straße holds %q", got)
	}
}

// An entry that waits for the lock of a name and is cancelled ends cancelled, leaves no staging copy and keeps its source.
func TestACancelWhileWaitingForTheLockEndsTheEntryAndLeavesNothing(t *testing.T) {
	t.Parallel()
	root := newRoot(t)
	a := filepath.Join(root, "one", "A")
	b := filepath.Join(root, "two", "A")
	dest := filepath.Join(root, "dest")
	mustWrite(t, filepath.Join(a, "x.txt"), "x", 0o644)
	mustWrite(t, filepath.Join(b, "y.txt"), "y", 0o644)
	mustMkdir(t, filepath.Join(dest, "A"), 0o755)

	locked := make(chan struct{})
	waiting := make(chan struct{})
	release := make(chan struct{})
	var lockedOnce, waitingOnce sync.Once
	e := MakeEngine(OSFS())
	e.hook = func(point string) {
		switch point {
		case pointLocked:
			first := false
			lockedOnce.Do(func() {
				first = true
				close(locked)
			})
			if first {
				<-release
			}
		case pointWaiting:
			waitingOnce.Do(func() { close(waiting) })
		}
	}
	first := make(chan Result, 1)
	go func() {
		first <- e.Transfer(context.Background(), Request{Src: a, DestDir: dest, Move: true, OnClash: ClashReplace})
	}()
	<-locked
	ctx, cancel := context.WithCancel(t.Context())
	second := make(chan Result, 1)
	go func() {
		second <- e.Transfer(ctx, Request{Src: b, DestDir: dest, Move: true, OnClash: ClashReplace})
	}()
	select {
	case <-waiting:
	case <-time.After(generous):
		t.Fatal("the second entry never waited")
	}
	cancel()
	var r2 Result
	select {
	case r2 = <-second:
	case <-time.After(generous):
		t.Fatal("a cancelled entry kept waiting for the lock")
	}
	close(release)
	mustDone(t, <-first)

	mustStatus(t, r2, StatusCanceled, CodeCanceled)
	if got := readFile(t, filepath.Join(b, "y.txt")); got != "y" {
		t.Fatalf("the cancelled move lost its source: %q", got)
	}
	noLeftovers(t, dest)
}

// A cancel while a merge holds the lock, on a volume without hard links: the old version of a file is copied aside through
// the context, so the merge stops and puts everything back. The destination and the source are as they were.
func TestACancelDuringAMergeThatCopiesTheOldVersionAsidePutsEverythingBack(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := existingAlbum(t, f)
	before := snapshot(t, dest, false)
	beforeSrc := snapshot(t, f.src, true)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	e := MakeEngine(&faultFS{FS: OSFS(), beforeLink: func(oldpath string, newpath string) error { return syscall.EPERM }})
	e.hook = func(point string) {
		if point == pointLocked {
			cancel()
		}
	}

	res := e.Transfer(ctx, Request{Src: f.src, DestDir: f.to, Move: true, OnClash: ClashReplace})

	mustStatus(t, res, StatusCanceled, CodeCanceled)
	sameSnapshot(t, "the destination", snapshot(t, dest, false), before)
	sameSnapshot(t, "the source", snapshot(t, f.src, true), beforeSrc)
	noLeftoversUnder(t, f.to)
}
