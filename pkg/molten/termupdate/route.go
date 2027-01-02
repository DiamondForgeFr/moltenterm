// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"fmt"
	"log"
	"path/filepath"
	"reflect"
	"sort"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/convimage"
	"github.com/wavetermdev/waveterm/pkg/molten/keepawake"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/util/shellutil"
	"github.com/wavetermdev/waveterm/pkg/util/unixutil"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshrpc/wshclient"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// The windows reach Update terminal through a leaf of wavesrv's router answering plain command names, like the agent
// states (attention/agentroute.go); the outdated terminals are published on an event whenever the list changes.

const (
	// The list follows the agent states and the generation reports at once; the pass also catches shells that
	// started or ended.
	publishInterval = 15 * time.Second
	storeTimeout    = 5 * time.Second
	endedPoll       = 500 * time.Millisecond
	// An update waits for an agent to exit and a new shell to start.
	runTimeout       = time.Minute
	reportsQueueSize = 64
)

// Shell is how wavesrv's block controller replaces and types into a terminal; set by pkg/blockcontroller at init
// (this package cannot import it).
type Shell struct {
	Replace   func(ctx context.Context, blockId string, cwd string, notice string) error
	SendInput func(blockId string, data []byte) error
	// Attach makes sure the terminal can take input (see Env.Attach).
	Attach func(ctx context.Context, blockId string) error
}

var shellLock sync.Mutex
var shell Shell

func UseShell(s Shell) {
	shellLock.Lock()
	defer shellLock.Unlock()
	shell = s
}

func getShell() Shell {
	shellLock.Lock()
	defer shellLock.Unlock()
	return shell
}

// promptWatchers tells an update the moment a replaced shell shows its first prompt.
type promptWatchers struct {
	lock     sync.Mutex
	watchers map[string][]chan struct{}
}

func (p *promptWatchers) watch(blockId string) (<-chan struct{}, func()) {
	p.lock.Lock()
	defer p.lock.Unlock()
	ch := make(chan struct{}, 1)
	p.watchers[blockId] = append(p.watchers[blockId], ch)
	return ch, func() { p.release(blockId, ch) }
}

func (p *promptWatchers) release(blockId string, ch chan struct{}) {
	p.lock.Lock()
	defer p.lock.Unlock()
	list := p.watchers[blockId]
	for i, c := range list {
		if c == ch {
			p.watchers[blockId] = append(list[:i], list[i+1:]...)
			break
		}
	}
	if len(p.watchers[blockId]) == 0 {
		delete(p.watchers, blockId)
	}
}

