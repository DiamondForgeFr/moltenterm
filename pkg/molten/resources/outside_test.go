// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2771: heavy commands that hold no place are found from a process table the test writes, named, measured and counted.
// Nothing here reads the system, the clock or waits: the arguments, the folders and the processor times are the test's own.

// outsideFixture is a computer with a process table, what each process was started with, and the places held.
type outsideFixture struct {
	c      *fakeComputer
	reader *Reader

	lock     sync.Mutex
	args     map[int32]proctree.Args
	cwds     map[int32]string
	cpus     map[int32]time.Duration
	places   []HolderRef
	argReads map[int32]int
	branches map[string]string
}

func makeOutside(procs []proctree.Proc) *outsideFixture {
	f := &outsideFixture{
		args: map[int32]proctree.Args{}, cwds: map[int32]string{}, cpus: map[int32]time.Duration{}, argReads: map[int32]int{},
		branches: map[string]string{},
	}
	f.c = &fakeComputer{
		platform: &fakePlatform{supports: true, pressure: PressureNormal}, cores: 10, total: 64 * GiB, available: 30 * GiB, memOk: true,
		table: proctree.MakeTable(procs), rss: map[int32]int64{}, clock: time.Unix(1_800_000_000, 0),
	}
	src := f.c.sources()
	src.args = func(pid int32, env ...string) (proctree.Args, bool) {
		f.lock.Lock()
		defer f.lock.Unlock()
		f.argReads[pid]++
		args, ok := f.args[pid]
		if !ok {
			return proctree.Args{}, false
		}
		kept := proctree.Args{Argv: args.Argv, Env: map[string]string{}}
		for _, name := range env {
			if value, has := args.Env[name]; has {
				kept.Env[name] = value
			}
		}
		return kept, true
	}
	src.cwd = func(pid int32) string {
		f.lock.Lock()
		defer f.lock.Unlock()
		return f.cwds[pid]
	}
	src.cpu = func(pid int32) (time.Duration, bool) {
		f.lock.Lock()
		defer f.lock.Unlock()
		cpu, ok := f.cpus[pid]
		return cpu, ok
	}
	f.reader = makeReader(src)
	f.reader.UseOutside(OutsideConfig{
		Branch: func(cwd string) string {
			f.lock.Lock()
			defer f.lock.Unlock()
			return f.branches[cwd]
		},
		Ticket: func(cwd string, branch string) int {
			var n int
			_, _ = fmt.Sscanf(strings.TrimPrefix(branch, "feature/"), "%d", &n)
			return n
		},
		Workspace: func(blockId string) string { return "ws-of-" + blockId },
	})
	f.reader.UseHolders(func() []HolderRef {
		f.lock.Lock()
		defer f.lock.Unlock()
		return append([]HolderRef(nil), f.places...)
	})
	return f
}

func (f *outsideFixture) start(pid int32, argv ...string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.args[pid] = proctree.Args{Argv: argv, Env: map[string]string{}}
}

func (f *outsideFixture) env(pid int32, name string, value string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	args := f.args[pid]
	args.Env[name] = value
	f.args[pid] = args
}

func (f *outsideFixture) hold(refs ...HolderRef) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.places = refs
}

func (f *outsideFixture) readsOf(pid int32) int {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.argReads[pid]
}

func (f *outsideFixture) sweep(runs ...AgentRun) outsideLook {
	return f.reader.outsideRuns(runs, readOnce(f.c.sources().processes))
}

func tproc(pid int32, ppid int32, name string, startMs int64) proctree.Proc {
	return proctree.Proc{Pid: pid, Ppid: ppid, Pgid: ppid, Name: name, StartMs: startMs}
}

var hilda = AgentRun{Pid: 100, PidStartMs: 1000, Working: true, Name: "Hilda", BlockId: "block-1"}

// agentsTerminal: an agent (100) and its shell (110), with the stranger's tools beside them.
func agentsTerminal(extra ...proctree.Proc) []proctree.Proc {
	procs := []proctree.Proc{
		tproc(1, 0, "launchd", 1),
		tproc(100, 1, "claude", 1000),
		tproc(110, 100, "zsh", 1100),
		tproc(900, 1, "Safari", 5),
	}
	return append(procs, extra...)
}

