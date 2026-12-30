// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/spf13/cobra"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentplan"
	"github.com/wavetermdev/waveterm/pkg/molten/gitwatch"
	"github.com/wavetermdev/waveterm/pkg/molten/jobline"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

// Heavy-work slots from a terminal (#2767, FR-SHELL-161). A full test suite, a build or a browser test takes every core it
// is given, so two at once fill a computer: `molten slot run -- <command>` asks wavesrv (pkg/molten/resources) for a place,
// waits its turn, runs the command narrower and at a lower priority, and gives the place back when the command ends. Any
// agent, script or developer can call it: there is no adapter per agent.
//
// It never blocks for good and never stops a command: a command that waits says so, one that cannot ask wavesrv runs
// without a place, and a command that ignores a signal runs on. The wrapper's own words go to stderr: stdout is the
// command's. The words stay English.

const (
	moltenSlotRpcTimeoutMs = 45000
	// moltenSlotGiveUpWait bounds what a wrapper spends telling wavesrv it will not wait after all.
	moltenSlotGiveUpWait = 2 * time.Second
	// The kinds --kind accepts: what the heavy command is, in the words of the guides.
	moltenSlotKindTests = "tests"
	moltenSlotKindBuild = "build"
	moltenSlotKindE2e   = "e2e"
	// moltenSlotExitUsage is what a wrapper says for a call it does not understand.
	moltenSlotExitUsage = 2
)

var (
	moltenSlotKind     string
	moltenSlotTicket   int
	moltenSlotSubagent string
	moltenSlotNoWait   bool
	moltenSlotWide     bool
	moltenSlotQueue    bool

	// moltenSlotRpcErr is why the terminal cannot ask wavesrv, nil when it can: `slot run` runs its command without a place
	// then, the other commands say it.
	moltenSlotRpcErr error
)

var moltenSlotCmd = &cobra.Command{
	Use:   "slot",
	Short: "heavy-work slots: run a full test suite, a build or a browser test in its turn, narrower and at a lower priority",
}

var moltenSlotRunCmd = &cobra.Command{
	Use:   "run [flags] -- <command> [args...]",
	Short: "run a heavy command once a heavy-work slot is free, narrower and at a lower priority, and give the slot back when it ends",
	Long: "Run a heavy command (a full test suite, a build, a browser test) in its turn: wait for a heavy-work slot, " +
		"print one line when the place in the queue changes, run the command with GOMAXPROCS and VITEST_MAX_WORKERS set to " +
		"the width of a slot and at a lower priority, give the slot back when it ends and exit with the command's own code. " +
		"A test run that names one or two test files exactly (`vitest run a.test.ts`, `go test ./pkg/x -run TestName`) waits " +
		"for no heavy-work slot: it starts beside the queue, two at once on this computer and two threads wide; --queue gives " +
		"it a turn in the queue all the same. " +
		"The command is run directly, with no shell: a pipeline goes in a script file. Nothing is stopped by MoltenTerm, " +
		"and when it cannot be asked the command runs without a slot. --no-wait exits 75 at once when no slot is free; " +
		"--wide leaves the width as it is. --subagent names the sub-agent that runs it, for the list of who holds the slots: " +
		"the PreToolUse hook of Claude Code and Codex adds it, since a sub-agent's shell is its lead's.",
	Args:    cobra.MinimumNArgs(1),
	RunE:    moltenSlotRunRun,
	PreRunE: moltenSlotPreRun,
}

var moltenSlotAcquireCmd = &cobra.Command{
	Use:   "acquire",
	Short: "for a script that cannot wrap its commands: wait for a heavy-work slot and print its id",
	Long: "Wait for a heavy-work slot and print its id (export it as MOLTEN_SLOT so that `molten slot run` inside the script " +
		"runs in it). The slot belongs to the script's shell, which is the process that called this command: it is given " +
		"back when that process ends, or sooner with `molten slot release <id>`. A script that can wrap its commands " +
		"uses `molten slot run` instead.",
	Args:    cobra.NoArgs,
	RunE:    moltenSlotAcquireRun,
	PreRunE: moltenSlotPreRun,
}

