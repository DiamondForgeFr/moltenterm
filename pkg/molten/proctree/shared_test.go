// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package proctree

import (
	"errors"
	"fmt"
	"runtime"
	"sort"
	"sync"
	"testing"
	"time"
)

// The shared read (#2845), tested on an injected reader and a clock of the test: nothing here waits for time to pass.

type fakeClock struct {
	lock sync.Mutex
	at   time.Time
}

func makeFakeClock() *fakeClock {
	return &fakeClock{at: time.Unix(1_800_000_000, 0)}
}

func (c *fakeClock) now() time.Time {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.at
}

func (c *fakeClock) advance(d time.Duration) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.at = c.at.Add(d)
}

func (c *fakeClock) set(at time.Time) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.at = at
}

// fakeReader counts the reads it is asked for. The table of the n-th read lists one process, pid n, so a test tells which
// read a table came from.
type fakeReader struct {
	lock  sync.Mutex
	reads int
	err   error
}

func (f *fakeReader) read() (*Table, error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	if f.err != nil {
		if !errors.Is(f.err, ErrUnsupported) {
			f.reads++
		}
		return nil, f.err
	}
	f.reads++
	return MakeTable([]Proc{{Pid: int32(f.reads), Ppid: 1, Name: "n"}}), nil
}

func (f *fakeReader) count() int {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.reads
}

func (f *fakeReader) fail(err error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.err = err
}

func readNumber(t *testing.T, table *Table) int32 {
	t.Helper()
	pids := table.Pids()
	if len(pids) != 1 {
		t.Fatalf("a table of one process, got %v", pids)
	}
	return pids[0]
}

func makeFakeCache() (*Cache, *fakeReader, *fakeClock) {
	reader, clock := &fakeReader{}, makeFakeClock()
	return MakeCache(reader.read, clock.now), reader, clock
}

