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
	"time"
)

func TestCopyOfAFolderKeepsEverything(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.withLocked(t)
	before := snapshot(t, f.src, true)

	res := transfer(t, Local, f.src, f.to, false, "")

	mustDone(t, res)
	if res.Method != MethodCopy || res.Dest != filepath.Join(f.to, "album") {
		t.Fatalf("method %q dest %q", res.Method, res.Dest)
	}
	sameSnapshot(t, "the copy", snapshot(t, res.Dest, true), before)
	sameSnapshot(t, "the source", snapshot(t, f.src, true), before)
	noLeftovers(t, f.to)
	if res.Files != 7 || res.Folders != 5 || res.Links != 6 || res.Bytes != 62+int64(len("kept in a folder that cannot be written")) {
		t.Fatalf("counted %d files, %d folders, %d links, %d bytes", res.Files, res.Folders, res.Links, res.Bytes)
	}
	if res.WarningCount != 0 || res.SkippedCount != 0 || res.LeftoverCount != 0 {
		t.Fatalf("unexpected notes: %+v", res)
	}
}

// A link is an entry of its own: the copy holds the link, with the same text, and nothing of what it points to.
func TestCopyKeepsLinksAsLinksAndNeverReadsTheirTargets(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	res := transfer(t, Local, f.src, f.to, false, "")
	mustDone(t, res)

	for name, target := range map[string]string{
		"link-inside-file":    "notes.md",
		"link-inside-folder":  "sub",
		"link-outside-file":   filepath.Join(f.outside, "secret.txt"),
		"link-outside-folder": filepath.Join(f.outside, "tree"),
		"link-dangling":       "does-not-exist",
	} {
		info, err := os.Lstat(filepath.Join(res.Dest, name))
		if err != nil || info.Mode()&fs.ModeSymlink == 0 {
			t.Fatalf("%s is not a link in the copy: %v %v", name, info, err)
		}
		if got, _ := os.Readlink(filepath.Join(res.Dest, name)); got != target {
			t.Fatalf("%s points to %q, want %q", name, got, target)
		}
	}
	err := filepath.WalkDir(res.Dest, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Name() == "secret.txt" || d.Name() == "deep.txt" {
			t.Errorf("the copy holds %s, which only a link led to", path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(f.outside, "tree", "deep.txt")); err != nil {
		t.Fatal("what a link pointed to was touched")
	}
}

// The entry itself can be a link: it is copied, moved, replaced as a link, and its target is not part of it.
func TestAnEntryThatIsALinkStaysALink(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"copy", "move", "move across volumes", "replace"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			link := filepath.Join(f.from, "shortcut")
			mustLink(t, filepath.Join(f.outside, "tree"), link)
			e := Local
			if how == "move across volumes" {
				e = MakeEngine(volumeFS{FS: OSFS(), roots: []string{f.from, f.to}})
			}
			onClash := ""
			if how == "replace" {
				mustWrite(t, filepath.Join(f.to, "shortcut"), "an older file", 0o644)
				onClash = ClashReplace
			}

			res := transfer(t, e, link, f.to, strings.HasPrefix(how, "move"), onClash)

			mustDone(t, res)
			info, err := os.Lstat(filepath.Join(f.to, "shortcut"))
			if err != nil || info.Mode()&fs.ModeSymlink == 0 {
				t.Fatalf("the destination is not a link: %v %v", info, err)
			}
			if got, _ := os.Readlink(filepath.Join(f.to, "shortcut")); got != filepath.Join(f.outside, "tree") {
				t.Fatalf("the link points to %q", got)
			}
			if _, err := os.Stat(filepath.Join(f.outside, "tree", "deep.txt")); err != nil {
				t.Fatal("the target of the link was touched")
			}
			if strings.HasPrefix(how, "move") {
				if _, err := os.Lstat(link); !errors.Is(err, fs.ErrNotExist) {
					t.Fatal("the source link is still there after a move")
				}
			} else if _, err := os.Lstat(link); err != nil {
				t.Fatal("a copy removed the source link")
			}
			noLeftovers(t, f.to)
		})
	}
}

