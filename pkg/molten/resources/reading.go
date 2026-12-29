// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"context"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"github.com/shirou/gopsutil/v4/mem"
	"github.com/wavetermdev/waveterm/pkg/molten/machineload"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"github.com/wavetermdev/waveterm/pkg/util/procinfo"
)

const (
	// The busy share of the processors is told from two looks. With no earlier look (or one older than cpuTooOld, which
	// says nothing of now) a second one is taken cpuWindow later; a look younger than cpuTooSoon keeps the earlier answer,
	// since a window that short is a few ticks of the processors' counters.
	cpuWindow  = 250 * time.Millisecond
	cpuTooSoon = 250 * time.Millisecond
	cpuTooOld  = 60 * time.Second
)

// sources is what a Reader looks at. The system's own are systemSources; the tests give fakes, and count how often they
// are asked.
type sources struct {
	platform platform
	cores    func() int
	// memory is the total and the available bytes; swap the swap in use.
	memory func() (total int64, available int64, ok bool)
	swap   func() (used int64, ok bool)
	// processes is the process table; rss one process's resident bytes.
	processes func() (*proctree.Table, error)
	rss       func(pid int32) (int64, bool)
	// args, cwd and cpu are what the look for heavy commands outside the queue reads of a process: its arguments and the
	// variables asked for, its folder, and the processor time it used (#2771). Nil: not read.
	args func(pid int32, env ...string) (proctree.Args, bool)
	cwd  func(pid int32) string
	cpu  func(pid int32) (time.Duration, bool)
	// monitor keeps the verdict "loaded" and its hysteresis: the activity strip's, so the strip and the budget agree.
	monitor *machineload.Monitor
	// volume is the free and the total space of the volume a folder is on.
	volume func(path string) (Volume, bool)
	now    func() time.Time
	wait   func(time.Duration)
}

func systemSources() sources {
	return sources{
		platform:  systemPlatform(),
		cores:     runtime.NumCPU,
		memory:    systemMemory,
		swap:      systemSwap,
		processes: proctree.CachedReader(proctree.MaxAgeLoop),
		rss:       systemRss,
		args:      proctree.ReadArgs,
		cwd:       proctree.Cwd,
		cpu:       systemCpu,
		monitor:   machineload.Default,
		volume:    ReadVolume,
		now:       time.Now,
		wait:      time.Sleep,
	}
}

func systemMemory() (int64, int64, bool) {
	stat, err := mem.VirtualMemory()
	if err != nil || stat == nil || stat.Total == 0 {
		return 0, 0, false
	}
	return int64(stat.Total), int64(stat.Available), true
}

func systemSwap() (int64, bool) {
	stat, err := mem.SwapMemory()
	if err != nil || stat == nil {
		return 0, false
	}
	return int64(stat.Used), true
}

func systemRss(pid int32) (int64, bool) {
	info, err := procinfo.GetProcInfo(context.Background(), nil, pid)
	if err != nil || info == nil || info.VmRSS < 0 {
		return 0, false
	}
	return info.VmRSS, true
}

func systemCpu(pid int32) (time.Duration, bool) {
	cpu, ok := proctree.ReadCpu(pid)
	return cpu.Total(), ok
}

// cpuState is the last look at the processors.
type cpuState struct {
	has     bool
	sample  cpuTimes
	at      time.Time
	busy    float64
	hasBusy bool
}

// Reader reads this computer when it is asked, and never otherwise: it starts nothing in the background. The only thing it
// keeps between two asks is the last look at the processors.
type Reader struct {
	src   sources
	lock  sync.Mutex
	cpu   cpuState
	heavy atomic.Pointer[func() HeavyWork]
	freed atomic.Pointer[func() []HeavyRun]
	// outside is the look for heavy commands that hold no place (#2771), which reads the process table when it is asked to.
	outside outsideState
	// The developer's settings, what is learned of the agents and where the data lives (#2773): none until wavesrv says.
	settings atomic.Pointer[func() Settings]
	learner  atomic.Pointer[Learner]
	dataDir  atomic.Pointer[func() string]
}

func makeReader(src sources) *Reader {
	return &Reader{src: src}
}

// MakeReader is a Reader of this computer.
func MakeReader() *Reader {
	return makeReader(systemSources())
}

// UseHeavy tells where the heavy-work places are held and queued (the broker of #2767, the sweep of #2771). Until then
// they are empty.
func (r *Reader) UseHeavy(fn func() HeavyWork) {
	r.heavy.Store(&fn)
}

// UseFreed tells where the commands whose place was given back while they run are listed (the broker's, #3063): the ceiling
// of the places counts them with the heavy commands outside the queue.
func (r *Reader) UseFreed(fn func() []HeavyRun) {
	r.freed.Store(&fn)
}

func (r *Reader) freedNow() []HeavyRun {
	if fn := r.freed.Load(); fn != nil && *fn != nil {
		return (*fn)()
	}
	return nil
}

func (r *Reader) heavyNow() HeavyWork {
	if fn := r.heavy.Load(); fn != nil && *fn != nil {
		return (*fn)()
	}
	return HeavyWork{}
}