var moltenSlotReleaseCmd = &cobra.Command{
	Use:     "release <id>",
	Short:   "give a heavy-work slot back",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenSlotReleaseRun,
	PreRunE: moltenSlotPreRun,
}

var moltenSlotStatusCmd = &cobra.Command{
	Use:     "status",
	Short:   "who holds the heavy-work slots and who waits for one",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenSlotStatusRun),
	PreRunE: preRunSetupRpcClient,
}

func init() {
	// Everything after the command's name is the command's own: `molten slot run go test -count=1 ./...` needs no `--`.
	moltenSlotRunCmd.Flags().SetInterspersed(false)
	moltenSlotRunCmd.Flags().StringVar(&moltenSlotKind, "kind", "", "what the command is: tests, build or e2e (default: read from the command)")
	moltenSlotRunCmd.Flags().IntVar(&moltenSlotTicket, "ticket", 0, "the ticket the run belongs to (default: the one the folder's branch names)")
	moltenSlotRunCmd.Flags().StringVar(&moltenSlotSubagent, "subagent", "", "the id of the sub-agent that runs the command (default: the agent's own run)")
	moltenSlotRunCmd.Flags().BoolVar(&moltenSlotNoWait, "no-wait", false, "exit 75 at once when no slot is free")
	moltenSlotRunCmd.Flags().BoolVar(&moltenSlotWide, "wide", false, "leave the command's width as it is (the priority is still lowered)")
	moltenSlotRunCmd.Flags().BoolVar(&moltenSlotQueue, "queue", false, "wait for a heavy-work slot even for a run on one or two test files")
	moltenSlotAcquireCmd.Flags().StringVar(&moltenSlotKind, "kind", "", "what the script runs: tests, build or e2e")
	moltenSlotAcquireCmd.Flags().IntVar(&moltenSlotTicket, "ticket", 0, "the ticket the slot belongs to (default: the one the folder's branch names)")
	moltenSlotAcquireCmd.Flags().BoolVar(&moltenSlotNoWait, "no-wait", false, "exit 75 at once when no slot is free")
	moltenSlotStatusCmd.Flags().BoolVar(&moltenJson, "json", false, "print the slots as JSON")
	moltenCmd.AddCommand(moltenSlotCmd)
	for _, cmd := range []*cobra.Command{moltenSlotRunCmd, moltenSlotAcquireCmd, moltenSlotReleaseCmd, moltenSlotStatusCmd} {
		moltenSlotCmd.AddCommand(cmd)
	}
}

// moltenSlotPreRun sets the RPC client up without failing: `slot run` runs its command whatever MoltenTerm answers.
func moltenSlotPreRun(cmd *cobra.Command, args []string) error {
	moltenSlotRpcErr = preRunSetupRpcClient(cmd, args)
	return nil
}

// slotClient is what a wrapper asks. The real one asks wavesrv; a test gives its own.
type slotClient interface {
	Acquire(ctx context.Context, req resources.SlotRequest) (resources.SlotStatus, error)
	Renew(ctx context.Context, req resources.SlotRequest) (resources.SlotStatus, error)
	Release(ctx context.Context, id string) (bool, error)
}

type rpcSlotClient struct{}

// slotAsk sends one request and returns when it is answered or ctx ends: the call itself cannot be cancelled, so it runs
// on its own goroutine and its answer is read from a value that only that goroutine writes.
func slotAsk[T any](ctx context.Context, command string, data any) (T, error) {
	type result struct {
		value T
		err   error
	}
	done := make(chan result, 1)
	go func() {
		var r result
		resp, err := RpcClient.SendRpcRequest(command, data, &wshrpc.RpcOpts{Route: molten.AgentStatesRoute, Timeout: moltenSlotRpcTimeoutMs})
		if err != nil {
			r.err = err
		} else {
			r.err = utilfn.ReUnmarshal(&r.value, resp)
		}
		done <- r
	}()
	select {
	case r := <-done:
		return r.value, r.err
	case <-ctx.Done():
		var zero T
		return zero, ctx.Err()
	}
}