func TestAHeavyCommandWithNoPlaceIsOutsideAndNamed(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(
		tproc(120, 110, "go", 2000),
		tproc(121, 120, "compile", 2001),
		tproc(130, 110, "node", 3000),
		tproc(131, 130, "node", 3001),
	))
	f.start(120, "go", "test", "./pkg/molten/...")
	f.cwds[120] = "/work/a"
	f.branches["/work/a"] = "feature/2758-fix"
	f.start(130, "node", "/work/a/node_modules/vitest/vitest.mjs", "run")
	f.start(131, "node", "/work/a/node_modules/vitest/dist/workers/forks.js")
	f.c.rss[120], f.c.rss[121], f.c.rss[130] = 300*MiB, 724*MiB, 1*GiB

	look := f.sweep(hilda)
	if !look.has || look.unavailable {
		t.Fatalf("the table was read: %+v", look)
	}
	want := []HeavyRun{
		{Agent: "Hilda", Ticket: 2758, Kind: "gotest", Branch: "feature/2758-fix", WorkspaceId: "ws-of-block-1", Since: 2000, Mem: GiB},
		{Agent: "Hilda", Kind: "vitest", WorkspaceId: "ws-of-block-1", Since: 3000, Mem: GiB},
	}
	if len(look.rows) != len(want) {
		t.Fatalf("a go test and a vitest run, the workers of the runner are the runner: %+v", look.rows)
	}
	for i := range want {
		if look.rows[i] != want[i] {
			t.Errorf("row %d: %+v, want %+v", i, look.rows[i], want[i])
		}
	}
}

func TestACommandUnderAPlaceIsNotOutside(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(
		tproc(140, 110, "molten", 2000),
		tproc(141, 140, "go", 2001),
		tproc(150, 110, "go", 2500),
	))
	f.start(141, "go", "test", "./...")
	f.start(150, "go", "test", "./...")

	if rows := f.sweep(hilda).rows; len(rows) != 2 {
		t.Fatalf("with no place held, both go tests run outside the queue: %+v", rows)
	}
	f.hold(HolderRef{Id: "s1-x", Pid: 140, PidStartMs: 2000})
	rows := f.sweep(hilda).rows
	if len(rows) != 1 || rows[0].Since != 2500 {
		t.Errorf("the command under the wrapper that holds a place is held, the other is outside: %+v", rows)
	}
}

// A place whose process the table lost (a holder that ended before the next sweep) does not hide what ran under it.
func TestAPlaceWhoseProcessIsGoneHidesNothing(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(tproc(150, 110, "go", 2500)))
	f.start(150, "go", "test", "./...")
	f.hold(HolderRef{Id: "s1-x", Pid: 777, PidStartMs: 2000})
	if rows := f.sweep(hilda).rows; len(rows) != 1 {
		t.Errorf("a holder that is not in the table holds nothing: %+v", rows)
	}
}

func TestAServiceAndACheckAreNeverHeavy(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(
		tproc(120, 110, "node", 2000),
		tproc(130, 110, "task", 2100),
		tproc(140, 110, "node", 2200),
		tproc(150, 110, "task", 2300),
		tproc(160, 110, "go", 2400),
		tproc(170, 110, "node", 2500),
	))
	f.start(120, "node", "/work/node_modules/.bin/vite")
	f.start(130, "task", "dev")
	f.start(140, "node", "/usr/local/bin/npm", "run", "dev")
	f.start(150, "task", "check:ts")
	f.start(160, "go", "build", "./...")
	f.start(170, "node", "/work/scripts/moltenterm-affected.mjs", "--run")
	if rows := f.sweep(hilda).rows; len(rows) != 0 {
		t.Errorf("a dev server, a check, a build of the go code and the affected-tests script are not heavy runs: %+v", rows)
	}
}

func TestOnlyTheTopmostHeavyProcessOfACommandIsARow(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(
		tproc(120, 110, "node", 2000),
		tproc(121, 120, "node", 2001),
		tproc(122, 121, "node", 2002),
		tproc(123, 122, "go", 2003),
	))
	f.start(120, "node", "/usr/local/bin/npm", "test")
	f.start(121, "node", "/work/node_modules/vitest/vitest.mjs", "run")
	f.start(122, "node", "/work/node_modules/vitest/vitest.mjs", "run", "--shard=1/2")
	f.start(123, "go", "test", "./...")
	rows := f.sweep(hilda).rows
	if len(rows) != 1 || rows[0].Kind != "tests" {
		t.Errorf("npm test is one run, and what it starts is it: %+v", rows)
	}
}

