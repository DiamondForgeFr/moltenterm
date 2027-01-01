// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !darwin && !linux

package wshutil

func socketPeerPid(int) int32 {
	return 0
}
