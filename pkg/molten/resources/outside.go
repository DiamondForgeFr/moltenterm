// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"cmp"
	"errors"
	"slices"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/jobline"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// Heavy commands outside the queue (#2771, FR-SHELL-161). Until every agent wraps its heavy commands in `molten slot run`,
// some type `go test ./...` or `npx vitest run` themselves, and they take the computer as before. They are found from the
// process table, named, counted in the ceiling and listed as the view's Slots.Outside. Nothing is ever stopped.
//
// What is found:
//   - a heavy command (jobline.HeavyProcess: a test suite, a browser test, a build, the perf harness) below the process of an
//     agent at work, with no process that holds a place above it. A command is told by its arguments, read once per
//     process and dropped: only its kind is kept.
//   - a heavy command anywhere else that was started through a place (its environment says so, MOLTEN_SLOT) and holds none
//     now: the command of a wrapper that was killed on a system with no parent-death signal, or the job of a build that ran
//     when wavesrv started again. The developer's own commands, which never had a place, are not listed: the processors'
//     busy share already counts them in the work of others.
//
// Only the topmost heavy process of a command is a row: the workers of a test runner and the compilers of a build are it.
//
// The look reads the process table when it is asked to (a view, a request for a place whose last look is older than
// OutsideSweepAge), and never otherwise: nothing here runs in the background.

const (
	// OutsideSweepAge is how long the ceiling of the places trusts the last look: a request for a place looks again when the
	// last look is older, as often as the broker sweeps for holders that ended (SlotSweepEvery).
	OutsideSweepAge = SlotSweepEvery

	maxOutsideRuns = 24
	// maxOutsideTree bounds the processes of one command whose memory and processor time are read.
	maxOutsideTree = 128
	// maxProcKinds bounds what is remembered of the processes already read.
	maxProcKinds = 4096
	maxAncestors = 32
	// cpuMarkMin: two looks closer than this are a few ticks of the processors' counters and tell no rate.
	cpuMarkMin = 250 * time.Millisecond
	// procSettleAge: a process younger than this that is no heavy command is read again at the next look (see kindOf).
	procSettleAge = 3 * time.Second
)

// OutsideConfig is what wavesrv knows and the process table does not say: the agents at work (the roots the commands are
// looked for under), the branch of a folder and the ticket it names, and the workspace of a terminal. Each is optional; what
// is missing leaves its field of the row empty.
type OutsideConfig struct {
	// Agents are the agents as the states hold them, for a look that nobody gave the runs to (the slots' ceiling).
	Agents    func() []AgentRun
	Branch    func(cwd string) string
	Ticket    func(cwd string, branch string) int
	Workspace func(blockId string) string
}

// UseOutside turns the look for heavy commands outside the queue on, with what wavesrv knows. Without it a Reader looks for
// nothing and says nothing of it.
func (r *Reader) UseOutside(cfg OutsideConfig) {
	r.outside.config.Store(&cfg)
}

// UseHolders tells where the places held now are (the broker's, with the freed ones' of #3063: their command is listed once,
// as freed): a command under the process of a place is not outside.
func (r *Reader) UseHolders(fn func() []HolderRef) {
	r.outside.places.Store(&fn)
}

func init() {
	Default.UseHolders(DefaultBroker.AccountedPlaces)
}

// procKind is what is kept of a process whose arguments were read: the kind of heavy command it is ("" when it is none) and
// the two variables that say where it came from. Never its arguments.
type procKind struct {
	kind  string
	small bool
	slot  string
	block string
}

// cpuMark is a command's processor time at a look, and the cores it used between that look and the one before.
type cpuMark struct {
	total time.Duration
	at    time.Time
	cores float64
}

type outsideLook struct {
	rows        []HeavyRun
	unavailable bool
	at          time.Time
	// has: a look was made (or was tried, and the process table is not given here).
	has bool
	// stale: the process table could not be read this time, and rows are those of the last look.
	stale bool
}

type outsideState struct {
	config atomic.Pointer[OutsideConfig]
	places atomic.Pointer[func() []HolderRef]

	lock  sync.Mutex
	kinds map[string]procKind
	marks map[string]cpuMark
	last  outsideLook
}

