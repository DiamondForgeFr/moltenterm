// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// Every test works in t.TempDir() and nowhere else: the entries and the destinations are made there, with synthetic
// names. The "volumes" of a move across volumes are two folders of the same disk and a file system that answers EXDEV
// for a rename between them (volumeFS), because a test has no second volume.

var frozen = time.Date(2020, 3, 4, 5, 6, 7, 0, time.UTC)

func mustMkdir(t *testing.T, path string, perm fs.FileMode) {
	t.Helper()
	if err := os.MkdirAll(path, perm); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, perm); err != nil {
		t.Fatal(err)
	}
}

func mustWrite(t *testing.T, path string, content string, perm fs.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), perm); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, perm); err != nil {
		t.Fatal(err)
	}
}

func mustLink(t *testing.T, target string, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
}

// freeze gives every file and folder under root one old modification time, deepest first, so that a copy that keeps
// the times can be told from one that does not.
func freeze(t *testing.T, root string) {
	t.Helper()
	var paths []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type()&fs.ModeSymlink == 0 {
			paths = append(paths, path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for i := len(paths) - 1; i >= 0; i-- {
		if err := os.Chtimes(paths[i], frozen, frozen); err != nil {
			t.Fatal(err)
		}
	}
}

// snapshot describes everything under root without following a link: kind, mode, size, a digest of the contents, the
// text of a link and, when withTimes, the modification time.
func snapshot(t *testing.T, root string, withTimes bool) map[string]string {
	t.Helper()
	rtn := map[string]string{}
	info, err := os.Lstat(root)
	if err != nil {
		if os.IsNotExist(err) {
			return rtn
		}
		t.Fatal(err)
	}
	var walk func(path string, rel string, info fs.FileInfo)
	walk = func(path string, rel string, info fs.FileInfo) {
		desc := ""
		switch {
		case info.Mode()&fs.ModeSymlink != 0:
			target, err := os.Readlink(path)
			if err != nil {
				t.Fatal(err)
			}
			desc = "link -> " + target
		case info.IsDir():
			desc = fmt.Sprintf("dir %04o", info.Mode().Perm())
			if withTimes {
				desc += " " + info.ModTime().UTC().Format(time.RFC3339Nano)
			}
		case info.Mode().IsRegular():
			f, err := os.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			h := sha256.New()
			if _, err := io.Copy(h, f); err != nil {
				t.Fatal(err)
			}
			f.Close()
			desc = fmt.Sprintf("file %04o %d %s", info.Mode().Perm(), info.Size(), hex.EncodeToString(h.Sum(nil))[:12])
			if withTimes {
				desc += " " + info.ModTime().UTC().Format(time.RFC3339Nano)
			}
		default:
			desc = "special " + info.Mode().String()
		}
		rtn[rel] = desc
		if info.IsDir() {
			// the folder may have been made unreadable by the test; a snapshot reads it anyway
			entries, err := os.ReadDir(path)
			if err != nil {
				t.Fatal(err)
			}
			for _, entry := range entries {
				childInfo, err := os.Lstat(filepath.Join(path, entry.Name()))
				if err != nil {
					t.Fatal(err)
				}
				walk(filepath.Join(path, entry.Name()), filepath.ToSlash(filepath.Join(rel, entry.Name())), childInfo)
			}
		}
	}
	walk(root, ".", info)
	return rtn
}

func sameSnapshot(t *testing.T, what string, got map[string]string, want map[string]string) {
	t.Helper()
	if len(got) == len(want) {
		same := true
		for k, v := range want {
			if got[k] != v {
				same = false
				break
			}
		}
		if same {
			return
		}
	}
	var lines []string
	keys := map[string]bool{}
	for k := range got {
		keys[k] = true
	}
	for k := range want {
		keys[k] = true
	}
	var sorted []string
	for k := range keys {
		sorted = append(sorted, k)
	}
	sort.Strings(sorted)
	for _, k := range sorted {
		if got[k] != want[k] {
			lines = append(lines, fmt.Sprintf("  %s\n    got:  %q\n    want: %q", k, got[k], want[k]))
		}
	}
	t.Fatalf("%s differs:\n%s", what, strings.Join(lines, "\n"))
}

// withoutRoot drops the entry "." (the folder that holds the tree) from a snapshot, to compare the contents of two
// folders of different names.
func rebase(snap map[string]string, prefix string) map[string]string {
	rtn := map[string]string{}
	for k, v := range snap {
		if k == "." {
			rtn[prefix] = v
			continue
		}
		rtn[prefix+"/"+k] = v
	}
	return rtn
}

// noLeftovers fails when a folder still holds a staging copy or a backup of this package.
func noLeftovers(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), stagePrefix) || strings.HasPrefix(entry.Name(), backupPrefix) {
			t.Fatalf("%s holds a leftover: %s", dir, entry.Name())
		}
	}
}

