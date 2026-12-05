// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"github.com/wavetermdev/waveterm/pkg/molten/jobline"
)

// What a background command is, in plain words (#2502, FR-SHELL-018): the sub-agent's command line is read only to
// name its job. The reading itself is pkg/molten/jobline's (#2583, #2767), which the main session's background commands
// and the heavy-work slots share: the line is never kept, only the kind and, for an npm script, the script's name.

const maxJobArgLength = jobline.MaxArgLength

// classifyBackgroundCommand names what a command line starts, in the molten.Job* kinds.
func classifyBackgroundCommand(command string) (string, string) {
	return jobline.Classify(command)
}
