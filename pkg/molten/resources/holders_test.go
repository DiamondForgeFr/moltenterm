// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"errors"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2767: whose heavy run it is, what its tree takes, and whether its process runs, from a process table the test gives.

// aTerminalsTable: a shell under wavesrv, a coding agent in it, the agent's shell, and a wrapper with a command and its
// compiler under it.
func aTerminalsTable() *proctree.Table {
	return proctree.MakeTable([]proctree.Proc{
		{Pid: 1, Ppid: 0, Name: "launchd", StartMs: 1},
		{Pid: 100, Ppid: 1, Name: "zsh", StartMs: 1000},
		{Pid: 200, Ppid: 100, Name: "claude", StartMs: 2000},
		{Pid: 300, Ppid: 200, Name: "bash", StartMs: 3000},
		{Pid: 400, Ppid: 300, Name: "molten", StartMs: 5000},
		{Pid: 500, Ppid: 400, Name: "go", StartMs: 5100},
		{Pid: 600, Ppid: 500, Name: "compile", StartMs: 5200},
		{Pid: 700, Ppid: 1, Name: "gone", StartMs: 100, Zombie: true},
	})
}

func identity(table *proctree.Table, tableErr error) IdentifySources {
	return IdentifySources{
		Table: func() (*proctree.Table, error) { return table, tableErr },
		CallingAgent: func(t *proctree.Table, pid int32) (int32, bool) {
			if t.Get(pid) != nil && t.Under(pid, 200) {
				return 200, true
			}
			return 0, false
		},
		Branch: func(cwd string) string {
			if cwd == "/work/app" {
				return "feature/2758-fix"
			}
			return ""
		},
		Ticket: func(cwd string, branch string) int {
			if branch == "feature/2758-fix" {
				return 2758
			}
			return 0
		},
		Getenv:  func(name string) string { return map[string]string{BlockEnvVar: "block-1"}[name] },
		Cwd:     func() (string, error) { return "/work/app", nil },
		Getpid:  func() int32 { return 400 },
		Getppid: func() int32 { return 300 },
	}
}

func TestAWrapperSaysWhoseHeavyRunItIs(t *testing.T) {
	t.Parallel()
	h := Identify(identity(aTerminalsTable(), nil), IdentifyOptions{Kind: "vitest"})
	want := Holder{Pid: 400, PidStartMs: 5000, BlockId: "block-1", AgentPid: 200, Ticket: 2758, Branch: "feature/2758-fix", Kind: "vitest"}
	if h != want {
		t.Errorf("the process, its terminal, its agent, its branch and ticket:\n%+v\nwant\n%+v", h, want)
	}
}

// #2772: the sub-agent the hook named is the holder's, the agent's own run names none.
func TestASubagentsRunNamesTheSubagent(t *testing.T) {
	t.Parallel()
	if h := Identify(identity(aTerminalsTable(), nil), IdentifyOptions{Kind: "vitest", Subagent: "a4e9"}); h.Subagent != "a4e9" || h.AgentPid != 200 {
		t.Errorf("%+v", h)
	}
	if h := Identify(identity(aTerminalsTable(), nil), IdentifyOptions{Kind: "vitest"}); h.Subagent != "" {
		t.Errorf("%+v", h)
	}
}

func TestATicketNamedOnTheCommandLineWinsOverTheBranchs(t *testing.T) {
	t.Parallel()
	src := identity(aTerminalsTable(), nil)
	src.Ticket = func(string, string) int {
		t.Error("the branch is not read for a ticket nobody asked for")
		return 0
	}
	if h := Identify(src, IdentifyOptions{Ticket: 9}); h.Ticket != 9 || h.Branch != "feature/2758-fix" {
		t.Errorf("--ticket: %+v", h)
	}
}

func TestAScriptsPlaceBelongsToItsShell(t *testing.T) {
	t.Parallel()
	h := Identify(identity(aTerminalsTable(), nil), IdentifyOptions{OwnerIsParent: true})
	if h.Pid != 300 || h.PidStartMs != 3000 || h.AgentPid != 200 {
		t.Errorf("the shell that runs the script owns the place; the agent is still the caller's: %+v", h)
	}
}

func TestWhatCannotBeReadIsLeftOut(t *testing.T) {
	t.Parallel()
	h := Identify(identity(nil, errors.New("no table")), IdentifyOptions{Kind: "gotest"})
	if h.Pid != 400 || h.PidStartMs != 0 || h.AgentPid != 0 || h.Kind != "gotest" || h.Ticket != 2758 {
		t.Errorf("no process table: the pid is known, nothing else about it: %+v", h)
	}
	src := identity(aTerminalsTable(), nil)
	src.Cwd = func() (string, error) { return "", errors.New("gone") }
	src.Getenv = func(string) string { return "" }
	if h := Identify(src, IdentifyOptions{}); h.Branch != "" || h.Ticket != 0 || h.BlockId != "" {
		t.Errorf("no folder, no terminal: %+v", h)
	}
	if h := Identify(IdentifySources{}, IdentifyOptions{Kind: "tests", Ticket: -4}); h.Kind != "tests" || h.Ticket != 0 || h.Pid != 0 {
		t.Errorf("nothing to look at: %+v", h)
	}
}

