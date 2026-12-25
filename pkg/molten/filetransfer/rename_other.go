// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !linux && !darwin && !windows

package filetransfer

func renameNoReplace(oldpath string, newpath string) error {
	return renameNoReplaceFallback(oldpath, newpath)
}
