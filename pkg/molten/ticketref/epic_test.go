// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package ticketref

import "testing"

func TestIsEpicType(t *testing.T) {
	t.Parallel()
	for name, want := range map[string]bool{
		"Epic": true, "epic": true, "sf-epic": true, "Team epic": true,
		"Story": false, "sf-story": false, "Bug": false, "": false,
	} {
		if got := IsEpicType(name); got != want {
			t.Errorf("IsEpicType(%q) = %v, want %v", name, got, want)
		}
	}
}