func TestCopyOfAFileKeepsItsModeAndTimeAndLeavesTheSource(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	src := filepath.Join(f.src, "run.sh")
	res := transfer(t, Local, src, f.to, false, "")
	mustDone(t, res)
	got, err := os.Lstat(filepath.Join(f.to, "run.sh"))
	if err != nil {
		t.Fatal(err)
	}
	if got.Mode().Perm() != 0o755 || !got.ModTime().Equal(frozen) {
		t.Fatalf("mode %v, time %v", got.Mode().Perm(), got.ModTime())
	}
	want := snapshot(t, src, true)
	sameSnapshot(t, "the source", snapshot(t, src, true), want)
	noLeftovers(t, f.to)
}

// A file's mode is the source's, even when the umask of the process would have taken bits off, and a mode that bars the
// owner from writing does not stop the copy.
func TestCopyKeepsAModeThatTheUmaskWouldChange(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	src := filepath.Join(f.from, "open.txt")
	mustWrite(t, src, "world writable", 0o666)
	if res := transfer(t, Local, src, f.to, false, ""); res.Status != StatusDone {
		t.Fatal(res)
	}
	info, _ := os.Lstat(filepath.Join(f.to, "open.txt"))
	if info.Mode().Perm() != 0o666 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}
}

// The limit of 32 MB of the old single-file copy does not apply: the bytes go through a buffer, whatever the size.
func TestCopyOfAFileLargerThanTheOldLimit(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	src := filepath.Join(f.from, "big.bin")
	file, err := os.Create(src)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Truncate(40 << 20); err != nil {
		t.Fatal(err)
	}
	if _, err := file.WriteAt([]byte("tail"), 40<<20-4); err != nil {
		t.Fatal(err)
	}
	file.Close()
	res := transfer(t, Local, src, f.to, false, "")
	mustDone(t, res)
	if res.Bytes != 40<<20 {
		t.Fatalf("copied %d bytes", res.Bytes)
	}
	info, err := os.Stat(filepath.Join(f.to, "big.bin"))
	if err != nil || info.Size() != 40<<20 {
		t.Fatalf("%v %v", info, err)
	}
}

func TestSpecialFilesAreReportedAndNeverRead(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	pipe := filepath.Join(f.src, "sub", "queue")
	if err := syscall.Mkfifo(pipe, 0o644); err != nil {
		t.Skipf("no named pipe here: %v", err)
	}
	// A read of the pipe would wait for a writer for ever: a copy that opens it never returns.
	done := make(chan Result, 1)
	go func() {
		done <- transfer(t, Local, f.src, f.to, false, "")
	}()
	var res Result
	select {
	case res = <-done:
	case <-time.After(time.Minute):
		t.Fatal("the copy is stuck on the pipe")
	}
	mustDone(t, res)
	if res.SkippedCount != 1 || len(res.Skipped) != 1 || res.Skipped[0] != pipe {
		t.Fatalf("skipped %v (%d)", res.Skipped, res.SkippedCount)
	}
	if _, err := os.Lstat(filepath.Join(res.Dest, "sub", "queue")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("the pipe was copied")
	}
	if _, err := os.Lstat(filepath.Join(res.Dest, "sub", "a.txt")); err != nil {
		t.Fatal("the files around the pipe were not copied")
	}

	top := transfer(t, Local, pipe, f.to, false, "")
	mustStatus(t, top, StatusRefused, CodeSpecial)
	if _, err := os.Lstat(filepath.Join(f.to, "queue")); err == nil {
		t.Fatal("a pipe was written at the destination")
	}
}

func TestEveryKindOfSpecialFileIsSpecial(t *testing.T) {
	t.Parallel()
	for name, mode := range map[string]fs.FileMode{
		"socket": fs.ModeSocket, "pipe": fs.ModeNamedPipe, "device": fs.ModeDevice,
		"character device": fs.ModeDevice | fs.ModeCharDevice, "irregular": fs.ModeIrregular,
	} {
		if got := kindOf(mode | 0o644); got != KindSpecial {
			t.Errorf("%s is %q", name, got)
		}
	}
	if kindOf(0o644) != KindFile || kindOf(fs.ModeDir|0o755) != KindFolder || kindOf(fs.ModeSymlink|0o777) != KindLink {
		t.Fatal("a file, a folder or a link is special")
	}
}