func (p *promptWatchers) prompt(blockId string) {
	p.lock.Lock()
	defer p.lock.Unlock()
	for _, ch := range p.watchers[blockId] {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

type genReport struct {
	blockId string
	gen     int
	// at: when the mark was read, in output order with the agent states' command marks.
	at time.Time
}

// service is the running part: the publisher of the outdated terminals, the generation recorder and the updater.
type service struct {
	updater *Updater
	inputs  *inputWatch
	prompts *promptWatchers
	reports chan genReport
	poke    chan struct{}
	// images keeps the copies of the images of the messages written in the conversation views.
	images *convimage.Store

	lock    sync.Mutex
	last    []OutdatedTerminal
	version int64
	// toldLogin: how many terminals from an earlier login the last notification named (#1194).
	toldLogin int
}

func loadJob(ctx context.Context, blockId string) (*waveobj.Block, *waveobj.Job, error) {
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	if err != nil {
		return nil, nil, err
	}
	if block == nil || block.JobId == "" {
		return block, nil, nil
	}
	job, err := wstore.DBGet[*waveobj.Job](ctx, block.JobId)
	if err != nil {
		return block, nil, err
	}
	return block, job, nil
}

func makeService() *service {
	s := &service{
		prompts: &promptWatchers{watchers: map[string][]chan struct{}{}},
		reports: make(chan genReport, reportsQueueSize),
		poke:    make(chan struct{}, 1),
		inputs:  makeInputWatch(attention.AgentRun, attention.AgentStatesPrecise),
		images:  convimage.MakeStore(wavebase.GetWaveCachesDir()),
	}
	s.updater = MakeUpdater(Env{
		LoadJob:     loadJob,
		ReadTable:   proctree.Read,
		ReadArgs:    readProcessArgs,
		Cwd:         proctree.Cwd,
		Repository:  projectRepository,
		AgentRun:    attention.AgentRun,
		InputHeld:   attention.AgentInputHeld,
		FindSession: companion.FindResumeSession,
		SendInput: func(blockId string, data []byte) error {
			sendInput := getShell().SendInput
			if sendInput == nil {
				return fmt.Errorf("no terminal input")
			}
			return sendInput(blockId, data)
		},
		Attach: func(ctx context.Context, blockId string) error {
			attach := getShell().Attach
			if attach == nil {
				return nil
			}
			return attach(ctx, blockId)
		},
		EndRun: attention.EndAgentRun,
		Replace: func(ctx context.Context, blockId string, cwd string, notice string) error {
			replace := getShell().Replace
			if replace == nil {
				return fmt.Errorf("no shell restart")
			}
			return replace(ctx, blockId, cwd, notice)
		},
		WatchPrompt:  s.prompts.watch,
		InputState:   s.inputs.state,
		ExpectOwn:    s.inputs.expectOwn,
		WatchOwn:     s.inputs.watchOwn,
		NoHumanInput: s.inputs.noHumanInput,
		HumanTyped:   s.inputs.humanTyped,
		// A permission request of the agent that may be on its screen is the gate's own to know (keepawake/flight.go).
		RequestInFlight:   keepawake.RequestInFlight,
		RequestsFollowed:  keepawake.RequestsFollowed,
		PermissionHookRan: keepawake.PermissionHookRan,
		Integration:       attention.AgentIntegration,
		ConversationRest:  companion.ConversationRest,
		TranscriptLook:    companion.ConversationLook,
		ImagePath:         s.images.PathOf,
		ImagesSent:        s.images.MarkSent,
		ImageNumbers:      companion.ConversationImageNumbers,
		ImageProgress:     companion.ConversationImageProgress,
		SentMessages:      companion.ConversationSent,
		Placeholders: Placeholders{Base: s.inputs.placeholderBase, Watch: s.inputs.watchPlaceholders, Unknown: s.inputs.promptUnknown,
			Held: s.inputs.placeholdersHeld, Drawn: s.inputs.drawnPlaceholders},
		SessionCommands: sessionCommands,
		EffortLevels: func(agent string, model string) []string {
			return agentcontinuity.EffortLevels(agentEnv(), agent, model)
		},
		EffortKeysRemapped: func(agent string) bool {
			return agentcontinuity.EffortKeysRemapped(agentEnv(), agent)
		},
		ClearEffort:       attention.ClearAgentEffort,
		LeftRunning:       leftRunning,
		SettingsSetEditor: settingsSetEditor,
		PromptKeys:        s.inputs.promptKeys,
		PromptBecame:      s.inputs.promptBecame,
		IsPromptHelper:    isPromptHelper,
		KeepPrompt:        storePrompt,
		WhenEnded:         whenEnded,
		DraftDir:          filepath.Join(wavebase.GetWaveDataDir(), "molten", draftDirName),
		DraftChanged:      publishDraft,
	})
	s.inputs.onEmptied = s.updater.draftEmptied
	s.inputs.onSeenEmpty = s.updater.seenEmpty
	s.inputs.requestOpen = keepawake.RequestInFlight
	s.images.KeepDrafts(s.updater.drafts.images.has)
	return s
}

// publishDraft tells the windows that a draft changed. It says nothing of its text: any program of a terminal may hear it.
func publishDraft(change DraftChange) {
	scope := waveobj.MakeORef(waveobj.OType_Block, change.BlockId).String()
	wps.Broker.Publish(wps.WaveEvent{Event: ConversationDraftEvent, Scopes: []string{scope}, Data: change})
}

// blocksOf lists the terminals an event is about, by its scopes.
func blocksOf(event *wps.WaveEvent) (rtn []string) {
	for _, scope := range event.Scopes {
		if oref, err := waveobj.ParseORef(scope); err == nil && oref.OType == waveobj.OType_Block {
			rtn = append(rtn, oref.OID)
		}
	}
	return rtn
}

func terminalGone(blockId string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
	defer cancel()
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	return err == nil && block == nil
}

// readProcessArgs reads a process's executable and its arguments, blanks included: they tell a program that wrote over its
// arguments (agentlaunch.ReadStartFlags), and a reader that drops them would run into the environment.
func readProcessArgs(pid int32) (string, []string) {
	args, _ := proctree.ReadArgs(pid)
	return proctree.Exe(pid), args.Argv
}

func isPromptHelper(pid int32) bool {
	exe, argv := readProcessArgs(pid)
	return agenteditor.RunsHelper(filepath.Join(wavebase.GetWaveDataDir(), shellutil.WaveHomeBinDir), exe, argv)
}

func storePrompt(blockId string, kept keptPrompt) error {
	ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
	defer cancel()
	_, job, err := loadJob(ctx, blockId)
	if err != nil || job == nil {
		return err
	}
	return wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Job, job.OID), kept.meta(), false)
}

