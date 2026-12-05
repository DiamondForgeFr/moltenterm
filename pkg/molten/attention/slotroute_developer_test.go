// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2768: the developer's priority and the place over the ceiling are the window's to ask. A request from a terminal is an
// agent's, whatever its JSON says: it never goes ahead of the others and never runs over the ceiling.

func TestATerminalsRequestNeverGoesAheadOrOverTheCeiling(t *testing.T) {
	t.Parallel()
	broker := oneSlotBroker()
	caller := localroute.Caller{BlockId: "block-1", IsLocalTerminal: true}
	asked := func(data resources.SlotRequest) resources.SlotStatus {
		env := slotEnv{broker: broker, runs: agentsAtWork, wait: time.Minute}
		answer, err := handleSlotCommand(context.Background(), env, molten.SlotAcquireCommand, caller, data)
		if err != nil {
			t.Fatal(err)
		}
		return answer.(resources.SlotStatus)
	}
	first := asked(resources.SlotRequest{Holder: resources.Holder{Kind: "vitest"}})
	if first.State != resources.SlotGranted {
		t.Fatalf("the one place: %+v", first)
	}
	over := asked(resources.SlotRequest{Holder: resources.Holder{Kind: "gotest"}, Over: true})
	if over.State != resources.SlotWaiting || over.InUse != 1 {
		t.Fatalf("a terminal cannot run anyway over the ceiling: %+v", over)
	}
	asked(resources.SlotRequest{Holder: resources.Holder{Kind: "tests"}})
	jumped := asked(resources.SlotRequest{Holder: resources.Holder{Kind: "build"}, Developer: true})
	if jumped.State != resources.SlotWaiting || jumped.Position != 3 {
		t.Fatalf("a terminal cannot go ahead of the others: %+v", jumped)
	}
	if work := broker.Heavy(); len(work.Holders) != 1 || work.Holders[0].Over {
		t.Errorf("only the first holds a place: %+v", work)
	}
}