func (rpcSlotClient) Acquire(ctx context.Context, req resources.SlotRequest) (resources.SlotStatus, error) {
	return slotAsk[resources.SlotStatus](ctx, molten.SlotAcquireCommand, req)
}

func (rpcSlotClient) Renew(ctx context.Context, req resources.SlotRequest) (resources.SlotStatus, error) {
	return slotAsk[resources.SlotStatus](ctx, molten.SlotRenewCommand, req)
}

func (rpcSlotClient) Release(ctx context.Context, id string) (bool, error) {
	released, err := slotAsk[resources.SlotReleased](ctx, molten.SlotReleaseCommand, resources.SlotReleaseRequest{Id: id})
	return released.Released, err
}

// slotDeps is everything a wrapper acts on: the broker it asks, the system it runs the command with, its environment and
// its streams. The real ones are moltenSlotSystemDeps; a test gives fakes, a clock of its own among them (renew).
type slotDeps struct {
	// client is nil when the terminal cannot ask wavesrv (clientErr says why).
	client    slotClient
	clientErr error
	procs     resources.Procs
	identify  func(opts resources.IdentifyOptions) resources.Holder
	environ   []string
	getenv    func(name string) string
	stdin     io.Reader
	stdout    io.Writer
	stderr    io.Writer
	// notes is where the wrapper's own words go.
	notes   io.Writer
	signals <-chan os.Signal
	// renew ticks when the leases are to be renewed.
	renew <-chan time.Time
	// groupGotIt tells whether an interrupt that just arrived reached the command with the wrapper (the terminal's
	// foreground group is the wrapper's). Nil: it did not.
	groupGotIt func() bool
	// pause waits d before a request is made again after wavesrv failed to answer it, or until ctx ends. Nil: no wait.
	pause func(ctx context.Context, d time.Duration)
	// reraise ends the wrapper by the signal that ended its command, once the place is given back. Nil: it exits with the
	// command's code.
	reraise func(sig os.Signal)
	// freeDisk is the free space of the volume the working folder is on, false when it could not be read. Nil: nothing is
	// checked.
	freeDisk func() (int64, bool)
	// getwd is the folder the command runs in, read to tell a small test run (#3178). Nil: no run is small.
	getwd func() (string, error)
}

type slotRunOptions struct {
	Kind     string
	Ticket   int
	Subagent string
	NoWait   bool
	Wide     bool
	// Queue: a heavy-work slot, however small the run is.
	Queue bool
	Argv  []string
}

// isSmall tells whether the command is a small test run (#3178), which takes a small place beside the queue. A run that
// keeps its width, or that its caller calls a build or a browser test, is not.
func (d slotDeps) isSmall(opts slotRunOptions) bool {
	if opts.Queue || opts.Wide || d.getwd == nil || (opts.Kind != "" && opts.Kind != moltenSlotKindTests) {
		return false
	}
	dir, err := d.getwd()
	return err == nil && jobline.SmallTest(opts.Argv, jobline.SmallWorld{Dir: dir, Getenv: d.getenv})
}

func (d slotDeps) note(format string, args ...any) {
	fmt.Fprintf(d.notes, "molten: "+format+"\n", args...)
}

// warnLowDisk says, when a slot is asked, that the folder the command runs in is short of disk space (#2773): the command
// still runs, since a build that fits is not stopped by a warning.
func warnLowDisk(deps slotDeps) {
	if deps.freeDisk == nil {
		return
	}
	if free, ok := deps.freeDisk(); ok && resources.IsLowDisk(free) {
		deps.note("warning: %s", resources.LowDiskLine(free))
	}
}

