// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"errors"
	"math"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/machineload"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2766: one reading of this computer, from sources the test gives and counts. No clock, no wait: the reader is handed a
// clock that the test moves and a wait that only records.

// fakePlatform is a system the test describes, and counts how often each reading was asked for.
type fakePlatform struct {
	lock      sync.Mutex
	supports  bool
	perfCores int
	load1     float64
	load5     float64
	loadOk    bool
	times     []cpuTimes
	timesOk   bool
	pressure  string
	stall     float64
	stallOk   bool
	asked     map[string]int
}

func (p *fakePlatform) note(what string) {
	p.lock.Lock()
	defer p.lock.Unlock()
	if p.asked == nil {
		p.asked = map[string]int{}
	}
	p.asked[what]++
}

func (p *fakePlatform) count(what string) int {
	p.lock.Lock()
	defer p.lock.Unlock()
	return p.asked[what]
}

func (p *fakePlatform) name() string    { return "fake" }
func (p *fakePlatform) supported() bool { return p.supports }
func (p *fakePlatform) performanceCores() int {
	p.note("perf")
	return p.perfCores
}
func (p *fakePlatform) loadAverage() (float64, float64, bool) {
	p.note("load")
	return p.load1, p.load5, p.loadOk
}

// cpuTimes answers the scripted looks in order, then the last one again.
func (p *fakePlatform) cpuTimes() (cpuTimes, bool) {
	p.note("cpu")
	p.lock.Lock()
	defer p.lock.Unlock()
	if !p.timesOk || len(p.times) == 0 {
		return cpuTimes{}, false
	}
	next := p.times[0]
	if len(p.times) > 1 {
		p.times = p.times[1:]
	}
	return next, true
}
func (p *fakePlatform) memoryPressure() string {
	p.note("pressure")
	return p.pressure
}
func (p *fakePlatform) cpuPressure() (float64, bool) {
	p.note("stall")
	return p.stall, p.stallOk
}

// fakeComputer is everything a reader looks at, with a clock the test moves.
type fakeComputer struct {
	platform  platform
	cores     int
	total     int64
	available int64
	memOk     bool
	swap      int64
	swapOk    bool
	table     *proctree.Table
	tableErr  error
	rss       map[int32]int64

	lock   sync.Mutex
	clock  time.Time
	waits  []time.Duration
	asked  map[string]int
	reader *Reader
}

func (c *fakeComputer) note(what string) {
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.asked == nil {
		c.asked = map[string]int{}
	}
	c.asked[what]++
}

func (c *fakeComputer) count(what string) int {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.asked[what]
}

func (c *fakeComputer) advance(d time.Duration) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.clock = c.clock.Add(d)
}

func (c *fakeComputer) waited() []time.Duration {
	c.lock.Lock()
	defer c.lock.Unlock()
	return append([]time.Duration(nil), c.waits...)
}

func (c *fakeComputer) sources() sources {
	return sources{
		platform: c.platform,
		cores: func() int {
			c.note("cores")
			return c.cores
		},
		memory: func() (int64, int64, bool) {
			c.note("memory")
			return c.total, c.available, c.memOk
		},
		swap: func() (int64, bool) {
			c.note("swap")
			return c.swap, c.swapOk
		},
		processes: func() (*proctree.Table, error) {
			c.note("processes")
			return c.table, c.tableErr
		},
		rss: func(pid int32) (int64, bool) {
			c.note("rss")
			bytes, ok := c.rss[pid]
			return bytes, ok
		},
		monitor: machineload.MakeMonitor(),
		now: func() time.Time {
			c.lock.Lock()
			defer c.lock.Unlock()
			return c.clock
		},
		wait: func(d time.Duration) {
			c.lock.Lock()
			defer c.lock.Unlock()
			c.waits = append(c.waits, d)
			c.clock = c.clock.Add(d)
		},
	}
}