// whenEnded looks at one process, not at them all: a graphical editor may stay open for hours.
func whenEnded(pid int32, ended func()) {
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:termupdate:whenEnded", recover())
		}()
		for unixutil.IsPidRunning(int(pid)) {
			time.Sleep(endedPoll)
		}
		ended()
	}()
}

func leftRunning(blockId string) (commands int, services []string) {
	for _, c := range attention.BackgroundCommands(blockId) {
		if c.Service {
			services = append(services, c.Id)
		} else {
			commands++
		}
	}
	return commands, services
}

// observe runs on the terminal output path: it only queues.
func (s *service) observe(blockId string, mark attention.ShellMark) {
	switch mark.Kind {
	case attention.ShellMarkPrompt:
		s.prompts.prompt(blockId)
	case attention.ShellMarkGeneration:
		// Any program can print the mark: a generation this MoltenTerm does not have yet is not believed, or it would
		// hide the terminal from every later update.
		if mark.Gen > shellutil.MoltenShellGeneration {
			return
		}
		select {
		case s.reports <- genReport{blockId: blockId, gen: mark.Gen, at: time.Now()}:
		default:
		}
	}
}

// recordGeneration raises the job's reported generation; the same or a lower one (output replayed after a
// reconnect) changes nothing, so the time it was reached stays the first one.
func recordGeneration(ctx context.Context, r genReport) (bool, error) {
	_, job, err := loadJob(ctx, r.blockId)
	if err != nil || job == nil {
		return false, err
	}
	_, reported, _ := ShellGeneration(job)
	if r.gen <= reported {
		return false, nil
	}
	meta := waveobj.MetaMapType{ShellGenMetaKey: r.gen, ShellGenAtMetaKey: r.at.UnixMilli()}
	return true, wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Job, job.OID), meta, false)
}

func (s *service) recordLoop() {
	defer func() {
		panichandler.PanicHandler("molten:termupdate:record", recover())
	}()
	for r := range s.reports {
		ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
		changed, err := recordGeneration(ctx, r)
		cancel()
		if err != nil {
			log.Printf("molten: recording the shell generation of block %s: %v\n", r.blockId, err)
		}
		if changed {
			s.trigger()
		}
	}
}

func (s *service) trigger() {
	select {
	case s.poke <- struct{}{}:
	default:
	}
}

// Outdated lists the outdated terminals now.
func Outdated(ctx context.Context, current int, runOf func(string) (molten.AgentRunInfo, bool), integration integrationOf) ([]OutdatedTerminal, error) {
	jobs, err := wstore.DBGetAllObjsByType[*waveobj.Job](ctx, waveobj.OType_Job)
	if err != nil {
		return nil, err
	}
	rtn := []OutdatedTerminal{}
	for _, job := range jobs {
		run, hasRun := runOf(job.AttachedBlockId)
		// Only a candidate's block is read: once every terminal is current, a pass reads the jobs alone.
		if _, ok := Assess(job, false, run, hasRun, current, integration); !ok {
			continue
		}
		block, err := wstore.DBGet[*waveobj.Block](ctx, job.AttachedBlockId)
		if err != nil || block == nil || block.JobId != job.OID {
			continue
		}
		isCommand := block.Meta.GetString(waveobj.MetaKey_Cmd, "") != ""
		if t, ok := Assess(job, isCommand, run, hasRun, current, integration); ok {
			rtn = append(rtn, t)
		}
	}
	sort.Slice(rtn, func(i, j int) bool { return rtn[i].BlockId < rtn[j].BlockId })
	return rtn, nil
}

func (s *service) refresh() {
	ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
	defer cancel()
	list, err := Outdated(ctx, shellutil.MoltenShellGeneration, attention.AgentRun, attention.AgentIntegration)
	if err != nil {
		log.Printf("molten: listing outdated terminals: %v\n", err)
		return
	}
	s.lock.Lock()
	if reflect.DeepEqual(list, s.last) {
		s.lock.Unlock()
		return
	}
	s.last = list
	s.version++
	data := OutdatedData{Terminals: list, Version: s.version}
	s.lock.Unlock()
	wps.Broker.Publish(wps.WaveEvent{Event: Event, Data: data})
	s.tellPreviousLogin(ctx, list)
}

