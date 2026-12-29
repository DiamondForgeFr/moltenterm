// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix || windows

package filetransfer

import (
	"strings"
	"syscall"
)

// safeWalk: os.Root walks with openat (unix) or handle-relative opens (Windows), so a folder swapped for a link is not
// followed. Everywhere else it falls back on paths, which cannot promise that, and a folder is then refused.
const safeWalk = true

// isEscape tells the refusals of os.Root to follow a link that leads out of the folder, or through too many links.
func isEscape(err error) bool {
	return strings.Contains(err.Error(), "path escapes from parent") || isLoop(err)
}

func isLoop(err error) bool {
	errno, ok := err.(syscall.Errno)
	if !ok {
		if unwrapped, can := err.(interface{ Unwrap() error }); can && unwrapped.Unwrap() != nil {
			return isLoop(unwrapped.Unwrap())
		}
		return false
	}
	return errno == syscall.ELOOP
}
