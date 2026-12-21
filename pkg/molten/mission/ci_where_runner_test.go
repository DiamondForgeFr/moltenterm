// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import "testing"

// #2982: a job whose remote jobs ran on the project's own machine says which one on its step, so the panel names it where it
// would say GitHub; a job that ran on GitHub's runners, or here, names none.
func TestAStepNamesTheMachineThatRanItsRemoteJobs(t *testing.T) {
	t.Parallel()
	steps := ciJobSteps([]CiJobRecord{
		{Name: "gotest", Status: CiStateSuccess, StartedAt: 1, FinishedAt: 2, Place: CiPlaceRemote, Where: "self-hosted orbit-runner run 42", Runner: "orbit-runner"},
		{Name: "vitest", Status: CiStateSuccess, StartedAt: 1, FinishedAt: 2, Place: CiPlaceRemote, Where: "github-actions run 43"},
		{Name: "lint", Status: CiStateSuccess, StartedAt: 1, FinishedAt: 2, Place: CiPlaceLocal, Runner: "orbit-runner"},
	}, nil)
	if steps[0].Runner != "orbit-runner" {
		t.Fatalf("the job's step names the machine: %+v", steps[0])
	}
	if steps[1].Runner != "" {
		t.Fatalf("a job GitHub's runners ran names none: %+v", steps[1])
	}
	if steps[2].Runner != "" {
		t.Fatalf("a job that ran here names none: %+v", steps[2])
	}
}