func noLeftoversUnder(t *testing.T, root string) {
	t.Helper()
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if strings.HasPrefix(d.Name(), stagePrefix) || strings.HasPrefix(d.Name(), backupPrefix) {
			t.Fatalf("a leftover remains: %s", path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func mustDone(t *testing.T, res Result) {
	t.Helper()
	if res.Status != StatusDone {
		t.Fatalf("status %q (code %q, path %q): %s", res.Status, res.Code, res.Path, res.Message)
	}
}

func mustStatus(t *testing.T, res Result, status string, code string) {
	t.Helper()
	if res.Status != status || res.Code != code {
		t.Fatalf("got status %q code %q (path %q, message %q), want %q %q", res.Status, res.Code, res.Path, res.Message, status, code)
	}
}

func transfer(t *testing.T, e *Engine, src string, destDir string, move bool, onClash string) Result {
	t.Helper()
	return e.Transfer(context.Background(), Request{Src: src, DestDir: destDir, Move: move, OnClash: onClash})
}

// folder is the tree most tests copy: nested folders, files of different modes, an empty folder, and links of every
// kind (inside, outside, to a folder, dangling), all with the same old time.
type fixture struct {
	root    string // the folder that holds "from", "to" and "outside"
	src     string // from/album
	from    string
	to      string
	outside string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{root: root, from: filepath.Join(root, "from"), to: filepath.Join(root, "to"), outside: filepath.Join(root, "outside")}
	f.src = filepath.Join(f.from, "album")
	mustMkdir(t, f.to, 0o755)
	mustMkdir(t, f.outside, 0o755)
	mustWrite(t, filepath.Join(f.outside, "secret.txt"), "outside data that a link must never copy", 0o644)
	mustWrite(t, filepath.Join(f.outside, "tree", "deep.txt"), "deep outside", 0o644)

	mustWrite(t, filepath.Join(f.src, "notes.md"), "# notes\nfirst line\n", 0o640)
	mustWrite(t, filepath.Join(f.src, "readonly.txt"), "read only", 0o444)
	mustWrite(t, filepath.Join(f.src, "run.sh"), "#!/bin/sh\necho hi\n", 0o755)
	mustWrite(t, filepath.Join(f.src, "empty.bin"), "", 0o600)
	mustWrite(t, filepath.Join(f.src, "sub", "a.txt"), "alpha", 0o644)
	mustWrite(t, filepath.Join(f.src, "sub", "deeper", "b.txt"), "bravo bravo", 0o644)
	mustMkdir(t, filepath.Join(f.src, "empty-folder"), 0o750)
	mustLink(t, "notes.md", filepath.Join(f.src, "link-inside-file"))
	mustLink(t, "sub", filepath.Join(f.src, "link-inside-folder"))
	mustLink(t, "../sub/a.txt", filepath.Join(f.src, "empty-folder", "relative-link"))
	mustLink(t, filepath.Join(f.outside, "secret.txt"), filepath.Join(f.src, "link-outside-file"))
	mustLink(t, filepath.Join(f.outside, "tree"), filepath.Join(f.src, "link-outside-folder"))
	mustLink(t, "does-not-exist", filepath.Join(f.src, "link-dangling"))
	freeze(t, f.src)
	t.Cleanup(func() {
		// let t.TempDir remove folders the test made read-only
		filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err == nil && d.IsDir() {
				os.Chmod(path, 0o755)
			}
			return nil
		})
	})
	return f
}

// withLocked adds a read-only folder to the entry: its files cannot be unlinked by a move across volumes.
func (f *fixture) withLocked(t *testing.T) {
	t.Helper()
	mustWrite(t, filepath.Join(f.src, "locked", "inside.txt"), "kept in a folder that cannot be written", 0o644)
	freeze(t, f.src)
	if err := os.Chmod(filepath.Join(f.src, "locked"), 0o555); err != nil {
		t.Fatal(err)
	}
}

// volumeFS makes the two sides of a move different volumes: a rename (or a link) between two roots fails with EXDEV,
// as it does between two disks. Everything else is the real file system.
type volumeFS struct {
	FS
	roots []string
}

func (v volumeFS) volume(path string) int {
	for i, root := range v.roots {
		if path == root || strings.HasPrefix(path, root+string(filepath.Separator)) {
			return i
		}
	}
	return -1
}

func (v volumeFS) cross(oldpath string, newpath string) error {
	if v.volume(oldpath) != v.volume(newpath) {
		return &os.LinkError{Op: "rename", Old: oldpath, New: newpath, Err: syscall.EXDEV}
	}
	return nil
}

func (v volumeFS) Rename(oldpath string, newpath string) error {
	if err := v.cross(oldpath, newpath); err != nil {
		return err
	}
	return v.FS.Rename(oldpath, newpath)
}

func (v volumeFS) RenameNoReplace(oldpath string, newpath string) error {
	if err := v.cross(oldpath, newpath); err != nil {
		return err
	}
	return v.FS.RenameNoReplace(oldpath, newpath)
}

// OpenDir hands back folders whose renames between two folders cross volumes the same way: a move on one volume is a
// rename between the opened folder that holds the entry and the opened destination.
func (v volumeFS) OpenDir(path string) (Dir, error) {
	d, err := v.FS.OpenDir(path)
	if err != nil {
		return nil, err
	}
	return &volumeDir{Dir: d, v: v}, nil
}

type volumeDir struct {
	Dir
	v volumeFS
}

func (d *volumeDir) Rename(oldName string, to Dir, newName string) error {
	if err := d.v.cross(filepath.Join(d.Path(), oldName), filepath.Join(to.Path(), newName)); err != nil {
		return err
	}
	return d.Dir.Rename(oldName, to, newName)
}

func (d *volumeDir) RenameNoReplace(oldName string, to Dir, newName string) error {
	if err := d.v.cross(filepath.Join(d.Path(), oldName), filepath.Join(to.Path(), newName)); err != nil {
		return err
	}
	return d.Dir.RenameNoReplace(oldName, to, newName)
}

func (d *volumeDir) OpenDir(name string) (Dir, error) {
	sub, err := d.Dir.OpenDir(name)
	if err != nil {
		return nil, err
	}
	return &volumeDir{Dir: sub, v: d.v}, nil
}

// faultFS lets a test fail or watch the calls the engine makes.
type faultFS struct {
	FS
	mu           sync.Mutex
	creates      int
	beforeCreate func(n int, path string) error
	beforeRename func(oldpath string, newpath string) error
	beforeLink   func(oldpath string, newpath string) error
	wrapWriter   func(path string, w WriteFile) WriteFile
	beforeRemove func(path string) error
	// beforeSymlink and beforeMkdir run before a link or a folder is made in an opened folder (the full path of the new
	// entry, as the engine names it).
	beforeSymlink func(path string)
	beforeMkdir   func(path string)
}

func (f *faultFS) Rename(oldpath string, newpath string) error {
	if f.beforeRename != nil {
		if err := f.beforeRename(oldpath, newpath); err != nil {
			return &os.LinkError{Op: "rename", Old: oldpath, New: newpath, Err: err}
		}
	}
	return f.FS.Rename(oldpath, newpath)
}

func (f *faultFS) RenameNoReplace(oldpath string, newpath string) error {
	if f.beforeRename != nil {
		if err := f.beforeRename(oldpath, newpath); err != nil {
			return &os.LinkError{Op: "rename", Old: oldpath, New: newpath, Err: err}
		}
	}
	return f.FS.RenameNoReplace(oldpath, newpath)
}

// OpenDir hands back folders whose Remove goes through beforeRemove too, and whose renames, links and creations go
// through the hooks of the same names: the source of a move is removed, and a folder is merged into another, through the
// folders the engine opens, not by path. The paths the hooks get are the ones the engine names the entries by.
func (f *faultFS) OpenDir(path string) (Dir, error) {
	d, err := f.FS.OpenDir(path)
	if err != nil {
		return d, err
	}
	return &faultDir{Dir: d, fs: f}, nil
}

type faultDir struct {
	Dir
	fs *faultFS
}

func (d *faultDir) Rename(oldName string, to Dir, newName string) error {
	if err := d.beforeRename(oldName, to, newName); err != nil {
		return err
	}
	return d.Dir.Rename(oldName, to, newName)
}

func (d *faultDir) RenameNoReplace(oldName string, to Dir, newName string) error {
	if err := d.beforeRename(oldName, to, newName); err != nil {
		return err
	}
	return d.Dir.RenameNoReplace(oldName, to, newName)
}

func (d *faultDir) beforeRename(oldName string, to Dir, newName string) error {
	if d.fs.beforeRename == nil {
		return nil
	}
	oldpath, newpath := filepath.Join(d.Path(), oldName), filepath.Join(to.Path(), newName)
	if err := d.fs.beforeRename(oldpath, newpath); err != nil {
		return &os.LinkError{Op: "rename", Old: oldpath, New: newpath, Err: err}
	}
	return nil
}

func (d *faultDir) Link(oldName string, newName string) error {
	if d.fs.beforeLink != nil {
		oldpath, newpath := filepath.Join(d.Path(), oldName), filepath.Join(d.Path(), newName)
		if err := d.fs.beforeLink(oldpath, newpath); err != nil {
			return &os.LinkError{Op: "link", Old: oldpath, New: newpath, Err: err}
		}
	}
	return d.Dir.Link(oldName, newName)
}

func (d *faultDir) Symlink(target string, name string) error {
	if d.fs.beforeSymlink != nil {
		d.fs.beforeSymlink(filepath.Join(d.Path(), name))
	}
	return d.Dir.Symlink(target, name)
}

func (d *faultDir) Mkdir(name string, perm fs.FileMode) error {
	if d.fs.beforeMkdir != nil {
		d.fs.beforeMkdir(filepath.Join(d.Path(), name))
	}
	return d.Dir.Mkdir(name, perm)
}

func (d *faultDir) Create(name string, perm fs.FileMode) (WriteFile, error) {
	path := filepath.Join(d.Path(), name)
	d.fs.mu.Lock()
	d.fs.creates++
	n := d.fs.creates
	d.fs.mu.Unlock()
	if d.fs.beforeCreate != nil {
		if err := d.fs.beforeCreate(n, path); err != nil {
			return nil, &fs.PathError{Op: "create", Path: path, Err: err}
		}
	}
	w, err := d.Dir.Create(name, perm)
	if err == nil && d.fs.wrapWriter != nil {
		w = d.fs.wrapWriter(path, w)
	}
	return w, err
}

func (d *faultDir) Remove(name string) error {
	path := filepath.Join(d.Path(), name)
	if d.fs.beforeRemove != nil {
		if err := d.fs.beforeRemove(path); err != nil {
			return &fs.PathError{Op: "remove", Path: path, Err: err}
		}
	}
	return d.Dir.Remove(name)
}

func (d *faultDir) OpenDir(name string) (Dir, error) {
	sub, err := d.Dir.OpenDir(name)
	if err != nil {
		return nil, err
	}
	return &faultDir{Dir: sub, fs: d.fs}, nil
}

// flipWriter corrupts the first byte it writes: a copy that reads back what it wrote must notice.
type flipWriter struct {
	WriteFile
	done bool
}

func (w *flipWriter) Write(p []byte) (int, error) {
	if !w.done && len(p) > 0 {
		w.done = true
		q := append([]byte(nil), p...)
		q[0] ^= 0xff
		return w.WriteFile.Write(q)
	}
	return w.WriteFile.Write(p)
}
