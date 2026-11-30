// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// The folder of an account is where the agent keeps its sign-in (Claude Code's .credentials.json, Codex's auth.json) or
// the key of the keychain item that holds it: it is created readable by the developer only, and an existing one is
// accepted only when others cannot write to it (the checks of agent:sessionroots, #141).

const folderMode fs.FileMode = 0700

// maxPathBytes bounds a folder typed by hand or read from the setting.
const maxPathBytes = 4096

// ExpandFolder makes a folder typed by the developer absolute and clean: "~" is expanded once, here, so the account
// stores and exports the same string for ever (the keychain item of Claude Code is keyed to its exact characters).
// Links are not resolved.
func ExpandFolder(raw string, home string) (string, error) {
	folder := strings.TrimSpace(raw)
	if folder == "" || len(folder) > maxPathBytes || strings.ContainsRune(folder, 0) {
		return "", fmt.Errorf("invalid folder")
	}
	if folder == "~" || strings.HasPrefix(folder, "~/") || strings.HasPrefix(folder, `~\`) {
		if home == "" {
			return "", fmt.Errorf("no home folder")
		}
		folder = filepath.Join(home, folder[1:])
	}
	if !filepath.IsAbs(folder) {
		return "", fmt.Errorf("the folder of an account must be an absolute path")
	}
	return filepath.Clean(folder), nil
}

// FolderInfo is what a folder is on disk, for the add dialog and the row of an account.
type FolderInfo struct {
	Exists bool `json:"exists"`
	IsDir  bool `json:"isdir"`
	// Owned and Private: the developer owns it and neither its group nor others can write to it.
	Owned bool `json:"owned"`
	// OthersCanWrite: its group or others can write to it. Such a folder is refused as an account, and as a session
	// root of the companion.
	OthersCanWrite bool `json:"otherscanwrite"`
	// OthersCanRead: its group or others can read it. It is accepted, and the dialog offers to restrict it to the
	// developer ("Restrict to you only"); it is never changed without that answer.
	OthersCanRead bool `json:"otherscanread"`
}

// InspectFolder reads what a folder is, following links as the agent does.
func InspectFolder(path string) (FolderInfo, error) {
	info, err := os.Stat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return FolderInfo{}, nil
	}
	if err != nil {
		return FolderInfo{}, err
	}
	rtn := FolderInfo{Exists: true, IsDir: info.IsDir()}
	rtn.Owned = ownedByUser(info)
	perm := info.Mode().Perm()
	rtn.OthersCanWrite = perm&0o022 != 0
	rtn.OthersCanRead = perm&0o044 != 0
	return rtn, nil
}

// CheckFolderUsable refuses a folder that cannot be an account: not a folder, someone else's, or writable by others.
func CheckFolderUsable(info FolderInfo) error {
	if !info.Exists {
		return nil
	}
	if !info.IsDir {
		return fmt.Errorf("the folder is a file")
	}
	if !info.Owned {
		return fmt.Errorf("the folder belongs to another user")
	}
	if info.OthersCanWrite {
		return fmt.Errorf("the folder is writable by other users")
	}
	return nil
}

// CreateFolder makes the folder readable by the developer only. MkdirAll applies the umask, which can only remove bits,
// so the mode is set again once the folder exists; the folders MkdirAll made above it are created the same way, never
// wider than 0700. A folder that exists keeps its content and gets its mode only when restrict says so.
func CreateFolder(path string, restrict bool) error {
	info, err := InspectFolder(path)
	if err != nil {
		return err
	}
	if info.Exists {
		if err := CheckFolderUsable(info); err != nil {
			return err
		}
		if restrict && info.OthersCanRead {
			return os.Chmod(path, folderMode)
		}
		return nil
	}
	if err := os.MkdirAll(path, folderMode); err != nil {
		return err
	}
	return os.Chmod(path, folderMode)
}