func TestLivenessSaysRunningEndedOrUnknown(t *testing.T) {
	t.Parallel()
	alive := tableLiveness(func() (*proctree.Table, error) { return aTerminalsTable(), nil })
	for _, tc := range []struct {
		pid   int32
		start int64
		want  string
	}{
		{400, 5000, ProcessRunning},
		{400, 5400, ProcessRunning},
		{400, 0, ProcessRunning},
		{400, 9_999_999, ProcessEnded},
		{401, 5000, ProcessEnded},
		{700, 100, ProcessEnded},
		{0, 0, ProcessUnknown},
		{-3, 0, ProcessUnknown},
	} {
		if got := alive(tc.pid, tc.start); got != tc.want {
			t.Errorf("pid %d started %d: %s, want %s", tc.pid, tc.start, got, tc.want)
		}
	}
	for _, failure := range []error{proctree.ErrUnsupported, errors.New("cannot allocate memory")} {
		unreadable := tableLiveness(func() (*proctree.Table, error) { return nil, failure })
		if got := unreadable(400, 5000); got != ProcessUnreadable {
			t.Errorf("a table that could not be read says so, and is no news of any process (%v): %s", failure, got)
		}
	}
	if got := tableLiveness(func() (*proctree.Table, error) { return nil, nil })(400, 5000); got != ProcessUnreadable {
		t.Errorf("no table is a table that could not be read: %s", got)
	}
}

func TestATreesMemoryAndCores(t *testing.T) {
	t.Parallel()
	clock := time.Unix(1_800_000_000, 0)
	cpu := map[int32]time.Duration{400: time.Second, 500: 4 * time.Second, 600: 5 * time.Second}
	rss := map[int32]int64{400: 100 * MiB, 500: 200 * MiB, 600: 700 * MiB, 300: 50 * MiB}
	m := MakeMeasurer(MeasureSources{
		Table: func() (*proctree.Table, error) { return aTerminalsTable(), nil },
		Rss: func(pid int32) (int64, bool) {
			bytes, ok := rss[pid]
			return bytes, ok
		},
		Cpu: func(pid int32) (time.Duration, bool) {
			d, ok := cpu[pid]
			return d, ok
		},
		Now: func() time.Time { return clock },
	})
	refs := []HolderRef{{Id: "s1", Pid: 400, PidStartMs: 5000}, {Id: "s2", Pid: 999, PidStartMs: 1}}

	first := m.Measure(refs)
	if u, ok := first["s1"]; !ok || u.Mem != 1000*MiB || u.Cores != 0 {
		t.Errorf("the wrapper and everything under it, and no cores from a single look: %+v", first)
	}
	if _, ok := first["s2"]; ok {
		t.Errorf("a process that is not in the table is not measured: %+v", first)
	}

	clock = clock.Add(2 * time.Second)
	cpu[500] = 8 * time.Second
	cpu[600] = 9 * time.Second
	second := m.Measure(refs)
	if u := second["s1"]; u.Cores != 4 {
		t.Errorf("8 s of processor time in 2 s is 4 cores: %+v", u)
	}

	cpu[500] = 0
	clock = clock.Add(2 * time.Second)
	if u := m.Measure(refs)["s1"]; u.Cores != 0 {
		t.Errorf("a counter that went back is no negative cores: %+v", u)
	}

	if got := m.Measure(nil); len(got) != 0 {
		t.Errorf("nothing held, nothing measured: %+v", got)
	}
	clock = clock.Add(2 * time.Second)
	if u := m.Measure(refs)["s1"]; u.Cores != 0 {
		t.Errorf("a place that left is forgotten, so its next look has no earlier one: %+v", u)
	}
}

func TestAMeasurerWithoutATableMeasuresNothing(t *testing.T) {
	t.Parallel()
	refs := []HolderRef{{Id: "s1", Pid: 400}}
	if got := MakeMeasurer(MeasureSources{}).Measure(refs); len(got) != 0 {
		t.Errorf("no table: %+v", got)
	}
	failing := MakeMeasurer(MeasureSources{Table: func() (*proctree.Table, error) { return nil, proctree.ErrUnsupported }})
	if got := failing.Measure(refs); len(got) != 0 {
		t.Errorf("no table on this system: %+v", got)
	}
}
