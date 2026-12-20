// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2986 (FR-MC-055): a heavy run says which project it works for, so that the developer's priorities can order it. The
// request names the folder; wavesrv keeps it only when it is a project MoltenTerm knows.

func TestAProjectFolderIsKeptOnlyWhenItIsCleanAbsoluteAndKnown(t *testing.T) {
	t.Parallel()
	project := filepath.Join(t.TempDir(), "alpha")
	known := func(dir string) bool { return dir == project }
	for _, tc := range []struct {
		name  string
		dir   string
		known func(string) bool
		want  string
	}{
		{"a known project", project, known, project},
		{"nothing named", "", known, ""},
		{"a relative folder", "alpha", known, ""},
		{"an unclean folder", project + string(filepath.Separator) + ".." + string(filepath.Separator) + "alpha", known, ""},
		{"a trailing separator", project + string(filepath.Separator), known, ""},
		{"a folder nobody knows", filepath.Join(filepath.Dir(project), "other"), known, ""},
		{"nobody can tell", project, nil, ""},
	} {
		if got := cleanSlotDir(tc.dir, tc.known); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestARunInsideAnAgentsTerminalFinishesWhatTheAgentWorksOn(t *testing.T) {
	t.Parallel()
	runs := agentsAtWork()
	inAgent := nameSlotHolder(resources.Holder{AgentPid: 300}, localroute.Caller{BlockId: "block-2"}, runs, testWorkspaceOf)
	if !inAgent.Finishing {
		t.Errorf("a run of an agent's own terminal goes before a new agent of its priority: %+v", inAgent)
	}
	alone := nameSlotHolder(resources.Holder{Finishing: true}, localroute.Caller{BlockId: "block-9"}, runs, testWorkspaceOf)
	if alone.Finishing {
		t.Errorf("a terminal with no agent cannot claim it finishes an agent's work: %+v", alone)
	}
}

func TestTheProjectOfARequestReachesTheBrokerWhenMoltenTermKnowsIt(t *testing.T) {
	t.Parallel()
	project := filepath.Join(t.TempDir(), "alpha")
	broker := oneSlotBroker()
	env := slotEnv{broker: broker, runs: agentsAtWork, workspaceOf: testWorkspaceOf, wait: time.Minute,
		knownProject: func(dir string) bool { return dir == project }}
	caller := localroute.Caller{BlockId: "block-1", IsLocalTerminal: true}
	pid := int32(os.Getpid())

	held := resources.SlotRequest{Holder: resources.Holder{Pid: pid, Kind: "vitest", Dir: project}}
	if _, err := handleSlotCommand(context.Background(), env, molten.SlotAcquireCommand, caller, held); err != nil {
		t.Fatal(err)
	}
	queued := resources.SlotRequest{Holder: resources.Holder{Pid: pid, Kind: "gotest", Dir: filepath.Join(filepath.Dir(project), "unknown")}}
	if _, err := handleSlotCommand(context.Background(), env, molten.SlotAcquireCommand, caller, queued); err != nil {
		t.Fatal(err)
	}
	work := broker.Heavy()
	if len(work.Holders) != 1 || work.Holders[0].Dir != project {
		t.Errorf("the holder's project: %+v", work.Holders)
	}
	if len(work.Queued) != 1 || work.Queued[0].Dir != "" {
		t.Errorf("a folder MoltenTerm does not know is dropped, and the run goes by the rest: %+v", work.Queued)
	}
}
