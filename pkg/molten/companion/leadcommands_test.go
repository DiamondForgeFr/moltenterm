// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2902: a lead's own background commands count only while a process of the lead still writes their output. An invented
// lead process tree and invented task ids.

// commandsLead is a Manager whose lead "lead-2902" runs in the evidence fixture's tree (procs) and holds commands.
type commandsLead struct {
	m     *Manager
	lock  sync.Mutex
	held  []LeadCommand
	ended []string
}

func makeCommandsLead(t *testing.T, now time.Time, held []LeadCommand, procs []evProc, pid int32) *commandsLead {
	t.Helper()
	c := &commandsLead{m: MakeManager(), held: held}
	c.m.now = func() time.Time { return now }
	c.m.runOf = func(blockId string) (molten.AgentRunInfo, bool) {
		return molten.AgentRunInfo{BlockId: blockId, Agent: molten.AgentIdClaude, Running: true, Pid: pid}, true
	}
	tree := makeEvTable(procs...)
	c.m.procTable = func() (*proctree.Table, error) { return tree.table, nil }
	c.m.procCwd, c.m.openFiles = tree.cwd, tree.files
	c.m.leadCommands = func(blockId string) []LeadCommand {
		c.lock.Lock()
		defer c.lock.Unlock()
		return append([]LeadCommand(nil), c.held...)
	}
	c.m.endLeadCommands = func(blockId string, ids []string) {
		c.lock.Lock()
		defer c.lock.Unlock()
		c.ended = append(c.ended, ids...)
	}
	return c
}

func TestLeadCommandWithNoSignForADayNoLongerCounts(t *testing.T) {
	t.Parallel()
	if !evidenceSupported {
		t.Skip("the process table's open files are not read on this platform")
	}
	now := time.Now()
	dayAgo := now.Add(-24 * time.Hour).UnixMilli()
	held := []LeadCommand{{Id: "bq2902gone", Since: dayAgo}, {Id: "bq2902live", Since: dayAgo}}
	live := []evProc{{pid: 4200, cwd: evLeadCwd, files: []string{"/dev/null", evTasksPath + "bq2902live.output"}}}
	c := makeCommandsLead(t, now, held, live, evLeadPid)

	left := c.m.settleLeadCommands("lead-2902")
	if !reflect.DeepEqual(c.ended, []string{"bq2902gone"}) {
		t.Fatalf("the command whose output nothing writes ended, the one still written did not: %v", c.ended)
	}
	if !left {
		t.Errorf("a command is left: the lead is read again")
	}
}

func TestLeadCommandsAllEndedStopTheReads(t *testing.T) {
	t.Parallel()
	if !evidenceSupported {
		t.Skip("the process table's open files are not read on this platform")
	}
	now := time.Now()
	held := []LeadCommand{{Id: "bq2902a", Since: now.Add(-2 * time.Hour).UnixMilli()}, {Id: "bq2902b", Since: now.Add(-30 * time.Hour).UnixMilli()}}
	c := makeCommandsLead(t, now, held, nil, evLeadPid)

	if c.m.settleLeadCommands("lead-2902") {
		t.Errorf("nothing is left to read again")
	}
	if !reflect.DeepEqual(c.ended, []string{"bq2902a", "bq2902b"}) {
		t.Fatalf("both ended: %v", c.ended)
	}
}

func TestLeadCommandJustReportedWaitsForItsProcess(t *testing.T) {
	t.Parallel()
	if !evidenceSupported {
		t.Skip("the process table's open files are not read on this platform")
	}
	now := time.Now()
	c := makeCommandsLead(t, now, []LeadCommand{{Id: "bq2902new", Since: now.Add(-2 * time.Second).UnixMilli()}}, nil, evLeadPid)

	if !c.m.settleLeadCommands("lead-2902") || len(c.ended) != 0 {
		t.Fatalf("a command reported seconds ago is left alone until its process can show: %v", c.ended)
	}
}

func TestLeadCommandsWithoutTheLeadsProcessTreeKeepTheirCount(t *testing.T) {
	t.Parallel()
	now := time.Now()
	held := []LeadCommand{{Id: "bq2902far", Since: now.Add(-24 * time.Hour).UnixMilli()}}
	// No pid: the process tree did not find the lead (another computer, a run not located yet).
	c := makeCommandsLead(t, now, held, nil, 0)

	if !c.m.settleLeadCommands("lead-2902") || len(c.ended) != 0 {
		t.Fatalf("without evidence either way nothing is ended: %v", c.ended)
	}
}

func TestSweepLeadNowSettlesTheLeadsCommands(t *testing.T) {
	t.Parallel()
	if !evidenceSupported {
		t.Skip("the process table's open files are not read on this platform")
	}
	now := time.Now()
	c := makeCommandsLead(t, now, []LeadCommand{{Id: "bq2902sweep", Since: now.Add(-24 * time.Hour).UnixMilli()}}, nil, evLeadPid)
	m, _ := leadManager(t, t.TempDir())
	m.now, m.runOf, m.procTable, m.procCwd, m.openFiles = c.m.now, c.m.runOf, c.m.procTable, c.m.procCwd, c.m.openFiles
	m.leadCommands, m.endLeadCommands = c.m.leadCommands, c.m.endLeadCommands

	m.SweepLeadNow("lead-2902")
	if !reflect.DeepEqual(c.ended, []string{"bq2902sweep"}) {
		t.Fatalf("the lead's read ends its stale command: %v", c.ended)
	}
}
