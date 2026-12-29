// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
)

// The entry the developer named is read, renamed and removed through the folder that holds it, opened once (review of
// #2899, sixth round): a folder of its path that another program swaps for a link after the plan is not followed, and
// what the link leads to is never read, moved or removed. Each test swaps the folder at the moment it wants to try, and
// the hooks fire whichever way the engine goes to the entry (a path or a name in an opened folder), so that a step that
// went back to a path would meet the swap and fail the test.

// namedFS runs a function before the engine opens a folder, reads a file or a link, and after it looks at an entry, by a
// path or by a name in a folder it opened. The paths are the ones the engine names the entries by.
type namedFS struct {
	FS
	beforeOpenDir  func(path string)
	beforeRead     func(path string)
	beforeReadlink func(path string)
	afterLstat     func(path string)
}

func (n *namedFS) Lstat(path string) (fs.FileInfo, error) {
	info, err := n.FS.Lstat(path)
	n.lstat(path)
	return info, err
}

func (n *namedFS) Readlink(path string) (string, error) {
	n.readlink(path)
	return n.FS.Readlink(path)
}

func (n *namedFS) OpenRead(path string) (ReadFile, error) {
	n.read(path)
	return n.FS.OpenRead(path)
}

func (n *namedFS) OpenDir(path string) (Dir, error) {
	n.openDir(path)
	d, err := n.FS.OpenDir(path)
	if err != nil {
		return nil, err
	}
	return &namedDir{Dir: d, fs: n}, nil
}

func (n *namedFS) lstat(path string) {
	if n.afterLstat != nil {
		n.afterLstat(path)
	}
}

func (n *namedFS) readlink(path string) {
	if n.beforeReadlink != nil {
		n.beforeReadlink(path)
	}
}

func (n *namedFS) read(path string) {
	if n.beforeRead != nil {
		n.beforeRead(path)
	}
}

func (n *namedFS) openDir(path string) {
	if n.beforeOpenDir != nil {
		n.beforeOpenDir(path)
	}
}

type namedDir struct {
	Dir
	fs *namedFS
}

func (d *namedDir) Lstat(name string) (fs.FileInfo, error) {
	info, err := d.Dir.Lstat(name)
	d.fs.lstat(filepath.Join(d.Path(), name))
	return info, err
}

func (d *namedDir) Readlink(name string) (string, error) {
	d.fs.readlink(filepath.Join(d.Path(), name))
	return d.Dir.Readlink(name)
}

func (d *namedDir) OpenRead(name string) (ReadFile, error) {
	d.fs.read(filepath.Join(d.Path(), name))
	return d.Dir.OpenRead(name)
}

func (d *namedDir) OpenDir(name string) (Dir, error) {
	d.fs.openDir(filepath.Join(d.Path(), name))
	sub, err := d.Dir.OpenDir(name)
	if err != nil {
		return nil, err
	}
	return &namedDir{Dir: sub, fs: d.fs}, nil
}

const (
	kindOfAFile   = "file"
	kindOfALink   = "link"
	kindOfAFolder = "folder"
)

const (
	theProjectsFile = "the project's config"
	theProjectsLink = "the-project-target"
	theProjectsText = "alpha"
)

// project is an entry named "config" in a folder, and a folder outside that holds an entry of the same name: the folder of
// the entry is the one the tests swap for a link to it. With two volumes the destination is on another one.
type project struct {
	root   string
	vol1   string
	vol2   string
	dir    string // the folder that holds the entry
	away   string // where the swap takes the folder
	src    string
	victim string
	dest   string
	kind   string
}

func newProject(t *testing.T, kind string, twoVolumes bool) *project {
	t.Helper()
	root := newRoot(t)
	p := &project{root: root, vol1: filepath.Join(root, "vol1"), vol2: filepath.Join(root, "vol2"), kind: kind}
	p.dir = filepath.Join(p.vol1, "proj", "dir")
	p.away = filepath.Join(p.vol1, "proj", "dir-away")
	p.src = filepath.Join(p.dir, "config")
	p.victim = filepath.Join(root, "outside", "victim")
	p.dest = filepath.Join(p.vol1, "dest")
	if twoVolumes {
		p.dest = filepath.Join(p.vol2, "dest")
	}
	switch kind {
	case kindOfAFile:
		mustWrite(t, p.src, theProjectsFile, 0o644)
		mustWrite(t, filepath.Join(p.victim, "config"), "a config outside the project", 0o644)
	case kindOfALink:
		mustLink(t, theProjectsLink, p.src)
		mustLink(t, "the-outside-target", filepath.Join(p.victim, "config"))
	case kindOfAFolder:
		mustWrite(t, filepath.Join(p.src, "a.txt"), theProjectsText, 0o644)
		mustMkdir(t, filepath.Join(p.victim, "config"), 0o755)
	}
	mustMkdir(t, p.dest, 0o755)
	return p
}

