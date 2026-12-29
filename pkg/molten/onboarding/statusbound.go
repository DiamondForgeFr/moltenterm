// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package onboarding

import (
	"errors"
	"os/exec"
	"time"
)

// statusWaitDelay is how long a status run waits for its output to close once the command has ended or its context has: what
// still holds it (a job a startup file left, a child of the status command, a call waiting for a human's answer) is left
// to endSession, and the run is over (FR-BOSS-018). A message of Brokk waits for this run, so it must end with its context
// whatever the developer's startup files do.
const statusWaitDelay = time.Second

// runBounded runs a status command that ends with its context and leaves nothing of its session behind. The error is the
// command's own: a command that exited well and was only waited for after its end is a command that ended well.
func runBounded(cmd *exec.Cmd) error {
	ownSession(cmd)
	cmd.WaitDelay = statusWaitDelay
	err := cmd.Run()
	endSession(cmd)
	if errors.Is(err, exec.ErrWaitDelay) {
		return nil
	}
	return err
}