// What is read of a process is its kind and the two variables asked for: the line stays out of the rows, the cache and the
// JSON.
func TestTheCommandLineIsNeverInTheResult(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(tproc(120, 110, "go", 2000)))
	f.start(120, "go", "test", "-run", "TestWith--token=hunter2", "./...")
	f.env(120, "SECRET_TOKEN", "hunter2")
	f.cwds[120] = "/work/a"
	look := f.sweep(hilda)
	if len(look.rows) != 1 {
		t.Fatalf("one go test: %+v", look.rows)
	}
	view := Budget(Inputs{Heavy: HeavyWork{Outside: look.rows}})
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	for what, text := range map[string]string{
		"the view":  string(raw),
		"the cache": fmt.Sprintf("%+v", f.reader.outside.kinds),
		"the rows":  fmt.Sprintf("%+v", look.rows),
		"the lines": strings.Join(Lines(view), "\n"),
	} {
		if strings.Contains(text, "hunter2") || strings.Contains(text, "TestWith") {
			t.Errorf("%s holds the command line: %s", what, text)
		}
	}
}

func TestArgumentsAreReadOncePerProcessAndOnlyForCandidates(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(
		tproc(120, 110, "go", 2000),
		tproc(121, 120, "compile", 2001),
		tproc(122, 110, "git", 2002),
	))
	f.start(120, "go", "test", "./...")
	f.start(121, "compile", "-o", "x")
	f.start(122, "git", "status")
	f.sweep(hilda)
	f.sweep(hilda)
	f.sweep(hilda)
	if n := f.readsOf(120); n != 1 {
		t.Errorf("the go command's arguments were read %d times", n)
	}
	for _, pid := range []int32{1, 100, 110, 121, 122, 900} {
		if n := f.readsOf(pid); n != 0 {
			t.Errorf("pid %d is no candidate and its arguments were read %d times", pid, n)
		}
	}
}

// A reused pid is another process: its arguments are read again.
func TestAReusedPidIsReadAgain(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(tproc(120, 110, "go", 2000)))
	f.start(120, "go", "test", "./...")
	f.sweep(hilda)
	f.c.table = proctree.MakeTable(agentsTerminal(tproc(120, 110, "go", 9000)))
	f.start(120, "go", "build", "./...")
	look := f.sweep(hilda)
	if n := f.readsOf(120); n != 2 {
		t.Errorf("the new process was read: %d reads", n)
	}
	if len(look.rows) != 0 {
		t.Errorf("a go build is not heavy: %+v", look.rows)
	}
}

// A command nobody could read the arguments of is nobody's heavy run, and is not read again at each look.
func TestAProcessThatCannotBeReadIsNotHeavyAndIsNotAskedAgain(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(tproc(120, 110, "node", 2000)))
	f.sweep(hilda)
	look := f.sweep(hilda)
	if len(look.rows) != 0 || f.readsOf(120) != 1 {
		t.Errorf("rows %+v, reads %d", look.rows, f.readsOf(120))
	}
}

// The system gives a process its new name a moment before its new arguments: a process that has just started and is no heavy
// command yet is read again, and is remembered as none once it is old enough for its arguments to be settled.
func TestAProcessThatJustStartedIsReadAgainUntilItIsSettled(t *testing.T) {
	t.Parallel()
	clock := time.Unix(1_800_000_000, 0)
	f := makeOutside(agentsTerminal(tproc(120, 110, "go", clock.Add(-time.Second).UnixMilli())))
	f.sweep(hilda)
	f.sweep(hilda)
	if n := f.readsOf(120); n != 2 {
		t.Fatalf("a process of a second ago whose arguments could not be read is read at each look: %d reads", n)
	}
	f.start(120, "go", "test", "./...")
	if rows := f.sweep(hilda).rows; len(rows) != 1 {
		t.Fatalf("its arguments are there now: %+v", rows)
	}
	f.sweep(hilda)
	if n := f.readsOf(120); n != 3 {
		t.Errorf("a heavy command is remembered as soon as it is known: %d reads", n)
	}

	g := makeOutside(agentsTerminal(tproc(130, 110, "node", clock.Add(-time.Second).UnixMilli())))
	g.sweep(hilda)
	g.c.advance(procSettleAge)
	g.sweep(hilda)
	g.sweep(hilda)
	if n := g.readsOf(130); n != 2 {
		t.Errorf("read while young and once more when old, then remembered: %d reads", n)
	}
}

