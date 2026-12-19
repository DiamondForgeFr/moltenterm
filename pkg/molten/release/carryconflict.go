// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"path/filepath"
	"strings"
	"sync"
)

// The carries that conflict (FR-REL-008, FR-REL-010): the watch that carries the line's fixes to the trunk finds them, and
// the Project panel says which fix waits for the developer's hands, with what handing it to the project's coding agent
// needs (the notification's own action). It lives in the process, as the watch does: a carry that conflicts is found again
// at the first pass of a MoltenTerm that starts.

// CarryConflictFacts is what a hand-over of a conflicting carry needs.
type CarryConflictFacts struct {
	// The files that conflict, and the carry branch the agent resolves them on.
	Files  []string `json:"files"`
	Branch string   `json:"branch"`
	// The commits to cherry-pick, oldest first, the mainline of a merge commit (0 when none), the title of the carry pull
	// request and the source line of its body.
	Commits  []string `json:"commits"`
	Mainline int      `json:"mainline,omitempty"`
	PrTitle  string   `json:"prtitle,omitempty"`
	Source   string   `json:"source,omitempty"`
}

var conflictedCarries = struct {
	lock  sync.Mutex
	facts map[string]CarryConflictFacts
}{facts: map[string]CarryConflictFacts{}}

func conflictedKey(dir string, key string) string {
	return filepath.Clean(dir) + "\x00" + key
}

// NoteCarryConflict says that the carry of a source of a project conflicts; nil says it no longer does.
func NoteCarryConflict(dir string, key string, facts *CarryConflictFacts) {
	conflictedCarries.lock.Lock()
	defer conflictedCarries.lock.Unlock()
	if facts != nil {
		conflictedCarries.facts[conflictedKey(dir, key)] = *facts
		return
	}
	delete(conflictedCarries.facts, conflictedKey(dir, key))
}

// ForgetCarryConflicts forgets every conflict of a project: its release line is gone.
func ForgetCarryConflicts(dir string) {
	conflictedCarries.lock.Lock()
	defer conflictedCarries.lock.Unlock()
	prefix := filepath.Clean(dir) + "\x00"
	for key := range conflictedCarries.facts {
		if strings.HasPrefix(key, prefix) {
			delete(conflictedCarries.facts, key)
		}
	}
}

// CarryConflictOf is what the watch found of the conflict of a source's carry; nil when it does not conflict.
func CarryConflictOf(dir string, key string) *CarryConflictFacts {
	conflictedCarries.lock.Lock()
	defer conflictedCarries.lock.Unlock()
	facts, ok := conflictedCarries.facts[conflictedKey(dir, key)]
	if !ok {
		return nil
	}
	return &facts
}
