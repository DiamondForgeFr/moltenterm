// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	goproc "github.com/shirou/gopsutil/v4/process"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpreview"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"github.com/wavetermdev/waveterm/pkg/molten/subagentwork"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshrpc/wshclient"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// The windows, Electron main and the shims reach the keeper through a leaf of wavesrv's router answering plain command
// names, like the agent states (attention/agentroute.go): nothing is declared in pkg/wshrpc.
//
// Trust: any wsh client can publish an event under any name, so the molten:keepawake event is only a signal; the
// state is read back from this route, which answers MoltenTerm's windows and Electron main only. The coffee and the
// overrides are changed from a window; the shims report from a local terminal's own link, never through a remote
// connection's router link.

const (
	// The rules are applied this often while there is something to follow, and at once on an agent state, a shell
	// mark, a block's close, a workspace change or a new setting; the windows show the grace to the second.
	tickInterval  = 2 * time.Second
	pokeDebounce  = 200 * time.Millisecond
	storeTimeout  = 3 * time.Second
	locateTimeout = 2 * time.Second
	// Where a block is changes rarely (a pane moved to another tab): looked up again after this.
	locateCacheTtl = 30 * time.Second
	// A block that could not be found is not looked up again before this.
	locateMissTtl = 5 * time.Second
	// A workspace's name and existence, read for each coffee, are cached this long (a workspace change clears them).
	workspaceCacheTtl = 10 * time.Second
)

// Hooks are what other parts of wavesrv give the keeper; pkg/blockcontroller wires them (moltenterm_keepawake.go).
type Hooks struct {
	// CommandBlocks: the cmd blocks whose command runs now.
	CommandBlocks func() []string
	// ShellRunning: the block's shell process still runs.
	ShellRunning func(blockId string) bool
	// MissionWorkspaces: the workspaces whose linked project has a Mission Control run going.
	MissionWorkspaces func(ctx context.Context) []string
}

type service struct {
	keeper     *Keeper
	commands   *commandTracker
	locate     *ttlCache[BlockInfo]
	workspaces *ttlCache[workspaceEntry]
	poke       chan struct{}
	// The coffee approvals (approveroute.go): tab names of the agents' terminals, and the log file.
	tabs        *ttlCache[string]
	approvalLog *approvalLog
	// hooks: the agents whose PermissionRequest hook reached wavesrv (FR-SHELL-064).
	hooks hookRuns
	// gate holds the requests for the companion and keeps the sessions set to approve their own (gate.go, #2474).
	gate *Gate
	// gateWait: how long the hook's second call may last at most (maxGateWait); a test gives a short one.
	gateWait time.Duration
	// What the agent states know of a terminal's run: the launcher's report and the run itself; tests give fakes.
	integration func(blockId string) (molten.AgentIntegrationReport, bool)
	// configDirs: the folders the developer's settings give the agents' own settings (#3217); nil: none.
	configDirs func() []string
	// reportLost: the run has no report because MoltenTerm restarted since it started (#2663); nil: never.
	reportLost func(blockId string) bool
	agentRun   func(blockId string) (molten.AgentRunInfo, bool)
	// Tests run an approval's naming and logging in place, and give the names; nil: off the answer's path, from the store.
	runApproval func(fn func())
	namesOf     func(ctx context.Context, blockId string) (string, string, string)
	// now: the clock a request's arrival is read from; procs: the process table the request's agent is found in. Tests
	// give both.
	now   func() time.Time
	procs func() *proctree.Table
}

// lostReport tells, for a run with no report, whether MoltenTerm's restart lost it.
func (s *service) lostReport(blockId string, hasReport bool) bool {
	return !hasReport && s.reportLost != nil && s.reportLost(blockId)
}

func (s *service) clock() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

func readProcs() *proctree.Table {
	table, err := proctree.Read()
	if err != nil {
		return nil
	}
	return table
}

type workspaceEntry struct {
	name   string
	exists bool
}

type ttlEntry[T any] struct {
	value   T
	found   bool
	expires time.Time
}