// What was started through a place and holds none is listed wherever it runs: the command of a wrapper that was killed on a
// system with no parent-death signal, the job of a build that ran when wavesrv started again.
func TestACommandLeftBehindByItsPlaceIsOutside(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(
		tproc(300, 1, "go", 4000),
		tproc(310, 1, "go", 4100),
		tproc(320, 1, "node", 4200),
		tproc(330, 1, "go", 4300),
	))
	f.start(300, "go", "test", "./...")
	f.env(300, SlotEnvVar, "s7-old")
	f.env(300, BlockEnvVar, "block-1")
	f.start(310, "go", "test", "./...")
	f.start(320, "node", "/x/node_modules/vitest/vitest.mjs", "run")
	f.env(320, SlotEnvVar, "s8-old")
	f.start(330, "go", "test", "./...")
	f.env(330, SlotEnvVar, "s3-held")
	f.hold(HolderRef{Id: "s3-held", Pid: 888, PidStartMs: 1})

	rows := f.sweep(hilda).rows
	if len(rows) != 2 {
		t.Fatalf("the two commands that ran through a place that is gone: %+v", rows)
	}
	if rows[0].Kind != "gotest" || rows[0].Agent != "Hilda" || rows[0].WorkspaceId != "ws-of-block-1" {
		t.Errorf("the terminal it ran in names its agent: %+v", rows[0])
	}
	if rows[1].Kind != "vitest" || rows[1].Agent != "" || rows[1].WorkspaceId != "" {
		t.Errorf("a command whose terminal is unknown is listed with no name: %+v", rows[1])
	}
}

// #2798: a listed command inside the tree of another listed one (a go test left behind by its place that started an agent,
// whose vitest runs) keeps the memory and the processors of its own tree, and the outer one counts the rest: no process is
// counted twice, and no real command is shown taking nothing.
func TestACommandInsideAnotherListedCommandKeepsItsOwnMeasure(t *testing.T) {
	t.Parallel()
	inner := AgentRun{Pid: 310, PidStartMs: 4100, Working: true, Name: "Ingrid", BlockId: "block-2"}
	f := makeOutside(agentsTerminal(
		tproc(300, 1, "go", 4000),
		tproc(301, 300, "resources.test", 4050),
		tproc(310, 301, "claude", 4100),
		tproc(320, 310, "zsh", 4150),
		tproc(330, 320, "node", 4200),
		tproc(331, 330, "node", 4201),
	))
	f.start(300, "go", "test", "./...")
	f.env(300, SlotEnvVar, "s7-old")
	f.start(330, "node", "/x/node_modules/vitest/vitest.mjs", "run")
	f.c.rss[300], f.c.rss[301], f.c.rss[310], f.c.rss[320] = 100*MiB, 100*MiB, 100*MiB, 100*MiB
	f.c.rss[330], f.c.rss[331] = 512*MiB, 512*MiB
	f.cpus[300], f.cpus[330], f.cpus[331] = time.Second, time.Second, time.Second

	if rows := f.sweep(hilda, inner).rows; len(rows) != 2 || rows[0].Mem != 400*MiB || rows[1].Mem != GiB {
		t.Fatalf("the go test counts its own processes, the vitest run inside it its own: %+v", rows)
	}
	f.c.advance(2 * time.Second)
	f.cpus[300], f.cpus[330], f.cpus[331] = 3*time.Second, 3*time.Second, 5*time.Second
	rows := f.sweep(hilda, inner).rows
	if len(rows) != 2 || rows[0].Cores != 1 || rows[1].Cores != 3 {
		t.Errorf("each one's cores are those of its own tree: %+v", rows)
	}
	if rows[1].Kind != "vitest" || rows[1].Agent != "Ingrid" {
		t.Errorf("the inner command is the agent's: %+v", rows[1])
	}
}

func TestTheDevelopersOwnCommandIsNotListed(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(
		tproc(200, 1, "zsh", 6000),
		tproc(210, 200, "go", 6100),
	))
	f.start(210, "go", "test", "./...")
	if rows := f.sweep(hilda).rows; len(rows) != 0 {
		t.Errorf("a go test that no agent runs and no place started is the developer's own work, in the busy processors already: %+v", rows)
	}
}

