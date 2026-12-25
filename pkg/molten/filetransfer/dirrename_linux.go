// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package filetransfer

import (
	"errors"

	"golang.org/x/sys/unix"
)

// renameAt moves oldName of the folder from to newName of the folder into; noReplace fails with EEXIST instead of
// replacing, in one atomic call (Linux 3.15 and later).
func renameAt(from int, oldName string, into int, newName string, noReplace bool) error {
	if !noReplace {
		return unix.Renameat(from, oldName, into, newName)
	}
	err := unix.Renameat2(from, oldName, into, newName, unix.RENAME_NOREPLACE)
	if errors.Is(err, unix.EINVAL) || errors.Is(err, unix.ENOSYS) || errors.Is(err, unix.ENOTSUP) {
		return renameAtNoReplaceFallback(from, oldName, into, newName)
	}
	return err
}
