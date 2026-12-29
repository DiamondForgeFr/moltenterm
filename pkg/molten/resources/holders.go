// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"os"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// BlockEnvVar is the terminal a command runs in, as MoltenTerm's terminals export it.
const BlockEnvVar = "WAVETERM_BLOCKID"

// IdentifySources is what a wrapper looks at to say whose heavy run it is. The system's own are SystemIdentity; the tests
// give fakes. Nothing here reads a command line: only the kind the caller worked out, the process table, the folder's
// branch and the environment.
type IdentifySources struct {
	// Table is the process table, read once.
	Table func() (*proctree.Table, error)
	// CallingAgent finds the coding agent among the parents of pid (molten.FindCallingAgent): its pid, false when none.
	CallingAgent func(table *proctree.Table, pid int32) (int32, bool)
	// Branch is the branch checked out in the folder cwd is in ("" when none or not a repository), Ticket the ticket that
	// branch names (0 when none).
	Branch  func(cwd string) string
	Ticket  func(cwd string, branch string) int
	Getenv  func(name string) string
	Cwd     func() (string, error)
	Getpid  func() int32
	Getppid func() int32
}

// IdentifyOptions is what the command line says.
type IdentifyOptions struct {
	// Kind is what the command is (jobline's kinds, or the caller's own word from --kind).
	Kind string
	// Ticket is the ticket the caller named (--ticket), 0 to read it from the branch.
	Ticket int
	// Subagent is the sub-agent the caller named (--subagent): the id the agent's hook gave, "" for the agent's own run.
	Subagent string
	// OwnerIsParent: the place belongs to the process that started the caller (the script's shell, for `molten slot
	// acquire`), not to the caller itself.
	OwnerIsParent bool
}

// SystemIdentity is IdentifySources of this computer, given what only the molten package knows (the agent among the parents,
// the git branch and its ticket).
func SystemIdentity(callingAgent func(*proctree.Table, int32) (int32, bool), branch func(string) string, ticket func(string, string) int) IdentifySources {
	return IdentifySources{
		Table: proctree.Read, CallingAgent: callingAgent, Branch: branch, Ticket: ticket,
		Getenv: os.Getenv, Cwd: os.Getwd,
		Getpid: func() int32 { return int32(os.Getpid()) }, Getppid: func() int32 { return int32(os.Getppid()) },
	}
}

// Identify says whose heavy run this is: the process that owns the place (with its start time, so that a reused pid is
// not taken for it), the terminal, the agent that runs it, the branch and the ticket. What cannot be read is left out: the
// run is then listed without it.
func Identify(src IdentifySources, opts IdentifyOptions) Holder {
	h := Holder{Kind: opts.Kind, Ticket: max(opts.Ticket, 0), Subagent: opts.Subagent}
	if src.Getenv != nil {
		h.BlockId = src.Getenv(BlockEnvVar)
	}
	self := int32(0)
	if src.Getpid != nil {
		self = src.Getpid()
	}
	h.Pid = self
	if opts.OwnerIsParent && src.Getppid != nil {
		h.Pid = src.Getppid()
	}
	if src.Table != nil {
		if table, err := src.Table(); err == nil && table != nil {
			if p := table.Get(h.Pid); p != nil {
				h.PidStartMs = p.StartMs
			}
			if src.CallingAgent != nil && self > 0 {
				if pid, ok := src.CallingAgent(table, self); ok {
					h.AgentPid = pid
				}
			}
		}
	}
	if src.Cwd != nil && src.Branch != nil {
		if cwd, err := src.Cwd(); err == nil {
			h.Branch = src.Branch(cwd)
			if h.Ticket == 0 && h.Branch != "" && src.Ticket != nil {
				h.Ticket = max(src.Ticket(cwd, h.Branch), 0)
			}
		}
	}
	return h
}

// MeasureSources is what a Measurer reads.
type MeasureSources struct {
	Table func() (*proctree.Table, error)
	// Rss is a process's resident bytes, Cpu the processor time it used since it started, the time of the children it
	// waited for included.
	Rss func(pid int32) (int64, bool)
	Cpu func(pid int32) (time.Duration, bool)
	Now func() time.Time
}

