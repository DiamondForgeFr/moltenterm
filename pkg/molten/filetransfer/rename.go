// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"errors"
	"io/fs"
	"os"
)

// renameNoReplaceFallback is for a file system or a platform that cannot refuse the replacement itself: it looks
// first, which leaves a window of a few microseconds that the platform's own call (rename_linux.go, rename_darwin.go,
// rename_windows.go) does not have.
func renameNoReplaceFallback(oldpath string, newpath string) error {
	_, err := os.Lstat(newpath)
	if err == nil {
		return &os.LinkError{Op: "rename", Old: oldpath, New: newpath, Err: fs.ErrExist}
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return &os.LinkError{Op: "rename", Old: oldpath, New: newpath, Err: err}
	}
	return os.Rename(oldpath, newpath)
}