// developersComputer is the one the budget was thought for: 10 cores of which 8 are for heavy work, 64 GiB.
func developersComputer() (*fakeComputer, *fakePlatform) {
	platform := &fakePlatform{
		supports: true, perfCores: 8, load1: 7.8, load5: 6.1, loadOk: true, pressure: PressureNormal,
		times: []cpuTimes{{busy: 100, total: 1000}, {busy: 100 + 0.71*20, total: 1000 + 20}}, timesOk: true,
	}
	c := &fakeComputer{platform: platform, cores: 10, total: 64 * GiB, available: 28 * GiB, memOk: true, swap: 0, swapOk: true, clock: time.Unix(1_800_000_000, 0)}
	c.reader = makeReader(c.sources())
	return c, platform
}

func TestAReadingTellsWhatTheSystemGives(t *testing.T) {
	t.Parallel()
	c, _ := developersComputer()
	m := c.reader.Machine()
	if m.System != "fake" || !m.Known || m.Cores != 10 || m.PerfCores != 8 {
		t.Errorf("the cores: %+v", m)
	}
	if m.Load1 == nil || *m.Load1 != 7.8 || m.Load5 == nil || *m.Load5 != 6.1 || m.PerCore == nil || math.Abs(*m.PerCore-0.78) > 1e-9 || m.Loaded {
		t.Errorf("the load: %+v", m)
	}
	if m.CpuBusy == nil || *m.CpuBusy < 0.70 || *m.CpuBusy > 0.72 {
		t.Errorf("the processors are 71%% busy between the two looks: %v", m.CpuBusy)
	}
	if m.MemTotal != 64*GiB || m.MemAvailable == nil || *m.MemAvailable != 28*GiB || m.SwapUsed == nil || *m.SwapUsed != 0 || m.Pressure != PressureNormal {
		t.Errorf("the memory: %+v", m)
	}
	if m.CpuPressure != nil {
		t.Errorf("a system with no processor pressure says none: %v", *m.CpuPressure)
	}
}

// Nothing polls: a reader reads when it is asked, and not before, not after.
func TestNothingIsReadWhileNobodyAsks(t *testing.T) {
	t.Parallel()
	c, platform := developersComputer()
	c.reader.UseHeavy(func() HeavyWork { return HeavyWork{} })
	for _, what := range []string{"cores", "memory", "swap", "processes", "rss"} {
		if n := c.count(what); n != 0 {
			t.Errorf("%s read %d times with nobody asking", what, n)
		}
	}
	for _, what := range []string{"perf", "load", "cpu", "pressure", "stall"} {
		if n := platform.count(what); n != 0 {
			t.Errorf("the system's %s read %d times with nobody asking", what, n)
		}
	}
	if len(c.waited()) != 0 {
		t.Errorf("nothing waits with nobody asking: %v", c.waited())
	}
	c.reader.Machine()
	if platform.count("load") != 1 || c.count("memory") != 1 {
		t.Errorf("one ask is one reading: load %d, memory %d", platform.count("load"), c.count("memory"))
	}
}

// A value the system does not give is absent, and a pressure nobody could read is unknown, never normal.
func TestWhatTheSystemDoesNotGiveIsAbsent(t *testing.T) {
	t.Parallel()
	c := &fakeComputer{platform: &fakePlatform{supports: true, pressure: PressureUnknown}, cores: 4, clock: time.Unix(1_800_000_000, 0)}
	c.reader = makeReader(c.sources())
	m := c.reader.Machine()
	if m.Load1 != nil || m.Load5 != nil || m.PerCore != nil || m.CpuBusy != nil || m.CpuPressure != nil || m.MemAvailable != nil || m.SwapUsed != nil {
		t.Errorf("nothing was read, so nothing is said: %+v", m)
	}
	if m.MemTotal != 0 || m.Known || m.Pressure != PressureUnknown || m.Loaded {
		t.Errorf("an unreadable computer is unknown and not loaded: %+v", m)
	}
	if m.PerfCores != 4 || m.Cores != 4 {
		t.Errorf("the logical cores stand in for the performance cores: %+v", m)
	}
}