func signalCode(sig os.Signal) int {
	if s, ok := sig.(syscall.Signal); ok {
		return 128 + int(s)
	}
	return 128 + int(syscall.SIGINT)
}

// slotWait is what asking for a place came to.
type slotWait struct {
	st resources.SlotStatus
	// waited: the request was in the queue.
	waited bool
	// signal ended the wait: the request left the queue.
	signal os.Signal
	// err: wavesrv could not be asked.
	err error
}

// getSlot asks for a place and waits for it, printing one line each time the place in the queue changes. A signal during
// the wait ends it, and the request leaves the queue.
func getSlot(deps slotDeps, req resources.SlotRequest) slotWait {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stop := make(chan struct{})
	watched := make(chan struct{})
	caught := make(chan os.Signal, 1)
	go func() {
		defer close(watched)
		select {
		case sig := <-deps.signals:
			caught <- sig
			cancel()
		case <-stop:
		}
	}()
	var w slotWait
	printed := ""
	retries := 0
	st, err := deps.client.Acquire(ctx, req)
	for {
		// A request that is queued does not give up its place at the first error: wavesrv is busy or starting again, and
		// every waiter that ran at once would be the overload the queue is there for. It is asked again, with a back-off, for
		// about as long as its lease lives. A first request that fails is MoltenTerm out of reach: the command runs.
		if err != nil && req.Id != "" && ctx.Err() == nil && retries < len(resources.SlotRetryDelays) {
			if deps.pause != nil {
				deps.pause(ctx, resources.SlotRetryDelays[retries])
			}
			retries++
			st, err = deps.client.Acquire(ctx, req)
			continue
		}
		if err != nil || st.State != resources.SlotWaiting {
			break
		}
		retries = 0
		if st.Stamp != printed {
			deps.note("%s", resources.WaitLine(st))
			printed, w.waited = st.Stamp, true
		}
		req.Id, req.Seen = st.Id, st.Stamp
		st, err = deps.client.Acquire(ctx, req)
	}
	close(stop)
	<-watched
	select {
	case w.signal = <-caught:
		// The request leaves the queue, or the place it was just granted goes back: nothing runs.
		id := req.Id
		if err == nil && st.Id != "" {
			id = st.Id
		}
		if id != "" {
			_, _ = deps.client.Release(context.Background(), id)
		}
		return w
	default:
	}
	w.st, w.err = st, err
	if err != nil && req.Id != "" {
		// Best effort, and short: the command runs without a place whatever wavesrv answers, and what it keeps is freed by
		// its lease.
		giveUp, stopGiveUp := context.WithTimeout(context.Background(), moltenSlotGiveUpWait)
		defer stopGiveUp()
		_, _ = deps.client.Release(giveUp, req.Id)
	}
	return w
}

