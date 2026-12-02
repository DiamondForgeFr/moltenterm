// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"os"
	"path/filepath"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// The test binary started again as a stand-in for wavesrv (#2768): it holds a heavy-work place and runs one job of the local
// CI in it, then waits for its job. A test kills it the way a crash does and looks at what happened to the job. It runs no
// test: TestMain hands it the process when ciHelperEnv is set.
const (
	ciHelperEnv  = "MISSION_TEST_CI_HELPER"
	ciHelperDir  = "MISSION_TEST_CI_DIR"
	ciHelperPids = "MISSION_TEST_CI_PIDS"
)

func runCiHelper() int {
	dir := os.Getenv(ciHelperDir)
	broker := resources.MakeBroker(resources.BrokerConfig{})
	c := MakeCi(filepath.Join(dir, "ci"), nil, nil, nil)
	c.UseSlots(broker)
	if err := c.claim(dir, "run"); err != nil {
		return 90
	}
	held, err := resources.Take(context.Background(), broker, resources.SlotRequest{Holder: resources.Holder{Kind: "moltenci"}}, nil)
	if err != nil {
		return 91
	}
	defer held.Release()
	out, err := os.Create(filepath.Join(dir, "job.log"))
	if err != nil {
		return 92
	}
	defer out.Close()
	command := "echo $$ > '" + os.Getenv(ciHelperPids) + "'; exec sleep 600"
	if _, err := c.runCommand(dir, "job", dir, command, nil, out, jobRun{place: held}); err != nil {
		return 93
	}
	return 0
}
