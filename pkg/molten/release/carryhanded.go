// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"path/filepath"
	"sync"
)

// The carries a developer handed to a coding agent (FR-REL-008, "Hand it to the agent"): while the agent works on one, the
// watch neither tells its conflict again nor opens a carry pull request of its own for it, which would be a second one
// beside the agent's. The agent's follow marks a carry when it starts and unmarks it when the agent stops or its terminal
// is gone. It lives in the process, as the agent does: a MoltenTerm that was closed has no agent left to wait for.

var handedCarries = struct {
	lock sync.Mutex
	keys map[string]int
}{keys: map[string]int{}}

func handedKey(dir string, key string) string {
	return filepath.Clean(dir) + "\x00" + key
}

// CarrySourceKey is the key the watch and a carry give the merged pull request that is carried.
func CarrySourceKey(pr int) string {
	return carryPrKey(pr)
}

// MarkCarryHanded says that an agent works on the carry of a source of a project. Each mark is undone by one unmark.
func MarkCarryHanded(dir string, key string) {
	handedCarries.lock.Lock()
	defer handedCarries.lock.Unlock()
	handedCarries.keys[handedKey(dir, key)]++
}

func UnmarkCarryHanded(dir string, key string) {
	handedCarries.lock.Lock()
	defer handedCarries.lock.Unlock()
	k := handedKey(dir, key)
	if handedCarries.keys[k] <= 1 {
		delete(handedCarries.keys, k)
		return
	}
	handedCarries.keys[k]--
}

// CarryHanded tells whether an agent works on the carry of a source of a project.
func CarryHanded(dir string, key string) bool {
	handedCarries.lock.Lock()
	defer handedCarries.lock.Unlock()
	return handedCarries.keys[handedKey(dir, key)] > 0
}