// ttlCache keeps lookups for a while, misses included (shorter), and drops expired entries on sweep.
type ttlCache[T any] struct {
	lock    sync.Mutex
	entries map[string]ttlEntry[T]
}

func makeTtlCache[T any]() *ttlCache[T] {
	return &ttlCache[T]{entries: map[string]ttlEntry[T]{}}
}

// get returns the value, whether it was found, and whether the cache knew.
func (c *ttlCache[T]) get(key string, now time.Time) (T, bool, bool) {
	c.lock.Lock()
	defer c.lock.Unlock()
	e, ok := c.entries[key]
	if !ok || now.After(e.expires) {
		var zero T
		return zero, false, false
	}
	return e.value, e.found, true
}

func (c *ttlCache[T]) put(key string, value T, found bool, expires time.Time) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.entries[key] = ttlEntry[T]{value: value, found: found, expires: expires}
}

func (c *ttlCache[T]) forget(key string) {
	c.lock.Lock()
	defer c.lock.Unlock()
	delete(c.entries, key)
}

func (c *ttlCache[T]) clear() {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.entries = map[string]ttlEntry[T]{}
}

func (c *ttlCache[T]) sweep(now time.Time) {
	c.lock.Lock()
	defer c.lock.Unlock()
	for key, e := range c.entries {
		if now.After(e.expires) {
			delete(c.entries, key)
		}
	}
}

func isLocalConn(conn string) bool {
	return conn == "" || conn == "local" || strings.HasPrefix(conn, "local:") || strings.HasPrefix(conn, "wsl://")
}

func (s *service) locateBlock(ctx context.Context, blockId string) (BlockInfo, bool) {
	now := time.Now()
	if info, found, known := s.locate.get(blockId, now); known {
		return info, found
	}
	info, found := readBlockInfo(ctx, blockId)
	if !found {
		s.locate.put(blockId, BlockInfo{}, false, now.Add(locateMissTtl))
		return BlockInfo{}, false
	}
	s.locate.put(blockId, info, true, now.Add(locateCacheTtl))
	return info, true
}

func readBlockInfo(ctx context.Context, blockId string) (BlockInfo, bool) {
	ctx, cancel := context.WithTimeout(ctx, locateTimeout)
	defer cancel()
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	if err != nil || block == nil {
		return BlockInfo{}, false
	}
	tabId, err := wstore.DBFindTabForBlockId(ctx, blockId)
	if err != nil {
		return BlockInfo{}, false
	}
	wsId, err := wstore.DBFindWorkspaceForTabId(ctx, tabId)
	if err != nil {
		return BlockInfo{}, false
	}
	return blockInfoOf(block, wsId), true
}

func blockInfoOf(block *waveobj.Block, wsId string) BlockInfo {
	return BlockInfo{
		WorkspaceId: wsId,
		Remote:      !isLocalConn(block.Meta.GetString(waveobj.MetaKey_Connection, "")),
		Cmd:         block.Meta.GetString(waveobj.MetaKey_Cmd, ""),
		Review:      block.Meta[mcpreview.SessionMetaKey] != nil,
		Own:         molten.AsksTheDeveloper(block.Meta),
	}
}

func (s *service) workspaceName(ctx context.Context, wsId string) (string, bool) {
	now := time.Now()
	if e, _, known := s.workspaces.get(wsId, now); known {
		return e.name, e.exists
	}
	ctx, cancel := context.WithTimeout(ctx, storeTimeout)
	defer cancel()
	ws, err := wstore.DBGet[*waveobj.Workspace](ctx, wsId)
	if err != nil {
		// Unknown is not deleted: the coffee stays, and the next pass asks again.
		return "", true
	}
	entry := workspaceEntry{exists: ws != nil}
	if ws != nil {
		entry.name = ws.Name
	}
	s.workspaces.put(wsId, entry, true, now.Add(workspaceCacheTtl))
	return entry.name, entry.exists
}

