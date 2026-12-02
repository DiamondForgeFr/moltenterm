// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package proctree

import (
	"io"
	"os"
	"testing"
)

// helperEnv makes this test binary a process that does nothing until its input closes: a child of a test that is no system
// binary (the kernel hides the environment of a platform binary such as sleep).
const helperEnv = "MOLTEN_PROCTREE_TEST_HELPER"

func TestMain(m *testing.M) {
	if os.Getenv(helperEnv) != "" {
		_, _ = io.Copy(io.Discard, os.Stdin)
		os.Exit(0)
	}
	os.Exit(m.Run())
}