func TestCachedCallersWithinMaxAgeShareOneRead(t *testing.T) {
	c, reader, clock := makeFakeCache()
	first, err := c.Cached(time.Second)
	if err != nil {
		t.Fatal(err)
	}
	clock.advance(999 * time.Millisecond)
	second, err := c.Cached(time.Second)
	if err != nil {
		t.Fatal(err)
	}
	clock.advance(time.Millisecond)
	third, err := c.Cached(time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if reader.count() != 1 || first != second || first != third {
		t.Fatalf("a table a second old is still shared: %d reads", reader.count())
	}
	clock.advance(time.Millisecond)
	fourth, err := c.Cached(time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if reader.count() != 2 || readNumber(t, fourth) != 2 {
		t.Fatalf("a table older than maxAge is read again: %d reads", reader.count())
	}
}

func TestCachedTakesTheAgeEachCallerAsksFor(t *testing.T) {
	c, reader, clock := makeFakeCache()
	if _, err := c.Cached(time.Hour); err != nil {
		t.Fatal(err)
	}
	clock.advance(5 * time.Second)
	patient, _ := c.Cached(10 * time.Second)
	if reader.count() != 1 || readNumber(t, patient) != 1 {
		t.Fatalf("a caller that takes a table 10 s old shares the one 5 s old: %d reads", reader.count())
	}
	strict, _ := c.Cached(time.Second)
	if reader.count() != 2 || readNumber(t, strict) != 2 {
		t.Fatalf("a caller that takes only a second reads again: %d reads", reader.count())
	}
	after, _ := c.Cached(10 * time.Second)
	if reader.count() != 2 || after != strict {
		t.Fatalf("the new read serves the patient caller too: %d reads", reader.count())
	}
}

func TestCachedWithoutAnAgeReadsEveryTime(t *testing.T) {
	c, reader, _ := makeFakeCache()
	for i := 0; i < 3; i++ {
		if _, err := c.Cached(0); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := c.Cached(-time.Second); err != nil {
		t.Fatal(err)
	}
	if reader.count() != 4 {
		t.Fatalf("no age to take: %d reads, want 4", reader.count())
	}
}

func TestFreshReadsAtOnceAndTheOthersShareIt(t *testing.T) {
	c, reader, clock := makeFakeCache()
	old, _ := c.Cached(time.Minute)
	clock.advance(time.Millisecond)
	fresh, err := c.Fresh()
	if err != nil {
		t.Fatal(err)
	}
	if reader.count() != 2 || fresh == old || readNumber(t, fresh) != 2 {
		t.Fatalf("a caller that needs the table now gets a new one: %d reads", reader.count())
	}
	shared, _ := c.Cached(time.Minute)
	if reader.count() != 2 || shared != fresh {
		t.Fatalf("the callers of Cached take the fresh table: %d reads", reader.count())
	}
}

func TestAFailedReadIsKeptNowhere(t *testing.T) {
	c, reader, _ := makeFakeCache()
	boom := errors.New("cannot allocate memory")
	reader.fail(boom)
	if _, err := c.Cached(time.Hour); !errors.Is(err, boom) {
		t.Fatalf("the failure is the caller's: %v", err)
	}
	if _, err := c.Cached(time.Hour); !errors.Is(err, boom) || reader.count() != 2 {
		t.Fatalf("the next caller tries again: %v, %d reads", err, reader.count())
	}
	reader.fail(nil)
	table, err := c.Cached(time.Hour)
	if err != nil || readNumber(t, table) != 3 {
		t.Fatalf("the read that works is kept: %v", err)
	}
	reader.fail(boom)
	kept, err := c.Cached(time.Hour)
	if err != nil || kept != table || reader.count() != 3 {
		t.Fatalf("a table that is young enough is shared whatever the system would say now: %v, %d reads", err, reader.count())
	}
}

func TestACacheThatCannotReadReadsNothing(t *testing.T) {
	c, reader, _ := makeFakeCache()
	reader.fail(ErrUnsupported)
	if _, err := c.Fresh(); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("unsupported: %v", err)
	}
	if _, err := c.Cached(time.Hour); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("unsupported: %v", err)
	}
	if stats := c.Stats(); stats.Total != 0 || stats.LastMinute != 0 {
		t.Errorf("a platform with no table has no reads to count: %+v", stats)
	}
}

// Callers that ask while a read runs wait for it: the table is read once whatever the number of them or the moment each
// one arrives (the clock stands still, so every table is young enough).
func TestConcurrentCallersShareOneRead(t *testing.T) {
	reader, clock := &fakeReader{}, makeFakeClock()
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	c := MakeCache(func() (*Table, error) {
		once.Do(func() { close(started) })
		<-release
		return reader.read()
	}, clock.now)
	const callers = 24
	tables := make([]*Table, callers)
	var wg sync.WaitGroup
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			table, err := c.Cached(time.Hour)
			if err != nil {
				t.Error(err)
			}
			tables[i] = table
		}()
	}
	<-started
	close(release)
	wg.Wait()
	if reader.count() != 1 {
		t.Fatalf("%d callers read the table %d times", callers, reader.count())
	}
	for i, table := range tables {
		if table != tables[0] {
			t.Fatalf("caller %d got another table", i)
		}
	}
}

func TestStatsCountTheReadsOfTheLastMinute(t *testing.T) {
	c, reader, clock := makeFakeCache()
	start := clock.now()
	for _, at := range []time.Duration{0, 10 * time.Second, 10 * time.Second, 59 * time.Second} {
		clock.set(start.Add(at))
		if _, err := c.Fresh(); err != nil {
			t.Fatal(err)
		}
	}
	clock.set(start.Add(59 * time.Second))
	if _, err := c.Cached(time.Second); err != nil {
		t.Fatal(err)
	}
	if got := c.Stats(); got.Total != 4 || got.LastMinute != 4 {
		t.Fatalf("a shared table is no read: %+v", got)
	}
	for _, check := range []struct {
		at   time.Duration
		want int
	}{{59 * time.Second, 4}, {60 * time.Second, 3}, {69 * time.Second, 3}, {70 * time.Second, 1}, {118 * time.Second, 1}, {119 * time.Second, 0}} {
		clock.set(start.Add(check.at))
		if got := c.Stats(); got.LastMinute != check.want || got.Total != 4 {
			t.Errorf("%v on: %+v, want %d in the last minute of 4 in all", check.at, got, check.want)
		}
	}
	reader.fail(errors.New("busy"))
	clock.set(start.Add(200 * time.Second))
	c.Fresh()
	if got := c.Stats(); got.Total != 5 || got.LastMinute != 1 {
		t.Errorf("a failed read is a read: %+v", got)
	}
}