// An agent whose process is not the one the states name (a reused pid) is nobody's root.
func TestAnAgentWhoseProcessWasReusedHasNoCommands(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(tproc(120, 110, "go", 2000)))
	f.start(120, "go", "test", "./...")
	stale := hilda
	stale.PidStartMs = 99999
	if rows := f.sweep(stale).rows; len(rows) != 0 {
		t.Errorf("pid 100 is another process now: %+v", rows)
	}
}

func TestTheCoresAreToldFromTwoLooks(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(tproc(120, 110, "go", 2000), tproc(121, 120, "link", 2001)))
	f.start(120, "go", "test", "./...")
	f.cpus[120], f.cpus[121] = 10*time.Second, 5*time.Second

	if rows := f.sweep(hilda).rows; len(rows) != 1 || rows[0].Cores != 0 {
		t.Fatalf("the first look has nothing to compare to: %+v", rows)
	}
	f.c.advance(2 * time.Second)
	f.cpus[120], f.cpus[121] = 12*time.Second, 9*time.Second
	if rows := f.sweep(hilda).rows; len(rows) != 1 || rows[0].Cores != 3 {
		t.Fatalf("6 seconds of processor time in 2 seconds is 3 cores: %+v", rows)
	}
	f.c.advance(10 * time.Millisecond)
	f.cpus[120] = 99 * time.Second
	if rows := f.sweep(hilda).rows; len(rows) != 1 || rows[0].Cores != 3 {
		t.Errorf("a look that close to the last tells no rate, the last one stands: %+v", rows)
	}
	f.c.advance(time.Second)
	f.cpus[120], f.cpus[121] = 1*time.Second, 0
	if rows := f.sweep(hilda).rows; len(rows) != 1 || rows[0].Cores != 0 {
		t.Errorf("a counter that went down is no negative rate: %+v", rows)
	}
}

// Nothing runs unless somebody asks: a reader with the look on reads nothing, and a view reads the table once whatever the
// number of things it looks at.
func TestNothingIsReadUntilAViewIsAsked(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(tproc(120, 110, "go", 2000)))
	f.start(120, "go", "test", "./...")
	for _, what := range []string{"processes", "rss"} {
		if n := f.c.count(what); n != 0 {
			t.Errorf("%s read %d times with nobody asking", what, n)
		}
	}
	if n := f.readsOf(120); n != 0 {
		t.Errorf("arguments read %d times with nobody asking", n)
	}
	view := f.reader.View([]AgentRun{hilda}, Settings{})
	if n := f.c.count("processes"); n != 1 {
		t.Errorf("the table was read %d times for one view, the agents' trees and the commands outside the queue both look at it", n)
	}
	if len(view.Slots.Outside) != 1 || view.Slots.OutsideUnavailable {
		t.Errorf("the view lists the command: %+v", view.Slots)
	}
}

func TestAReaderWithTheLookOffLooksForNothing(t *testing.T) {
	t.Parallel()
	c := agentsComputer(agentTable(nil), nil)
	view := c.reader.View([]AgentRun{{Pid: 100, Working: true}}, Settings{})
	if len(view.Slots.Outside) != 0 || view.Slots.OutsideUnavailable {
		t.Errorf("no look, nothing said: %+v", view.Slots)
	}
	if rows := c.reader.outsideRecent(); rows != nil {
		t.Errorf("the places' ceiling counts nothing outside the queue: %+v", rows)
	}
}