// A copy that fails halfway removes what it wrote: the destination is as it was, the source is untouched.
func TestACopyThatFailsInTheMiddleLeavesNothingBehind(t *testing.T) {
	t.Parallel()
	for _, move := range []bool{false, true} {
		name := "copy"
		if move {
			name = "move across volumes"
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			before := snapshot(t, f.src, true)
			beforeTo := snapshot(t, f.to, false)
			e := MakeEngine(&faultFS{
				FS: volumeFS{FS: OSFS(), roots: []string{f.from, f.to}},
				beforeCreate: func(n int, path string) error {
					if n == 3 {
						return syscall.ENOSPC
					}
					return nil
				},
			})

			res := transfer(t, e, f.src, f.to, move, "")

			mustStatus(t, res, StatusFailed, CodeDiskFull)
			sameSnapshot(t, "the source", snapshot(t, f.src, true), before)
			sameSnapshot(t, "the destination", snapshot(t, f.to, false), beforeTo)
			noLeftoversUnder(t, f.to)
		})
	}
}

// The context of the call ends in the middle of a long folder: the copy stops, and the destination is as it was.
func TestACancelledCopyStopsCleanlyAndLeavesNothingBehind(t *testing.T) {
	t.Parallel()
	for _, move := range []bool{false, true} {
		name := "copy"
		if move {
			name = "move across volumes"
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			before := snapshot(t, f.src, true)
			beforeTo := snapshot(t, f.to, false)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			e := MakeEngine(&faultFS{
				FS: volumeFS{FS: OSFS(), roots: []string{f.from, f.to}},
				beforeCreate: func(n int, path string) error {
					if n == 3 {
						cancel()
					}
					return nil
				},
			})

			res := e.Transfer(ctx, Request{Src: f.src, DestDir: f.to, Move: move})

			mustStatus(t, res, StatusCanceled, CodeCanceled)
			sameSnapshot(t, "the source", snapshot(t, f.src, true), before)
			sameSnapshot(t, "the destination", snapshot(t, f.to, false), beforeTo)
			noLeftoversUnder(t, f.to)
		})
	}
}

func TestACallThatStartsCancelledWritesNothing(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	res := Local.Transfer(ctx, Request{Src: f.src, DestDir: f.to})
	mustStatus(t, res, StatusCanceled, CodeCanceled)
	if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
		t.Fatalf("the destination holds %d entries", len(entries))
	}
}

// A source that cannot be read stops the whole entry: no half-copied folder is left under the name.
func TestAnUnreadableFileStopsTheEntry(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root reads everything")
	}
	f := newFixture(t)
	secret := filepath.Join(f.src, "sub", "private.txt")
	mustWrite(t, secret, "closed", 0o000)
	before := snapshot(t, f.to, false)
	res := transfer(t, Local, f.src, f.to, false, "")
	mustStatus(t, res, StatusFailed, CodePermission)
	if res.Path != secret {
		t.Fatalf("the failure is about %q", res.Path)
	}
	sameSnapshot(t, "the destination", snapshot(t, f.to, false), before)
}

func TestTheDestinationMustBeAFolderThatExists(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	file := filepath.Join(f.to, "plain.txt")
	mustWrite(t, file, "x", 0o644)
	mustStatus(t, transfer(t, Local, f.src, filepath.Join(f.to, "nowhere"), false, ""), StatusRefused, CodeDestMissing)
	mustStatus(t, transfer(t, Local, f.src, file, false, ""), StatusRefused, CodeDestNotDir)
	mustStatus(t, transfer(t, Local, f.src, "relative/folder", false, ""), StatusRefused, CodeInvalid)
	mustStatus(t, transfer(t, Local, "relative/entry", f.to, false, ""), StatusRefused, CodeInvalid)
	mustStatus(t, transfer(t, Local, filepath.Join(f.from, "gone"), f.to, false, ""), StatusRefused, CodeMissing)
	mustStatus(t, transfer(t, Local, string(filepath.Separator), f.to, false, ""), StatusRefused, CodeInvalid)
	mustStatus(t, transfer(t, Local, f.src, f.to, false, "overwrite"), StatusRefused, CodeInvalid)
}

// A destination that is a link to a folder is written through to the real folder.
func TestADestinationThatIsALinkToAFolder(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	door := filepath.Join(f.root, "door")
	mustLink(t, f.to, door)
	res := transfer(t, Local, filepath.Join(f.src, "run.sh"), door, false, "")
	mustDone(t, res)
	if res.Dest != filepath.Join(f.to, "run.sh") {
		t.Fatalf("written at %q", res.Dest)
	}
}