func (s *service) locateNames(ctx context.Context, blockId string) (string, string, string) {
	ctx, cancel := context.WithTimeout(ctx, locateTimeout)
	defer cancel()
	tabId, err := wstore.DBFindTabForBlockId(ctx, blockId)
	if err != nil {
		return "", "", ""
	}
	tabName := ""
	if tab, err := wstore.DBGet[*waveobj.Tab](ctx, tabId); err == nil && tab != nil {
		tabName = tab.Name
	}
	wsId, err := wstore.DBFindWorkspaceForTabId(ctx, tabId)
	if err != nil {
		return "", "", tabName
	}
	name, _ := s.workspaceName(ctx, wsId)
	return wsId, name, tabName
}

func processAlive(pid int32) bool {
	if pid <= 0 {
		return false
	}
	alive, err := goproc.PidExists(pid)
	return err != nil || alive
}

func terminateProcess(pid int32) error {
	if pid <= 0 {
		return fmt.Errorf("no process given")
	}
	p, err := goproc.NewProcess(pid)
	if err != nil {
		return err
	}
	return p.Terminate()
}

func processName(pid int32) string {
	p, err := goproc.NewProcess(pid)
	if err != nil {
		return ""
	}
	name, err := p.Name()
	if err != nil {
		return ""
	}
	return name
}

func currentConfig() Config {
	return ConfigFromSettings(wconfig.GetWatcher().GetFullConfig().Settings)
}

// eventSignal is all the event carries: readers ask the route for the state.
type eventSignal struct {
	Version int64 `json:"version"`
}

func publishState(state State) {
	wps.Broker.Publish(wps.WaveEvent{Event: Event, Data: eventSignal{Version: state.Version}})
}

func notify(input molten.NotificationInput) {
	goSafe("molten:keepawake:notify", func() {
		ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
		defer cancel()
		if err := attention.PublishNotification(ctx, input); err != nil {
			log.Printf("molten: keep-awake notification: %v\n", err)
		}
	})
}

func goSafe(name string, fn func()) {
	go func() {
		defer func() {
			panichandler.PanicHandler(name, recover())
		}()
		fn()
	}()
}

func makeService(hooks Hooks) *service {
	s := &service{
		commands:   makeCommandTracker(),
		locate:     makeTtlCache[BlockInfo](),
		workspaces: makeTtlCache[workspaceEntry](),
		poke:       make(chan struct{}, 1),
		tabs:       makeTtlCache[string](),
		gateWait:   maxGateWait,

		integration: attention.AgentIntegration,
		reportLost:  attention.AgentReportLost,
		agentRun:    attention.AgentRun,
		configDirs: func() []string {
			return settingsConfigDirs(wconfig.GetWatcher().GetFullConfig().Settings)
		},
	}
	s.procs = readProcs
	gateEnv := GateEnv{
		Publish: publishGate, Moved: s.agentMoved, RunOf: s.runOf, AgentRun: s.agentRun, Approved: s.logHeldApproval,
		Resumed: attention.AnsweredInWindow, Open: attention.SetOpenRequests, SubagentOver: subagentwork.Default.OverAt,
	}
	if dataDir := wavebase.GetWaveDataDir(); dataDir != "" {
		s.approvalLog = makeApprovalLog(dataDir)
		always := makeAlwaysStore(dataDir)
		gateEnv.LoadAlways, gateEnv.SaveAlways = always.load, always.save
	}
	s.gate = MakeGate(gateEnv)
	s.followAnswers()
	sources := WorkSources{
		Agents:            attention.AgentRuns,
		Commands:          s.commands.snapshot,
		CommandBlocks:     hooks.CommandBlocks,
		ShellRunning:      hooks.ShellRunning,
		Locate:            s.locateBlock,
		MissionWorkspaces: hooks.MissionWorkspaces,
		BusyTrees:         makeBusyTracker(sampleTrees, time.Now).Busy,
		Rules:             func() WorkRules { return currentConfig().Work },
	}
	s.keeper = MakeKeeper(Env{
		Now:          time.Now,
		Config:       currentConfig,
		Work:         func(ctx context.Context) Work { return ComputeWork(ctx, sources) },
		Workspace:    s.workspaceName,
		LocateNames:  s.locateNames,
		Notify:       notify,
		Publish:      publishState,
		ProcessAlive: processAlive,
		ProcessName:  processName,
		Terminate:    terminateProcess,
		Async:        func(fn func()) { goSafe("molten:keepawake:shim", fn) },
		Sessions:     s.sessions,
		LogApproval:  s.logApproval,
	})
	return s
}

