// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2767: `molten slot run`, `acquire`, `release` and `status` against a broker the test scripts and a system that records
// what it was asked, in order. The command that runs ends when the test says so, the leases are renewed when the test sends
// a tick, and nothing waits on a clock: every wait is a channel, bounded by a deadline that only a failing run reaches.

const slotTestDeadline = time.Minute

// slotLog is what happened, in order, across the broker and the system.
type slotLog struct {
	lock sync.Mutex
	list []string
	seen chan string
}

func makeSlotLog() *slotLog {
	return &slotLog{seen: make(chan string, 256)}
}

func (l *slotLog) add(event string) {
	l.lock.Lock()
	l.list = append(l.list, event)
	l.lock.Unlock()
	l.seen <- event
}

func (l *slotLog) events() []string {
	l.lock.Lock()
	defer l.lock.Unlock()
	return slices.Clone(l.list)
}

// until reads events as they come until the one given has happened.
func (l *slotLog) until(t *testing.T, event string) {
	t.Helper()
	deadline := time.After(slotTestDeadline)
	for {
		select {
		case got := <-l.seen:
			if got == event {
				return
			}
		case <-deadline:
			t.Fatalf("%q never happened: %v", event, l.events())
		}
	}
}

// fakeSlotClient answers the requests in order, then repeats its last answer (or blocks until the caller gives up).
type fakeSlotClient struct {
	log *slotLog

	lock        sync.Mutex
	answers     []resources.SlotStatus
	failAt      map[int]error
	blockAfter  bool
	acquires    []resources.SlotRequest
	renews      []resources.SlotRequest
	renewAnswer resources.SlotStatus
	releases    []string
	releaseOk   bool
	releaseErr  error
}

func (c *fakeSlotClient) Acquire(ctx context.Context, req resources.SlotRequest) (resources.SlotStatus, error) {
	c.lock.Lock()
	i := len(c.acquires)
	c.acquires = append(c.acquires, req)
	failure := c.failAt[i]
	var answer resources.SlotStatus
	block := false
	switch {
	case i < len(c.answers):
		answer = c.answers[i]
	case c.blockAfter:
		block = true
	case len(c.answers) > 0:
		answer = c.answers[len(c.answers)-1]
	}
	c.lock.Unlock()
	c.log.add("acquire")
	if failure != nil {
		return resources.SlotStatus{}, failure
	}
	if block {
		<-ctx.Done()
		return resources.SlotStatus{}, ctx.Err()
	}
	return answer, nil
}

func (c *fakeSlotClient) Renew(ctx context.Context, req resources.SlotRequest) (resources.SlotStatus, error) {
	c.lock.Lock()
	c.renews = append(c.renews, req)
	answer := c.renewAnswer
	c.lock.Unlock()
	c.log.add("renew")
	return answer, nil
}

func (c *fakeSlotClient) Release(ctx context.Context, id string) (bool, error) {
	c.lock.Lock()
	c.releases = append(c.releases, id)
	ok, err := c.releaseOk, c.releaseErr
	c.lock.Unlock()
	c.log.add("release " + id)
	return ok, err
}

func (c *fakeSlotClient) requests() []resources.SlotRequest {
	c.lock.Lock()
	defer c.lock.Unlock()
	return slices.Clone(c.acquires)
}

// fakeSlotProcs is a system the test describes: the command it starts ends when exit is fed.
type fakeSlotProcs struct {
	log *slotLog

	lock     sync.Mutex
	lowerErr error
	cmd      *exec.Cmd
	endedBy  os.Signal
	exit     chan int
	signaled chan os.Signal
}

func makeSlotProcs(log *slotLog) *fakeSlotProcs {
	return &fakeSlotProcs{log: log, exit: make(chan int, 1), signaled: make(chan os.Signal, 8)}
}

func (p *fakeSlotProcs) LowerPriority() error {
	p.log.add("lower")
	return p.lowerErr
}

func (p *fakeSlotProcs) Start(cmd *exec.Cmd) (resources.Process, error) {
	p.lock.Lock()
	p.cmd = cmd
	p.lock.Unlock()
	p.log.add("start")
	return p, nil
}

func (p *fakeSlotProcs) Wait() (int, error) {
	code := <-p.exit
	p.log.add("end")
	return code, nil
}

func (p *fakeSlotProcs) Signaled() os.Signal {
	p.lock.Lock()
	defer p.lock.Unlock()
	return p.endedBy
}