// readOnce reads the process table the first time it is asked for and gives that table to every later ask: one look at the
// computer reads it once.
func readOnce(read func() (*proctree.Table, error)) func() (*proctree.Table, error) {
	if read == nil {
		return nil
	}
	var once sync.Once
	var table *proctree.Table
	var err error
	return func() (*proctree.Table, error) {
		once.Do(func() { table, err = read() })
		return table, err
	}
}

// outsideRuns looks for the heavy commands that hold no place now, under the agents runs names (and anywhere else for the
// commands that were started through a place). It looks at nothing when Reader was given no configuration.
func (r *Reader) outsideRuns(runs []AgentRun, processes func() (*proctree.Table, error)) outsideLook {
	cfg := r.outside.config.Load()
	if cfg == nil {
		return outsideLook{}
	}
	s := &r.outside
	s.lock.Lock()
	defer s.lock.Unlock()
	now := r.src.now()
	err := proctree.ErrUnsupported
	var table *proctree.Table
	if processes != nil {
		table, err = processes()
	}
	switch {
	case errors.Is(err, proctree.ErrUnsupported):
		s.last = outsideLook{unavailable: true, at: now, has: true}
	case err != nil || table == nil:
		// A table that could not be read this time says nothing of the commands: what was seen before stays, and the next
		// ask looks again.
		return outsideLook{rows: s.last.rows, has: true, stale: true}
	default:
		s.last = outsideLook{rows: r.lookOutside(cfg, runs, table, now), at: now, has: true}
	}
	return s.last
}

// outsideRecent is what the ceiling of the places counts: the last look when it is younger than OutsideSweepAge, else a new
// one over the agents the configuration names.
func (r *Reader) outsideRecent() []HeavyRun {
	cfg := r.outside.config.Load()
	if cfg == nil {
		return nil
	}
	if look, ok := r.outside.recent(r.src.now(), OutsideSweepAge); ok {
		return look.rows
	}
	var runs []AgentRun
	if cfg.Agents != nil {
		runs = cfg.Agents()
	}
	return r.outsideRuns(runs, readOnce(r.src.processes)).rows
}

func (s *outsideState) recent(now time.Time, age time.Duration) (outsideLook, bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	if !s.last.has {
		return outsideLook{}, false
	}
	elapsed := now.Sub(s.last.at)
	return s.last, elapsed >= 0 && elapsed < age
}

