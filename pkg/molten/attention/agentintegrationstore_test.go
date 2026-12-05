// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #2663: the launcher's reports are kept under MoltenTerm's data, so a run that outlives a restart keeps its report.

func inPlace(fn func()) { fn() }

func testStore(t *testing.T) *integrationStore {
	return makeIntegrationStore(filepath.Join(t.TempDir(), "molten", integrationReportsFileName), inPlace)
}

// restartedReports reads the reports back as a wavesrv started again would; alive answers for the processes it asks.
func restartedReports(store *integrationStore, now func() time.Time, alive func(pid int, startMs int64) bool) *integrationReports {
	r := makeIntegrationReports(now)
	r.load(store, alive)
	return r
}

func coffeeReport(block string, pid int) molten.AgentIntegrationReport {
	added := []molten.IntegrationItem{{Kind: molten.IntegrationStateHooks}, {Kind: molten.IntegrationCoffeeApproval}}
	return molten.AgentIntegrationReport{BlockId: block, Agent: "claude", RealPath: "/r/claude", Pid: pid, Added: added}
}

func TestIntegrationReportSurvivesRestartForTheSameProcess(t *testing.T) {
	clock := time.Unix(1_000_000, 0)
	now := func() time.Time { return clock }
	store := testStore(t)
	reports := makeIntegrationReports(now)
	reports.load(store, func(int, int64) bool { return true })
	if err := reports.record(coffeeReport("b1", 42)); err != nil {
		t.Fatal(err)
	}
	// The process tree tells the run's start time: it is kept to tell a reused pid apart after the restart.
	run := agentRunRecord{agent: "claude", running: true, pid: 42, pidStart: 900_000, started: clock.UnixMilli(), source: sourceProcess}
	if _, ok := reports.current("b1", run, true); !ok {
		t.Fatalf("the live report speaks for its run")
	}

	clock = clock.Add(time.Hour)
	var asked []int
	again := restartedReports(store, now, func(pid int, startMs int64) bool {
		asked = append(asked, pid)
		return pid == 42 && startMs == 900_000
	})
	if len(asked) != 1 || asked[0] != 42 {
		t.Fatalf("the restart checks the report's process: %v", asked)
	}
	rep, ok := again.current("b1", agentRunRecord{agent: "claude", running: true, pid: 42, pidStart: 900_000, started: clock.UnixMilli(), source: sourceProcess}, true)
	if !ok || !rep.HasCoffeeApproval() || rep.RealPath != "/r/claude" {
		t.Fatalf("the same process gets its report back: %v %+v", ok, rep)
	}
	if _, ok := again.current("b1", agentRunRecord{agent: "claude", running: true, pid: 43, started: clock.UnixMilli(), source: sourceProcess}, true); ok {
		t.Fatalf("another process is another run")
	}
	if _, ok := again.current("b1", agentRunRecord{agent: "claude", running: true, pid: 42, pidStart: 990_000, started: clock.UnixMilli(), source: sourceProcess}, true); ok {
		t.Fatalf("a reused pid is another run")
	}
	if _, ok := again.current("b1", agentRunRecord{agent: "claude", running: true, started: clock.UnixMilli(), source: sourceCommand}, true); ok {
		t.Fatalf("a restored report never speaks for a run by its timing")
	}
	if _, ok := again.current("b1", agentRunRecord{}, false); ok {
		t.Fatalf("a restored report never speaks for a block whose run is not known")
	}
	if _, ok := again.current("b1", agentRunRecord{agent: "codex", running: true, pid: 42, pidStart: 900_000, source: sourceProcess}, true); ok {
		t.Fatalf("another agent is another run")
	}
}

func TestIntegrationReportOfAnEndedRunIsNotRevived(t *testing.T) {
	now := time.Now
	store := testStore(t)
	reports := makeIntegrationReports(now)
	reports.load(store, func(int, int64) bool { return true })
	reports.record(coffeeReport("gone", 42))
	reports.record(coffeeReport("ended", 44))
	reports.record(coffeeReport("closed", 45))
	reports.runEnded("ended")
	reports.forget("closed")

	again := restartedReports(store, now, func(pid int, startMs int64) bool { return pid != 42 })
	for _, block := range []string{"gone", "ended", "closed"} {
		if _, ok := again.get(block); ok {
			t.Errorf("%s: a run that ended is not revived", block)
		}
	}
	if _, ok := again.current("gone", agentRunRecord{agent: "claude", running: true, pid: 42, source: sourceProcess}, true); ok {
		t.Fatalf("a pid reused after the agent exited gets nothing")
	}
	data, err := os.ReadFile(store.path)
	if err != nil {
		t.Fatal(err)
	}
	third := makeIntegrationReports(now)
	third.load(store, func(int, int64) bool { return true })
	if _, ok := third.get("gone"); ok {
		t.Fatalf("the load prunes the file too: %s", data)
	}
}

