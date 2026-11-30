// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"crypto/rand"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

// Account is one entry of the setting agent:accounts.
type Account = wconfig.AgentAccountConfig

const (
	MinNameRunes = 1
	MaxNameRunes = 24
	// maxAccounts bounds the list, a hand-edited file included.
	maxAccounts = 64
)

// The ways an entry of the setting is refused. They are codes the window words in the interface language.
const (
	IgnoredUnknownAgent    = "unknownagent"
	IgnoredBadId           = "badid"
	IgnoredDuplicateId     = "duplicateid"
	IgnoredBadName         = "badname"
	IgnoredDuplicateName   = "duplicatename"
	IgnoredBadFolder       = "badfolder"
	IgnoredDefaultFolder   = "defaultfolder"
	IgnoredDuplicateFolder = "duplicatefolder"
	IgnoredInsideProject   = "insideproject"
	IgnoredTooMany         = "toomany"
)

// Ignored is an entry of the setting that is not used, and why: the Accounts block shows it as ignored, and the file
// is left as the developer wrote it.
type Ignored struct {
	Index  int    `json:"index"`
	Id     string `json:"id,omitempty"`
	Agent  string `json:"agent,omitempty"`
	Name   string `json:"name,omitempty"`
	Folder string `json:"folder,omitempty"`
	// Code is one of the IgnoredXxx constants.
	Code string `json:"code"`
}

// Env is what the rules need of the computer: the home folder, where an agent's default folder is.
type Env struct {
	Home string
}

var idPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

const idAlphabet = "abcdefghijklmnopqrstuvwxyz234567"
const idLength = 6

// MakeId is six random characters of the base32 alphabet. A rename keeps the id, so the bindings survive.
func MakeId() (string, error) {
	buf := make([]byte, idLength)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("no random id: %w", err)
	}
	for i, b := range buf {
		buf[i] = idAlphabet[int(b)%len(idAlphabet)]
	}
	return string(buf), nil
}

func validId(id string) bool {
	return idPattern.MatchString(id) && id != AccountDefault && id != ReplaceInherit
}

// CleanName is a name of 1 to 24 characters with no slash and no control character, its spaces trimmed.
func CleanName(name string) (string, error) {
	name = strings.TrimSpace(name)
	n := utf8.RuneCountInString(name)
	if n < MinNameRunes || n > MaxNameRunes {
		return "", fmt.Errorf("an account name has %d to %d characters", MinNameRunes, MaxNameRunes)
	}
	if strings.ContainsAny(name, `/\`) {
		return "", fmt.Errorf("an account name has no slash")
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return "", fmt.Errorf("an account name has no control character")
		}
	}
	return name, nil
}

func sameName(a string, b string) bool {
	return strings.EqualFold(a, b)
}

// SamePath compares two folders as written once cleaned: the stored string is what the agent gets, so two spellings of
// a folder are two accounts as far as the keychain goes, and the second is refused by the folder's own check.
func SamePath(a string, b string) bool {
	return filepath.Clean(a) == filepath.Clean(b)
}

// validateEntry checks one entry on its own: the rules that need no other entry and no file.
func validateEntry(a Account, env Env) string {
	if _, ok := FindAgent(a.Agent); !ok {
		return IgnoredUnknownAgent
	}
	if !validId(a.Id) {
		return IgnoredBadId
	}
	if _, err := CleanName(a.Name); err != nil || a.Name != strings.TrimSpace(a.Name) {
		return IgnoredBadName
	}
	if a.Folder == "" {
		return ""
	}
	if !filepath.IsAbs(a.Folder) || filepath.Clean(a.Folder) != a.Folder || strings.ContainsRune(a.Folder, 0) {
		return IgnoredBadFolder
	}
	agent, _ := FindAgent(a.Agent)
	if env.Home != "" && SamePath(a.Folder, agent.DefaultFolder(env.Home)) {
		return IgnoredDefaultFolder
	}
	return ""
}

// Validate keeps the entries of the setting that can be used, in order, and says why the others cannot (FR-ACCT-001):
// a known agent, an id, a name of 1 to 24 characters with no slash unique per agent, an absolute and clean folder
// that is not the agent's default one and that no other account uses, and one default-folder entry at most per agent.
// An entry that fails is dropped from the effective list, never rewritten.
func Validate(entries []Account, env Env) ([]Account, []Ignored) {
	var valid []Account
	var ignored []Ignored
	ids := map[string]bool{}
	for i, a := range entries {
		reason := validateEntry(a, env)
		switch {
		case reason != "":
		case len(valid) >= maxAccounts:
			reason = IgnoredTooMany
		case ids[a.Id]:
			reason = IgnoredDuplicateId
		default:
			for _, other := range valid {
				if other.Agent == a.Agent && sameName(other.Name, a.Name) {
					reason = IgnoredDuplicateName
				} else if other.Agent == a.Agent && a.Folder == "" && other.Folder == "" {
					reason = IgnoredDuplicateFolder
				} else if a.Folder != "" && other.Folder != "" && SamePath(other.Folder, a.Folder) {
					reason = IgnoredDuplicateFolder
				}
				if reason != "" {
					break
				}
			}
		}
		if reason != "" {
			ignored = append(ignored, Ignored{Index: i, Id: a.Id, Agent: a.Agent, Name: a.Name, Folder: a.Folder, Code: reason})
			continue
		}
		ids[a.Id] = true
		valid = append(valid, a)
	}
	return valid, ignored
}

// Find is the account with an id among the effective ones.
func Find(accounts []Account, id string) (Account, bool) {
	for _, a := range accounts {
		if a.Id == id {
			return a, true
		}
	}
	return Account{}, false
}

// OfAgent lists the accounts of one agent.
func OfAgent(accounts []Account, agent string) []Account {
	var rtn []Account
	for _, a := range accounts {
		if a.Agent == agent {
			rtn = append(rtn, a)
		}
	}
	return rtn
}
