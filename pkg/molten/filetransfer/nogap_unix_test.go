// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// A merge swaps a file or a link of the destination for the one of the entry. The name holds a version at every moment:
// the old one is backed up as what it is (a second hard link, a second link, or a copy on a volume without hard links),
// and the new one is renamed over the name (review of #2899, finding 6).

// a destination whose merge reaches the swap of the watched name, and fails after it, for the tests of the undo
func mergeWatching(t *testing.T, f *fixture, how string) (dest string, watched string) {
	t.Helper()
	dest = mergeThatFailsAtTheEnd(t, f)
	watched = filepath.Join(dest, "notes.md")
	if how == "link" {
		watched = filepath.Join(dest, "link-inside-file")
		mustLink(t, "only-here.txt", watched)
	}
	return dest, watched
}

func watchingFS(t *testing.T, how string, watched string, gaps *int, seen *int) *faultFS {
	t.Helper()
	fault := &faultFS{FS: OSFS()}
	fault.beforeRename = func(oldpath string, newpath string) error {
		if _, err := os.Lstat(watched); err != nil {
			*gaps++
		}
		if newpath == watched && strings.Contains(oldpath, stagePrefix) {
			*seen++
		}
		return nil
	}
	fault.beforeRemove = func(path string) error {
		if path == watched {
			*gaps++
		}
		return nil
	}
	if how == "no hard links" {
		fault.beforeLink = func(oldpath string, newpath string) error { return syscall.EPERM }
	}
	return fault
}

func TestAMergeLeavesNoVersionlessMomentForAFileALinkOrAVolumeWithoutHardLinks(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"file", "link", "no hard links"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			dest := existingAlbum(t, f)
			watched := filepath.Join(dest, "notes.md")
			if how == "link" {
				watched = filepath.Join(dest, "link-inside-file")
				mustLink(t, "only-here.txt", watched)
			}
			gaps, seen := 0, 0

			res := transfer(t, MakeEngine(watchingFS(t, how, watched, &gaps, &seen)), f.src, f.to, false, ClashReplace)

			mustDone(t, res)
			if seen == 0 {
				t.Fatal("the swap of the watched name was never observed")
			}
			if gaps != 0 {
				t.Fatalf("%s held no version at %d moments of the merge (%s)", watched, gaps, how)
			}
			noLeftoversUnder(t, f.to)
		})
	}
}

// What a merge that fails puts back is what was there: the same link, the same file with its time, whichever way the old
// version was kept.
func TestAMergeThatFailsPutsBackALinkAndAFileWhateverWayTheyWereKept(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"file", "link", "no hard links"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			dest, watched := mergeWatching(t, f, how)
			before := snapshot(t, dest, true)
			gaps, seen := 0, 0

			res := transfer(t, MakeEngine(watchingFS(t, how, watched, &gaps, &seen)), f.src, f.to, false, ClashReplace)

			mustStatus(t, res, StatusFailed, CodeTypeMismatch)
			if seen == 0 {
				t.Fatal("the swap of the watched name was never observed")
			}
			if gaps != 0 {
				t.Fatalf("%s held no version at %d moments (%s)", watched, gaps, how)
			}
			sameSnapshot(t, "the destination", snapshot(t, dest, true), before)
			noLeftoversUnder(t, f.to)
		})
	}
}

// A special file of the destination cannot be backed up as a link or a copy: it is moved aside, and the same walk puts it
// back. The name is empty for that moment alone, which is told in the limits of the call.
func TestAMergePutsBackASpecialFileItMovedAside(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	dest := mergeThatFailsAtTheEnd(t, f)
	pipe := filepath.Join(dest, "notes.md")
	if err := os.Remove(pipe); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(pipe, 0o600); err != nil {
		t.Skipf("no pipes here: %v", err)
	}
	before := snapshot(t, dest, true)

	res := transfer(t, Local, f.src, f.to, false, ClashReplace)

	mustStatus(t, res, StatusFailed, CodeTypeMismatch)
	sameSnapshot(t, "the destination", snapshot(t, dest, true), before)
	noLeftoversUnder(t, f.to)
}
