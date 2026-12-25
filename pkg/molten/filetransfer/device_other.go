// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !unix

package filetransfer

import "io/fs"

// deviceOf: where a volume mounted in a folder is a reparse point, which is a special entry (never walked into), so
// there is no device to compare.
func deviceOf(info fs.FileInfo) (uint64, bool) {
	return 0, false
}