// A system that gives no process table says so, and nothing fails.
func TestASystemWithNoProcessTableSaysSo(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal())
	f.c.table, f.c.tableErr = nil, proctree.ErrUnsupported
	view := f.reader.View([]AgentRun{hilda}, Settings{})
	if len(view.Slots.Outside) != 0 || !view.Slots.OutsideUnavailable {
		t.Errorf("empty for lack of looking: %+v", view.Slots)
	}
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"outsideunavailable":true`) {
		t.Errorf("the JSON says it: %s", raw)
	}
	var said bool
	for _, line := range Lines(view) {
		if strings.Contains(line, "outside the queue: not looked for") {
			said = true
		}
	}
	if !said {
		t.Errorf("the lines of `molten resources` say it: %v", Lines(view))
	}
	status := strings.Join(SlotLines(view.Slots), "\n")
	if !strings.Contains(status, "outside the queue: not looked for") || strings.Contains(status, "no heavy command holds a place") {
		t.Errorf("`molten slot status` does not say that nothing runs outside the queue when it did not look:\n%s", status)
	}
	if view.Slots.Ceiling != view.Slots.Max || view.Slots.Max < 1 {
		t.Errorf("the budget works without it: %+v", view.Slots)
	}
}

// A table that could not be read once keeps what was seen: it says nothing of the commands.
func TestATableThatCannotBeReadOnceKeepsWhatWasSeen(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(tproc(120, 110, "go", 2000)))
	f.start(120, "go", "test", "./...")
	if rows := f.sweep(hilda).rows; len(rows) != 1 {
		t.Fatalf("seen: %+v", rows)
	}
	f.c.table, f.c.tableErr = nil, fmt.Errorf("cannot allocate memory")
	look := f.sweep(hilda)
	if len(look.rows) != 1 || look.unavailable || !look.stale {
		t.Errorf("a failed read is not an empty table, and says it kept the last look: %+v", look)
	}
	f.c.table, f.c.tableErr = proctree.MakeTable(agentsTerminal(tproc(120, 110, "go", 2000))), nil
	if look := f.sweep(hilda); look.stale {
		t.Errorf("a table that is read again is a fresh look: %+v", look)
	}
}

// The ceiling of the places counts the commands outside the queue: the broker is given the reader's limits.
func TestTheBrokerGrantsOnePlaceLessWhileACommandRunsOutside(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(tproc(120, 110, "go", 2000)))
	f.start(120, "go", "test", "./...")
	f.reader.UseOutside(OutsideConfig{Agents: func() []AgentRun { return []AgentRun{hilda} }})

	limits := f.reader.limitsOf(0)(0)
	if limits.Max != 2 || limits.Ceiling != 1 {
		t.Fatalf("two places on this computer, one of them taken by the go test: %+v", limits)
	}
	b := MakeBroker(BrokerConfig{Limits: f.reader.limitsOf(0), Now: f.c.sources().now})
	first := b.Enter(SlotRequest{Holder: Holder{Pid: 11, Kind: "vitest"}})
	second := b.Enter(SlotRequest{Holder: Holder{Pid: 12, Kind: "tests"}})
	if first.State != SlotGranted || second.State != SlotWaiting {
		t.Errorf("the first place is granted, the second waits for the command outside the queue: %s, %s", first.State, second.State)
	}
}

func TestTheLookIsRepeatedOnlyWhenTheLastOneIsOld(t *testing.T) {
	t.Parallel()
	f := makeOutside(agentsTerminal(tproc(120, 110, "go", 2000)))
	f.start(120, "go", "test", "./...")
	f.reader.UseOutside(OutsideConfig{Agents: func() []AgentRun { return []AgentRun{hilda} }})

	if rows := f.reader.outsideRecent(); len(rows) != 1 {
		t.Fatalf("the command is found: %+v", rows)
	}
	f.reader.outsideRecent()
	f.reader.outsideRecent()
	if n := f.c.count("processes"); n != 1 {
		t.Errorf("three asks in a row read the table %d times", n)
	}
	f.c.advance(OutsideSweepAge)
	f.reader.outsideRecent()
	if n := f.c.count("processes"); n != 2 {
		t.Errorf("an ask after the age reads it again: %d reads", n)
	}
}

func TestBrokerHeldPlacesListsWhatIsHeld(t *testing.T) {
	t.Parallel()
	b := MakeBroker(BrokerConfig{})
	first := b.Enter(SlotRequest{Holder: Holder{Pid: 11, PidStartMs: 500}})
	b.Enter(SlotRequest{Holder: Holder{Pid: 12, PidStartMs: 600}})
	places := b.HeldPlaces()
	if len(places) != 1 || places[0] != (HolderRef{Id: first.Id, Pid: 11, PidStartMs: 500}) {
		t.Errorf("one place is held, the request that waits holds none: %+v", places)
	}
	if got := MakeBroker(BrokerConfig{}).HeldPlaces(); got == nil || len(got) != 0 {
		t.Errorf("no place held, an empty list: %v", got)
	}
}
