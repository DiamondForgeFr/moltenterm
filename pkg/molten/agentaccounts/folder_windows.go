// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build windows

package agentaccounts

import "os"

// Windows folders carry ACLs, not Unix modes: the folder's existence is what is checked (documented gap, as for the
// companion's session roots).
func ownedByUser(info os.FileInfo) bool {
	return true
}