// Read is the call for the table as it is, and the callers of Cached share what it read.
func TestReadFeedsTheSharedTable(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("the process table is not read on this platform")
	}
	read, err := Read()
	if err != nil {
		t.Fatal(err)
	}
	shared, err := Cached(time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if shared != read {
		t.Error("the table Read made is the one Cached shares")
	}
	if Stats().Total == 0 {
		t.Error("the system's reads are counted")
	}
}

// The loops of wavesrv that read the table, and how often each one looks again (the sources are named: the periods are
// theirs). A loop that takes a shared table never takes one older than the previous look of its own, since each period is
// longer than MaxAgeLoop.
type loop struct {
	name   string
	period time.Duration
	offset time.Duration
	// shared: the loop takes the shared table up to MaxAgeLoop old; otherwise it reads the table itself (Read).
	shared bool
}

const simulatedSpan = time.Minute

// readsOfLoops runs the loops for a minute on the clock of the test and counts the reads of the system's table.
func readsOfLoops(read func() (*Table, error), loops []loop, shareReads bool) int {
	type tick struct {
		at   time.Duration
		loop int
	}
	var ticks []tick
	for i, l := range loops {
		for at := l.offset; at < simulatedSpan; at += l.period {
			ticks = append(ticks, tick{at: at, loop: i})
		}
	}
	sort.SliceStable(ticks, func(i, j int) bool { return ticks[i].at < ticks[j].at })
	clock := makeFakeClock()
	start := clock.now()
	reads := 0
	c := MakeCache(func() (*Table, error) {
		reads++
		return read()
	}, clock.now)
	for _, t := range ticks {
		clock.set(start.Add(t.at))
		l := loops[t.loop]
		if shareReads && l.shared {
			c.Cached(MaxAgeLoop)
			continue
		}
		c.Fresh()
	}
	return reads
}

func countingTable() (*Table, error) {
	return MakeTable([]Proc{{Pid: 1, Ppid: 0, Name: "n"}}), nil
}

// #2845: the process-table reads per minute of the loops the ticket names, each one reading the table by itself and then
// sharing it. The agent watch reads the table itself in both (its first look after a command starts needs the table as it
// is), and the others take the table up to a second old.
func TestSharedReadCutsTheReadsOfTheLoops(t *testing.T) {
	scenarios := []struct {
		name  string
		loops []loop
		// before: the reads of the loops on their own, sum(minute / period).
		before int
		// after: the reads of the loops sharing the table.
		after int
	}{
		{
			name: "a command just started: the agent watch at 1 s",
			loops: []loop{
				{name: "agent watch", period: time.Second},
				{name: "keep-awake", period: 2 * time.Second, offset: 300 * time.Millisecond, shared: true},
				{name: "companion process links", period: 3 * time.Second, offset: 700 * time.Millisecond, shared: true},
				{name: "sessions", period: 4 * time.Second, offset: 1100 * time.Millisecond, shared: true},
			},
			before: 60 + 30 + 20 + 15,
			after:  60,
		},
		{
			name: "a command that lasts: the agent watch at 5 s",
			loops: []loop{
				{name: "agent watch", period: 5 * time.Second},
				{name: "keep-awake", period: 2 * time.Second, offset: 300 * time.Millisecond, shared: true},
				{name: "companion process links", period: 3 * time.Second, offset: 700 * time.Millisecond, shared: true},
				{name: "sessions", period: 4 * time.Second, offset: 1100 * time.Millisecond, shared: true},
			},
			before: 12 + 30 + 20 + 15,
			after:  43,
		},
	}
	for _, s := range scenarios {
		for _, l := range s.loops {
			if l.shared && l.period <= MaxAgeLoop {
				t.Fatalf("%s: a loop of %v that takes a table %v old would work from its own previous look", l.name, l.period, MaxAgeLoop)
			}
		}
		before := readsOfLoops(countingTable, s.loops, false)
		after := readsOfLoops(countingTable, s.loops, true)
		t.Logf("%s: %d reads a minute before, %d after", s.name, before, after)
		if before != s.before {
			t.Errorf("%s: %d reads a minute before, want %d", s.name, before, s.before)
		}
		if after != s.after {
			t.Errorf("%s: %d reads a minute after, want %d", s.name, after, s.after)
		}
	}
}

