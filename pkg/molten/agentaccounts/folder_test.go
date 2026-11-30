// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"testing"
)

func skipWithoutModes(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("Windows folders carry ACLs, not Unix modes")
	}
}

func modeOf(t *testing.T, path string) os.FileMode {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return info.Mode().Perm()
}

// An account's folder holds the agent's sign-in: it is readable by the developer only whatever the umask says, and the
// folders made on the way never exceed it. These tests change the process umask, so none runs in parallel.
func TestCreateFolderIsExactly0700UnderAnyUmask(t *testing.T) {
	skipWithoutModes(t)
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

func TestCreateFolderKeepsAnExistingFolderUntilAsked(t *testing.T) {
	skipWithoutModes(t)
	t.Parallel()
	folder := filepath.Join(t.TempDir(), ".claude-pro")
	if err := os.Mkdir(folder, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(folder, 0o755); err != nil {
		t.Fatal(err)
	}
	keep := filepath.Join(folder, "keep.txt")
	if err := os.WriteFile(keep, []byte("mine"), 0o644); err != nil {
		t.Fatal(err)
	}
	info, err := InspectFolder(folder)
	if err != nil || !info.Exists || !info.IsDir || !info.Owned || info.OthersCanWrite || !info.OthersCanRead {
		t.Fatalf("%+v %v: a 0755 folder is usable and says others can read it", info, err)
	}
	if err := CreateFolder(folder, false); err != nil {
		t.Fatal(err)
	}
	if got := modeOf(t, folder); got != 0o755 {
		t.Errorf("without the developer's answer the folder became %04o", got)
	}
	if err := CreateFolder(folder, true); err != nil {
		t.Fatal(err)
	}
	if got := modeOf(t, folder); got != 0o700 {
		t.Errorf("restricted: %04o, want 0700", got)
	}
	if data, err := os.ReadFile(keep); err != nil || string(data) != "mine" {
		t.Errorf("the folder's content changed: %q %v", data, err)
	}
}

func TestCreateFolderRefusesWhatOthersCanWriteAndFiles(t *testing.T) {
	skipWithoutModes(t)
	t.Parallel()
	root := t.TempDir()
	open := filepath.Join(root, "open")
	if err := os.Mkdir(open, 0o777); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(open, 0o777); err != nil {
		t.Fatal(err)
	}
	if err := CreateFolder(open, false); err == nil {
		t.Error("a folder writable by others was accepted")
	}
	group := filepath.Join(root, "group")
	if err := os.Mkdir(group, 0o770); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(group, 0o770); err != nil {
		t.Fatal(err)
	}
	if err := CreateFolder(group, true); err == nil {
		t.Error("a folder writable by its group was accepted")
	}
	file := filepath.Join(root, "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := CreateFolder(file, false); err == nil {
		t.Error("a file was accepted as a folder")
	}
}

func TestCheckFolderUsableRefusesAnotherOwner(t *testing.T) {
	t.Parallel()
	if err := CheckFolderUsable(FolderInfo{Exists: true, IsDir: true, Owned: false}); err == nil {
		t.Error("a folder of another user was accepted")
	}
	if err := CheckFolderUsable(FolderInfo{Exists: true, IsDir: true, Owned: true}); err != nil {
		t.Errorf("an owned private folder was refused: %v", err)
	}
	if err := CheckFolderUsable(FolderInfo{}); err != nil {
		t.Errorf("a folder that does not exist yet was refused: %v", err)
	}
}

func TestExpandFolderStoresOneAbsoluteCleanString(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	tests := map[string]string{
		"~/.claude-pro":             filepath.Join(home, ".claude-pro"),
		"~":                         home,
		filepath.Join(home, "a/"):   filepath.Join(home, "a"),
		filepath.Join(home, "a/.."): home,
	}
	for in, want := range tests {
		if got, err := ExpandFolder(in, home); err != nil || got != want {
			t.Errorf("%q: got %q %v, want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "   ", "relative/dir", ".claude", "a\x00b"} {
		if _, err := ExpandFolder(bad, home); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if _, err := ExpandFolder("~/x", ""); err == nil {
		t.Error("~ without a home accepted")
	}
}

// The keychain item of Claude Code is keyed to the folder's exact characters: a link is never resolved into another string.
func TestExpandFolderKeepsALinkAsWritten(t *testing.T) {
	skipWithoutModes(t)
	t.Parallel()
	root := t.TempDir()
	target := filepath.Join(root, "real")
	link := filepath.Join(root, "link")
	if err := os.Mkdir(target, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if got, err := ExpandFolder(link, root); err != nil || got != link {
		t.Errorf("got %q %v, want the link as written", got, err)
	}
}
