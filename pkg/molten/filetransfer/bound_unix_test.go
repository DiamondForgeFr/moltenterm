// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

// The caller's guard (the project's bound) decides on the destination folder as the engine resolved it, before the entry
// is planned and again just before it is published, and the publication goes only to the folder that was planned (review
// of #2899, finding 7). A folder that holds a mounted volume is refused before anything is written.

// recordingGuard remembers the folders it was asked about and answers "" until its answers run out.
type recordingGuard struct {
	mu      sync.Mutex
	asked   []string
	answers []string
}

func (g *recordingGuard) guard(destReal string) (string, string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	n := len(g.asked)
	g.asked = append(g.asked, destReal)
	if n < len(g.answers) && g.answers[n] != "" {
		return g.answers[n], "the guard said " + g.answers[n]
	}
	return "", ""
}

func (g *recordingGuard) calls() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]string(nil), g.asked...)
}

func TestTheGuardIsAskedAboutTheResolvedFolderBeforeAndJustBeforeThePublish(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"copy", "move on one volume", "move across volumes"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			way := filepath.Join(f.root, "way")
			mustLink(t, f.to, way)
			g := &recordingGuard{}
			e := Local
			if how == "move across volumes" {
				e = otherVolume(f)
			}

			res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: way, Move: how != "copy", Guard: g.guard})

			mustDone(t, res)
			asked := g.calls()
			if len(asked) < 2 {
				t.Fatalf("the guard was asked %d times", len(asked))
			}
			for _, destReal := range asked {
				if destReal != f.to {
					t.Fatalf("the guard was asked about %q, not the folder the entry went to, %q", destReal, f.to)
				}
			}
			if res.Dest != filepath.Join(f.to, "album") {
				t.Fatalf("the entry went to %q", res.Dest)
			}
		})
	}
}

func TestAGuardThatRefusesBeforeThePlanWritesNothing(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	before := snapshot(t, f.from, true)
	g := &recordingGuard{answers: []string{CodeOutside}}

	for _, move := range []bool{false, true} {
		res := Local.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, Move: move, Guard: g.guard})
		mustStatus(t, res, StatusRefused, CodeOutside)
		g.mu.Lock()
		g.asked = nil
		g.mu.Unlock()
	}

	sameSnapshot(t, "the source", snapshot(t, f.from, true), before)
	if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
		t.Fatalf("the destination holds %d entries", len(entries))
	}
}

// The second answer is the one that matters here: the first one let the entry be planned and staged.
func TestAGuardThatRefusesJustBeforeThePublishLeavesNothingAndKeepsTheSource(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"copy", "move on one volume", "move across volumes", "merge"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			if how == "merge" {
				existingAlbum(t, f)
			}
			before := snapshot(t, f.from, true)
			beforeTo := snapshot(t, f.to, false)
			g := &recordingGuard{answers: []string{"", CodeOutside}}
			e := Local
			if how == "move across volumes" {
				e = otherVolume(f)
			}

			res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, Move: how != "copy", OnClash: map[bool]string{true: ClashReplace}[how == "merge"], Guard: g.guard})

			mustStatus(t, res, StatusFailed, CodeOutside)
			sameSnapshot(t, "the source", snapshot(t, f.from, true), before)
			sameSnapshot(t, "the destination", snapshot(t, f.to, false), beforeTo)
			noLeftoversUnder(t, f.to)
		})
	}
}

// The folder the entry was planned for is replaced by a link to another folder after the staging: the publication
// resolves it again and refuses it. Nothing is written through the link.
func TestADestinationThatResolvesElsewhereJustBeforeThePublishIsRefused(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"copy", "move across volumes"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			e := MakeEngine(OSFS())
			if how == "move across volumes" {
				e = otherVolume(f)
			}
			before := snapshot(t, f.from, true)
			beforeOutside := snapshot(t, f.outside, true)
			away := f.to + "-moved-away"
			e.hook = func(point string) {
				if point != pointLocked {
					return
				}
				if err := os.Rename(f.to, away); err != nil {
					t.Error(err)
					return
				}
				mustLink(t, f.outside, f.to)
			}

			res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, Move: how != "copy"})

			mustStatus(t, res, StatusFailed, CodeChanged)
			sameSnapshot(t, "the source", snapshot(t, f.from, true), before)
			sameSnapshot(t, "the folder the link leads to", snapshot(t, f.outside, true), beforeOutside)
			if present(filepath.Join(away, "album")) {
				t.Fatal("the entry was published into the folder that was moved away")
			}
		})
	}
}

