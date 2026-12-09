// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
)

// The launcher's reports outlive a restart of MoltenTerm (#2663), as the durable terminals and their agents do: they
// are kept in MoltenTerm's own data folder, never the project's, each with what tells its run apart after a restart
// (the process and its start time, the session its hooks named). A report goes with its run; at start, the reports
// whose process is gone are dropped.

const (
	integrationReportsFileName = "agent-integration-reports.json"
	// Start times are compared within a second: platforms round them differently (proctree.Table.Same).
	integrationPidStartSlack = 1000
)

// agentStatesStartMs: when this wavesrv started. A run whose process is older ran through a restart.
var agentStatesStartMs = time.Now().UnixMilli()

type storedIntegrationReport struct {
	Report    molten.AgentIntegrationReport `json:"report"`
	SessionId string                        `json:"sessionid,omitempty"`
	PidStart  int64                         `json:"pidstart,omitempty"`
}

type storedIntegrationReports struct {
	Reports []storedIntegrationReport `json:"reports"`
}

type integrationStore struct {
	path      string
	writeLock sync.Mutex
	// schedule runs a write: off the caller's goroutine in wavesrv, since callers may hold the agent states' lock; in
	// place in tests.
	schedule func(fn func())
}

func makeIntegrationStore(path string, schedule func(fn func())) *integrationStore {
	return &integrationStore{path: path, schedule: schedule}
}

func (s *integrationStore) read() []storedIntegrationReport {
	data, err := os.ReadFile(s.path)
	if err != nil {
		return nil
	}
	var stored storedIntegrationReports
	if err := json.Unmarshal(data, &stored); err != nil {
		log.Printf("molten: agent integration reports unreadable, starting over: %v\n", err)
		return nil
	}
	return stored.Reports
}

// write takes the reports' snapshot once it holds the write lock: the last write always has the latest reports.
func (s *integrationStore) write(snapshot func() []storedIntegrationReport) {
	s.writeLock.Lock()
	defer s.writeLock.Unlock()
	data, err := json.Marshal(storedIntegrationReports{Reports: snapshot()})
	if err != nil {
		log.Printf("molten: agent integration reports not kept: %v\n", err)
		return
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0700); err != nil {
		log.Printf("molten: agent integration reports not kept: %v\n", err)
		return
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		log.Printf("molten: agent integration reports not kept: %v\n", err)
		return
	}
	if err := os.Rename(tmp, s.path); err != nil {
		log.Printf("molten: agent integration reports not kept: %v\n", err)
	}
}

func samePidStart(a int64, b int64) bool {
	if a <= 0 || b <= 0 {
		return true
	}
	diff := a - b
	return diff > -integrationPidStartSlack && diff < integrationPidStartSlack
}

// loadIntegrationReports reads back the reports kept before the restart; wavesrv calls it once at startup.
func loadIntegrationReports() {
	defer func() {
		panichandler.PanicHandler("molten:loadIntegrationReports", recover())
	}()
	dataDir := wavebase.GetWaveDataDir()
	if dataDir == "" {
		return
	}
	schedule := func(fn func()) {
		go func() {
			defer func() {
				panichandler.PanicHandler("molten:writeIntegrationReports", recover())
			}()
			fn()
		}()
	}
	table, err := proctree.Cached(proctree.MaxAgeLoop)
	if err != nil {
		table = nil
	}
	alive := func(pid int, startMs int64) bool {
		if table == nil {
			// Unreadable process table: the report stays, and only the same process or session finds it.
			return true
		}
		return table.Same(int32(pid), startMs)
	}
	defaultIntegrationReports.load(makeIntegrationStore(filepath.Join(dataDir, "molten", integrationReportsFileName), schedule), alive)
}

// reportLostAtRestart tells whether a run with no report lost it to a restart of MoltenTerm: its process is older than
// this wavesrv, and its arguments, when they can be read, carry the launcher's integration.
func reportLostAtRestart(rec agentRunRecord, hasRun bool, startMs int64, argsOf func(pid int32) []string) bool {
	if !hasRun || !rec.running || rec.pid == 0 || rec.pidStart <= 0 || rec.pidStart >= startMs {
		return false
	}
	args := argsOf(rec.pid)
	if len(args) == 0 {
		return true
	}
	return agentlaunch.IntegrationInArgs(rec.agent, args).Integrated
}

// AgentReportLost tells whether the agent running in a block has no launcher report because MoltenTerm restarted since
// it started, and could not get it back (#2663): it was not started outside the launcher.
func AgentReportLost(blockId string) bool {
	if _, ok := AgentIntegration(blockId); ok {
		return false
	}
	rec, hasRun := defaultAgentStates.runRecord(blockId)
	return reportLostAtRestart(rec, hasRun, agentStatesStartMs, func(pid int32) []string {
		_, args := readProcessArgs(pid)
		return args
	})
}