func (p *fakeSlotProcs) endBy(sig os.Signal) {
	p.lock.Lock()
	defer p.lock.Unlock()
	p.endedBy = sig
}

func (p *fakeSlotProcs) Signal(sig os.Signal) error {
	p.signaled <- sig
	return nil
}

func (p *fakeSlotProcs) command() *exec.Cmd {
	p.lock.Lock()
	defer p.lock.Unlock()
	return p.cmd
}

func (p *fakeSlotProcs) env() map[string]string {
	env := map[string]string{}
	for _, entry := range p.command().Env {
		if name, value, ok := strings.Cut(entry, "="); ok {
			env[name] = value
		}
	}
	return env
}

// slotLab is a wrapper's whole world.
type slotLab struct {
	log     *slotLog
	client  *fakeSlotClient
	procs   *fakeSlotProcs
	notes   bytes.Buffer
	stdout  bytes.Buffer
	signals chan os.Signal
	renew   chan time.Time
	deps    slotDeps

	lock       sync.Mutex
	identified []resources.IdentifyOptions
	environ    map[string]string
	paused     []time.Duration
	reraised   []os.Signal
}

func makeSlotLab(answers ...resources.SlotStatus) *slotLab {
	log := makeSlotLog()
	l := &slotLab{
		log:     log,
		client:  &fakeSlotClient{log: log, answers: answers, releaseOk: true},
		procs:   makeSlotProcs(log),
		signals: make(chan os.Signal),
		renew:   make(chan time.Time),
		environ: map[string]string{},
	}
	l.deps = slotDeps{
		client: l.client,
		procs:  l.procs,
		identify: func(opts resources.IdentifyOptions) resources.Holder {
			l.lock.Lock()
			defer l.lock.Unlock()
			l.identified = append(l.identified, opts)
			return resources.Holder{Pid: 400, PidStartMs: 5000, Ticket: 2758, Kind: opts.Kind}
		},
		environ: []string{"PATH=/bin", "HOME=/home/dev"},
		getenv: func(name string) string {
			l.lock.Lock()
			defer l.lock.Unlock()
			return l.environ[name]
		},
		stdout:  &l.stdout,
		stderr:  &l.stdout,
		notes:   &l.notes,
		signals: l.signals,
		renew:   l.renew,
		// No wait on a clock: the pause is recorded and over.
		pause: func(_ context.Context, d time.Duration) {
			l.lock.Lock()
			defer l.lock.Unlock()
			l.paused = append(l.paused, d)
		},
		reraise: func(sig os.Signal) {
			l.lock.Lock()
			defer l.lock.Unlock()
			l.reraised = append(l.reraised, sig)
		},
	}
	return l
}

func (l *slotLab) setenv(name string, value string) {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.environ[name] = value
}

// start runs `slot run` in a goroutine, and returns where its exit code arrives.
func (l *slotLab) start(opts slotRunOptions) <-chan int {
	out := make(chan int, 1)
	go func() { out <- runSlot(l.deps, opts) }()
	return out
}

func slotSettled[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(slotTestDeadline):
		t.Fatal("nobody answered")
		var zero T
		return zero
	}
}

func granted(id string) resources.SlotStatus {
	return resources.SlotStatus{Id: id, State: resources.SlotGranted, Threads: 3, InUse: 1, Ceiling: 2, Max: 2, Open: true, Stamp: "granted:0"}
}

func waiting(id string, position int, inUse int) resources.SlotStatus {
	return resources.SlotStatus{
		Id: id, State: resources.SlotWaiting, Position: position, Stamp: resources.SlotWaiting + ":" + string(rune('0'+position)),
		InUse: inUse, Ceiling: 2, Max: 2, Open: true,
		Holders: []resources.HeavyRun{{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}, {Agent: "Sven", Ticket: 2761, Kind: "gotest"}},
	}
}

func TestTheSlotIsGivenBackWhenTheCommandEndsAndItsExitCodePasses(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(granted("s1-a"))
	out := l.start(slotRunOptions{Argv: []string{"go", "test", "./..."}})
	l.log.until(t, "start")
	l.procs.exit <- 7
	if code := slotSettled(t, out); code != 7 {
		t.Errorf("the command's own exit code: %d", code)
	}
	if got, want := l.log.events(), []string{"acquire", "lower", "start", "end", "release s1-a"}; !slices.Equal(got, want) {
		t.Errorf("the slot is given back after the command ended, never before:\n%v\nwant\n%v", got, want)
	}
	if l.notes.Len() != 0 {
		t.Errorf("a command that had a free slot says nothing of its own: %q", l.notes.String())
	}
}