func (p *project) fs() FS {
	return volumeFS{FS: OSFS(), roots: []string{p.vol1, p.vol2}}
}

// swap is what another program does: the folder that holds the entry goes away and a link to the folder outside takes its
// place.
func (p *project) swap(t *testing.T) {
	t.Helper()
	awayAndLink(t, p.dir, p.away, p.victim)
}

// holds fails unless path is the project's entry.
func (p *project) holds(t *testing.T, path string) {
	t.Helper()
	switch p.kind {
	case kindOfAFile:
		if got := readFile(t, path); got != theProjectsFile {
			t.Fatalf("%s holds %q", path, got)
		}
	case kindOfALink:
		if got, err := os.Readlink(path); err != nil || got != theProjectsLink {
			t.Fatalf("%s is the link %q (%v)", path, got, err)
		}
	case kindOfAFolder:
		if got := readFile(t, filepath.Join(path, "a.txt")); got != theProjectsText {
			t.Fatalf("%s holds %q", path, got)
		}
	}
}

func theKinds() []string { return []string{kindOfAFile, kindOfALink, kindOfAFolder} }

// A move on one volume is one rename between the folder that holds the entry and the destination, both opened: the folder
// swapped for a link just before the rename changes nothing, the entry that was planned is the one that moves and what the
// link leads to stays where it is.
func TestTheRenameOfAMoveOnOneVolumeGoesThroughTheFolderThatHeldTheEntry(t *testing.T) {
	t.Parallel()
	for _, kind := range theKinds() {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()
			p := newProject(t, kind, false)
			before := snapshot(t, p.victim, true)
			e := MakeEngine(OSFS())
			swapped := false
			e.hook = func(point string) {
				if point == pointClaiming && !swapped {
					swapped = true
					p.swap(t)
				}
			}

			res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest, Move: true})

			if !swapped {
				t.Fatal("the folder was never swapped")
			}
			mustDone(t, res)
			if res.Method != MethodRename {
				t.Fatalf("method %q", res.Method)
			}
			sameSnapshot(t, "the folder outside", snapshot(t, p.victim, true), before)
			p.holds(t, filepath.Join(p.dest, "config"))
			if present(filepath.Join(p.away, "config")) {
				t.Fatal("the entry is still in the folder it was moved from")
			}
		})
	}
}

// The folder that holds the entry is swapped between the plan and the moment the engine opens it: it is another folder,
// whatever its path says, and nothing is read, moved or removed. A move across volumes opens it twice (the rename, then
// the copy); the swap comes at the open the test names.
func TestAFolderSwappedBeforeTheEntryIsOpenedIsNeverFollowed(t *testing.T) {
	t.Parallel()
	for _, route := range []struct {
		name    string
		move    bool
		volumes bool
		open    int
	}{
		{"copy", false, false, 1},
		{"move on one volume", true, false, 1},
		{"move across volumes, the rename", true, true, 1},
		{"move across volumes, the copy", true, true, 2},
	} {
		for _, kind := range theKinds() {
			t.Run(route.name+" "+kind, func(t *testing.T) {
				t.Parallel()
				p := newProject(t, kind, route.volumes)
				before := snapshot(t, p.victim, true)
				opens := 0
				e := MakeEngine(&namedFS{FS: p.fs(), beforeOpenDir: func(path string) {
					if path != p.dir {
						return
					}
					opens++
					if opens == route.open {
						p.swap(t)
					}
				}})

				res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest, Move: route.move})

				if opens < route.open {
					t.Fatalf("the folder was opened %d times", opens)
				}
				mustStatus(t, res, StatusFailed, CodeChanged)
				sameSnapshot(t, "the folder outside", snapshot(t, p.victim, true), before)
				if entries, _ := os.ReadDir(p.dest); len(entries) != 0 {
					t.Fatalf("the destination holds %d entries", len(entries))
				}
				p.holds(t, filepath.Join(p.away, "config"))
			})
		}
	}
}