// tellPreviousLogin posts one notification when terminals from an earlier login appear, or more of them: their agents
// fail without saying why (no network), so the user is told rather than left to notice (#1194).
func (s *service) tellPreviousLogin(ctx context.Context, list []OutdatedTerminal) {
	count := s.swapToldLogin(PreviousLoginCount(list))
	if count == 0 {
		return
	}
	if err := attention.PublishNotification(ctx, PreviousLoginNotice(count)); err != nil {
		log.Printf("molten: telling the terminals from an earlier login: %v\n", err)
	}
}

// swapToldLogin records count and returns it when it is more than the last told, else 0.
func (s *service) swapToldLogin(count int) int {
	s.lock.Lock()
	defer s.lock.Unlock()
	told := s.toldLogin
	s.toldLogin = count
	if count <= told {
		return 0
	}
	return count
}

func (s *service) snapshot() OutdatedData {
	s.lock.Lock()
	defer s.lock.Unlock()
	return OutdatedData{Terminals: append([]OutdatedTerminal{}, s.last...), Version: s.version}
}

func (s *service) publishLoop() {
	defer func() {
		panichandler.PanicHandler("molten:termupdate:publish", recover())
	}()
	ticker := time.NewTicker(publishInterval)
	defer ticker.Stop()
	for {
		s.refresh()
		select {
		case <-ticker.C:
		case <-s.poke:
		}
	}
}

// route: every command acts on a terminal at a window's click. Typing into an agent, raising its permission mode,
// restarting or interrupting it is never a terminal's own call, so an agent cannot step itself or another one up (#662).
// A terminal only answers a key MoltenTerm pressed in it: its agent's editor says it was started (promptdesk.go, #3197).
func (s *service) route() localroute.Route {
	return localroute.Route{Id: Route, Policy: localroute.Policy{
		Default: localroute.AllowWindow,
		Commands: map[string]string{
			agenteditor.CallCommand:    localroute.AllowLocalTerminal,
			agenteditor.TextCommand:    localroute.AllowLocalTerminal,
			agenteditor.WrittenCommand: localroute.AllowLocalTerminal,
		},
	}, Handler: s.handle}
}

// handlePrompt answers the editor of the terminal's agent. The terminal is the one of the caller's own token and the process
// the one the system names, never what the caller says, and no error repeats what it sent.
func (s *service) handlePrompt(command string, caller localroute.Caller, data any) (any, error) {
	if caller.BlockId == "" {
		return nil, fmt.Errorf("no terminal")
	}
	errBad := fmt.Errorf("the request could not be read")
	switch command {
	case agenteditor.CallCommand:
		var req agenteditor.CallRequest
		if utilfn.ReUnmarshal(&req, data) != nil {
			return nil, errBad
		}
		return s.updater.promptCall(caller.BlockId, caller.Pid, req), nil
	case agenteditor.TextCommand:
		var req agenteditor.TextRequest
		if utilfn.ReUnmarshal(&req, data) != nil {
			return nil, errBad
		}
		return s.updater.prompts.text(caller.BlockId, caller.Pid, req), nil
	}
	var req agenteditor.WrittenRequest
	if utilfn.ReUnmarshal(&req, data) != nil {
		return nil, errBad
	}
	s.updater.prompts.written(caller.BlockId, caller.Pid, req)
	return nil, nil
}