func TestTheCommandIsNarrowedNamedAndLoweredBeforeItStarts(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(granted("s1-a"))
	out := l.start(slotRunOptions{Argv: []string{"npx", "vitest", "run"}})
	l.log.until(t, "start")
	env := l.procs.env()
	if env["GOMAXPROCS"] != "3" || env["VITEST_MAX_WORKERS"] != "3" || env["MOLTEN_SLOT"] != "s1-a" || env["PATH"] != "/bin" {
		t.Errorf("the width and the place are set on the command, whatever shell called molten: %v", l.procs.command().Env)
	}
	if got := l.procs.command().Args; !slices.Equal(got, []string{"npx", "vitest", "run"}) {
		t.Errorf("run directly, with no shell: %v", got)
	}
	l.procs.exit <- 0
	slotSettled(t, out)
	if got := l.log.events(); !slices.Equal(got[:3], []string{"acquire", "lower", "start"}) {
		t.Errorf("the priority is lowered once the slot is granted and before the command starts: %v", got)
	}
}

func TestWideLeavesTheWidthOutAndKeepsThePriority(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(granted("s1-a"))
	out := l.start(slotRunOptions{Argv: []string{"npx", "vitest", "run"}, Wide: true})
	l.log.until(t, "start")
	env := l.procs.env()
	if _, ok := env["GOMAXPROCS"]; ok {
		t.Errorf("--wide leaves GOMAXPROCS out: %v", env)
	}
	if _, ok := env["VITEST_MAX_WORKERS"]; ok {
		t.Errorf("--wide leaves VITEST_MAX_WORKERS out: %v", env)
	}
	if env["MOLTEN_SLOT"] != "s1-a" {
		t.Errorf("the place is still named: %v", env)
	}
	l.procs.exit <- 0
	slotSettled(t, out)
	if !slices.Contains(l.log.events(), "lower") {
		t.Errorf("the priority is lowered all the same: %v", l.log.events())
	}
}

func TestNoWaitExits75AtOnceWhenNoSlotIsFree(t *testing.T) {
	t.Parallel()
	busy := resources.SlotStatus{State: resources.SlotBusy, Stamp: "busy:0", InUse: 2, Ceiling: 2, Max: 2, Open: true,
		Holders: []resources.HeavyRun{{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}, {Agent: "Sven", Ticket: 2761, Kind: "gotest"}}}
	l := makeSlotLab(busy)
	code := runSlot(l.deps, slotRunOptions{Argv: []string{"go", "test"}, NoWait: true})
	if code != 75 {
		t.Errorf("EX_TEMPFAIL: %d", code)
	}
	if got := l.log.events(); !slices.Equal(got, []string{"acquire"}) {
		t.Errorf("nothing started, nothing to give back: %v", got)
	}
	if want := "molten: no heavy-work slot is free: 2 of 2 in use (Hilda #2758 vitest, Sven #2761 go test)\n"; l.notes.String() != want {
		t.Errorf("it says who holds the slots:\n%q\nwant\n%q", l.notes.String(), want)
	}
	if reqs := l.client.requests(); len(reqs) != 1 || !reqs[0].NoWait {
		t.Errorf("the request said it does not wait: %+v", reqs)
	}
}

func TestTheWaitingLinePrintsOnlyWhenThePlaceChanges(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(
		waiting("s1-a", 2, 2), waiting("s1-a", 2, 2), // the same place again: the poll ended with nothing new
		waiting("s1-a", 1, 2), waiting("s1-a", 1, 2), waiting("s1-a", 1, 2),
		granted("s1-a"),
	)
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	l.procs.exit <- 0
	if code := slotSettled(t, out); code != 0 {
		t.Fatalf("exit %d", code)
	}
	want := "molten: waiting for a heavy-work slot: 2 of 2 in use (Hilda #2758 vitest, Sven #2761 go test), 1 ahead of you\n" +
		"molten: waiting for a heavy-work slot: 2 of 2 in use (Hilda #2758 vitest, Sven #2761 go test), you are next\n" +
		"molten: heavy-work slot granted: running the command now\n"
	if l.notes.String() != want {
		t.Errorf("one line for each place, and one when it is its turn:\n%s\nwant\n%s", l.notes.String(), want)
	}
	reqs := l.client.requests()
	if len(reqs) != 6 {
		t.Fatalf("it asks again each time it is answered, which keeps its place: %d", len(reqs))
	}
	if reqs[0].Id != "" || reqs[1].Id != "s1-a" || reqs[1].Seen != "waiting:2" || reqs[3].Seen != "waiting:1" {
		t.Errorf("each ask names its place and the one it last saw: %+v", reqs)
	}
	if got := l.log.events(); got[len(got)-1] != "release s1-a" {
		t.Errorf("and the place it got is given back at the end: %v", got)
	}
}