// The loops start at unrelated moments: the reads of a minute for every phase of the three loops that take the shared table,
// in steps of 100 ms.
func TestSharedReadCutsTheReadsWhateverThePhases(t *testing.T) {
	step := 100 * time.Millisecond
	for _, watch := range []time.Duration{time.Second, 5 * time.Second} {
		before := int(simulatedSpan/watch) + 30 + 20 + 15
		lowest, highest, total, runs := before, 0, 0, 0
		for keep := time.Duration(0); keep < 2*time.Second; keep += step {
			for links := time.Duration(0); links < 3*time.Second; links += step {
				for sessions := time.Duration(0); sessions < 4*time.Second; sessions += step {
					loops := []loop{
						{name: "agent watch", period: watch},
						{name: "keep-awake", period: 2 * time.Second, offset: keep, shared: true},
						{name: "companion process links", period: 3 * time.Second, offset: links, shared: true},
						{name: "sessions", period: 4 * time.Second, offset: sessions, shared: true},
					}
					after := readsOfLoops(countingTable, loops, true)
					lowest, highest, total, runs = min(lowest, after), max(highest, after), total+after, runs+1
				}
			}
		}
		t.Logf("the agent watch at %v: %d reads a minute alone, %d to %d shared (%.1f on average) over %d phases", watch, before, lowest, highest, float64(total)/float64(runs), runs)
		if highest > before || lowest < int(simulatedSpan/watch) {
			t.Errorf("the agent watch at %v: %d reads alone, shared %d to %d", watch, before, lowest, highest)
		}
	}
}

// One minute of the same loops on the system's own table, so that the numbers are what a minute of wavesrv costs in time
// and allocations: `go test -bench LoopsOneMinute -benchmem ./pkg/molten/proctree`. The clock is the benchmark's, so the
// minute takes the time of its reads and nothing else.
func BenchmarkLoopsOneMinute(b *testing.B) {
	for _, watch := range []time.Duration{time.Second, 5 * time.Second} {
		loops := []loop{
			{name: "agent watch", period: watch},
			{name: "keep-awake", period: 2 * time.Second, offset: 300 * time.Millisecond, shared: true},
			{name: "companion process links", period: 3 * time.Second, offset: 700 * time.Millisecond, shared: true},
			{name: "sessions", period: 4 * time.Second, offset: 1100 * time.Millisecond, shared: true},
		}
		for _, mode := range []struct {
			name  string
			share bool
		}{{"separate reads", false}, {"shared read", true}} {
			b.Run(fmt.Sprintf("agent watch %v/%s", watch, mode.name), func(b *testing.B) {
				b.ReportAllocs()
				reads := 0
				for i := 0; i < b.N; i++ {
					reads = readsOfLoops(systemTable, loops, mode.share)
				}
				b.ReportMetric(float64(reads), "reads/min")
			})
		}
	}
}