// Without a pid (the launcher cannot exec in place), the session id its hooks report names the run.
func TestIntegrationReportSurvivesRestartForTheSameSession(t *testing.T) {
	h := makeAgentHarness()
	now := func() time.Time { return h.clock }
	store := testStore(t)
	reports := makeIntegrationReports(now)
	reports.load(store, func(int, int64) bool { return true })
	h.states.onSession = func(blockId string, run agentRunRecord) { reports.current(blockId, run, true) }
	h.out("b1", cmdMark("claude"))
	reports.record(coffeeReport("b1", 0))
	h.states.setSessionId("b1", "claude", "s-1")

	h2 := makeAgentHarness()
	h2.clock = h.clock.Add(time.Hour)
	again := restartedReports(store, func() time.Time { return h2.clock }, func(int, int64) bool { return true })
	current := func() bool {
		rec, ok := h2.states.runRecord("b1")
		_, found := again.current("b1", rec, ok)
		return found
	}
	if _, _, err := h2.states.report(molten.AgentStateRequest{BlockId: "b1", Agent: "claude", State: molten.AgentStateIdle}); err != nil {
		t.Fatal(err)
	}
	if current() {
		t.Fatalf("a run that named no session yet is not known to be the same")
	}
	h2.states.setSessionId("b1", "claude", "s-2")
	if current() {
		t.Fatalf("another session is another run")
	}
	h2.states.setSessionId("b1", "claude", "s-1")
	if !current() {
		t.Fatalf("the same session gets its report back")
	}
}

// A restored report waits for its run: the end of another run in the block (a command seen before the agent's
// process) does not drop it, while the end of the run it found does.
func TestRestoredIntegrationReportEndsWithItsRun(t *testing.T) {
	now := time.Now
	store := testStore(t)
	reports := makeIntegrationReports(now)
	reports.load(store, func(int, int64) bool { return true })
	reports.record(coffeeReport("b1", 42))

	again := restartedReports(store, now, func(int, int64) bool { return true })
	again.runEnded("b1")
	if _, ok := again.get("b1"); !ok {
		t.Fatalf("a run the report never spoke for ended: the report stays")
	}
	if _, ok := again.current("b1", agentRunRecord{agent: "claude", running: true, pid: 42, source: sourceProcess}, true); !ok {
		t.Fatalf("the same process gets its report back")
	}
	again.runEnded("b1")
	if _, ok := again.get("b1"); ok {
		t.Fatalf("its run ended: the report goes")
	}
	third := restartedReports(store, now, func(int, int64) bool { return true })
	if _, ok := third.get("b1"); ok {
		t.Fatalf("and it is gone from the file")
	}
}

// A report the file cannot tie to any run (no pid, no session) is not kept, and a damaged file is ignored.
func TestIntegrationStoreKeepsOnlyReportsItCanTie(t *testing.T) {
	now := time.Now
	store := testStore(t)
	reports := makeIntegrationReports(now)
	reports.load(store, func(int, int64) bool { return true })
	reports.record(coffeeReport("b1", 0))
	again := restartedReports(store, now, func(int, int64) bool { return true })
	if _, ok := again.get("b1"); ok {
		t.Fatalf("a report with neither pid nor session cannot find its run again")
	}
	if err := os.WriteFile(store.path, []byte("{not json"), 0600); err != nil {
		t.Fatal(err)
	}
	broken := restartedReports(store, now, func(int, int64) bool { return true })
	if err := broken.record(coffeeReport("b2", 7)); err != nil {
		t.Fatal(err)
	}
	if _, ok := restartedReports(store, now, func(int, int64) bool { return true }).get("b2"); !ok {
		t.Fatalf("a damaged file is replaced by the next report")
	}
}

// #2663: with no report, the reason tells a run that outlived a restart from one started outside the launcher.
func TestReportLostAtRestart(t *testing.T) {
	const start = 1_000_000
	launched := []string{"node", "/opt/claude", "--settings", "/d/molten/agent-launch/claude-cd.json"}
	plain := []string{"node", "/opt/claude"}
	cases := []struct {
		name   string
		rec    agentRunRecord
		hasRun bool
		args   []string
		want   bool
	}{
		{"older process with the launcher's files", agentRunRecord{agent: "claude", running: true, pid: 9, pidStart: start - 1}, true, launched, true},
		{"older process whose arguments cannot be read", agentRunRecord{agent: "claude", running: true, pid: 9, pidStart: start - 1}, true, nil, true},
		{"older process without the launcher's files", agentRunRecord{agent: "claude", running: true, pid: 9, pidStart: start - 1}, true, plain, false},
		{"started since the restart", agentRunRecord{agent: "claude", running: true, pid: 9, pidStart: start + 1}, true, launched, false},
		{"start unknown", agentRunRecord{agent: "claude", running: true, pid: 9}, true, launched, false},
		{"no run", agentRunRecord{}, false, launched, false},
		{"run ended", agentRunRecord{agent: "claude", pid: 9, pidStart: start - 1}, true, launched, false},
	}
	for _, c := range cases {
		got := reportLostAtRestart(c.rec, c.hasRun, start, func(int32) []string { return c.args })
		if got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}