// A script that took a slot with `molten slot acquire` runs its commands in it through `slot run`: nobody narrowed or lowered
// them before, since the script's own shell is no wrapper.
func TestACommandInsideAPlaceRunsInItNarrowedAndLoweredAndWaitsForNothing(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(resources.SlotStatus{Id: "s1-a", State: resources.SlotJoined, Threads: 3, InUse: 1, Ceiling: 2, Max: 2, Open: true, Stamp: "joined:0"})
	l.setenv("MOLTEN_SLOT", "s1-a")
	out := l.start(slotRunOptions{Argv: []string{"npx", "vitest", "run"}})
	l.log.until(t, "start")
	env := l.procs.env()
	if env["MOLTEN_SLOT"] != "s1-a" {
		t.Errorf("it runs in the place it was given: %v", env)
	}
	if env["GOMAXPROCS"] != "3" || env["VITEST_MAX_WORKERS"] != "3" {
		t.Errorf("it is as narrow as the place says: %v", env)
	}
	l.procs.exit <- 0
	slotSettled(t, out)
	if reqs := l.client.requests(); len(reqs) != 1 || reqs[0].Nested != "s1-a" {
		t.Errorf("the request names the place it is in: %+v", reqs)
	}
	if got := l.log.events(); !slices.Equal(got, []string{"acquire", "lower", "start", "end"}) {
		t.Errorf("it is lowered before it starts, and gives nothing back, the place is its caller's: %v", got)
	}
}

func TestACommandInsideAPlaceKeepsItsWidthWithWide(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(resources.SlotStatus{Id: "s1-a", State: resources.SlotJoined, Threads: 3, InUse: 1, Ceiling: 2, Max: 2, Open: true, Stamp: "joined:0"})
	l.setenv("MOLTEN_SLOT", "s1-a")
	out := l.start(slotRunOptions{Argv: []string{"npx", "vitest", "run"}, Wide: true})
	l.log.until(t, "start")
	env := l.procs.env()
	if _, ok := env["GOMAXPROCS"]; ok || env["MOLTEN_SLOT"] != "s1-a" {
		t.Errorf("--wide sets no width, and the place is still named: %v", env)
	}
	l.procs.exit <- 0
	slotSettled(t, out)
	if !slices.Contains(l.log.events(), "lower") {
		t.Errorf("the priority is lowered all the same: %v", l.log.events())
	}
}

func TestACommandRunsWithoutASlotWhenMoltenTermCannotBeAsked(t *testing.T) {
	t.Parallel()
	l := makeSlotLab()
	l.deps.client = nil
	l.deps.clientErr = errors.New("this is not a MoltenTerm terminal")
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	l.procs.exit <- 3
	if code := slotSettled(t, out); code != 3 {
		t.Errorf("the command ran, and its code is the wrapper's: %d", code)
	}
	if env := l.procs.env(); env["MOLTEN_SLOT"] != "" || env["GOMAXPROCS"] != "" {
		t.Errorf("it is run as it is: %v", env)
	}
	if got := l.log.events(); !slices.Equal(got, []string{"start", "end"}) {
		t.Errorf("no slot, so no priority change and nothing to give back: %v", got)
	}
	if want := "molten: heavy-work slots are not available here (this is not a MoltenTerm terminal): running the command without one\n"; l.notes.String() != want {
		t.Errorf("it says so:\n%q", l.notes.String())
	}
}

func TestACommandRunsWithoutASlotWhenMoltenTermStopsAnswering(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(waiting("s1-a", 1, 2))
	l.client.failAt = map[int]error{}
	for i := 1; i <= len(resources.SlotRetryDelays)+1; i++ {
		l.client.failAt[i] = errors.New("connection closed")
	}
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	l.procs.exit <- 0
	if code := slotSettled(t, out); code != 0 {
		t.Errorf("exit %d", code)
	}
	if !strings.Contains(l.notes.String(), "could not ask MoltenTerm for a heavy-work slot (connection closed): running the command without one") {
		t.Errorf("it says so, after the line of its place: %q", l.notes.String())
	}
	if slices.Contains(l.log.events(), "lower") {
		t.Errorf("no slot, no priority change: %v", l.log.events())
	}
}

