// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package resources

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

// lockFile locks the file at path, made when it is not there, without waiting. taken: somebody else has it. The lock goes
// with this process whatever ends it, and no command started from here inherits it (Go opens files close-on-exec).
func lockFile(path string) (unlock func(), taken bool, err error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, false, err
	}
	if err := unix.Flock(int(file.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		file.Close()
		return nil, errors.Is(err, unix.EWOULDBLOCK), err
	}
	return func() { file.Close() }, false, nil
}