// runSlot is `molten slot run`: it returns the exit code.
func runSlot(deps slotDeps, opts slotRunOptions) int {
	spec := resources.RunSpec{Argv: opts.Argv, Env: deps.environ, Stdin: deps.stdin, Stdout: deps.stdout, Stderr: deps.stderr, GroupGotIt: deps.groupGotIt}
	if deps.client == nil {
		deps.note("heavy-work slots are not available here (%v): running the command without one", deps.clientErr)
		return runWithoutSlot(deps, spec)
	}
	kind := opts.Kind
	if kind == "" {
		kind, _ = jobline.Classify(strings.Join(opts.Argv, " "))
	}
	holder := deps.identify(resources.IdentifyOptions{Kind: kind, Ticket: opts.Ticket, Subagent: opts.Subagent})
	holder.Wide = opts.Wide
	warnLowDisk(deps)
	req := resources.SlotRequest{Holder: holder, NoWait: opts.NoWait, Nested: deps.getenv(resources.SlotEnvVar), Small: deps.isSmall(opts)}
	if req.Nested != "" {
		req.NestedPid, req.NestedStartMs = resources.ParseSlotOwner(deps.getenv(resources.SlotOwnerEnvVar))
	}
	wait := getSlot(deps, req)
	switch {
	case wait.signal != nil:
		return signalCode(wait.signal)
	case wait.err != nil:
		deps.note("could not ask MoltenTerm for a heavy-work slot (%v): running the command without one", wait.err)
		return runWithoutSlot(deps, spec)
	}
	st := wait.st
	if req.Small {
		// It stays narrow in an ordinary place too: a wavesrv that knows no small place gives it one.
		st.Threads = min(st.Threads, resources.SmallThreads)
	}
	switch st.State {
	case resources.SlotBusy:
		deps.note("%s", resources.BusyLine(st))
		return resources.ExitNoSlot
	case resources.SlotJoined:
		// The place is held by the caller, which may be no wrapper (a script that took it with `slot acquire`): the command
		// is narrowed and lowered here. Under a wrapper both are done already and are idempotent.
		spec.SlotId, spec.LowerPriority = st.Id, true
		if !opts.Wide {
			spec.Threads = st.Threads
		}
		return finishRun(deps, resources.Run(deps.procs, spec, deps.signals))
	case resources.SlotGranted:
	default:
		deps.note("MoltenTerm answered %q to the request for a heavy-work slot: running the command without one", st.State)
		return runWithoutSlot(deps, spec)
	}
	switch {
	case wait.waited && st.Small:
		deps.note("small run let in beside the queue: running the command now")
	case wait.waited:
		deps.note("heavy-work slot granted: running the command now")
	}
	spec.SlotId, spec.LowerPriority = st.Id, true
	spec.SlotOwner = resources.FormatSlotOwner(holder.Pid, holder.PidStartMs)
	if !opts.Wide {
		spec.Threads = st.Threads
	}
	held := holdSlot(deps, st, holder)
	res := resources.Run(deps.procs, spec, deps.signals)
	held.release()
	return finishRun(deps, res)
}

func runWithoutSlot(deps slotDeps, spec resources.RunSpec) int {
	return finishRun(deps, resources.Run(deps.procs, spec, deps.signals))
}

// finishRun is the wrapper's end, once the place is given back: it says why the command did not start, and ends by the
// signal that ended the command (a shell's loop stops on an interrupt only when its command was killed by it, not when it
// exited 130). A wrapper that survives the signal exits with the command's code.
func finishRun(deps slotDeps, res resources.RunResult) int {
	if res.Err != nil {
		deps.note("%v", res.Err)
	}
	if res.Signal != nil && deps.reraise != nil {
		deps.reraise(res.Signal)
	}
	return res.Code
}

// heldSlot keeps a place alive while its command runs: the lease is renewed each time renew ticks, and a place wavesrv lost
// (it started again) is claimed again.
type heldSlot struct {
	deps   slotDeps
	cancel context.CancelFunc
	done   chan struct{}

	lock sync.Mutex
	id   string
}

func holdSlot(deps slotDeps, granted resources.SlotStatus, holder resources.Holder) *heldSlot {
	ctx, cancel := context.WithCancel(context.Background())
	h := &heldSlot{deps: deps, cancel: cancel, done: make(chan struct{}), id: granted.Id}
	go func() {
		defer close(h.done)
		for {
			select {
			case <-deps.renew:
				st, err := deps.client.Renew(ctx, resources.SlotRequest{Holder: holder, Id: h.currentId(), Held: true, Small: granted.Small})
				if err == nil && st.State == resources.SlotGranted && st.Id != "" {
					h.setId(st.Id)
				}
			case <-ctx.Done():
				return
			}
		}
	}()
	return h
}

func (h *heldSlot) currentId() string {
	h.lock.Lock()
	defer h.lock.Unlock()
	return h.id
}

func (h *heldSlot) setId(id string) {
	h.lock.Lock()
	defer h.lock.Unlock()
	h.id = id
}

