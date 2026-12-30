// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
)

// What the agent launcher added to each pane's agent run (FR-SHELL-036, DS-SHELL-051): the launcher reports before it
// starts the agent, the companion, the hook offer and `molten agent integration status` read it while that run lasts.
// The reports are also kept on disk, so a run that outlives a restart of MoltenTerm keeps its report
// (agentintegrationstore.go, #2663).

const (
	maxIntegrationReports = 1000
	// The launcher reports just before the agent starts; a run that started earlier than this before the report is
	// another one.
	integrationReportSlack = 5 * time.Second
	// Without any run known for the block (no shell integration, process not seen yet), a report holds this long.
	integrationReportUntracked = 30 * time.Second
	maxIntegrationItems        = 16
	maxIntegrationText         = 512
	// The parts turned off for an agent: as many as its choices may hold (agentchoices).
	maxIntegrationParts = 400
)

type integrationEntry struct {
	report molten.AgentIntegrationReport
	// sessionId, pidStart: what tells the report's run apart after a restart, learned from the run it spoke for.
	sessionId string
	pidStart  int64
	// restored: read back from disk at start. It speaks only for the same process, or the session its hooks named, never
	// for a run by its timing. matched: it found its run since.
	restored bool
	matched  bool
}

type integrationReports struct {
	lock    sync.Mutex
	entries map[string]*integrationEntry
	now     func() time.Time
	// store keeps the reports across restarts; nil until wavesrv loads it, and in tests that need none.
	store *integrationStore
}

func makeIntegrationReports(now func() time.Time) *integrationReports {
	return &integrationReports{entries: map[string]*integrationEntry{}, now: now}
}

var defaultIntegrationReports = makeIntegrationReports(time.Now)

// clipText bounds a report's text and drops control characters: it is printed in terminals.
func clipText(s string) string {
	if len(s) > maxIntegrationText {
		s = s[:maxIntegrationText]
	}
	return strings.Map(func(r rune) rune {
		if r < 0x20 || (r >= 0x7f && r < 0xa0) {
			return -1
		}
		return r
	}, strings.ToValidUTF8(s, ""))
}

func clipItems(items []molten.IntegrationItem) []molten.IntegrationItem {
	if len(items) > maxIntegrationItems {
		items = items[:maxIntegrationItems]
	}
	rtn := make([]molten.IntegrationItem, 0, len(items))
	for _, it := range items {
		// The codes stay (#947): the windows show the name and reason in the interface language (#656).
		rtn = append(rtn, molten.IntegrationItem{Kind: clipText(it.Kind), Name: clipText(it.Name), NameText: it.NameText, Reason: clipText(it.Reason), ReasonText: it.ReasonText})
	}
	return rtn
}

func clipArgs(args []string) []string {
	if len(args) > maxIntegrationItems {
		args = args[:maxIntegrationItems]
	}
	var rtn []string
	for _, a := range args {
		rtn = append(rtn, clipText(a))
	}
	return rtn
}

// cleanReport checks a report and bounds its text, whether it comes from the launcher or back from the disk.
func cleanReport(report molten.AgentIntegrationReport) (molten.AgentIntegrationReport, error) {
	if report.BlockId == "" {
		return report, fmt.Errorf("no block")
	}
	if !molten.ValidAgentId(report.Agent) {
		return report, fmt.Errorf("invalid agent name %q", report.Agent)
	}
	report.RealPath = clipText(report.RealPath)
	if report.ConfigDir != nil {
		dir := clipText(*report.ConfigDir)
		report.ConfigDir = &dir
	}
	report.Settings = clipText(report.Settings)
	report.McpConfig = clipText(report.McpConfig)
	report.Args = clipArgs(report.Args)
	report.StepAside = clipText(report.StepAside)
	report.Added = clipItems(report.Added)
	report.Skipped = clipItems(report.Skipped)
	report.TurnedOff = clipParts(report.TurnedOff)
	report.KeptOn = clipParts(report.KeptOn)
	return report, nil
}

// clipParts keeps the parts whose names are plain ones, as the launcher writes them: a name is never cut, or the companion
// would take it for another one's.
func clipParts(parts []molten.AgentPartOff) []molten.AgentPartOff {
	var rtn []molten.AgentPartOff
	for _, p := range parts {
		if !p.Valid() || len(rtn) >= maxIntegrationParts {
			continue
		}
		p.Reason = clipText(p.Reason)
		rtn = append(rtn, p)
	}
	return rtn
}

func (r *integrationReports) record(report molten.AgentIntegrationReport) error {
	report, err := cleanReport(report)
	if err != nil {
		return err
	}
	r.recordClean(report)
	r.persist()
	return nil
}