func TestPerformanceCoresNeverExceedTheCores(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ perf, want int }{{0, 10}, {-3, 10}, {4, 4}, {10, 10}, {12, 10}} {
		c, platform := developersComputer()
		platform.perfCores = tc.perf
		if got := c.reader.Machine().PerfCores; got != tc.want {
			t.Errorf("a system that says %d performance cores of 10: %d, want %d", tc.perf, got, tc.want)
		}
	}
}

func TestMemoryIsKeptWithinWhatThereIs(t *testing.T) {
	t.Parallel()
	c, _ := developersComputer()
	c.available = 80 * GiB
	if m := c.reader.Machine(); m.MemAvailable == nil || *m.MemAvailable != 64*GiB {
		t.Errorf("more available than there is: %v", m.MemAvailable)
	}
	c, _ = developersComputer()
	c.available = -5
	if m := c.reader.Machine(); m.MemAvailable == nil || *m.MemAvailable != 0 {
		t.Errorf("a negative available is none: %v", m.MemAvailable)
	}
}

// A system nobody wrote a file for reads the cores and the memory and nothing else, and the budget takes the safe default.
// It is tested here, on every system, through the platform the fallback uses.
func TestAnotherSystemKeepsTheSafeDefault(t *testing.T) {
	t.Parallel()
	c := &fakeComputer{platform: unknownPlatform{}, cores: 8, total: 16 * GiB, available: 9 * GiB, memOk: true, swapOk: true, clock: time.Unix(1_800_000_000, 0)}
	c.reader = makeReader(c.sources())
	view := c.reader.View([]AgentRun{{Working: true}, {Working: true}}, Settings{})
	m := view.Machine
	if m.Known || m.Pressure != PressureUnknown || m.Load1 != nil || m.PerCore != nil || m.CpuBusy != nil || m.CpuPressure != nil || m.Loaded {
		t.Errorf("everything but the cores and the memory is unknown: %+v", m)
	}
	if m.Cores != 8 || m.MemTotal != 16*GiB || m.MemAvailable == nil || *m.MemAvailable != 9*GiB {
		t.Errorf("the cores and the memory are read: %+v", m)
	}
	if view.Slots.Max != SafeSlots || view.Slots.Ceiling != SafeSlots || view.Agents.Max != SafeAgents || view.Agents.Working != 2 || view.Agents.Available != 1 {
		t.Errorf("the safe default budget: %+v %+v", view.Slots, view.Agents)
	}
	if len(c.waited()) != 0 {
		t.Errorf("no processor to look at, no window to wait: %v", c.waited())
	}
}

func TestAnUnsupportedSystemIsUnknownWhateverItReads(t *testing.T) {
	t.Parallel()
	c, platform := developersComputer()
	platform.supports = false
	view := c.reader.View(nil, Settings{})
	if view.Machine.Known || view.Slots.Max != SafeSlots || view.Agents.Max != SafeAgents {
		t.Errorf("a system that is not trusted gets the safe default: %+v", view)
	}
}

func TestAProcessorPressureOfHalfIsLoaded(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		stall  float64
		loaded bool
	}{{0, false}, {12.5, false}, {49.9, false}, {50, true}, {93, true}} {
		c, platform := developersComputer()
		platform.stall, platform.stallOk = tc.stall, true
		m := c.reader.Machine()
		if m.CpuPressure == nil || *m.CpuPressure != tc.stall || m.Loaded != tc.loaded {
			t.Errorf("processor pressure %.1f: loaded %v, want %v (%+v)", tc.stall, m.Loaded, tc.loaded, m.CpuPressure)
		}
		if view := Budget(Inputs{Machine: m}); view.Slots.Open != !tc.loaded {
			t.Errorf("processor pressure %.1f: the places are open: %v, want %v", tc.stall, view.Slots.Open, !tc.loaded)
		}
	}
}