func (s *service) trigger() {
	select {
	case s.poke <- struct{}{}:
	default:
	}
}

// triggerIfActive: what runs in the terminals matters only while something follows it.
func (s *service) triggerIfActive() {
	if s.keeper.Active() {
		s.trigger()
	}
}

func (s *service) loop() {
	defer func() {
		panichandler.PanicHandler("molten:keepawake:loop", recover())
	}()
	ticker := time.NewTicker(tickInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			if !s.keeper.Active() {
				continue
			}
		case <-s.poke:
			time.Sleep(pokeDebounce)
		}
		now := time.Now()
		s.locate.sweep(now)
		s.workspaces.sweep(now)
		s.tabs.sweep(now)
		ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
		s.keeper.Evaluate(ctx)
		cancel()
	}
}

func (s *service) observeMark(blockId string, mark attention.ShellMark) {
	switch mark.Kind {
	case attention.ShellMarkCommand, attention.ShellMarkDone, attention.ShellMarkPrompt:
		s.commands.observe(blockId, mark.Kind, mark.Cmd)
		s.triggerIfActive()
	}
}

func (s *service) blockClosed(event *wps.WaveEvent) {
	blockId, ok := event.Data.(string)
	if !ok || blockId == "" {
		return
	}
	s.commands.forget(blockId)
	s.locate.forget(blockId)
	s.tabs.forget(blockId)
	s.keeper.ForgetBlock(blockId)
	s.gate.ForgetBlock(blockId)
	s.triggerIfActive()
}

type routeLink struct {
	s *service
}

// route: the state names the terminals' command lines, for MoltenTerm's windows and Electron main only; the coffee
// and the overrides are the user's own click in a window (`molten awake --until-work-ends --workspace`, FR-SHELL-024,
// will be the coffee's command path). The shims and the coffee approvals (FR-SHELL-063) come from a local terminal's
// own link: a remote host's sleep is not this computer's (DS-SHELL-024), and a remote agent is never approved here.
func (l *routeLink) route() localroute.Route {
	return localroute.Route{
		Id: Route,
		Policy: localroute.Policy{
			Default: localroute.AllowWindow,
			Commands: map[string]string{
				StateCommand:          localroute.AllowUi,
				ShimCommand:           localroute.AllowLocalTerminal,
				PermissionCommand:     localroute.AllowLocalTerminal,
				PermissionWaitCommand: localroute.AllowLocalTerminal,
			},
			Refusals: map[string]string{
				StateCommand:          "the keep-awake state is read by MoltenTerm's windows",
				CoffeeCommand:         "a coffee is turned on or off from a MoltenTerm window",
				OverrideCommand:       "a session's keep-awake choice is set from a MoltenTerm window",
				StopCommand:           "a terminal's keep-awake is stopped from a MoltenTerm window",
				ShimCommand:           "the sleep shims report from a local MoltenTerm terminal",
				PermissionCommand:     "permission requests come from a local MoltenTerm terminal",
				PermissionWaitCommand: "permission requests come from a local MoltenTerm terminal",
			},
		},
		Handler: l.handle,
		// A hook that ended awaits nothing: its request goes (gate.go, #3203).
		EndWithCaller: map[string]bool{PermissionWaitCommand: true},
	}
}