func TestASignalWhileWaitingLeavesTheQueueAndRunsNothing(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(waiting("s1-a", 1, 2))
	l.client.blockAfter = true
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "acquire")
	l.log.until(t, "acquire")
	l.signals <- os.Interrupt
	if code := slotSettled(t, out); code != 130 {
		t.Errorf("a shell's code for an interrupt: %d", code)
	}
	if got := l.log.events(); got[len(got)-1] != "release s1-a" || slices.Contains(got, "start") {
		t.Errorf("the request left the queue and the command never started: %v", got)
	}
}

func TestTheLeaseIsRenewedWhileTheCommandRunsAndALostPlaceIsClaimedAgain(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(granted("s1-a"))
	l.client.renewAnswer = granted("s1-b")
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	l.renew <- time.Time{}
	l.log.until(t, "renew")
	l.renew <- time.Time{}
	l.log.until(t, "renew")
	l.procs.exit <- 0
	slotSettled(t, out)
	l.client.lock.Lock()
	defer l.client.lock.Unlock()
	if len(l.client.renews) != 2 || l.client.renews[0].Id != "s1-a" || !l.client.renews[0].Held || l.client.renews[0].Pid != 400 {
		t.Fatalf("each tick renews the place, saying it is held: %+v", l.client.renews)
	}
	if l.client.renews[1].Id != "s1-b" {
		t.Errorf("wavesrv started again and gave another id: the next renewal and the release use it: %+v", l.client.renews)
	}
	if got := l.client.releases; !slices.Equal(got, []string{"s1-b"}) {
		t.Errorf("the place that is held now is given back: %v", got)
	}
}

func TestTheRunIsNamedByWhatItIs(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		opts slotRunOptions
		kind string
	}{
		{slotRunOptions{Argv: []string{"go", "test", "./..."}}, "gotest"},
		{slotRunOptions{Argv: []string{"npx", "vitest", "run"}}, "vitest"},
		{slotRunOptions{Argv: []string{"task", "build:frontend:dev"}}, "buildfrontend"},
		{slotRunOptions{Argv: []string{"./run-it.sh"}}, "command"},
		{slotRunOptions{Argv: []string{"npx", "playwright", "test"}, Kind: "e2e"}, "e2e"},
	} {
		l := makeSlotLab(resources.SlotStatus{State: resources.SlotBusy, Stamp: "busy:0"})
		tc.opts.NoWait = true
		runSlot(l.deps, tc.opts)
		if len(l.identified) != 1 || l.identified[0].Kind != tc.kind {
			t.Errorf("%v: %+v, want kind %s", tc.opts.Argv, l.identified, tc.kind)
		}
		if reqs := l.client.requests(); len(reqs) != 1 || reqs[0].Kind != tc.kind || reqs[0].Ticket != 2758 {
			t.Errorf("%v: the request carries the kind and the ticket: %+v", tc.opts.Argv, reqs)
		}
	}
	l := makeSlotLab(resources.SlotStatus{State: resources.SlotBusy, Stamp: "busy:0"})
	runSlot(l.deps, slotRunOptions{Argv: []string{"go", "test"}, Ticket: 9, NoWait: true})
	if l.identified[0].Ticket != 9 {
		t.Errorf("--ticket reaches the identity: %+v", l.identified)
	}
}

func TestAnInterruptReachesTheCommandOnceWhenTheTerminalsGroupGotIt(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(granted("s1-a"))
	l.deps.groupGotIt = func() bool { return true }
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	l.signals <- os.Interrupt
	l.signals <- syscall.SIGTERM
	if got := slotSettled(t, l.procs.signaled); got != syscall.SIGTERM {
		t.Errorf("the terminal's Ctrl+C reached the command already: only the terminate is passed on: %v", got)
	}
	l.procs.exit <- 143
	if code := slotSettled(t, out); code != 143 {
		t.Errorf("exit %d", code)
	}
}

// Redirected input, a harness, a `kill` and a job in the background are no Ctrl+C of the terminal: the command did not get it.
func TestAnInterruptSentToTheWrapperAloneIsPassedOn(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(granted("s1-a"))
	l.deps.groupGotIt = func() bool { return false }
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	l.signals <- os.Interrupt
	if got := slotSettled(t, l.procs.signaled); got != os.Interrupt {
		t.Errorf("passed on: %v", got)
	}
	l.procs.exit <- 130
	slotSettled(t, out)
}

