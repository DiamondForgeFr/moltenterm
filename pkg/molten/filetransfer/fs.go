// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

// FS is every call the engine makes on a file system. The engine runs on the host that owns both ends of an entry
// (this computer, or one connection's server), and OSFS is that host's file system; a test wraps it to make a call
// fail, to cross a volume or to change a file at a chosen moment.
//
// None of these calls follows a symbolic link at the end of its path, except Stat and EvalSymlinks, which the engine
// uses only on a destination folder it was told to open.
type FS interface {
	Lstat(path string) (fs.FileInfo, error)
	Stat(path string) (fs.FileInfo, error)
	ReadDir(path string) ([]fs.DirEntry, error)
	Readlink(path string) (string, error)
	// OpenRead opens a regular file for reading and refuses anything else (a link swapped in after the Lstat, a pipe).
	OpenRead(path string) (ReadFile, error)
	// Create makes a new file and fails when the name is taken (never truncates, never follows a link).
	Create(path string, perm fs.FileMode) (WriteFile, error)
	Mkdir(path string, perm fs.FileMode) error
	Symlink(target string, path string) error
	Link(oldpath string, newpath string) error
	// Rename replaces a file or a link that is at newpath (POSIX rename); it never replaces a folder.
	Rename(oldpath string, newpath string) error
	// RenameNoReplace fails with an error that satisfies errors.Is(err, fs.ErrExist) when newpath exists.
	RenameNoReplace(oldpath string, newpath string) error
	Remove(path string) error
	Chmod(path string, mode fs.FileMode) error
	Chtimes(path string, atime time.Time, mtime time.Time) error
	EvalSymlinks(path string) (string, error)
	// OpenDir opens a folder to walk its tree from (see Dir). The source of an entry is read and removed only through
	// the folders opened this way.
	OpenDir(path string) (Dir, error)
}

type ReadFile interface {
	io.Reader
	io.Closer
	Stat() (fs.FileInfo, error)
}

type WriteFile interface {
	io.Writer
	io.Closer
	Sync() error
}

type osFS struct{}

// OSFS is the file system of the process that runs the engine.
func OSFS() FS {
	return osFS{}
}

func (osFS) Lstat(path string) (fs.FileInfo, error) { return os.Lstat(path) }

func (osFS) Stat(path string) (fs.FileInfo, error) { return os.Stat(path) }

func (osFS) ReadDir(path string) ([]fs.DirEntry, error) { return os.ReadDir(path) }

func (osFS) Readlink(path string) (string, error) { return os.Readlink(path) }

// O_NONBLOCK keeps the open of a file that was swapped for a pipe after the Lstat from waiting for a writer for ever;
// the Stat of the opened file then refuses it.
func (osFS) OpenRead(path string) (ReadFile, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|openNoFollow|openNonBlock, 0)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	if !info.Mode().IsRegular() {
		f.Close()
		return nil, &fs.PathError{Op: "open", Path: path, Err: errNotRegular}
	}
	return f, nil
}

func (osFS) Create(path string, perm fs.FileMode) (WriteFile, error) {
	return os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL|openNoFollow, perm)
}

func (osFS) Mkdir(path string, perm fs.FileMode) error { return os.Mkdir(path, perm) }

func (osFS) Symlink(target string, path string) error { return os.Symlink(target, path) }

func (osFS) Link(oldpath string, newpath string) error { return os.Link(oldpath, newpath) }

func (osFS) Rename(oldpath string, newpath string) error { return os.Rename(oldpath, newpath) }

func (osFS) RenameNoReplace(oldpath string, newpath string) error {
	return renameNoReplace(oldpath, newpath)
}

func (osFS) Remove(path string) error { return os.Remove(path) }

func (osFS) Chmod(path string, mode fs.FileMode) error { return os.Chmod(path, mode) }

func (osFS) Chtimes(path string, atime time.Time, mtime time.Time) error {
	return os.Chtimes(path, atime, mtime)
}

func (osFS) EvalSymlinks(path string) (string, error) { return filepath.EvalSymlinks(path) }

func (osFS) OpenDir(path string) (Dir, error) { return openOSDir(path) }
