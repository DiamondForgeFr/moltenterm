// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"testing"
)

func cleanupStepIds(steps []CleanupStepResult) map[string]CleanupStepResult {
	rtn := map[string]CleanupStepResult{}
	for _, s := range steps {
		rtn[s.Id] = s
	}
	return rtn
}

// #2701 item 5: the step that moves the ticket on the workflow board is SaaSFoundry's. A project with no
// .saasfoundry.json neither plans it nor reports it; a SaaSFoundry project plans and runs it as before.
func TestTheBoardStepIsShownOnlyWithSaaSFoundry(t *testing.T) {
	t.Parallel()
	for _, withSf := range []bool{false, true} {
		f := makeCleanupFixture(t, withSf)
		merged := MergedPr{Dir: f.dir, Repo: cleanupRepo, Number: 7, Ticket: 7, HeadRef: "feature/7-thing", BaseRef: "develop"}
		planned := cleanupStepIds(f.cleaner().Plan(context.Background(), merged))
		step, ok := planned[CleanupStepTicketDone]
		if ok != withSf {
			t.Fatalf("sf %v: the plan shows the board step %v: %+v", withSf, ok, step)
		}
		if _, ok := planned[CleanupStepTicketClose]; !ok {
			t.Fatalf("sf %v: the ticket's own step stays planned", withSf)
		}

		result := cleanupStepIds(f.cleanup(CleanupRequest{}).Steps)
		done, ok := result[CleanupStepTicketDone]
		if ok != withSf || (withSf && done.State != CleanupStateDone) {
			t.Fatalf("sf %v: the cleanup reports the board step %v: %+v", withSf, ok, done)
		}

		f.prState = "OPEN"
		refused := cleanupStepIds(f.cleanup(CleanupRequest{}).Steps)
		if _, ok := refused[CleanupStepTicketDone]; ok != withSf {
			t.Fatalf("sf %v: an unconfirmed merge lists the board step %v", withSf, ok)
		}
	}
}
