// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package agentaccounts

import (
	"path/filepath"
	"syscall"
	"testing"
)

// An account's folder holds the agent's sign-in: it is readable by the developer only whatever the umask says, and the
// folders made on the way never exceed it. The test changes the process umask, so it does not run in parallel: the
// parallel tests wait until it is over.
func TestCreateFolderIsExactly0700UnderAnyUmask(t *testing.T) {
	for _, umask := range []int{0o022, 0o077, 0o000, 0o027} {
		old := syscall.Umask(umask)
		root := t.TempDir()
		folder := filepath.Join(root, "a", "b", ".claude-pro")
		err := CreateFolder(folder, false)
		syscall.Umask(old)
		if err != nil {
			t.Fatalf("umask %04o: %v", umask, err)
		}
		if got := modeOf(t, folder); got != 0o700 {
			t.Errorf("umask %04o: the folder is %04o, want 0700", umask, got)
		}
		for _, parent := range []string{filepath.Join(root, "a"), filepath.Join(root, "a", "b")} {
			if got := modeOf(t, parent); got&0o077 != 0 {
				t.Errorf("umask %04o: the folder made on the way, %s, is %04o: others can read it", umask, parent, got)
			}
		}
	}
}
