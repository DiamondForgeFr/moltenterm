// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Dir is an opened folder. A tree is walked, read and (for a move) removed through the Dir of each folder, by the name of
// an entry alone: a name never leaves its folder, and the folder is the one that was opened, whatever its path became
// since. A folder swapped for a link while the tree is walked is therefore never followed: the open of the link is
// refused or leads to a folder whose identity (Stat) is not the one the walk meant to enter, and the caller compares.
type Dir interface {
	Close() error
	// Path is the path the folder was opened with, for messages and for what a Result lists.
	Path() string
	// Stat describes the folder through its open handle.
	Stat() (fs.FileInfo, error)
	// ReadDir lists the folder, sorted by name.
	ReadDir() ([]fs.DirEntry, error)
	// Lstat describes the entry itself, never what a link points to.
	Lstat(name string) (fs.FileInfo, error)
	Readlink(name string) (string, error)
	// OpenRead opens a regular file and refuses anything else.
	OpenRead(name string) (ReadFile, error)
	// OpenDir opens a folder of this one. A link that resolves inside the folder is opened as what it points to, so the
	// caller compares the identity (Stat) with the entry it listed.
	OpenDir(name string) (Dir, error)
	// Remove unlinks a file or a link, or removes an empty folder.
	Remove(name string) error

	// What follows is what the staging of an entry and the merge of a folder into another do to the destination, again by
	// the name of an entry in an opened folder and never by a path. A name is one component.

	// Mkdir makes a new folder and fails when the name is taken.
	Mkdir(name string, perm fs.FileMode) error
	// Create makes a new file and fails when the name is taken (never truncates, never follows a link).
	Create(name string, perm fs.FileMode) (WriteFile, error)
	Symlink(target string, name string) error
	// Link gives a file of this folder a second name in this folder.
	Link(oldName string, newName string) error
	// Chmod and Chtimes take a name that may have several components: it is reached inside this folder, and a link that
	// leads out of it is refused.
	Chmod(name string, mode fs.FileMode) error
	Chtimes(name string, atime time.Time, mtime time.Time) error
	// Rename moves an entry of this folder into the folder to (which may be this one) under a new name, replacing a file
	// or a link that is there (never a folder). RenameNoReplace fails with an error that satisfies
	// errors.Is(err, fs.ErrExist) instead of replacing. Both are one system call on the two opened folders, so no path
	// is resolved and no link swapped in for either folder is followed; a platform that has no such call says
	// errNoSafeWalk.
	Rename(oldName string, to Dir, newName string) error
	RenameNoReplace(oldName string, to Dir, newName string) error

	// base is the folder a Dir stands for, which a wrapper hands on, so that a rename can reach the handle of the other
	// side.
	base() *osDir
}

// errChanged is what an open says when the entry is not what was listed a moment ago (a link that points out of the
// folder, one too many levels of links): the caller reports CodeChanged.
var errChanged = errors.New("not the entry that was listed")

// errNoSafeWalk is what a platform says when it cannot walk a tree without following links.
var errNoSafeWalk = errors.New("this platform cannot walk a folder without following links")

type osDir struct {
	root *os.Root
	path string
}

func openOSDir(path string) (Dir, error) {
	if !safeWalk {
		return nil, &fs.PathError{Op: "open", Path: path, Err: errNoSafeWalk}
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return nil, err
	}
	return &osDir{root: root, path: path}, nil
}

func (d *osDir) Close() error { return d.root.Close() }

func (d *osDir) Path() string { return d.path }

func (d *osDir) Stat() (fs.FileInfo, error) {
	info, err := d.root.Stat(".")
	return info, d.fix(".", err)
}

func (d *osDir) ReadDir() ([]fs.DirEntry, error) {
	f, err := d.root.Open(".")
	if err != nil {
		return nil, d.fix(".", err)
	}
	defer f.Close()
	entries, err := f.ReadDir(-1)
	slices.SortFunc(entries, func(a fs.DirEntry, b fs.DirEntry) int {
		return strings.Compare(a.Name(), b.Name())
	})
	return entries, d.fix(".", err)
}