func (r *integrationReports) recordClean(report molten.AgentIntegrationReport) {
	r.lock.Lock()
	defer r.lock.Unlock()
	report.At = r.now().UnixMilli()
	if _, ok := r.entries[report.BlockId]; !ok && len(r.entries) >= maxIntegrationReports {
		r.evictOldestLocked()
	}
	r.entries[report.BlockId] = &integrationEntry{report: report}
}

func (r *integrationReports) evictOldestLocked() {
	oldest := ""
	for id, e := range r.entries {
		if oldest == "" || e.report.At < r.entries[oldest].report.At {
			oldest = id
		}
	}
	delete(r.entries, oldest)
}

// forget drops a closed block's report.
func (r *integrationReports) forget(blockId string) {
	if r.drop(blockId, false) {
		r.persist()
	}
}

// runEnded drops the report of a block whose run ended. A restored report that has not found its run yet stays: the
// run that ended is not its own (a command the block saw before the agent's process was found).
func (r *integrationReports) runEnded(blockId string) {
	if r.drop(blockId, true) {
		r.persist()
	}
}

func (r *integrationReports) drop(blockId string, keepUnmatched bool) bool {
	r.lock.Lock()
	defer r.lock.Unlock()
	e := r.entries[blockId]
	if e == nil || (keepUnmatched && e.restored && !e.matched) {
		return false
	}
	delete(r.entries, blockId)
	return true
}

func (r *integrationReports) get(blockId string) (molten.AgentIntegrationReport, bool) {
	r.lock.Lock()
	defer r.lock.Unlock()
	e := r.entries[blockId]
	if e == nil {
		return molten.AgentIntegrationReport{}, false
	}
	return e.report, true
}

// current returns a block's report when it speaks for the agent running there now: same agent, still running, and
// the same process (the launcher execs, keeping its pid), else a run that started around the report. A report read
// back after a restart speaks only for the same process, or the session its run named.
func (r *integrationReports) current(blockId string, rec agentRunRecord, hasRun bool) (molten.AgentIntegrationReport, bool) {
	rep, found, learned := r.match(blockId, rec, hasRun)
	if learned {
		r.persist()
	}
	return rep, found
}

func (r *integrationReports) match(blockId string, rec agentRunRecord, hasRun bool) (molten.AgentIntegrationReport, bool, bool) {
	r.lock.Lock()
	defer r.lock.Unlock()
	e := r.entries[blockId]
	if e == nil {
		return molten.AgentIntegrationReport{}, false, false
	}
	if !e.speaksFor(rec, hasRun, r.now()) {
		return e.report, false, false
	}
	if !hasRun {
		return e.report, true, false
	}
	return e.report, true, e.learn(rec)
}

func (e *integrationEntry) speaksFor(rec agentRunRecord, hasRun bool, now time.Time) bool {
	rep := e.report
	if !hasRun {
		return !e.restored && now.Sub(time.UnixMilli(rep.At)) < integrationReportUntracked
	}
	if !rec.running || rec.agent != rep.Agent {
		return false
	}
	if rec.pid != 0 && rep.Pid != 0 {
		return int(rec.pid) == rep.Pid && (!e.restored || samePidStart(e.pidStart, rec.pidStart))
	}
	if e.restored {
		return e.sessionId != "" && rec.sessionId == e.sessionId
	}
	slack := integrationReportSlack.Milliseconds()
	if rec.started < rep.At-slack {
		return false
	}
	// The command line and the process start before the launcher reports; a hook's first report comes later.
	return rec.source == sourceHook || rec.started <= rep.At+slack
}

// learn keeps what tells the report's run apart after a restart; it says whether that changed.
func (e *integrationEntry) learn(rec agentRunRecord) bool {
	e.matched = true
	changed := false
	if rec.sessionId != "" && rec.sessionId != e.sessionId {
		e.sessionId = rec.sessionId
		changed = true
	}
	if rec.pidStart > 0 && e.pidStart == 0 && e.report.Pid != 0 && int(rec.pid) == e.report.Pid {
		e.pidStart = rec.pidStart
		changed = true
	}
	return changed
}

func (r *integrationReports) snapshot() []storedIntegrationReport {
	r.lock.Lock()
	defer r.lock.Unlock()
	rtn := make([]storedIntegrationReport, 0, len(r.entries))
	for _, e := range r.entries {
		rtn = append(rtn, storedIntegrationReport{Report: e.report, SessionId: e.sessionId, PidStart: e.pidStart})
	}
	sort.Slice(rtn, func(i, j int) bool { return rtn[i].Report.BlockId < rtn[j].Report.BlockId })
	return rtn
}

func (r *integrationReports) storeOf() *integrationStore {
	r.lock.Lock()
	defer r.lock.Unlock()
	return r.store
}