// UseSettings tells where the developer's settings are read: each budget is worked out with what they say at that moment.
// Until then they are all automatic.
func (r *Reader) UseSettings(fn func() Settings) {
	r.settings.Store(&fn)
}

// SettingsNow is what the developer's settings say now.
func (r *Reader) SettingsNow() Settings {
	if fn := r.settings.Load(); fn != nil && *fn != nil {
		return (*fn)()
	}
	return Settings{}
}

// UseLearner tells where the shares are learned and kept. Until then nothing is learned.
func (r *Reader) UseLearner(l *Learner) {
	r.learner.Store(l)
}

// UseDataDir tells where MoltenTerm keeps its data (the folder is asked each time, since it is only known once wavesrv has
// started): the shares are learned into its molten folder, and the volume it lives on is read for its free space.
func (r *Reader) UseDataDir(dir func() string) {
	r.dataDir.Store(&dir)
	r.UseLearner(MakeLearner(func() string {
		if base := dir(); base != "" {
			return filepath.Join(base, "molten", LearnedFileName)
		}
		return ""
	}, r.src.now))
}

// Learner is the learner of the shares, nil until UseLearner.
func (r *Reader) Learner() *Learner {
	return r.learner.Load()
}

// disk reads the volume the data lives on.
func (r *Reader) disk() Disk {
	dir := r.dataDir.Load()
	if dir == nil || *dir == nil || r.src.volume == nil {
		return Disk{}
	}
	path := (*dir)()
	if path == "" {
		return Disk{}
	}
	volume, ok := r.src.volume(path)
	if !ok {
		return Disk{}
	}
	return Disk{Data: &volume}
}

// learn takes a look at the agents and the places for the learner, and says what has been learned: the shares of the budget.
// A system that tells too little learns nothing, and its budget keeps the defaults.
func (r *Reader) learn(at time.Time, m Machine, agents AgentSample, heavy HeavyWork) Shares {
	learner := r.learner.Load()
	if learner == nil || !m.Known {
		return Shares{}
	}
	held := 0
	for _, run := range heavy.Holders {
		if run.Agent != "" {
			held++
		}
	}
	learner.Note(Look{At: at.UnixMilli(), Working: agents.Working, Held: held, Trees: agents.Trees})
	return learner.Shares(at.UnixMilli())
}

// Machine looks at this computer now.
func (r *Reader) Machine() Machine {
	p := r.src.platform
	cores := max(r.src.cores(), 1)
	m := Machine{System: p.name(), Cores: cores, PerfCores: cores, Pressure: PressureUnknown}
	if n := p.performanceCores(); n > 0 && n <= cores {
		m.PerfCores = n
	}
	if total, available, ok := r.src.memory(); ok && total > 0 {
		m.MemTotal = total
		available = min(max(available, 0), total)
		m.MemAvailable = &available
	}
	if used, ok := r.src.swap(); ok {
		m.SwapUsed = &used
	}
	if load1, load5, ok := p.loadAverage(); ok {
		if verdict := r.src.monitor.Observe(load1, cores); verdict.Known {
			m.Load1, m.Load5, m.PerCore, m.Loaded = &load1, &load5, &verdict.PerCore, verdict.Loaded
		}
	}
	m.Pressure = p.memoryPressure()
	if pressure, ok := p.cpuPressure(); ok {
		m.CpuPressure = &pressure
		m.Loaded = m.Loaded || pressure >= CpuPressureLoaded
	}
	if busy, ok := r.cpuBusy(); ok {
		m.CpuBusy = &busy
	}
	m.Known = p.supported() && m.MemTotal > 0
	return m
}

// cpuBusy is the share of the processors' time spent busy since the last look, or over a short window taken now when
// there is no last look to speak of.
func (r *Reader) cpuBusy() (float64, bool) {
	r.lock.Lock()
	defer r.lock.Unlock()
	now := r.src.now()
	age := now.Sub(r.cpu.at)
	if r.cpu.has && age >= 0 && age < cpuTooSoon {
		return r.cpu.busy, r.cpu.hasBusy
	}
	base := r.cpu.sample
	if !r.cpu.has || age < 0 || age > cpuTooOld {
		var ok bool
		if base, ok = r.src.platform.cpuTimes(); !ok {
			r.cpu = cpuState{}
			return 0, false
		}
		r.src.wait(cpuWindow)
		now = r.src.now()
	}
	cur, ok := r.src.platform.cpuTimes()
	if !ok {
		r.cpu = cpuState{}
		return 0, false
	}
	busy, ok := busyBetween(base, cur)
	r.cpu = cpuState{has: true, sample: cur, at: now, busy: busy, hasBusy: ok}
	return busy, ok
}

// busyBetween is the share, 0 to 1, of the processors' time that was busy between two looks; false when no time passed on
// their counters.
func busyBetween(from cpuTimes, to cpuTimes) (float64, bool) {
	elapsed := to.total - from.total
	if elapsed <= 0 {
		return 0, false
	}
	return min(max((to.busy-from.busy)/elapsed, 0), 1), true
}
