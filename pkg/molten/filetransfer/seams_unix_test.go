// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Seams of the tests of the second review (#2899): they change the disk at a chosen moment of an entry, as another
// program or the developer would, and they order two operations with the hooks of the engine, never with a sleep.

// afterFS runs a function once a rename of the engine has succeeded.
type afterFS struct {
	FS
	after func(oldpath string, newpath string)
}

func (a *afterFS) Rename(oldpath string, newpath string) error {
	err := a.FS.Rename(oldpath, newpath)
	if err == nil && a.after != nil {
		a.after(oldpath, newpath)
	}
	return err
}

func (a *afterFS) RenameNoReplace(oldpath string, newpath string) error {
	err := a.FS.RenameNoReplace(oldpath, newpath)
	if err == nil && a.after != nil {
		a.after(oldpath, newpath)
	}
	return err
}

// dirFS runs a function before the engine opens a folder to walk it, the entry's own and every folder of its tree, and
// another before it removes an entry through an opened folder (the full path of the entry, as the engine names it).
type dirFS struct {
	FS
	beforeOpen   func(path string)
	beforeRemove func(path string)
}

func (d *dirFS) OpenDir(path string) (Dir, error) {
	if d.beforeOpen != nil {
		d.beforeOpen(path)
	}
	dir, err := d.FS.OpenDir(path)
	if err != nil {
		return nil, err
	}
	return &watchedDir{Dir: dir, fs: d}, nil
}

type watchedDir struct {
	Dir
	fs *dirFS
}

func (w *watchedDir) Remove(name string) error {
	if w.fs.beforeRemove != nil {
		w.fs.beforeRemove(filepath.Join(w.Path(), name))
	}
	return w.Dir.Remove(name)
}

func (w *watchedDir) OpenDir(name string) (Dir, error) {
	if w.fs.beforeOpen != nil {
		w.fs.beforeOpen(filepath.Join(w.Path(), name))
	}
	dir, err := w.Dir.OpenDir(name)
	if err != nil {
		return nil, err
	}
	return &watchedDir{Dir: dir, fs: w.fs}, nil
}

func present(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// newRoot is a temporary folder, resolved, that the test may leave with read-only folders in it.
func newRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err == nil && d.IsDir() {
				os.Chmod(path, 0o755)
			}
			return nil
		})
	})
	return root
}

// generous bounds a wait that only a failing run reaches: a run on a loaded computer is slow, never this slow.
const generous = time.Minute
