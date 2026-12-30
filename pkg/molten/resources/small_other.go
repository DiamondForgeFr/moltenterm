// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !darwin && !linux

package resources

import "errors"

// lockFile: nothing here shares a place between two MoltenTerms, so a small run takes its turn in the queue.
func lockFile(string) (unlock func(), taken bool, err error) {
	return nil, false, errors.ErrUnsupported
}