// lookOutside is the look itself, over a process table that was read; the caller holds the lock.
func (r *Reader) lookOutside(cfg *OutsideConfig, runs []AgentRun, table *proctree.Table, now time.Time) []HeavyRun {
	roots := map[int32]AgentRun{}
	byBlock := map[string]AgentRun{}
	for _, run := range runs {
		if run.BlockId != "" {
			byBlock[run.BlockId] = run
		}
		if run.Pid > 0 && table.Same(run.Pid, run.PidStartMs) {
			roots[run.Pid] = run
		}
	}
	places, heldIds := r.heldPlaces(table)

	heavy := map[int32]procKind{}
	for _, pid := range table.Pids() {
		p := table.Get(pid)
		if pid <= 1 || p.Zombie || !jobline.ProcessCandidate(p.Name) {
			continue
		}
		if info := r.kindOf(p, now); info.kind != "" {
			heavy[pid] = info
		}
	}
	// A heavy process under another heavy one is part of that command, as far up as the agent that runs them: what an agent
	// itself runs under (a test run that starts agents) is not its command.
	tops := make([]int32, 0, len(heavy))
	for pid := range heavy {
		_, nested := ancestorOf(table, pid, func(a *proctree.Proc) bool { _, ok := heavy[a.Pid]; return ok }, func(a *proctree.Proc) bool { _, ok := roots[a.Pid]; return ok })
		if !nested {
			tops = append(tops, pid)
		}
	}
	slices.Sort(tops)

	workspaces := map[string]string{}
	workspaceOf := func(blockId string) string {
		if blockId == "" || cfg.Workspace == nil {
			return ""
		}
		if id, ok := workspaces[blockId]; ok {
			return id
		}
		id := cfg.Workspace(blockId)
		workspaces[blockId] = id
		return id
	}
	var found []listedRun
	for _, pid := range tops {
		if len(found) >= maxOutsideRuns {
			break
		}
		info := heavy[pid]
		if (info.slot != "" && heldIds[info.slot]) || underPlace(table, pid, places) {
			continue
		}
		root, inAgent := ancestorOf(table, pid, func(a *proctree.Proc) bool { _, ok := roots[a.Pid]; return ok }, nil)
		if !inAgent && info.slot == "" {
			continue
		}
		p := table.Get(pid)
		// A small run (#3178) that holds no place is shown for what it is, and still counts in the ceiling: nothing narrowed it.
		row := HeavyRun{Kind: info.kind, Small: info.small, Since: p.StartMs}
		agent, named := byBlock[info.block]
		if inAgent {
			agent, named = roots[root.Pid], true
		}
		if named {
			row.Agent, row.WorkspaceId = agent.Name, workspaceOf(agent.BlockId)
		}
		r.nameFolder(cfg, pid, &row)
		found = append(found, listedRun{proc: p, depth: depthOf(table, pid), row: row})
	}
	// A listed command can run inside the tree of another one (a go test left behind by its place that starts an agent, whose
	// vitest is listed too), and a process is counted once per look. The deepest is measured first, so each keeps the memory
	// and the processors of its own tree and the outer one counts the rest: in pid order the outer one took them all and the
	// inner one showed none (#2798).
	slices.SortStableFunc(found, func(a listedRun, b listedRun) int { return cmp.Compare(b.depth, a.depth) })
	var rows []HeavyRun
	marks := map[string]cpuMark{}
	counted := map[int32]bool{}
	for i := range found {
		r.measureRun(table, found[i].proc, now, counted, marks, &found[i].row)
		rows = append(rows, found[i].row)
	}
	r.outside.marks = marks
	slices.SortStableFunc(rows, func(a HeavyRun, b HeavyRun) int { return cmp.Compare(a.Since, b.Since) })
	return rows
}

// kindOf says what a process is, reading its arguments once for the pid it has now: a reused pid, or one that started
// another program, is another key. A process that could not be read is remembered as no heavy command too: the read of a
// process that is not the developer's own fails every time.
//
// A process that has just started is read again at the next look unless it is a heavy command: the system gives a process its
// new name a moment before its new arguments, and a read in between sees none or the old ones, which must not stay the
// answer for good.
func (r *Reader) kindOf(p *proctree.Proc, now time.Time) procKind {
	s := &r.outside
	key := strconv.Itoa(int(p.Pid)) + "/" + strconv.FormatInt(p.StartMs, 10) + "/" + p.Name
	if info, ok := s.kinds[key]; ok {
		return info
	}
	info := procKind{}
	if r.src.args != nil {
		if args, ok := r.src.args(p.Pid, SlotEnvVar, BlockEnvVar, "GOFLAGS", "GOENV"); ok {
			if kind, heavy := jobline.HeavyProcess(args.Argv); heavy {
				info = procKind{kind: kind, slot: args.Env[SlotEnvVar], block: args.Env[BlockEnvVar]}
				if r.src.cwd != nil {
					world := jobline.SmallWorld{Dir: r.src.cwd(p.Pid), Getenv: func(name string) string { return args.Env[name] }}
					info.small = jobline.SmallProcess(args.Argv, world)
				}
			}
		}
	}
	if info.kind == "" && p.StartMs > 0 && now.Sub(time.UnixMilli(p.StartMs)) < procSettleAge {
		return info
	}
	if s.kinds == nil || len(s.kinds) >= maxProcKinds {
		s.kinds = map[string]procKind{}
	}
	s.kinds[key] = info
	return info
}