// otherDevice gives every entry the same device but the ones of the paths it is given, which are on another one.
func otherDevice(t *testing.T, paths ...string) func(fs.FileInfo) (uint64, bool) {
	t.Helper()
	var mounted []fs.FileInfo
	for _, p := range paths {
		info, err := os.Lstat(p)
		if err != nil {
			t.Fatal(err)
		}
		mounted = append(mounted, info)
	}
	return func(info fs.FileInfo) (uint64, bool) {
		for _, m := range mounted {
			if os.SameFile(info, m) {
				return 2, true
			}
		}
		return 1, true
	}
}

// A folder or a file of the entry that lives on another device than the folder that holds it is a mounted volume: it is
// never walked into, and the entry is refused before anything is written, a copy and a move that has to copy alike.
func TestAFolderThatHoldsAMountedVolumeIsRefusedBeforeAnythingIsWritten(t *testing.T) {
	t.Parallel()
	for _, mount := range []string{"sub/deeper", "sub/a.txt", "empty-folder"} {
		for _, how := range []string{"copy", "move across volumes"} {
			t.Run(how+" "+mount, func(t *testing.T) {
				t.Parallel()
				f := newFixture(t)
				e := MakeEngine(OSFS())
				if how == "move across volumes" {
					e = otherVolume(f)
				}
				e.device = otherDevice(t, filepath.Join(f.src, filepath.FromSlash(mount)))
				before := snapshot(t, f.from, true)

				res := e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, Move: how != "copy"})

				mustStatus(t, res, StatusRefused, CodeMounted)
				if res.Path != filepath.Join(f.src, filepath.FromSlash(mount)) {
					t.Fatalf("the refusal is about %q", res.Path)
				}
				sameSnapshot(t, "the source", snapshot(t, f.from, true), before)
				if entries, _ := os.ReadDir(f.to); len(entries) != 0 {
					t.Fatalf("the destination holds %d entries", len(entries))
				}
			})
		}
	}
}

// A move that is one rename walks nothing, so it carries a mounted volume with its folder as it always did; and an
// entry whose device is not known (a platform without one) is walked as before.
func TestAMountedVolumeStopsOnlyWhatWouldWalkIntoIt(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	mounted := filepath.Join(f.src, "sub", "deeper")
	e := MakeEngine(OSFS())
	e.device = otherDevice(t, mounted)
	mustDone(t, e.Transfer(t.Context(), Request{Src: f.src, DestDir: f.to, Move: true}))
	if !present(filepath.Join(f.to, "album", "sub", "deeper", "b.txt")) {
		t.Fatal("the move did not carry the folder")
	}

	g := newFixture(t)
	unknown := MakeEngine(OSFS())
	unknown.device = func(fs.FileInfo) (uint64, bool) { return 0, false }
	mustDone(t, unknown.Transfer(t.Context(), Request{Src: g.src, DestDir: g.to}))
	if !present(filepath.Join(g.to, "album", "sub", "deeper", "b.txt")) {
		t.Fatal("a copy on a platform that does not know the device did not copy")
	}
}

func TestTheDeviceOfAnEntryIsKnownWhereTheSystemTellsIt(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	a, err := os.Lstat(f.src)
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.Lstat(filepath.Join(f.src, "sub", "a.txt"))
	if err != nil {
		t.Fatal(err)
	}
	da, known := deviceOf(a)
	db, knownB := deviceOf(b)
	if !known || !knownB || da != db {
		t.Fatalf("%d %v, %d %v", da, known, db, knownB)
	}
}