type cpuSample struct {
	total time.Duration
	at    time.Time
}

// Measurer reads what the process trees of the held places take: the memory now, and the cores busy over the time since
// the last look. It keeps only that last look; nothing runs between two asks.
type Measurer struct {
	src  MeasureSources
	lock sync.Mutex
	last map[string]cpuSample
}

func MakeMeasurer(src MeasureSources) *Measurer {
	if src.Now == nil {
		src.Now = time.Now
	}
	return &Measurer{src: src, last: map[string]cpuSample{}}
}

// SystemMeasurer reads this computer's process table.
func SystemMeasurer() *Measurer {
	return MakeMeasurer(MeasureSources{
		Table: proctree.CachedReader(proctree.MaxAgeLoop),
		Rss:   systemRss,
		Cpu: func(pid int32) (time.Duration, bool) {
			cpu, ok := proctree.ReadCpu(pid)
			return cpu.Total(), ok
		},
	})
}

// Readings is the processor time each process of the tree of each place has used since it started (#3063): the idle look's.
// It keeps nothing, so it never disturbs the looks of Measure, whose cores are told from its own last sample. A tree is
// read whole or not at all: a process of it that is in the table and cannot be read leaves the place with no entry, since
// what that process did cannot be said (an unreadable tree is never idle).
func (m *Measurer) Readings(refs []HolderRef) map[string]CpuReading {
	rtn := map[string]CpuReading{}
	if m.src.Table == nil || m.src.Cpu == nil {
		return rtn
	}
	table, err := m.src.Table()
	if err != nil || table == nil {
		return rtn
	}
	for _, ref := range refs {
		if !table.Same(ref.Pid, ref.PidStartMs) {
			continue
		}
		tree := []*proctree.Proc{table.Get(ref.Pid)}
		tree = append(tree, table.Descendants(ref.Pid)...)
		reading := CpuReading{}
		for _, proc := range tree {
			cpu, ok := m.src.Cpu(proc.Pid)
			if !ok {
				reading = nil
				break
			}
			reading[ProcCpu{Pid: proc.Pid, StartMs: proc.StartMs}] = cpu
		}
		if len(reading) > 0 {
			rtn[ref.Id] = reading
		}
	}
	return rtn
}

// Measure is what the tree of each place takes. A place whose process is not in the table is left out. The first look at a
// place has no cores: they are told from two looks.
func (m *Measurer) Measure(refs []HolderRef) map[string]Usage {
	m.lock.Lock()
	defer m.lock.Unlock()
	rtn := map[string]Usage{}
	if m.src.Table == nil {
		return rtn
	}
	table, err := m.src.Table()
	if err != nil || table == nil {
		return rtn
	}
	now := m.src.Now()
	seen := map[string]cpuSample{}
	counted := map[int32]bool{}
	for _, ref := range refs {
		if !table.Same(ref.Pid, ref.PidStartMs) {
			continue
		}
		tree := []int32{ref.Pid}
		for _, proc := range table.Descendants(ref.Pid) {
			tree = append(tree, proc.Pid)
		}
		var usage Usage
		var total time.Duration
		for _, pid := range tree {
			if counted[pid] {
				continue
			}
			counted[pid] = true
			if m.src.Rss != nil {
				if rss, ok := m.src.Rss(pid); ok {
					usage.Mem += rss
				}
			}
			if m.src.Cpu != nil {
				if cpu, ok := m.src.Cpu(pid); ok {
					total += cpu
				}
			}
		}
		sample := cpuSample{total: total, at: now}
		if before, ok := m.last[ref.Id]; ok {
			if elapsed := now.Sub(before.at); elapsed > 0 {
				usage.Cores = max(0, float64(total-before.total)/float64(elapsed))
			}
		}
		seen[ref.Id] = sample
		rtn[ref.Id] = usage
	}
	m.last = seen
	return rtn
}