// release stops the renewals and gives the place back. A wavesrv that does not answer at once frees it at its next sweep:
// the wrapper's process ended.
func (h *heldSlot) release() {
	h.cancel()
	<-h.done
	ctx, cancel := context.WithTimeout(context.Background(), moltenSlotGiveUpWait)
	defer cancel()
	_, _ = h.deps.client.Release(ctx, h.currentId())
}

// acquireSlot is `molten slot acquire`: it returns the exit code, and prints the id of the slot on stdout.
func acquireSlot(deps slotDeps, opts slotRunOptions) int {
	if deps.client == nil {
		deps.note("heavy-work slots are not available here: %v", deps.clientErr)
		return 1
	}
	holder := deps.identify(resources.IdentifyOptions{Kind: opts.Kind, Ticket: opts.Ticket, OwnerIsParent: true})
	warnLowDisk(deps)
	wait := getSlot(deps, resources.SlotRequest{Holder: holder, NoWait: opts.NoWait, Detached: true})
	switch {
	case wait.signal != nil:
		return signalCode(wait.signal)
	case wait.err != nil:
		deps.note("could not ask MoltenTerm for a heavy-work slot: %v", wait.err)
		return 1
	}
	switch wait.st.State {
	case resources.SlotGranted:
		fmt.Fprintf(deps.stdout, "%s\n", wait.st.Id)
		return 0
	case resources.SlotBusy:
		deps.note("%s", resources.BusyLine(wait.st))
		return resources.ExitNoSlot
	case resources.SlotRefused:
		deps.note("this computer cannot tell when the script ends, so it cannot hold a slot for it: wrap each heavy command with `molten slot run -- <command>`")
		return 1
	}
	deps.note("MoltenTerm answered %q to the request for a heavy-work slot", wait.st.State)
	return 1
}

// releaseSlot is `molten slot release <id>`.
func releaseSlot(deps slotDeps, id string) int {
	if deps.client == nil {
		deps.note("heavy-work slots are not available here: %v", deps.clientErr)
		return 1
	}
	released, err := deps.client.Release(context.Background(), id)
	if err != nil {
		deps.note("could not give the slot back: %v", err)
		return 1
	}
	if !released {
		deps.note("slot %s is not held (already given back, or its process ended)", id)
	}
	return 0
}

func moltenSlotKindFlag() (string, error) {
	switch moltenSlotKind {
	case "", moltenSlotKindTests, moltenSlotKindBuild, moltenSlotKindE2e:
		return moltenSlotKind, nil
	}
	return "", fmt.Errorf("--kind is %s, %s or %s, not %q", moltenSlotKindTests, moltenSlotKindBuild, moltenSlotKindE2e, moltenSlotKind)
}

func moltenSlotRunRun(cmd *cobra.Command, args []string) error {
	kind, err := moltenSlotKindFlag()
	if err != nil {
		WriteStderr("molten: %v\n", err)
		WshExitCode = moltenSlotExitUsage
		return nil
	}
	if moltenSlotSubagent != "" && !agentplan.ValidSubagentId(moltenSlotSubagent) {
		WriteStderr("molten: --subagent is an agent id (letters, digits, dashes and underscores), not %q\n", moltenSlotSubagent)
		WshExitCode = moltenSlotExitUsage
		return nil
	}
	WshExitCode = runSlot(moltenSlotSystemDeps(), slotRunOptions{Kind: kind, Ticket: moltenSlotTicket, Subagent: moltenSlotSubagent, NoWait: moltenSlotNoWait, Wide: moltenSlotWide, Queue: moltenSlotQueue, Argv: args})
	return nil
}

func moltenSlotAcquireRun(cmd *cobra.Command, args []string) error {
	kind, err := moltenSlotKindFlag()
	if err != nil {
		WriteStderr("molten: %v\n", err)
		WshExitCode = moltenSlotExitUsage
		return nil
	}
	WshExitCode = acquireSlot(moltenSlotSystemDeps(), slotRunOptions{Kind: kind, Ticket: moltenSlotTicket, NoWait: moltenSlotNoWait})
	return nil
}

