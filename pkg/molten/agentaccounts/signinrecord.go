// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

// What MoltenTerm remembers of a sign-in is its own record in the data folder: that the vendor's sign-in command ended
// well and its documented status command (or, for an agent with none, the existence of its credentials file) agreed.
// The record holds a date and how it was checked, never a credential. The default folder keeps the record of the agent
// card, <agent profile>.json (pkg/molten/onboarding); another folder's account has <agent profile>@<account id>.json,
// so signing in a new folder never touches the default folder's state.

const (
	CheckedByStatus      = "status"
	CheckedByExit        = "exit"
	CheckedByCredentials = "credentials"
)

type signInRecord struct {
	SignedInAt string `json:"signedinat"`
	CheckedBy  string `json:"checkedby"`
}

// RecordKey names an account's sign-in record: its agent's profile, then "@" and its id; the default folder has the
// agent's alone.
func RecordKey(a Agent, account Account) string {
	if account.Folder == "" {
		return a.ProfileId
	}
	return a.ProfileId + "@" + account.Id
}

// SignInRecordPath is where the record of a key is kept (onboarding writes the cards' with it).
func SignInRecordPath(dataDir string, key string) string {
	return filepath.Join(dataDir, "molten", "agent-signin", key+".json")
}

// SignInRecorded tells whether a sign-in was confirmed for the key.
func SignInRecorded(dataDir string, key string) bool {
	if dataDir == "" || key == "" {
		return false
	}
	info, err := os.Stat(SignInRecordPath(dataDir, key))
	return err == nil && info.Mode().IsRegular()
}

// RecordSignIn writes the record: the folder 0700, the file 0600.
func RecordSignIn(dataDir string, key string, checkedBy string, at time.Time) error {
	path := SignInRecordPath(dataDir, key)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	data, err := json.Marshal(signInRecord{SignedInAt: at.UTC().Format(time.RFC3339), CheckedBy: checkedBy})
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0600)
}

// ClearSignIn forgets the record; no record is not an error.
func ClearSignIn(dataDir string, key string) error {
	err := os.Remove(SignInRecordPath(dataDir, key))
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}