func (s *service) handle(_ context.Context, command string, caller localroute.Caller, data any) (any, error) {
	switch command {
	case agenteditor.CallCommand, agenteditor.TextCommand, agenteditor.WrittenCommand:
		return s.handlePrompt(command, caller, data)
	case ListCommand:
		return s.snapshot(), nil
	case CheckCommand, RunCommand:
		var req Request
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if req.BlockId == "" {
			return nil, fmt.Errorf("no terminal given")
		}
		ctx, cancel := context.WithTimeout(context.Background(), runTimeout)
		defer cancel()
		if command == CheckCommand {
			return s.updater.Check(ctx, req), nil
		}
		out := s.updater.Run(ctx, req)
		s.trigger()
		return out, nil
	case AgentInputInfoCommand:
		var req AgentInputRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if req.BlockId == "" {
			return nil, fmt.Errorf("no terminal given")
		}
		return s.updater.AgentInputInfo(req.BlockId), nil
	case AgentInputCommand:
		var req AgentInputRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if req.BlockId == "" {
			return nil, fmt.Errorf("no terminal given")
		}
		ctx, cancel := context.WithTimeout(context.Background(), runTimeout)
		defer cancel()
		return s.updater.AgentInput(ctx, req), nil
	case ConversationSendCommand:
		var req ConversationRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if req.BlockId == "" {
			return nil, fmt.Errorf("no terminal given")
		}
		ctx, cancel := context.WithTimeout(context.Background(), runTimeout)
		defer cancel()
		res := s.updater.typeConversation(ctx, req)
		if res.Submitted && len(req.Images) > 0 {
			s.images.MarkSent(req.BlockId, req.Images)
		}
		return res, nil
	case ConversationImageStageCommand:
		var req ConversationImageRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		began := time.Now()
		res := s.images.Stage(req.BlockId, req.Data)
		if res.Result == convimage.StatusRefused {
			log.Printf("%s\n", refusedStageLine(res.Reason, len(req.Data), time.Since(began)))
		}
		return res, nil
	case ConversationImageDropCommand:
		var req ConversationImageRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		for _, id := range req.Ids {
			s.images.Drop(req.BlockId, id)
		}
		return nil, nil
	case ConversationImageReadCommand:
		var req ConversationImageRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		image, mime := s.images.Read(req.BlockId, req.Id)
		return ConversationImage{Mime: mime, Data: image}, nil
	case ConversationDraftCommand:
		var req DraftRequest
		if utilfn.ReUnmarshal(&req, data) != nil {
			return nil, fmt.Errorf("the request could not be read")
		}
		return s.updater.ConversationDraft(req)
	case ConversationPromptCommand:
		var req PromptSeen
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if req.BlockId == "" {
			return nil, fmt.Errorf("no terminal given")
		}
		if req.List != nil {
			answer, kept := s.inputs.agentListSeen(req)
			if kept {
				s.updater.agentListRead(req.BlockId)
			}
			return answer, nil
		}
		return s.inputs.promptSeen(req), nil
	case ConversationFilesCommand:
		var req ConversationFilesRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if req.BlockId == "" {
			return nil, fmt.Errorf("no terminal given")
		}
		ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
		defer cancel()
		return s.updater.ConversationFiles(ctx, req), nil
	case ConversationSlashCommand:
		var req ConversationSlashRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if req.BlockId == "" {
			return nil, fmt.Errorf("no terminal given")
		}
		ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
		defer cancel()
		return s.updater.ConversationSlash(ctx, req), nil
	case AgentRestartCommand:
		var req AgentRestartRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if req.BlockId == "" {
			return nil, fmt.Errorf("no terminal given")
		}
		ctx, cancel := context.WithTimeout(context.Background(), runTimeout)
		defer cancel()
		out := s.updater.RestartAgent(ctx, req)
		s.trigger()
		return out, nil
	}
	return nil, fmt.Errorf("unknown terminal update command %q", command)
}

// Start registers the route, follows the shells' marks and starts the publisher; wavesrv calls it once at startup,
// after the agent states (Mission Control's starters).
func Start() {
	s := makeService()
	attention.OnShellMark(s.observe)
	attention.OnTerminalInput(s.inputs.input)
	attention.OnTerminalOutput(s.inputs.output)
	if _, err := localroute.Register(wshutil.DefaultRouter, s.route()); err != nil {
		log.Printf("molten: terminal update route not started: %v\n", err)
		return
	}
	setRunningUpdater(s.updater)
	for blockId, onForeign := range keptOwnWatches() {
		s.inputs.watchOwn(blockId, onForeign)
	}
	go s.recordLoop()
	go s.publishLoop()
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:termupdate:imagesweep", recover())
		}()
		// The drafts come first: they name the copies to keep.
		s.updater.ResumeDrafts(terminalGone)
		s.images.Sweep()
		s.images.SweepLoop(nil, convimage.SweepEvery)
	}()
	rpcClient := wshclient.GetBareRpcClient()
	rpcClient.EventListener.On(wps.Event_BlockClose, func(event *wps.WaveEvent) {
		if blockId, ok := event.Data.(string); ok && blockId != "" {
			s.updater.drafts.forget(blockId)
			s.images.DropBlock(blockId)
		}
	})
	rpcClient.EventListener.On(molten.AgentStateEvent, func(event *wps.WaveEvent) {
		s.trigger()
		for _, blockId := range blocksOf(event) {
			s.updater.agentChanged(blockId)
		}
	})
	rpcClient.EventListener.On(wps.Event_BlockJobStatus, func(*wps.WaveEvent) { s.trigger() })
	for _, event := range []string{molten.AgentStateEvent, wps.Event_BlockJobStatus, wps.Event_BlockClose} {
		wshclient.EventSubCommand(rpcClient, wps.SubscriptionRequest{Event: event, AllScopes: true}, nil)
	}
}
