// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build windows

package filetransfer

import (
	"os"

	"golang.org/x/sys/windows"
)

// renameNoReplace renames and fails with fs.ErrExist when newpath exists: MoveFileEx without MOVEFILE_REPLACE_EXISTING.
// (os.Rename passes that flag, so it replaces a file.)
func renameNoReplace(oldpath string, newpath string) error {
	from, err := windows.UTF16PtrFromString(oldpath)
	if err != nil {
		return &os.LinkError{Op: "rename", Old: oldpath, New: newpath, Err: err}
	}
	to, err := windows.UTF16PtrFromString(newpath)
	if err != nil {
		return &os.LinkError{Op: "rename", Old: oldpath, New: newpath, Err: err}
	}
	if err := windows.MoveFileEx(from, to, 0); err != nil {
		return &os.LinkError{Op: "rename", Old: oldpath, New: newpath, Err: err}
	}
	return nil
}