func moltenSlotReleaseRun(cmd *cobra.Command, args []string) error {
	WshExitCode = releaseSlot(moltenSlotSystemDeps(), args[0])
	return nil
}

func moltenSlotStatusRun(cmd *cobra.Command, args []string) error {
	return runMoltenSlotStatus(moltenResourcesAsk, moltenJson, WrappedStdout)
}

// runMoltenSlotStatus prints the slots of the budget asked from ask: one fact a line, or the JSON of resources.Slots. It
// exits 0 whatever it says: it is a reading.
func runMoltenSlotStatus(ask func() (resources.View, error), asJson bool, out io.Writer) error {
	view, err := ask()
	if err != nil {
		return err
	}
	if asJson {
		return moltenWriteJsonTo(out, view.Slots)
	}
	for _, line := range resources.SlotLines(view.Slots) {
		fmt.Fprintf(out, "%s\n", line)
	}
	return nil
}

// moltenSlotSystemDeps is a wrapper on this computer: the signals it passes on are an interrupt and a terminate, its
// leases are renewed every resources.SlotRenewEvery, and it knows whose run it is from the process table and the folder.
func moltenSlotSystemDeps() slotDeps {
	signals := make(chan os.Signal, 8)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	deps := slotDeps{
		procs:    resources.SystemProcs(),
		identify: moltenSlotIdentify,
		environ:  os.Environ(),
		getenv:   os.Getenv,
		stdin:    os.Stdin,
		stdout:   os.Stdout,
		stderr:   os.Stderr,
		notes:    WrappedStderr,
		signals:  signals,
		renew:    time.NewTicker(resources.SlotRenewEvery).C,
		// Asked when an interrupt arrives: a job moves between the foreground and the background.
		groupGotIt: func() bool { return resources.ForegroundGroupIsOurs(os.Stdin.Fd()) },
		pause: func(ctx context.Context, d time.Duration) {
			select {
			case <-time.After(d):
			case <-ctx.Done():
			}
		},
		reraise:  func(sig os.Signal) { resources.Reraise(sig) },
		freeDisk: moltenSlotFreeDisk,
		getwd:    os.Getwd,
	}
	if moltenSlotRpcErr != nil {
		deps.clientErr = moltenSlotRpcErr
		return deps
	}
	deps.client = rpcSlotClient{}
	return deps
}

// moltenSlotFreeDisk is the free space of the volume the working folder is on: the worktree's, where a build or a test run
// writes.
func moltenSlotFreeDisk() (int64, bool) {
	cwd, err := os.Getwd()
	if err != nil {
		return 0, false
	}
	volume, ok := resources.ReadVolume(cwd)
	return volume.Free, ok
}

func moltenSlotIdentify(opts resources.IdentifyOptions) resources.Holder {
	holder := resources.Identify(resources.SystemIdentity(moltenSlotCallingAgent, moltenSlotBranch, moltenSlotTicketOf), opts)
	if cwd, err := os.Getwd(); err == nil {
		holder.Dir = molten.ClaudeProjectKey(cwd)
	}
	return holder
}

func moltenSlotCallingAgent(table *proctree.Table, pid int32) (int32, bool) {
	found, ok := molten.FindCallingAgent(table, pid, moltenReadIdentityArgs)
	return found.Pid, ok
}

// moltenSlotBranch is the branch checked out in the folder cwd is in, read from git's files with no process.
func moltenSlotBranch(cwd string) string {
	root := molten.FindGitRoot(cwd)
	if root == "" {
		return ""
	}
	dirs, err := gitwatch.ReadDirs(root)
	if err != nil {
		return ""
	}
	return gitwatch.HeadBranch(dirs.GitDir)
}

func moltenSlotTicketOf(cwd string, branch string) int {
	root := molten.FindGitRoot(cwd)
	if root == "" {
		return 0
	}
	return ticketref.OfBranch(filepath.Clean(root), branch)
}