// A move renames the entry it planned and no other: a file that took its name since (an editor that saves replaces it)
// stops it before anything moves, and the new file stays where it is.
func TestAMoveOnOneVolumeOfAnEntryThatWasReplacedMovesNothing(t *testing.T) {
	t.Parallel()
	p := newProject(t, kindOfAFile, false)
	replaced := false
	e := MakeEngine(&namedFS{FS: OSFS(), beforeOpenDir: func(path string) {
		if path != p.dir || replaced {
			return
		}
		replaced = true
		// the new file exists before the old one goes, so that it cannot take the old one's inode number
		mustWrite(t, p.src+".new", "the file the editor saved", 0o644)
		if err := os.Rename(p.src+".new", p.src); err != nil {
			t.Error(err)
		}
	}})

	res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest, Move: true})

	if !replaced {
		t.Fatal("the file was never replaced")
	}
	mustStatus(t, res, StatusFailed, CodeChanged)
	if got := readFile(t, p.src); got != "the file the editor saved" {
		t.Fatalf("the new file holds %q", got)
	}
	if entries, _ := os.ReadDir(p.dest); len(entries) != 0 {
		t.Fatalf("the destination holds %d entries", len(entries))
	}
}

// Once a move across volumes has published its copy, the source is checked and removed through the folder that held it:
// the folder swapped for a link before the check, or between the check and the unlink, neither hides the entry that was
// copied nor sends the unlink to what the link leads to. The three kinds an entry can be (a file, a link, a folder that
// the removal has emptied) are removed the same way.
func TestTheRemovalOfAMovedSourceGoesThroughTheFolderThatHeldIt(t *testing.T) {
	t.Parallel()
	for _, when := range []string{"before the check", "between the check and the unlink"} {
		for _, kind := range theKinds() {
			t.Run(when+" "+kind, func(t *testing.T) {
				t.Parallel()
				p := newProject(t, kind, true)
				before := snapshot(t, p.victim, true)
				var armed atomic.Bool
				var once sync.Once
				swapped := false
				swap := func() {
					once.Do(func() {
						swapped = true
						p.swap(t)
					})
				}
				e := MakeEngine(&namedFS{FS: p.fs(), afterLstat: func(path string) {
					if path == p.src && armed.Load() && when != "before the check" {
						swap()
					}
				}})
				e.hook = func(point string) {
					if point != pointReleased {
						return
					}
					armed.Store(true)
					if when == "before the check" {
						swap()
					}
				}

				res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest, Move: true})

				if !swapped {
					t.Fatal("the folder was never swapped")
				}
				mustDone(t, res)
				if res.Method != MethodCopyRemove || res.LeftoverCount != 0 {
					t.Fatalf("method %q, leftovers %v", res.Method, res.Leftovers)
				}
				sameSnapshot(t, "the folder outside", snapshot(t, p.victim, true), before)
				p.holds(t, filepath.Join(p.dest, "config"))
				if present(filepath.Join(p.away, "config")) {
					t.Fatal("the source was not removed from the folder that held it")
				}
			})
		}
	}
}

// The folder is swapped while the entry is planned, between the look at the folder and the look at the entry: the entry
// the plan saw is then the one the link leads to, and only the folder, looked at first, tells that it is not the one the
// path named. The copy of a file takes whatever it opens, so nothing else would refuse it.
func TestAFolderSwappedWhileTheEntryIsPlannedIsNeverFollowed(t *testing.T) {
	t.Parallel()
	for _, move := range []bool{false, true} {
		name := map[bool]string{false: "copy", true: "move"}[move]
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			p := newProject(t, kindOfAFile, false)
			before := snapshot(t, p.victim, true)
			var once sync.Once
			e := MakeEngine(&namedFS{FS: OSFS(), afterLstat: func(path string) {
				if path == p.src {
					once.Do(func() { p.swap(t) })
				}
			}})

			res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest, Move: move})

			mustStatus(t, res, StatusFailed, CodeChanged)
			sameSnapshot(t, "the folder outside", snapshot(t, p.victim, true), before)
			if entries, _ := os.ReadDir(p.dest); len(entries) != 0 {
				t.Fatalf("the destination holds %d entries", len(entries))
			}
		})
	}
}

