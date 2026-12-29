// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !unix && !windows

package filetransfer

const safeWalk = false

func isEscape(err error) bool {
	return false
}