// A queued request that wavesrv stopped answering is asked again with a back-off before it gives its place up: every waiter
// that ran at once would be the overload the queue is there for.
func TestAQueuedRequestAsksAgainWithABackOffWhenWavesrvFails(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(waiting("s1-a", 1, 2), waiting("s1-a", 1, 2), waiting("s1-a", 1, 2), granted("s1-a"))
	l.client.failAt = map[int]error{1: errors.New("busy"), 2: errors.New("busy")}
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	l.procs.exit <- 0
	if code := slotSettled(t, out); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if !slices.Equal(l.paused, resources.SlotRetryDelays[:2]) {
		t.Errorf("one back-off for each failure: %v", l.paused)
	}
	if !slices.Contains(l.log.events(), "lower") || strings.Contains(l.notes.String(), "without one") {
		t.Errorf("it kept its place in the queue and ran in its turn: %v %q", l.log.events(), l.notes.String())
	}
	if reqs := l.client.requests(); len(reqs) != 4 || reqs[0].Id != "" || reqs[1].Id != "s1-a" || reqs[2].Id != "s1-a" || reqs[3].Id != "s1-a" {
		t.Errorf("each retry is the same request: %+v", reqs)
	}
}

func TestAQueuedRequestRunsWithoutASlotOnlyAfterAboutALease(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(waiting("s1-a", 1, 2))
	l.client.failAt = map[int]error{}
	for i := 1; i <= len(resources.SlotRetryDelays)+1; i++ {
		l.client.failAt[i] = errors.New("gone")
	}
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	l.procs.exit <- 0
	slotSettled(t, out)
	if !slices.Equal(l.paused, resources.SlotRetryDelays) {
		t.Errorf("every back-off was waited, once: %v", l.paused)
	}
	var total time.Duration
	for _, d := range l.paused {
		total += d
	}
	if total < resources.SlotLeaseTTL {
		t.Errorf("about as long as the lease that keeps its place: %v", total)
	}
	if !strings.Contains(l.notes.String(), "could not ask MoltenTerm for a heavy-work slot (gone): running the command without one") {
		t.Errorf("then it says so and runs: %q", l.notes.String())
	}
	if slices.Contains(l.log.events(), "lower") {
		t.Errorf("without a slot, so unchanged: %v", l.log.events())
	}
}

func TestARequestMoltenTermNeverAnsweredRunsAtOnce(t *testing.T) {
	t.Parallel()
	l := makeSlotLab()
	l.client.failAt = map[int]error{0: errors.New("no route")}
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	l.procs.exit <- 0
	slotSettled(t, out)
	if len(l.paused) != 0 {
		t.Errorf("MoltenTerm out of reach from the start: no waiting for it: %v", l.paused)
	}
}

func TestACommandInsideAWrappersPlaceIsGivenItsOwnerToJoinAfterARestart(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(granted("s1-a"))
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	if got := l.procs.env()["MOLTEN_SLOT_OWNER"]; got != resources.FormatSlotOwner(400, 5000) {
		t.Errorf("the command is told which process holds its place: %q", got)
	}
	l.procs.exit <- 0
	slotSettled(t, out)

	inner := makeSlotLab(resources.SlotStatus{Id: "s1-lost", State: resources.SlotJoined, Threads: 3, Stamp: "joined:0"})
	inner.setenv("MOLTEN_SLOT", "s1-lost")
	inner.setenv("MOLTEN_SLOT_OWNER", "4242:1700")
	inner.deps.environ = append(inner.deps.environ, "MOLTEN_SLOT=s1-lost", "MOLTEN_SLOT_OWNER=4242:1700")
	done := inner.start(slotRunOptions{Argv: []string{"npx", "vitest", "run"}})
	inner.log.until(t, "start")
	if got := inner.procs.env()["MOLTEN_SLOT_OWNER"]; got != "4242:1700" {
		t.Errorf("a run inside a place keeps the owner it was given: %q", got)
	}
	inner.procs.exit <- 0
	slotSettled(t, done)
	reqs := inner.client.requests()
	if len(reqs) != 1 || reqs[0].Nested != "s1-lost" || reqs[0].NestedPid != 4242 || reqs[0].NestedStartMs != 1700 {
		t.Errorf("the request names the owner of the place, which wavesrv can find running: %+v", reqs)
	}

	bare := makeSlotLab(resources.SlotStatus{State: resources.SlotBusy, Stamp: "busy:0"})
	bare.setenv("MOLTEN_SLOT_OWNER", "4242:1700")
	runSlot(bare.deps, slotRunOptions{Argv: []string{"go", "test"}, NoWait: true})
	if reqs := bare.client.requests(); reqs[0].Nested != "" || reqs[0].NestedPid != 0 {
		t.Errorf("an owner with no place is a leftover: %+v", reqs[0])
	}
}

