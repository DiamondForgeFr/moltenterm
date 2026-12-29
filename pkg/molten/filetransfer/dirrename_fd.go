// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux || darwin

package filetransfer

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

// safeMerge: the platform can move an entry between two opened folders without resolving a path, which is what a merge
// of a folder into another needs to never follow a link swapped in for one of the folders.
const safeMerge = true

func (d *osDir) renameTo(oldName string, to Dir, newName string, noReplace bool) error {
	oldPath, newPath := filepath.Join(d.path, oldName), filepath.Join(to.Path(), newName)
	fail := func(err error) error {
		return &os.LinkError{Op: "rename", Old: oldPath, New: newPath, Err: err}
	}
	if !oneName(oldName) || !oneName(newName) {
		return fail(fs.ErrInvalid)
	}
	dst := to.base()
	err := d.withFD(func(from int) error {
		return dst.withFD(func(into int) error {
			return renameAt(from, oldName, into, newName, noReplace)
		})
	})
	if err == nil {
		return nil
	}
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		err = pathErr.Err
	}
	return fail(err)
}

// withFD runs f with the descriptor of the folder. The descriptor is a second handle on the same folder the Root holds, so
// it follows the folder if it is moved, as the Root does.
func (d *osDir) withFD(f func(fd int) error) error {
	dir, err := d.root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	conn, err := dir.SyscallConn()
	if err != nil {
		return err
	}
	var inner error
	if err := conn.Control(func(fd uintptr) { inner = f(int(fd)) }); err != nil {
		return err
	}
	return inner
}

// renameAtNoReplaceFallback is for a file system that cannot refuse the replacement itself: it looks first, which leaves a
// window of a few microseconds that the file system's own call does not have.
func renameAtNoReplaceFallback(from int, oldName string, into int, newName string) error {
	var st unix.Stat_t
	err := unix.Fstatat(into, newName, &st, unix.AT_SYMLINK_NOFOLLOW)
	if err == nil {
		return unix.EEXIST
	}
	if !errors.Is(err, unix.ENOENT) {
		return err
	}
	return unix.Renameat(from, oldName, into, newName)
}