// A copy takes the entry through the folder it was planned in: the folder swapped for a link just before the entry is read
// does not make the copy read what the link leads to.
func TestACopyOfTheNamedEntryReadsTheFolderItWasPlannedIn(t *testing.T) {
	t.Parallel()
	for _, kind := range theKinds() {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()
			p := newProject(t, kind, false)
			before := snapshot(t, p.victim, true)
			var once sync.Once
			swapped := false
			swap := func(path string) {
				if path != p.src {
					return
				}
				once.Do(func() {
					swapped = true
					p.swap(t)
				})
			}
			e := MakeEngine(&namedFS{FS: OSFS(), beforeRead: swap, beforeReadlink: swap, beforeOpenDir: swap})

			res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest})

			if !swapped {
				t.Fatal("the folder was never swapped")
			}
			mustDone(t, res)
			sameSnapshot(t, "the folder outside", snapshot(t, p.victim, true), before)
			p.holds(t, filepath.Join(p.dest, "config"))
		})
	}
}

// A file replaced in place by its editor (the same folder, a new inode) is copied as it is when it is opened: the copy of
// a file is not the file of a moment, and the folder, which is what the engine checks, is the same.
func TestACopyOfAFileReplacedInPlaceTakesTheNewFile(t *testing.T) {
	t.Parallel()
	p := newProject(t, kindOfAFile, false)
	replaced := false
	e := MakeEngine(&namedFS{FS: OSFS(), beforeRead: func(path string) {
		if path != p.src || replaced {
			return
		}
		replaced = true
		mustWrite(t, p.src+".new", "the file the editor saved", 0o644)
		if err := os.Rename(p.src+".new", p.src); err != nil {
			t.Error(err)
		}
	}})

	res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest})

	if !replaced {
		t.Fatal("the file was never replaced")
	}
	mustDone(t, res)
	if got := readFile(t, filepath.Join(p.dest, "config")); got != "the file the editor saved" {
		t.Fatalf("the copy holds %q", got)
	}
}

// The publication gives the staged entry its name through the destination folder that was opened for it: a destination
// swapped for a link after it was judged and before the name is given writes nothing to what the link leads to, and the
// entry lands in the folder it was staged in.
func TestThePublicationGoesThroughTheDestinationFolderThatWasOpened(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name    string
		move    bool
		replace bool
		file    string
	}{
		{"a free name, copy", false, false, "fresh.md"},
		{"a free name, move", true, false, "fresh.md"},
		{"a file replaced, copy", false, true, "notes.md"},
		{"a file replaced, move", true, true, "notes.md"},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			src := filepath.Join(f.src, c.file)
			mustWrite(t, src, "the entry that is published", 0o644)
			if c.replace {
				mustWrite(t, filepath.Join(f.to, c.file), "the older version", 0o644)
			}
			victim := filepath.Join(f.outside, "victim")
			mustWrite(t, filepath.Join(victim, "other.txt"), "outside the project", 0o644)
			if c.replace {
				mustWrite(t, filepath.Join(victim, c.file), "outside the project, the name that is replaced", 0o644)
			}
			before := snapshot(t, victim, true)
			away := filepath.Join(f.root, "to-away")
			// the move is across volumes, so that the entry is staged and published and not renamed
			e := MakeEngine(volumeFS{FS: OSFS(), roots: []string{f.from, f.to, f.outside}})
			swapped := false
			e.hook = func(point string) {
				if point == pointRechecked && !swapped {
					swapped = true
					awayAndLink(t, f.to, away, victim)
				}
			}
			onClash := ""
			if c.replace {
				onClash = ClashReplace
			}

			res := e.Transfer(t.Context(), Request{Src: src, DestDir: f.to, Move: c.move, OnClash: onClash})

			if !swapped {
				t.Fatal("the destination was never swapped")
			}
			mustDone(t, res)
			sameSnapshot(t, "the folder outside", snapshot(t, victim, true), before)
			if got := readFile(t, filepath.Join(away, c.file)); got != "the entry that is published" {
				t.Fatalf("the folder the entry was staged in holds %q", got)
			}
			noLeftovers(t, away)
			if c.move && present(src) {
				t.Fatal("the source of a move that is whole in the destination stays")
			}
		})
	}
}

// noRenameFS is a platform whose opened folders cannot rename between two folders (the call that does is missing):
// the engine renames by the paths the two folders were opened with there, and says nothing is lost.
type noRenameFS struct {
	FS
}

