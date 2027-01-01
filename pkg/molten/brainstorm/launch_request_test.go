// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brainstorm

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

// The line that starts the agent on the settled subject is recorded as MoltenTerm's own (FR-CONV-007, AC-5). Not
// parallel: the records' store is the process's own.
func TestTheHandedOffSubjectIsARequest(t *testing.T) {
	store := agentrequest.MakeStore(t.TempDir())
	agentrequest.SetLive(store, nil, nil)
	t.Cleanup(func() { agentrequest.SetLive(nil, nil, nil) })
	l := makeLaunchFixture(t)
	got := l.s.HandoffStart(l.seenHandoff(t, "", "Write the note model."))
	if got.Launch == nil || !got.Launch.Typed {
		t.Fatalf("start %+v", got)
	}
	entries, err := os.ReadDir(l.handoffDir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("hand-off briefs %v, %v", entries, err)
	}
	now := time.Now().UnixMilli()
	line := "[From Brokk (MoltenTerm), on the developer's click] " + HandoffLine(filepath.Join(l.handoffDir, entries[0].Name()))
	found := store.Match(agentrequest.Read{BlockId: got.Launch.Block, Agent: got.Launch.Agent, Session: "s1", Run: now, Sure: true,
		Messages: []agentrequest.Message{{Key: "o0", At: now, Text: line}}})
	if recs := found["o0"].Records; len(recs) != 1 || recs[0].Kind != agentrequest.KindBrainstorm || !recs[0].Click {
		t.Fatalf("the first message is %+v", found)
	}
}