// A shell's loop stops on a command that an interrupt killed, and goes on after one that exited 130: the wrapper ends the
// way its command did, once the place is back.
func TestTheWrapperEndsByTheSignalThatEndedItsCommand(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(granted("s1-a"))
	l.procs.endBy(syscall.SIGINT)
	out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
	l.log.until(t, "start")
	l.procs.exit <- 130
	if code := slotSettled(t, out); code != 130 {
		t.Errorf("exit %d", code)
	}
	if len(l.reraised) != 1 || l.reraised[0] != syscall.SIGINT {
		t.Errorf("the same signal is raised again: %v", l.reraised)
	}
	if got := l.log.events(); got[len(got)-1] != "release s1-a" {
		t.Errorf("after the place was given back: %v", got)
	}

	plain := makeSlotLab(granted("s1-a"))
	done := plain.start(slotRunOptions{Argv: []string{"go", "test"}})
	plain.log.until(t, "start")
	plain.procs.exit <- 130
	slotSettled(t, done)
	if len(plain.reraised) != 0 {
		t.Errorf("a command that exited with 130 by itself is no interrupted one: %v", plain.reraised)
	}
}

func TestSlotAcquirePrintsTheIdOfASlotHeldForTheScript(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(waiting("s1-a", 1, 2), granted("s1-a"))
	code := acquireSlot(l.deps, slotRunOptions{Kind: "tests"})
	if code != 0 || l.stdout.String() != "s1-a\n" {
		t.Errorf("the id, alone on stdout: %d %q", code, l.stdout.String())
	}
	if !strings.HasPrefix(l.notes.String(), "molten: waiting for a heavy-work slot:") {
		t.Errorf("the waiting line goes to stderr: %q", l.notes.String())
	}
	reqs := l.client.requests()
	if !reqs[0].Detached || reqs[0].Nested != "" || reqs[0].Kind != "tests" {
		t.Errorf("a place for a script lasts as long as its process: %+v", reqs[0])
	}
	if len(l.identified) != 1 || !l.identified[0].OwnerIsParent {
		t.Errorf("it belongs to the script's shell, which called this command: %+v", l.identified)
	}
	if slices.Contains(l.log.events(), "release s1-a") {
		t.Errorf("a slot held for a script is not given back by the command that took it: %v", l.log.events())
	}
}

func TestSlotAcquireSaysWhenItCannotHoldASlot(t *testing.T) {
	t.Parallel()
	refused := makeSlotLab(resources.SlotStatus{State: resources.SlotRefused, Stamp: "refused:0"})
	if code := acquireSlot(refused.deps, slotRunOptions{}); code != 1 || refused.stdout.Len() != 0 || !strings.Contains(refused.notes.String(), "cannot tell when the script ends") {
		t.Errorf("refused: %d %q %q", code, refused.stdout.String(), refused.notes.String())
	}
	busy := makeSlotLab(resources.SlotStatus{State: resources.SlotBusy, Stamp: "busy:0", Open: false})
	if code := acquireSlot(busy.deps, slotRunOptions{NoWait: true}); code != 75 || busy.stdout.Len() != 0 {
		t.Errorf("busy: %d", code)
	}
	apart := makeSlotLab()
	apart.deps.client, apart.deps.clientErr = nil, errors.New("not a MoltenTerm terminal")
	if code := acquireSlot(apart.deps, slotRunOptions{}); code != 1 || !strings.Contains(apart.notes.String(), "not a MoltenTerm terminal") {
		t.Errorf("no MoltenTerm to ask: %d %q", code, apart.notes.String())
	}
	broken := makeSlotLab()
	broken.client.failAt = map[int]error{0: errors.New("connection closed")}
	if code := acquireSlot(broken.deps, slotRunOptions{}); code != 1 || broken.stdout.Len() != 0 {
		t.Errorf("an acquire cannot run without a slot: %d", code)
	}
}

