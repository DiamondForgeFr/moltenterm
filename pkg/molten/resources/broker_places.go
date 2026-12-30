// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

// HeldPlaces lists the places held now, the small runs' included, each with the process it belongs to: the look for heavy commands outside the queue
// (#2771) tells a command that runs under a place from one that runs with none. It only reads: no sweep, no grant.
func (b *Broker) HeldPlaces() []HolderRef {
	b.lock.Lock()
	defer b.lock.Unlock()
	return b.refsLocked()
}
