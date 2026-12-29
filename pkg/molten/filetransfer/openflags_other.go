// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !unix

package filetransfer

import (
	"errors"
	"syscall"
)

const (
	openNoFollow = 0
	openNonBlock = 0
)

// ERROR_NOT_SAME_DEVICE, ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL, ERROR_WRITE_PROTECT and ERROR_FILENAME_EXCED_RANGE.
const (
	errNotSameDevice  = syscall.Errno(17)
	errDiskFull       = syscall.Errno(112)
	errHandleDiskFull = syscall.Errno(39)
	errWriteProtect   = syscall.Errno(19)
	errNameTooLong    = syscall.Errno(206)
)

func isCrossDevice(err error) bool {
	return errors.Is(err, errNotSameDevice)
}

func isNoSpace(err error) bool {
	return errors.Is(err, errDiskFull) || errors.Is(err, errHandleDiskFull)
}

func isReadOnlyFS(err error) bool {
	return errors.Is(err, errWriteProtect)
}

func isNameTooLong(err error) bool {
	return errors.Is(err, errNameTooLong)
}
