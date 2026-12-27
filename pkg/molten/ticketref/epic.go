// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package ticketref

import "strings"

// IsEpicType says whether a ticket's issue type is an Epic's, as "Epic" or the workflow's "sf-epic". An Epic is a grouper,
// not a ticket delivered in parts (FR-REV-037): what the other tickets under it still have to do is not left of the
// ticket a pull request is for. It is here, below mission and the explanation of a pull request, so that both read it
// the same way.
func IsEpicType(name string) bool {
	return strings.Contains(strings.ToLower(name), "epic")
}