// The verdict "loaded" is the activity strip's, with its hysteresis: it enters at 2 per core and leaves under 1.25.
func TestLoadedHasTheStripsHysteresis(t *testing.T) {
	t.Parallel()
	c, platform := developersComputer()
	var verdicts []bool
	for _, perCore := range []float64{1.0, 2.1, 1.8, 1.3, 1.2, 1.8} {
		platform.load1 = perCore * 10
		verdicts = append(verdicts, c.reader.Machine().Loaded)
	}
	want := []bool{false, true, true, true, false, false}
	for i := range want {
		if verdicts[i] != want[i] {
			t.Fatalf("verdicts %v, want %v", verdicts, want)
		}
	}
}

// The busy share of the processors is told from two looks. The first ask has no earlier look: it waits a short window and
// takes a second one. Later asks measure from the last look and wait for nothing.
func TestCpuBusyIsToldFromTwoLooks(t *testing.T) {
	t.Parallel()
	c, platform := developersComputer()
	platform.times = []cpuTimes{{busy: 100, total: 1000}, {busy: 110, total: 1020}, {busy: 140, total: 1060}, {busy: 140, total: 1060}}
	first := c.reader.Machine()
	if first.CpuBusy == nil || *first.CpuBusy != 0.5 {
		t.Fatalf("10 busy over 20: %v", first.CpuBusy)
	}
	if waited := c.waited(); len(waited) != 1 || waited[0] != cpuWindow {
		t.Fatalf("the first look waits one window: %v", waited)
	}
	c.advance(5 * time.Second)
	second := c.reader.Machine()
	if second.CpuBusy == nil || *second.CpuBusy != 0.75 {
		t.Fatalf("30 busy over 40 since the last look: %v", second.CpuBusy)
	}
	if len(c.waited()) != 1 {
		t.Fatalf("the second look waits for nothing: %v", c.waited())
	}
	c.advance(5 * time.Second)
	if third := c.reader.Machine(); third.CpuBusy != nil {
		t.Fatalf("no time passed on the counters: nothing is said, not a guess: %v", *third.CpuBusy)
	}
}

func TestAYoungLookKeepsTheEarlierAnswer(t *testing.T) {
	t.Parallel()
	c, platform := developersComputer()
	c.reader.Machine()
	reads := platform.count("cpu")
	c.advance(cpuTooSoon / 2)
	m := c.reader.Machine()
	if platform.count("cpu") != reads {
		t.Errorf("a look so soon after the last reads the processors again: %d, was %d", platform.count("cpu"), reads)
	}
	if m.CpuBusy == nil || *m.CpuBusy < 0.70 || *m.CpuBusy > 0.72 {
		t.Errorf("the earlier answer stands: %v", m.CpuBusy)
	}
}

func TestAnOldLookSaysNothingOfNow(t *testing.T) {
	t.Parallel()
	c, platform := developersComputer()
	platform.times = []cpuTimes{{busy: 0, total: 100}, {busy: 10, total: 120}, {busy: 4000, total: 10000}, {busy: 4010, total: 10020}}
	c.reader.Machine()
	c.advance(cpuTooOld + time.Second)
	m := c.reader.Machine()
	if len(c.waited()) != 2 {
		t.Fatalf("a look older than a minute takes a window again: %v", c.waited())
	}
	if m.CpuBusy == nil || *m.CpuBusy != 0.5 {
		t.Errorf("10 busy over 20 in the new window, not the hours since: %v", m.CpuBusy)
	}
}

