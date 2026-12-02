// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"fmt"

	"github.com/shirou/gopsutil/v4/disk"
)

// LowDiskFree is the free space under which a heavy command is warned of the volume it runs on: a build or a test run that
// fills the disk fails far from its cause (#2773, FR-SHELL-161). The rate at which the disk is read or written is not
// measured: it proved not to be what limited the heavy work.
const LowDiskFree = 5 * GiB

// Volume is the free and the total space of one volume, in bytes.
type Volume struct {
	Free  int64 `json:"free"`
	Total int64 `json:"total"`
}

// Disk is what the budget says of disk space: the volume MoltenTerm keeps its data on. A heavy command is warned of its own
// folder's volume, the worktree's, by `molten slot run` (LowDiskLine), which is where that folder is known. The same on
// every system.
type Disk struct {
	// Data is absent when the volume could not be read.
	Data *Volume `json:"data,omitempty"`
	// Low: less than LowDiskFree is free on the volume the data lives on.
	Low bool `json:"low"`
}

// judged says whether the volume is short of space.
func (d Disk) judged() Disk {
	d.Low = d.Data != nil && d.Data.Free < LowDiskFree
	return d
}

// ReadVolume reads the volume the folder is on, with the memory library's disk reading, which every system gives. False when
// it could not be read: nothing is guessed.
func ReadVolume(path string) (Volume, bool) {
	if path == "" {
		return Volume{}, false
	}
	usage, err := disk.Usage(path)
	if err != nil || usage == nil || usage.Total == 0 {
		return Volume{}, false
	}
	return Volume{Free: int64(usage.Free), Total: int64(usage.Total)}, true
}

// IsLowDisk says whether that much free space is short for a heavy command.
func IsLowDisk(free int64) bool {
	return free >= 0 && free < LowDiskFree
}

// LowDiskLine is the one line a wrapper prints before a heavy command when the volume it runs on is short of space. The
// words stay English: an agent reads them. They name no system.
func LowDiskLine(free int64) string {
	return fmt.Sprintf("only %s free on the volume this folder is on: a build or a test run may fail for want of space", gib(free))
}