func TestSlotReleaseGivesTheSlotBack(t *testing.T) {
	t.Parallel()
	l := makeSlotLab()
	if code := releaseSlot(l.deps, "s1-a"); code != 0 || l.notes.Len() != 0 {
		t.Errorf("a held slot: %d %q", code, l.notes.String())
	}
	if got := l.client.releases; !slices.Equal(got, []string{"s1-a"}) {
		t.Errorf("%v", got)
	}
	l.client.releaseOk = false
	if code := releaseSlot(l.deps, "s9-gone"); code != 0 || !strings.Contains(l.notes.String(), "slot s9-gone is not held") {
		t.Errorf("a script that releases twice is not an error: %d %q", code, l.notes.String())
	}
	l.client.releaseErr = errors.New("connection closed")
	if code := releaseSlot(l.deps, "s1-a"); code != 1 {
		t.Errorf("an error is one: %d", code)
	}
}

func TestSlotStatusIsAReadingThatExitsZero(t *testing.T) {
	t.Parallel()
	view := resources.View{Slots: resources.Slots{
		Max: 2, Ceiling: 2, InUse: 1, Threads: 3, Open: true,
		Holders: []resources.HeavyRun{{Id: "s1-a", Agent: "Hilda", Ticket: 2758, Kind: "vitest"}},
		Queued:  []resources.HeavyRun{{Agent: "Sven", Ticket: 2761, Kind: "gotest", Position: 1}},
		Outside: []resources.HeavyRun{},
	}}
	ask := func() (resources.View, error) { return view, nil }
	var human bytes.Buffer
	if err := runMoltenSlotStatus(ask, false, &human); err != nil {
		t.Fatal(err)
	}
	want := "places: 2, ceiling 2 now, 1 in use, 3 threads each, open\nholds: Hilda #2758 vitest [s1-a]\nwaits: Sven #2761 go test, place 1\n"
	if human.String() != want {
		t.Errorf("\n%s\nwant\n%s", human.String(), want)
	}
	var asJson bytes.Buffer
	if err := runMoltenSlotStatus(ask, true, &asJson); err != nil {
		t.Fatal(err)
	}
	var back resources.Slots
	if err := json.Unmarshal(asJson.Bytes(), &back); err != nil || back.InUse != 1 || len(back.Holders) != 1 || len(back.Queued) != 1 {
		t.Errorf("the slots of the budget as JSON: %v %s", err, asJson.String())
	}
	if err := runMoltenSlotStatus(func() (resources.View, error) { return resources.View{}, errors.New("no answer") }, false, &human); err == nil {
		t.Error("a question that could not be asked is an error")
	}
}

func TestTheKindOfARunIsOneOfThree(t *testing.T) {
	saved := moltenSlotKind
	defer func() { moltenSlotKind = saved }()
	for _, kind := range []string{"", "tests", "build", "e2e"} {
		moltenSlotKind = kind
		if got, err := moltenSlotKindFlag(); got != kind || err != nil {
			t.Errorf("%q: %q %v", kind, got, err)
		}
	}
	moltenSlotKind = "gotest"
	if _, err := moltenSlotKindFlag(); err == nil || !strings.Contains(err.Error(), "tests, build or e2e") {
		t.Errorf("another word is a usage error that says what is accepted: %v", err)
	}
}

// What follows the command's name is the command's own, with or without `--`.
func TestTheCommandKeepsItsOwnFlags(t *testing.T) {
	for _, argv := range [][]string{
		{"--kind", "tests", "--", "go", "test", "--wide", "-count=1"},
		{"--kind", "tests", "go", "test", "--wide", "-count=1"},
	} {
		flags := moltenSlotRunCmd.Flags()
		if err := flags.Parse(argv); err != nil {
			t.Fatal(err)
		}
		if got := flags.Args(); !slices.Equal(got, []string{"go", "test", "--wide", "-count=1"}) {
			t.Errorf("%v: the command is %v", argv, got)
		}
		if wide, _ := flags.GetBool("wide"); wide {
			t.Errorf("%v: --wide after the command is the command's", argv)
		}
	}
}

func TestTheSlotCommandsAreListedInMoltensHelp(t *testing.T) {
	if moltenSlotRunCmd.Parent() != moltenSlotCmd || moltenSlotAcquireCmd.Parent() != moltenSlotCmd || moltenSlotReleaseCmd.Parent() != moltenSlotCmd || moltenSlotStatusCmd.Parent() != moltenSlotCmd || moltenSlotCmd.Parent() != moltenCmd {
		t.Fatal("slot is a molten command with four subcommands")
	}
	for _, want := range []string{"slot run ", "slot acquire ", "slot release <id>", "slot status [--json]"} {
		found := false
		for _, entry := range moltenBuiltinHelp {
			if strings.HasPrefix(entry[0], want) {
				found = true
			}
		}
		if !found {
			t.Errorf("molten help lists %q", want)
		}
	}
}