// persist writes the reports; called without the reports' lock.
func (r *integrationReports) persist() {
	store := r.storeOf()
	if store == nil {
		return
	}
	store.schedule(func() { store.write(r.snapshot) })
}

// load reads back the reports kept before a restart, without those whose process is gone (alive) or that nothing can
// tie to a run again (no pid, no session), and keeps the reports on disk from then on. A report the launcher sent
// since the start wins over the one on disk.
func (r *integrationReports) load(store *integrationStore, alive func(pid int, startMs int64) bool) {
	stored := store.read()
	r.restore(store, stored, alive)
	r.persist()
}

func (r *integrationReports) restore(store *integrationStore, stored []storedIntegrationReport, alive func(pid int, startMs int64) bool) {
	r.lock.Lock()
	defer r.lock.Unlock()
	r.store = store
	for _, s := range stored {
		report, err := cleanReport(s.Report)
		if err != nil || r.entries[report.BlockId] != nil || len(r.entries) >= maxIntegrationReports {
			continue
		}
		if report.Pid == 0 && s.SessionId == "" {
			continue
		}
		if report.Pid != 0 && !alive(report.Pid, s.PidStart) {
			continue
		}
		r.entries[report.BlockId] = &integrationEntry{report: report, sessionId: clipText(s.SessionId), pidStart: s.PidStart, restored: true}
	}
}

type agentRunRecord struct {
	agent    string
	running  bool
	pid      int32
	pidStart int64
	started  int64
	source   string
	// sessionId: the main session the run's hooks named (sessionlink.go).
	sessionId string
}

func (rec *agentRecord) runRecord() agentRunRecord {
	return agentRunRecord{agent: rec.agent, running: rec.running, pid: rec.pid, pidStart: rec.pidStart, started: rec.started, source: rec.source, sessionId: rec.sessionId}
}

func (a *agentStates) runRecord(blockId string) (agentRunRecord, bool) {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil {
		return agentRunRecord{}, false
	}
	return rec.runRecord(), true
}

// RecordAgentIntegration keeps the launcher's report of a block's next agent run.
func RecordAgentIntegration(report molten.AgentIntegrationReport) error {
	return defaultIntegrationReports.record(report)
}

// AgentIntegration returns the launcher's report for the agent running in a block now.
func AgentIntegration(blockId string) (molten.AgentIntegrationReport, bool) {
	rec, hasRun := defaultAgentStates.runRecord(blockId)
	return defaultIntegrationReports.current(blockId, rec, hasRun)
}

// integrationRuns tells, per running agent, whether its run got the integration and the browser server (#947): from
// the launcher's report, else from the agent's arguments, since the report is lost when MoltenTerm restarts while
// the agent keeps running in its durable shell.
func integrationRuns(runs []molten.AgentRunInfo, reportOf func(blockId string) (molten.AgentIntegrationReport, bool), argsOf func(pid int32) []string) []molten.AgentIntegrationRun {
	rtn := make([]molten.AgentIntegrationRun, 0, len(runs))
	for _, run := range runs {
		if !run.Running || run.Agent == "" {
			continue
		}
		if rep, ok := reportOf(run.BlockId); ok {
			entry := molten.RunOfReport(rep)
			entry.BlockId = run.BlockId
			entry.Agent = run.Agent
			rtn = append(rtn, entry)
			continue
		}
		entry := molten.AgentIntegrationRun{BlockId: run.BlockId, Agent: run.Agent, Integration: molten.RunIntegrationUnknown, Browser: molten.RunBrowserUnknown}
		if run.Pid != 0 {
			seen := agentlaunch.IntegrationInArgs(run.Agent, argsOf(run.Pid))
			entry.Integration = molten.RunIntegrationOff
			entry.Browser = molten.RunBrowserNone
			if seen.Integrated {
				entry.Integration = molten.RunIntegrationOn
			}
			if seen.Browser {
				entry.Browser = molten.RunBrowserAdded
			}
		}
		rtn = append(rtn, entry)
	}
	sort.Slice(rtn, func(i, j int) bool { return rtn[i].BlockId < rtn[j].BlockId })
	return rtn
}

// AgentIntegrationRunsNow lists the running agents' integration.
func AgentIntegrationRunsNow() molten.AgentIntegrationRuns {
	argsOf := func(pid int32) []string {
		_, args := readProcessArgs(pid)
		return args
	}
	return molten.AgentIntegrationRuns{Runs: withRunAccounts(integrationRuns(AgentRuns(), AgentIntegration, argsOf))}
}

// IsAgentIntegrated tells whether the agent running in a block got, at launch, MoltenTerm's integration of its
// states (a run that only got the browser server is not).
func IsAgentIntegrated(blockId string) bool {
	rep, ok := AgentIntegration(blockId)
	return ok && rep.ReportsStates()
}