func (l *routeLink) handle(ctx context.Context, command string, caller localroute.Caller, data any) (any, error) {
	if command == PermissionCommand {
		var req PermissionRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		// A terminal speaks for its own block only (#2257): its token names it, whatever the request says.
		if caller.BlockId != "" && req.BlockId != caller.BlockId {
			return PermissionAnswer{}, nil
		}
		req.FromBlock = caller.BlockId != ""
		req.Arrived = l.s.clock()
		// Brokk's own session may wait for the developer's answer (its HoldMs, bounded where it is asked); everything
		// else is answered within the store's time, a request held for the companion only said to be, for the hook to
		// await in a second call.
		return l.s.permission(ctx, req), nil
	}
	if command == PermissionWaitCommand {
		var wait PermissionWait
		if err := utilfn.ReUnmarshal(&wait, data); err != nil {
			return nil, err
		}
		// A terminal awaits its own block's request only, as it asks for it.
		if caller.BlockId == "" || wait.BlockId != caller.BlockId {
			return PermissionAnswer{}, nil
		}
		if l.s.gate == nil {
			return PermissionAnswer{}, nil
		}
		ctx, cancel := context.WithTimeout(ctx, l.s.gateWait)
		defer cancel()
		return l.s.gate.Wait(ctx, wait.Id, wait.BlockId), nil
	}
	ctx, cancel := context.WithTimeout(ctx, storeTimeout)
	defer cancel()
	switch command {
	case StateCommand:
		return l.s.keeper.State(), nil
	case CoffeeCommand:
		var req CoffeeRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.s.keeper.SetCoffee(ctx, req.WorkspaceId, req.On)
	case OverrideCommand:
		var req OverrideRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.s.keeper.SetOverride(ctx, req)
	case StopCommand:
		var req StopRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.s.keeper.StopBlock(ctx, req)
	case ShimCommand:
		var req ShimRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.s.keeper.Shim(ctx, req)
	}
	return nil, fmt.Errorf("unknown keep-awake command %q", command)
}

// MaxPermissionHold bounds how long a request of Brokk's own session may wait in wavesrv for the developer (#2257).
const MaxPermissionHold = 10 * time.Minute

// maxGateWait bounds the hook's second call, whatever became of the request it awaits: the longest budget a hook gets. The
// request's own deadline comes before it.
const maxGateWait = molten.ClaudeHeldPermissionHookTimeout * time.Second

func permissionTimeout(req PermissionRequest) time.Duration {
	hold := time.Duration(req.HoldMs) * time.Millisecond
	if hold <= storeTimeout {
		return storeTimeout
	}
	return min(hold, MaxPermissionHold)
}

// followAnswers has the gate look at a terminal's requests as soon as something that may end one is noted (#3203): a tool
// that ends in a turn that works on changes no state, so no event says it.
func (s *service) followAnswers() {
	attention.SetAnswerListener(s.gate.SettleBlock)
}

var startOnce sync.Once

// Start registers the route, follows the shells' marks, closed blocks, agent states, workspaces and the settings,
// and applies the rules; wavesrv calls it once at startup (Mission Control's starters).
func Start(hooks Hooks) {
	startOnce.Do(func() {
		s := makeService(hooks)
		activeGate.Store(s.gate)
		activeService.Store(s)
		attention.OnShellMark(s.observeMark)
		if _, err := localroute.Register(wshutil.DefaultRouter, (&routeLink{s: s}).route()); err != nil {
			log.Printf("molten: keep-awake route not started: %v\n", err)
			return
		}
		if _, err := localroute.Register(wshutil.DefaultRouter, (&gateLink{s: s}).route()); err != nil {
			log.Printf("molten: permission gate route not started: %v\n", err)
		}
		go s.loop()
		rpcClient := wshclient.GetBareRpcClient()
		rpcClient.EventListener.On(wps.Event_BlockClose, s.blockClosed)
		rpcClient.EventListener.On(molten.AgentStateEvent, func(*wps.WaveEvent) {
			goSafe("molten:keepawake:settle", s.gate.Settle)
			s.triggerIfActive()
		})
		rpcClient.EventListener.On(wps.Event_WorkspaceUpdate, func(*wps.WaveEvent) {
			s.workspaces.clear()
			s.triggerIfActive()
		})
		rpcClient.EventListener.On(wps.Event_Config, func(*wps.WaveEvent) { s.trigger() })
		for _, event := range []string{wps.Event_BlockClose, molten.AgentStateEvent, wps.Event_WorkspaceUpdate, wps.Event_Config} {
			wshclient.EventSubCommand(rpcClient, wps.SubscriptionRequest{Event: event, AllScopes: true}, nil)
		}
		s.trigger()
	})
}