func (n noRenameFS) OpenDir(path string) (Dir, error) {
	d, err := n.FS.OpenDir(path)
	if err != nil {
		return nil, err
	}
	return &noRenameDir{Dir: d}, nil
}

type noRenameDir struct {
	Dir
}

func (d *noRenameDir) Rename(oldName string, to Dir, newName string) error {
	return &os.LinkError{Op: "rename", Old: filepath.Join(d.Path(), oldName), New: filepath.Join(to.Path(), newName), Err: errNoSafeWalk}
}

func (d *noRenameDir) RenameNoReplace(oldName string, to Dir, newName string) error {
	return d.Rename(oldName, to, newName)
}

func (d *noRenameDir) OpenDir(name string) (Dir, error) {
	sub, err := d.Dir.OpenDir(name)
	if err != nil {
		return nil, err
	}
	return &noRenameDir{Dir: sub}, nil
}

func TestAPlatformWithoutARenameBetweenFoldersRenamesByPath(t *testing.T) {
	t.Parallel()
	t.Run("a move on one volume", func(t *testing.T) {
		t.Parallel()
		p := newProject(t, kindOfAFile, false)
		e := MakeEngine(noRenameFS{FS: OSFS()})

		res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest, Move: true})

		mustDone(t, res)
		if res.Method != MethodRename {
			t.Fatalf("method %q", res.Method)
		}
		p.holds(t, filepath.Join(p.dest, "config"))
		if present(p.src) {
			t.Fatal("the source stays")
		}
	})
	t.Run("a copy, a free name", func(t *testing.T) {
		t.Parallel()
		p := newProject(t, kindOfAFile, false)
		e := MakeEngine(noRenameFS{FS: OSFS()})

		res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest})

		mustDone(t, res)
		p.holds(t, filepath.Join(p.dest, "config"))
		noLeftovers(t, p.dest)
	})
	t.Run("a copy over a file", func(t *testing.T) {
		t.Parallel()
		p := newProject(t, kindOfAFile, false)
		mustWrite(t, filepath.Join(p.dest, "config"), "the older version", 0o644)
		e := MakeEngine(noRenameFS{FS: OSFS()})

		res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest, OnClash: ClashReplace})

		mustDone(t, res)
		p.holds(t, filepath.Join(p.dest, "config"))
		noLeftovers(t, p.dest)
	})
	t.Run("a platform that cannot open a folder renames by path", func(t *testing.T) {
		t.Parallel()
		p := newProject(t, kindOfAFile, false)
		e := MakeEngine(unsafeFS{FS: OSFS()})

		res := e.Transfer(t.Context(), Request{Src: p.src, DestDir: p.dest, Move: true})

		mustDone(t, res)
		if res.Method != MethodRename {
			t.Fatalf("method %q", res.Method)
		}
		p.holds(t, filepath.Join(p.dest, "config"))
	})
}

// The path the developer named may go through a link (a project reached through a shortcut): the folder that holds the
// entry is the one the path leads to, opened once, and the entry is copied and moved as it always was.
func TestAnEntryNamedThroughALinkOfItsPathIsStillCopiedAndMoved(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name    string
		move    bool
		volumes bool
		method  string
	}{
		{"copy", false, false, MethodCopy},
		{"move on one volume", true, false, MethodRename},
		{"move across volumes", true, true, MethodCopyRemove},
	} {
		for _, kind := range theKinds() {
			t.Run(c.name+" "+kind, func(t *testing.T) {
				t.Parallel()
				p := newProject(t, kind, c.volumes)
				shortcut := filepath.Join(p.root, "shortcut")
				mustLink(t, filepath.Join(p.vol1, "proj"), shortcut)
				// the shortcut is on no volume of the test: the move is across volumes only when the test says so
				fsys := OSFS()
				if c.volumes {
					fsys = p.fs()
				}
				e := MakeEngine(fsys)

				res := e.Transfer(t.Context(), Request{Src: filepath.Join(shortcut, "dir", "config"), DestDir: p.dest, Move: c.move})

				mustDone(t, res)
				if res.Method != c.method {
					t.Fatalf("method %q", res.Method)
				}
				p.holds(t, filepath.Join(p.dest, "config"))
				if c.move && present(p.src) {
					t.Fatal("the source stays")
				}
			})
		}
	}
}