func (d *osDir) Lstat(name string) (fs.FileInfo, error) {
	info, err := d.root.Lstat(name)
	return info, d.fix(name, err)
}

func (d *osDir) Readlink(name string) (string, error) {
	target, err := d.root.Readlink(name)
	return target, d.fix(name, err)
}

func (d *osDir) OpenRead(name string) (ReadFile, error) {
	f, err := d.root.OpenFile(name, os.O_RDONLY|openNonBlock, 0)
	if err != nil {
		return nil, d.fix(name, err)
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, d.fix(name, err)
	}
	if !info.Mode().IsRegular() {
		f.Close()
		return nil, &fs.PathError{Op: "open", Path: filepath.Join(d.path, name), Err: errNotRegular}
	}
	// The root follows a link that stays inside the folder, so what was opened may be the target of a link that took the
	// name: the name itself must be a regular file too.
	named, err := d.root.Lstat(name)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		f.Close()
		return nil, d.fix(name, err)
	}
	if err == nil && !named.Mode().IsRegular() {
		f.Close()
		return nil, &fs.PathError{Op: "open", Path: filepath.Join(d.path, name), Err: errNotRegular}
	}
	return f, nil
}

func (d *osDir) OpenDir(name string) (Dir, error) {
	sub, err := d.root.OpenRoot(name)
	if err != nil {
		return nil, d.fix(name, err)
	}
	return &osDir{root: sub, path: filepath.Join(d.path, name)}, nil
}

func (d *osDir) Remove(name string) error { return d.fix(name, d.root.Remove(name)) }

func (d *osDir) base() *osDir { return d }

func (d *osDir) Mkdir(name string, perm fs.FileMode) error {
	return d.fix(name, d.root.Mkdir(name, perm))
}

func (d *osDir) Create(name string, perm fs.FileMode) (WriteFile, error) {
	f, err := d.root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		return nil, d.fix(name, err)
	}
	return f, nil
}

func (d *osDir) Symlink(target string, name string) error {
	return d.fix(name, d.root.Symlink(target, name))
}

func (d *osDir) Link(oldName string, newName string) error {
	return d.fix(newName, d.root.Link(oldName, newName))
}

func (d *osDir) Chmod(name string, mode fs.FileMode) error {
	return d.fix(name, d.root.Chmod(name, mode))
}

func (d *osDir) Chtimes(name string, atime time.Time, mtime time.Time) error {
	return d.fix(name, d.root.Chtimes(name, atime, mtime))
}

func (d *osDir) Rename(oldName string, to Dir, newName string) error {
	return d.renameTo(oldName, to, newName, false)
}

func (d *osDir) RenameNoReplace(oldName string, to Dir, newName string) error {
	return d.renameTo(oldName, to, newName, true)
}

// oneName tells whether name is a single component that names an entry (not the folder, not its parent).
func oneName(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsRune(name, filepath.Separator) && !strings.ContainsRune(name, '/')
}

// fix gives an error of the root the path the engine knows the entry by (the root names it from the folder), and turns
// the refusals to follow a link out of the folder, or through too many links, into errChanged: the entry that was
// listed is not the one the name leads to any more.
func (d *osDir) fix(name string, err error) error {
	if err == nil {
		return nil
	}
	cause := func(inner error) error {
		if isEscape(err) {
			return errChanged
		}
		return inner
	}
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		return &fs.PathError{Op: pathErr.Op, Path: filepath.Join(d.path, name), Err: cause(pathErr.Err)}
	}
	var linkErr *os.LinkError
	if errors.As(err, &linkErr) {
		return &os.LinkError{Op: linkErr.Op, Old: filepath.Join(d.path, linkErr.Old), New: filepath.Join(d.path, linkErr.New), Err: cause(linkErr.Err)}
	}
	return err
}