// heldPlaces says which processes hold a place now, among those the table has, and which place ids are held (a command that
// carries a held id in its environment belongs to that place wherever it runs, a detached child of a build for one).
func (r *Reader) heldPlaces(table *proctree.Table) ([]HolderRef, map[string]bool) {
	fn := r.outside.places.Load()
	if fn == nil || *fn == nil {
		return nil, nil
	}
	var places []HolderRef
	ids := map[string]bool{}
	for _, ref := range (*fn)() {
		ids[ref.Id] = true
		if table.Same(ref.Pid, ref.PidStartMs) {
			places = append(places, ref)
		}
	}
	return places, ids
}

func underPlace(table *proctree.Table, pid int32, places []HolderRef) bool {
	for _, ref := range places {
		if table.Under(pid, ref.Pid) {
			return true
		}
	}
	return false
}

// ancestorOf is the nearest process above pid that match accepts, looking no further up than the first process stop accepts
// (nil: as far as the walk goes).
func ancestorOf(table *proctree.Table, pid int32, match func(*proctree.Proc) bool, stop func(*proctree.Proc) bool) (*proctree.Proc, bool) {
	current := table.Get(pid)
	for i := 0; current != nil && i < maxAncestors; i++ {
		parent := table.Get(current.Ppid)
		if parent == nil || parent.Pid == current.Pid {
			return nil, false
		}
		if stop != nil && stop(parent) {
			return nil, false
		}
		if match(parent) {
			return parent, true
		}
		current = parent
	}
	return nil, false
}

// listedRun is a row of a look before it is measured, with its process and how deep that process is in the table.
type listedRun struct {
	proc  *proctree.Proc
	depth int
	row   HeavyRun
}

// depthOf is how many processes are above pid, up to maxAncestors: a process inside another's tree is deeper than it.
func depthOf(table *proctree.Table, pid int32) int {
	depth := 0
	current := table.Get(pid)
	for current != nil && depth < maxAncestors {
		parent := table.Get(current.Ppid)
		if parent == nil || parent.Pid == current.Pid {
			return depth
		}
		current = parent
		depth++
	}
	return depth
}

// nameFolder tells the branch and the ticket of the folder a command runs in.
func (r *Reader) nameFolder(cfg *OutsideConfig, pid int32, row *HeavyRun) {
	if r.src.cwd == nil || cfg.Branch == nil {
		return
	}
	cwd := r.src.cwd(pid)
	if cwd == "" {
		return
	}
	row.Branch = cfg.Branch(cwd)
	if row.Branch != "" && cfg.Ticket != nil {
		row.Ticket = max(cfg.Ticket(cwd, row.Branch), 0)
	}
}

// measureRun reads what a command's process tree takes: its resident memory now, and the cores it used since the last look,
// told from the processor time of the tree (none at the first look, which has nothing to compare to).
func (r *Reader) measureRun(table *proctree.Table, p *proctree.Proc, now time.Time, counted map[int32]bool, marks map[string]cpuMark, row *HeavyRun) {
	tree := []int32{p.Pid}
	for _, proc := range table.Descendants(p.Pid) {
		if len(tree) >= maxOutsideTree {
			break
		}
		tree = append(tree, proc.Pid)
	}
	var total time.Duration
	read := false
	for _, pid := range tree {
		if counted[pid] {
			continue
		}
		counted[pid] = true
		if r.src.rss != nil {
			if rss, ok := r.src.rss(pid); ok {
				row.Mem += rss
			}
		}
		if r.src.cpu != nil {
			if cpu, ok := r.src.cpu(pid); ok {
				total += cpu
				read = true
			}
		}
	}
	if !read {
		return
	}
	key := strconv.Itoa(int(p.Pid)) + "/" + strconv.FormatInt(p.StartMs, 10)
	before, seen := r.outside.marks[key]
	elapsed := now.Sub(before.at)
	switch {
	case !seen || elapsed < 0:
		marks[key] = cpuMark{total: total, at: now}
	case elapsed < cpuMarkMin:
		marks[key] = before
		row.Cores = before.cores
	default:
		cores := max(0, float64(total-before.total)/float64(elapsed))
		marks[key] = cpuMark{total: total, at: now, cores: cores}
		row.Cores = cores
	}
}