func TestAProcessorThatCannotBeReadIsAbsentAndForgotten(t *testing.T) {
	t.Parallel()
	c, platform := developersComputer()
	platform.timesOk = false
	if m := c.reader.Machine(); m.CpuBusy != nil {
		t.Errorf("unreadable: %v", *m.CpuBusy)
	}
	if len(c.waited()) != 0 {
		t.Errorf("nothing to wait for: %v", c.waited())
	}
	platform.timesOk = true
	c.advance(time.Second)
	if m := c.reader.Machine(); m.CpuBusy == nil {
		t.Error("readable again: it is told again")
	}
}

func TestBusyBetweenKeepsItsShareWithinBounds(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		from, to cpuTimes
		want     float64
		ok       bool
	}{
		{cpuTimes{0, 100}, cpuTimes{50, 200}, 0.5, true},
		{cpuTimes{0, 100}, cpuTimes{0, 200}, 0, true},
		{cpuTimes{0, 100}, cpuTimes{100, 200}, 1, true},
		{cpuTimes{50, 100}, cpuTimes{40, 200}, 0, true},
		{cpuTimes{0, 100}, cpuTimes{300, 200}, 1, true},
		{cpuTimes{0, 100}, cpuTimes{0, 100}, 0, false},
		{cpuTimes{0, 100}, cpuTimes{0, 90}, 0, false},
	} {
		got, ok := busyBetween(tc.from, tc.to)
		if ok != tc.ok || got != tc.want {
			t.Errorf("%+v to %+v: %v %v, want %v %v", tc.from, tc.to, got, ok, tc.want, tc.ok)
		}
	}
}

func TestAViewIsTheBudgetOfTheReading(t *testing.T) {
	t.Parallel()
	c, _ := developersComputer()
	c.reader.UseHeavy(func() HeavyWork {
		return HeavyWork{Holders: []HeavyRun{{Id: "s1", Agent: "Hilda", Ticket: 2758, Kind: "vitest"}}}
	})
	view := c.reader.View([]AgentRun{{Working: true}, {Working: true, Subagents: 2}, {Working: false}}, Settings{})
	if view.At != c.clock.UnixMilli() {
		t.Errorf("the view says when: %d, want %d", view.At, c.clock.UnixMilli())
	}
	if view.Slots.Max != 2 || view.Slots.Threads != 3 || view.Reserve.Cores != 3 || view.Agents.Max != 6 || view.Agents.Working != 4 || view.Agents.Available != 2 {
		t.Errorf("the developer's computer with 4 agents at work: %+v", view)
	}
	if view.Slots.InUse != 1 || view.Slots.Holders[0].Agent != "Hilda" {
		t.Errorf("the places held are told: %+v", view.Slots)
	}
}

func TestTheSystemGivesAReading(t *testing.T) {
	t.Parallel()
	view := MakeReader().View(nil, Settings{})
	m := view.Machine
	if m.Cores <= 0 || m.PerfCores <= 0 || m.PerfCores > m.Cores || m.System == "" {
		t.Errorf("the cores: %+v", m)
	}
	if m.Known && m.MemTotal <= 0 {
		t.Errorf("a known computer has a memory: %+v", m)
	}
	switch m.Pressure {
	case PressureNormal, PressureWarn, PressureCritical, PressureUnknown:
	default:
		t.Errorf("a pressure that is no pressure: %q", m.Pressure)
	}
	if m.CpuBusy != nil && (*m.CpuBusy < 0 || *m.CpuBusy > 1) {
		t.Errorf("the busy share is a share: %v", *m.CpuBusy)
	}
	if view.Slots.Max < 1 || view.Slots.Ceiling < 1 || view.Agents.Max < 1 || view.Advice == "" {
		t.Errorf("the budget of this computer: %+v", view)
	}
}

func TestADeadSourceIsNothingToSay(t *testing.T) {
	t.Parallel()
	c, _ := developersComputer()
	c.tableErr = errors.New("no process table here")
	c.reader.View([]AgentRun{{Pid: 100, Working: true}}, Settings{})
	if c.count("rss") != 0 {
		t.Error("with no process table nothing is measured")
	}
}
