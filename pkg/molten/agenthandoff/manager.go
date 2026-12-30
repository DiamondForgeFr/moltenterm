// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthandoff

import (
	"context"
	"errors"
	"fmt"
	"log"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchain"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

const (
	// The sender does not wait for the developer's answer to the first send between two agents: its call returns
	// pending at once, the request stays open until the developer answers, and the outcome is typed in the sender's
	// terminal (#790, #1926). An agent blocked on the answer could not tell a slow developer from a hang.
	DefaultApprovalTimeout = 0
	// A queued handoff waits this long for its receiver's idle prompt.
	DefaultQueueTimeout = time.Hour
	DefaultQueuePoll    = time.Second
	// A queued request that can say whether it still applies (AppRequest.Applies) is asked this often while it waits,
	// and each time for at most appliesTimeout.
	DefaultAppliesEvery = time.Minute
	appliesTimeout      = 30 * time.Second
	// After a delivery, the next one for the same receiver waits for this turn to start.
	afterDeliveryPause = 3 * time.Second
	// The MCP server asks for the agent's own name at its start, maybe before MoltenTerm sees the agent.
	nameWait     = 2 * time.Second
	nameWaitPoll = 100 * time.Millisecond

	logPrefix = "molten agent handoff:"

	errNotInMoltenTerm = "Not running in a MoltenTerm terminal"
	errRemote          = "Handoffs between agents work in local terminals only, not over SSH or WSL"
	errNotUi           = "only a MoltenTerm window can answer a handoff request"
	errDismissed       = "The developer did not allow this handoff: nothing was sent."

	// A late answer and its delivery run apart from the window's answer call, which returns at once.
	lateDeliveryTimeout = 30 * time.Second
	// What MoltenTerm types in the sender's terminal starts with this, so the agent tells it from the developer's words.
	receiptPrefix = "[MoltenTerm]"
)

// Location is where a pane is now.
type Location struct {
	WorkspaceId   string
	WorkspaceName string
	TabId         string
	TabName       string
	// Folder: the pane's current folder; ProjectDir: the workspace's project when the folder is in it, else the
	// folder's git root, else the folder.
	Folder     string
	ProjectDir string
	Local      bool
}

// TypeResult is what typing the prompt did. Retry: the receiver could not take it now (busy, another program in the
// foreground), try again later.
type TypeResult struct {
	Sent      bool
	Submitted bool
	Retry     bool
	Message   string
	// MessageText: Message's code (the typing path's, pkg/molten/termupdate), worded in the windows' notices (#1129).
	MessageText *uimsg.Text
}

// Env is what the handoffs need from wavesrv; tests replace it.
type Env interface {
	VerifyToken(token string) (string, error)
	Runs() []molten.AgentRunInfo
	Run(blockId string) (molten.AgentRunInfo, bool)
	Locate(ctx context.Context, blockId string) (Location, error)
	TypePrompt(ctx context.Context, blockId string, line string) TypeResult
	BrowserPage(ctx context.Context, blockId string, tabId int64) (url string, title string, ok bool)
	Notify(input molten.NotificationInput)
	ResolveNotification(key string)
	DataDir() string
	// RecordHandoff keeps on the receiver's terminal the first terminal that handed it work, which the Sessions table
	// nests it under (FR-SHELL-058, #933).
	RecordHandoff(ctx context.Context, fromBlockId string, toBlockId string)
	// SettleStop settles the stop MoltenTerm holds on a terminal (#1876): one of molten.AgentSettleDone, AgentSettleNone
	// and AgentSettleOwnPrompt. by is the settler's first name.
	SettleStop(blockId string, by string, note string) string
	// NameLocks lists the first names locked for a project, in the order they were locked (FR-CONT-014, #2324).
	NameLocks() []molten.AgentNameLock
}

// pendingAnswer is a request waiting for the developer. late: the sender stopped waiting, so the answer, whenever it
// comes, is carried out by Answer itself and its outcome typed in the sender's terminal.
type pendingAnswer struct {
	pair     string
	answer   chan string
	late     bool
	notifKey string
	from     Party
	to       Party
	brief    Brief
	asked    time.Time
}

type delivery struct {
	from      Party
	to        Party
	line      string
	briefPath string
	queuedAt  time.Time
	// brief: what the sender asked, for the note of the stop it settles (#1876); empty for MoltenTerm's own requests.
	brief Brief
	// receipt: MoltenTerm's own line to the sender of a late answer; failing to type it is only logged.
	receipt bool
	// MoltenTerm's own request (#2145, AppRequest): its task key, whether it still applies, the action that sends it
	// again. checkedAt is read and written by the receiver's queue loop only.
	key       string
	applies   func(ctx context.Context) bool
	resend    *molten.NotificationAction
	checkedAt time.Time
	// about: what the Conversation view says of the line (about.go).
	about agentrequest.Request
}

type Manager struct {
	env  Env
	now  func() time.Time
	logf func(format string, args ...any)

	approvalTimeout time.Duration
	queueTimeout    time.Duration
	queuePoll       time.Duration
	appliesEvery    time.Duration
	sleep           func(time.Duration)
	// pendingChanged tells the windows the requests waiting for the developer changed (PendingEvent); outside the lock.
	pendingChanged func()
	// chain keeps which agents each lead handed work to (FR-REV-035); chainChanged tells the windows a link was added.
	// nil chain: no link is kept (the tests that do not look at it).
	chain        *agentchain.Registry
	chainChanged func()

	lock sync.Mutex
	// pairs: always or block, for a pair of panes, until MoltenTerm restarts (NFR-CONT-005).
	pairs   map[string]string
	pending map[string]*pendingAnswer
	// queues: the handoffs waiting for a receiver's idle prompt, oldest first; a receiver with a queue has one loop.
	queues map[string][]*delivery
	// typedWatch: the receivers whose typed notice waits for their prompt to be submitted, one watch each (#1938).
	typedWatch map[string]bool
	// history: the handoffs passed on since MoltenTerm started, oldest first, at most maxHistory (FR-SHELL-084).
	history []HistoryEntry
}

func MakeManager(env Env) *Manager {
	return &Manager{
		env:             env,
		now:             time.Now,
		logf:            log.Printf,
		approvalTimeout: DefaultApprovalTimeout,
		queueTimeout:    DefaultQueueTimeout,
		queuePoll:       DefaultQueuePoll,
		appliesEvery:    DefaultAppliesEvery,
		sleep:           time.Sleep,
		pendingChanged:  func() {},
		pairs:           map[string]string{},
		pending:         map[string]*pendingAnswer{},
		queues:          map[string][]*delivery{},
		typedWatch:      map[string]bool{},
	}
}

// foldName compares first names without case or accents: "jerome" finds Jérôme.
func foldName(name string) string {
	name = strings.ToLower(strings.TrimSpace(name))
	return strings.Map(func(r rune) rune {
		switch r {
		case 'à', 'â', 'ä', 'á', 'ã':
			return 'a'
		case 'é', 'è', 'ê', 'ë':
			return 'e'
		case 'î', 'ï', 'í', 'ì':
			return 'i'
		case 'ô', 'ö', 'ó', 'ò', 'õ':
			return 'o'
		case 'ù', 'û', 'ü', 'ú':
			return 'u'
		case 'ç':
			return 'c'
		case 'ÿ':
			return 'y'
		case 'ñ':
			return 'n'
		}
		return r
	}, name)
}

// capitalize starts a sentence that may begin with "a terminal".
func capitalize(text string) string {
	for i, r := range text {
		return string(unicode.ToUpper(r)) + text[i+utf8.RuneLen(r):]
	}
	return text
}

func pairKey(a string, b string) string {
	if a > b {
		a, b = b, a
	}
	return a + "|" + b
}

func isUiSource(source string) bool {
	return strings.HasPrefix(source, "tab:") || source == "electron"
}

// sender verifies the token and returns its pane, which must be a local terminal.
func (m *Manager) sender(ctx context.Context, token string) (string, Location, error) {
	if token == "" {
		return "", Location{}, errors.New(errNotInMoltenTerm)
	}
	blockId, err := m.env.VerifyToken(token)
	if err != nil || blockId == "" {
		return "", Location{}, errors.New(errNotInMoltenTerm)
	}
	loc, err := m.env.Locate(ctx, blockId)
	if err != nil {
		return "", Location{}, errors.New(errNotInMoltenTerm)
	}
	if !loc.Local {
		return "", Location{}, errors.New(errRemote)
	}
	return blockId, loc, nil
}

func projectName(dir string) string {
	if dir == "" {
		return ""
	}
	base := dir[strings.LastIndexAny(dir, `/\`)+1:]
	if base == "" {
		return dir
	}
	return base
}

func (m *Manager) party(blockId string, run molten.AgentRunInfo, hasRun bool, loc Location) Party {
	p := Party{
		BlockId:    blockId,
		Project:    projectName(loc.ProjectDir),
		ProjectDir: loc.ProjectDir,
		Folder:     loc.Folder,
		Workspace:  loc.WorkspaceName,
		Tab:        loc.TabName,
	}
	p.WorkspaceId = loc.WorkspaceId
	p.TabId = loc.TabId
	if hasRun && run.Running {
		p.FirstName = run.FirstName
		p.Agent = run.Agent
		p.AgentName = molten.AgentDisplayName(run.Agent)
	}
	return p
}

func entryOf(p Party, state string) AgentEntry {
	return AgentEntry{
		FirstName:  p.FirstName,
		Agent:      p.Agent,
		AgentName:  p.AgentName,
		State:      state,
		Project:    p.Project,
		ProjectDir: p.ProjectDir,
		Folder:     p.Folder,
		Workspace:  p.Workspace,
		Tab:        p.Tab,
	}
}

// waitRun gives the pane's agent run, waiting a little for it to be seen with its first name when asked.
func (m *Manager) waitRun(blockId string, wait bool) (molten.AgentRunInfo, bool) {
	deadline := m.now().Add(nameWait)
	for {
		run, ok := m.env.Run(blockId)
		if (ok && run.Running && run.FirstName != "") || !wait || !m.now().Before(deadline) {
			return run, ok && run.Running
		}
		m.sleep(nameWaitPoll)
	}
}

// activeParties: the local agents with a first name, each with where it is.
func (m *Manager) activeParties(ctx context.Context) []activeAgent {
	var rtn []activeAgent
	for _, run := range m.env.Runs() {
		if !run.Running || run.FirstName == "" {
			continue
		}
		loc, err := m.env.Locate(ctx, run.BlockId)
		if err != nil || !loc.Local {
			continue
		}
		e := activeAgent{AgentEntry: entryOf(m.party(run.BlockId, run, true, loc), run.State), blockId: run.BlockId}
		e.Model, e.ModelName, e.Effort = run.Settings.Model, run.Settings.ModelName, run.Settings.Effort
		if run.Settings.Provider != "" {
			e.Provider, e.ProviderName = run.Settings.Provider, molten.KnownProviderName(run.Settings.Provider)
		}
		rtn = append(rtn, e)
	}
	sort.Slice(rtn, func(i, j int) bool {
		a, b := rtn[i], rtn[j]
		if a.Workspace != b.Workspace {
			return a.Workspace < b.Workspace
		}
		if a.Tab != b.Tab {
			return a.Tab < b.Tab
		}
		return foldName(a.FirstName) < foldName(b.FirstName)
	})
	return rtn
}

// List returns the active agents the caller may address, itself marked.
func (m *Manager) List(ctx context.Context, req ListRequest) (ListResult, error) {
	blockId, _, err := m.sender(ctx, req.Token)
	if err != nil {
		return ListResult{}, err
	}
	m.waitRun(blockId, req.WaitName)
	rtn := ListResult{Agents: []AgentEntry{}}
	for _, e := range m.activeParties(ctx) {
		entry := e.AgentEntry
		if e.blockId == blockId {
			entry.You = true
			you := entry
			rtn.You = &you
		}
		rtn.Agents = append(rtn.Agents, entry)
	}
	if rtn.You != nil {
		rtn.Caller = m.callerOf(blockId, req.Folder, rtn.You.Folder)
	}
	rtn.Locked = m.lockedNotRunning()
	return rtn, nil
}

// lockedNotRunning: the first names locked for a project that no running agent holds, in the order they were locked
// (FR-CONT-014, #2324). A sender sees why a hand-off to such a name cannot be delivered; nothing starts the agent.
func (m *Manager) lockedNotRunning() []LockedEntry {
	held := map[string]bool{}
	for _, run := range m.env.Runs() {
		if run.Running && run.FirstName != "" {
			held[foldName(run.FirstName)] = true
		}
	}
	var rtn []LockedEntry
	for _, l := range m.env.NameLocks() {
		if held[foldName(l.Name)] {
			continue
		}
		rtn = append(rtn, LockedEntry{FirstName: l.Name, Project: projectName(l.Project), ProjectDir: l.Project})
	}
	return rtn
}

// lockedRefusal is the answer to a hand-off to a locked name no agent holds, "" for any other name.
func (m *Manager) lockedRefusal(name string) string {
	for _, l := range m.lockedNotRunning() {
		if foldName(l.FirstName) == foldName(name) {
			return fmt.Sprintf("%s is locked for project %s and no agent holds that name now (not running): nothing was sent. MoltenTerm "+
				"does not start an agent for a hand-off: ask the developer to start one in that project, then send again.", l.FirstName, orDash(l.Project))
		}
	}
	return ""
}

func activeNames(entries []activeAgent, except string) string {
	var names []string
	for _, e := range entries {
		if e.blockId == except {
			continue
		}
		names = append(names, fmt.Sprintf("%s (%s, %s)", e.FirstName, e.AgentName, orDash(e.Project)))
	}
	if len(names) == 0 {
		return "no other agent is active"
	}
	return "active agents: " + strings.Join(names, ", ")
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

// resolve finds the active agent holding the name: exactly first, then without case or accents.
func resolve(entries []activeAgent, name string) (activeAgent, bool) {
	want := strings.TrimSpace(name)
	for _, e := range entries {
		if strings.EqualFold(e.FirstName, want) {
			return e, true
		}
	}
	var found []activeAgent
	for _, e := range entries {
		if foldName(e.FirstName) == foldName(want) {
			found = append(found, e)
		}
	}
	if len(found) == 1 {
		return found[0], true
	}
	return activeAgent{}, false
}

// Send hands the brief to the agent named To (FR-CONT-015). Every refusal is logged: an agent's reply that never
// arrives must leave a trace when it reached wavesrv (#985).
func (m *Manager) Send(ctx context.Context, req SendRequest) (SendResult, error) {
	from := "a terminal without a valid token"
	rtn, err := m.send(ctx, req, &from)
	if err != nil {
		m.logf("%s from=%q to=%q refused: %v\n", logPrefix, from, cleanLine(req.To), err)
	}
	return rtn, err
}

func (m *Manager) send(ctx context.Context, req SendRequest, fromName *string) (SendResult, error) {
	senderId, senderLoc, err := m.sender(ctx, req.Token)
	if err != nil {
		return SendResult{}, err
	}
	senderRun, senderHasRun := m.waitRun(senderId, false)
	from := m.party(senderId, senderRun, senderHasRun, senderLoc)
	*fromName = from.callName()
	brief, err := cleanBrief(req.Brief, senderLoc.Folder)
	if err != nil {
		return SendResult{}, err
	}
	name := cleanLine(req.To)
	if name == "" {
		return SendResult{}, errors.New("name the agent to send to (its first name, see list_agents)")
	}
	active := m.activeParties(ctx)
	target, ok := resolve(active, name)
	if !ok {
		if refusal := m.lockedRefusal(name); refusal != "" {
			return SendResult{}, errors.New(refusal)
		}
		return SendResult{}, fmt.Errorf("No active agent is named %q: %s. A subagent has no first name and cannot be addressed.", name, activeNames(active, senderId))
	}
	if target.blockId == senderId {
		return SendResult{}, fmt.Errorf("%s is you: name another agent (%s)", target.FirstName, activeNames(active, senderId))
	}
	targetLoc, err := m.env.Locate(ctx, target.blockId)
	if err != nil {
		return SendResult{}, fmt.Errorf("%s's terminal could not be found", target.FirstName)
	}
	targetRun, _ := m.env.Run(target.blockId)
	to := m.party(target.blockId, targetRun, true, targetLoc)
	// The steps of a handoff are logged without the brief's words (#1926).
	m.logf("%s from=%q to=%q requested files=%d links=%d\n", logPrefix, from.callName(), to.callName(), len(brief.Files), len(brief.Links))
	if err := m.resolveBrowserLinks(ctx, senderId, &brief); err != nil {
		return SendResult{}, err
	}
	pending, err := m.approve(ctx, from, to, brief)
	if err != nil {
		return SendResult{}, err
	}
	if pending {
		m.logf("%s from=%q to=%q waits for the developer\n", logPrefix, from.callName(), to.callName())
		return SendResult{Status: StatusPending, To: to.FirstName, Message: pendingMessage(to)}, nil
	}
	return m.complete(ctx, from, to, brief)
}

func pendingMessage(to Party) string {
	return fmt.Sprintf("Pending: waiting for the developer's approval. MoltenTerm asked them in its notifications; nothing "+
		"is sent to %s until they allow it. When they answer, MoltenTerm types the outcome in your terminal, starting "+
		"with %s. Do not send it again: carry on with other work or end your turn.", to.callName(), receiptPrefix)
}

// complete writes the brief of an allowed handoff and delivers its prompt.
func (m *Manager) complete(ctx context.Context, from Party, to Party, brief Brief) (SendResult, error) {
	path, err := writeBrief(m.env.DataDir(), from, to, brief, m.now())
	if err != nil {
		return SendResult{}, fmt.Errorf("MoltenTerm could not write the brief: %v", err)
	}
	d := &delivery{from: from, to: to, line: promptLine(from, brief, path), briefPath: path, queuedAt: m.now(), brief: brief,
		about: aboutHandoff(from, to, brief, path)}
	m.addHistory(from, to, brief)
	m.env.RecordHandoff(ctx, from.BlockId, to.BlockId)
	m.recordChain(from, to)
	return m.deliver(ctx, d)
}

// resolveBrowserLinks reads the pages of the sender's browser tabs a link names by id.
func (m *Manager) resolveBrowserLinks(ctx context.Context, senderId string, b *Brief) error {
	for i := range b.Links {
		l := &b.Links[i]
		if l.TabId <= 0 {
			continue
		}
		url, title, ok := m.env.BrowserPage(ctx, senderId, l.TabId)
		if !ok {
			return fmt.Errorf("browser tab %d is not one of your open MoltenTerm browser tabs with a web page (see tabs_context)", l.TabId)
		}
		l.Url = url
		if l.Title == "" {
			l.Title = title
		}
	}
	return nil
}

func (m *Manager) pairDecision(key string) string {
	m.lock.Lock()
	defer m.lock.Unlock()
	return m.pairs[key]
}

func (m *Manager) setPairDecision(key string, decision string) {
	m.lock.Lock()
	defer m.lock.Unlock()
	m.pairs[key] = decision
}

// The deferred pendingChanged runs after the unlock: deferred calls run last in, first out.
func (m *Manager) addPending(id string, p *pendingAnswer) {
	defer m.pendingChanged()
	m.lock.Lock()
	defer m.lock.Unlock()
	m.pending[id] = p
}

func (m *Manager) takePending(id string) *pendingAnswer {
	defer m.pendingChanged()
	m.lock.Lock()
	defer m.lock.Unlock()
	p := m.pending[id]
	delete(m.pending, id)
	return p
}

// stopWaiting marks the request late when the sender's wait ends. ok false: the answer came meanwhile, here it is.
func (m *Manager) stopWaiting(id string, p *pendingAnswer) (string, bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	if m.pending[id] == nil {
		// claimAnswer took it and filled the buffered channel under this lock: the read does not block.
		return <-p.answer, false
	}
	p.late = true
	return "", true
}

// claimAnswer takes the request for the answer. A sender still waiting gets the decision through its channel; late
// tells the caller to carry it out.
func (m *Manager) claimAnswer(id string, decision string) (*pendingAnswer, bool) {
	defer m.pendingChanged()
	m.lock.Lock()
	defer m.lock.Unlock()
	p := m.pending[id]
	if p == nil {
		return nil, false
	}
	delete(m.pending, id)
	if p.late {
		return p, true
	}
	p.answer <- decision
	return p, false
}

// approve asks the developer for the first send between two panes (NFR-CONT-005): Allow once, Always for this pair,
// Block. Nothing else answers it: coffee mode approves agents' own permission requests, never this one. pending: the
// developer had not answered when the wait ended; the request stays open and Answer carries it out (#790).
func (m *Manager) approve(ctx context.Context, from Party, to Party, b Brief) (bool, error) {
	key := pairKey(from.BlockId, to.BlockId)
	switch m.pairDecision(key) {
	case DecisionAlways:
		return false, nil
	case DecisionBlock:
		return false, fmt.Errorf("The developer blocked handoffs between %s and %s until MoltenTerm restarts: nothing was sent.", from.callName(), to.callName())
	}
	id := uuid.NewString()
	notifKey := NotificationKeyPrefix + id
	p := &pendingAnswer{pair: key, answer: make(chan string, 1), notifKey: notifKey, from: from, to: to, brief: b,
		asked: m.now()}
	if m.approvalTimeout <= 0 {
		p.late = true
	}
	m.addPending(id, p)
	m.env.Notify(approvalNotification(notifKey, id, from, to, b))
	m.logf("%s from=%q to=%q asked the developer request=%s\n", logPrefix, from.callName(), to.callName(), id)
	if p.late {
		return true, nil
	}
	timer := time.NewTimer(m.approvalTimeout)
	defer timer.Stop()
	var decision string
	select {
	case decision = <-p.answer:
	case <-timer.C:
		answer, late := m.stopWaiting(id, p)
		if late {
			return true, nil
		}
		decision = answer
	case <-ctx.Done():
		m.takePending(id)
		m.env.ResolveNotification(notifKey)
		return false, errors.New("Cancelled: nothing was sent.")
	}
	m.env.ResolveNotification(notifKey)
	return false, m.applyDecision(key, decision, from, to)
}

// applyDecision remembers the pair's answer; an error is a refusal.
func (m *Manager) applyDecision(key string, decision string, from Party, to Party) error {
	switch decision {
	case DecisionOnce:
		return nil
	case DecisionAlways:
		m.setPairDecision(key, DecisionAlways)
		return nil
	case DecisionBlock:
		m.setPairDecision(key, DecisionBlock)
		return fmt.Errorf("The developer blocked handoffs between %s and %s: nothing was sent.", from.callName(), to.callName())
	}
	return errors.New(errDismissed)
}

func approvalNotification(key string, id string, from Party, to Party, b Brief) molten.NotificationInput {
	action := func(actionId string, label string, text *uimsg.Text, decision string) molten.NotificationAction {
		return molten.NotificationAction{Id: actionId, Label: label, LabelText: text, Kind: "gesture", Gesture: AnswerGesture,
			Args: map[string]any{"requestid": id, "decision": decision}}
	}
	fromWhere := from.label()
	if from.Project != "" {
		fromWhere += " in " + from.Project
	}
	toWhere := to.label()
	if to.Project != "" {
		toWhere += " in " + to.Project
	}
	goal := cut(cleanLine(b.Goal), 160)
	return molten.NotificationInput{
		Key:       key,
		Source:    NotificationSource,
		Title:     capitalize(fmt.Sprintf("%s wants to hand work to %s", from.callName(), to.callName())),
		TitleText: withSender(uimsg.Make("handoff.approval.title", "to", to.callName()), from, false),
		Message: fmt.Sprintf("%s → %s: %s. Allowing it types a prompt in %s's terminal.", capitalize(fromWhere), toWhere,
			goal, to.callName()),
		// The windows show where each agent works with a separator rather than English's "in".
		MessageText: withSender(uimsg.Make("handoff.approval.message", "to", partWhere(to), "goal", goal,
			"receiver", to.callName()), from, true),
		Kind:        "warning",
		WorkspaceId: from.WorkspaceId,
		// The asking agent waits on it: the 360 view's radar pulses that panel (FR-SHELL-068).
		BlockId: from.BlockId,
		Actions: []molten.NotificationAction{
			action("once", "Allow once", uimsg.Make("handoff.approval.once"), DecisionOnce),
			action("always", "Always for this pair", uimsg.Make("handoff.approval.always"), DecisionAlways),
			action("block", "Block", uimsg.Make("handoff.approval.block"), DecisionBlock),
		},
	}
}

func partWhere(p Party) string {
	if p.Project == "" {
		return p.label()
	}
	return p.label() + " · " + p.Project
}

// named: the party has a name to show; a shell's `molten agent send` comes from a terminal without one.
func (p Party) named() bool {
	return p.FirstName != "" || p.AgentName != ""
}

// withSender fills text's "from" placeholder, which starts its sentence: the sender's name (where: with its project),
// or the windows' own words for a terminal without a name, never callName's English "a terminal" (#1129).
func withSender(text *uimsg.Text, from Party, where bool) *uimsg.Text {
	if from.named() {
		name := from.callName()
		if where {
			name = partWhere(from)
		}
		if text.Vars == nil {
			text.Vars = make(map[string]string)
		}
		text.Vars["from"] = name
		return text
	}
	if where && from.Project != "" {
		return text.With("from", uimsg.Make("handoff.party.terminalin", "project", from.Project))
	}
	return text.With("from", uimsg.Make("handoff.party.terminal"))
}

// Answer is the developer's answer from a window.
func (m *Manager) Answer(source string, req AnswerRequest) error {
	if !isUiSource(source) {
		return errors.New(errNotUi)
	}
	switch req.Decision {
	case DecisionOnce, DecisionAlways, DecisionBlock, DecisionDismiss:
	default:
		return fmt.Errorf("unknown decision %q", req.Decision)
	}
	p, late := m.claimAnswer(req.RequestId, req.Decision)
	if p == nil {
		m.logf("%s answer %q for request=%s, which no longer waits\n", logPrefix, req.Decision, cleanLine(req.RequestId))
		return uimsg.Errorf(uimsg.Make("handoff.notwaiting"), "This handoff request is no longer waiting")
	}
	m.logf("%s from=%q to=%q answered %q request=%s\n", logPrefix, p.from.callName(), p.to.callName(), req.Decision, req.RequestId)
	if late {
		go m.answerLate(p, req.Decision)
	}
	return nil
}

// answerLate carries out an answer given after the sender stopped waiting, and tells the sender in its terminal.
func (m *Manager) answerLate(p *pendingAnswer, decision string) {
	defer func() {
		if r := recover(); r != nil {
			m.logf("%s late answer panic: %v\n", logPrefix, r)
		}
	}()
	m.env.ResolveNotification(p.notifKey)
	if err := m.applyDecision(p.pair, decision, p.from, p.to); err != nil {
		m.logf("%s from=%q to=%q refused late: %v\n", logPrefix, p.from.callName(), p.to.callName(), err)
		m.tellSender(p.from, fmt.Sprintf("%s Your handoff to %s: %s", receiptPrefix, p.to.callName(), err.Error()),
			aboutReceipt(agentrequest.KindSentRefused, p.from, p.to))
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), lateDeliveryTimeout)
	defer cancel()
	res, err := m.complete(ctx, p.from, p.to, p.brief)
	if err != nil {
		m.logf("%s from=%q to=%q late delivery failed: %v\n", logPrefix, p.from.callName(), p.to.callName(), err)
		m.tellSender(p.from, fmt.Sprintf("%s The developer allowed your handoff to %s, but it failed: %s", receiptPrefix,
			p.to.callName(), err.Error()), aboutReceipt(agentrequest.KindSentFailed, p.from, p.to))
		return
	}
	m.tellSender(p.from, fmt.Sprintf("%s The developer allowed your handoff to %s. %s", receiptPrefix, p.to.callName(), res.Message),
		aboutReceipt(agentrequest.KindSentAllowed, p.from, p.to))
}

// tellSender types MoltenTerm's line in the sender's terminal, as a handoff's prompt is: now when its prompt is idle,
// else queued. A pane without an agent (a shell's `molten agent send`) cannot take it: that is only logged.
func (m *Manager) tellSender(sender Party, line string, about agentrequest.Request) {
	d := &delivery{from: sender, to: sender, line: cutBytes(cleanLine(line), maxPromptBytes), queuedAt: m.now(), receipt: true, about: about}
	ctx, cancel := context.WithTimeout(context.Background(), lateDeliveryTimeout)
	defer cancel()
	if _, err := m.deliver(ctx, d); err != nil {
		m.logf("%s to=%q receipt not typed: %v\n", logPrefix, sender.callName(), err)
	}
}

func receiverBusy(run molten.AgentRunInfo) bool {
	return run.State == molten.AgentStateWorking || run.State == molten.AgentStateWaiting
}

// deliver types the prompt now when the receiver's prompt is idle, else queues it.
func (m *Manager) deliver(ctx context.Context, d *delivery) (SendResult, error) {
	rtn := SendResult{To: d.to.FirstName, BriefPath: d.briefPath}
	reason := "it is working or waiting for an answer"
	if m.hasQueue(d.to.BlockId) {
		reason = "other handoffs wait before this one"
	} else {
		if run, ok := m.env.Run(d.to.BlockId); ok && run.Running && !receiverBusy(run) {
			out := m.env.TypePrompt(agentrequest.With(ctx, d.about), d.to.BlockId, d.line)
			if out.Sent {
				m.logf("%s from=%q to=%q delivered submitted=%v\n", logPrefix, d.from.callName(), d.to.callName(), out.Submitted)
				if out.Submitted {
					rtn.Status, rtn.Message = StatusDelivered, fmt.Sprintf("Sent to %s. The brief is at %s.", d.to.FirstName, d.briefPath)
					m.settleByReply(d)
					return rtn, nil
				}
				m.notifyTyped(d)
				rtn.Status = StatusTyped
				rtn.Message = fmt.Sprintf("Typed in %s's prompt without Enter, because the developer may have an unsent message there: "+
					"it starts when they press Enter (MoltenTerm told them). The brief is at %s.", d.to.FirstName, d.briefPath)
				return rtn, nil
			}
			if !out.Retry {
				m.logf("%s from=%q to=%q not delivered: %s\n", logPrefix, d.from.callName(), d.to.callName(), out.Message)
				return SendResult{}, fmt.Errorf("Not delivered to %s: %s The brief is at %s.", d.to.FirstName, out.Message, d.briefPath)
			}
			reason = out.Message
		}
	}
	m.enqueue(d)
	m.logf("%s from=%q to=%q queued: %s\n", logPrefix, d.from.callName(), d.to.callName(), reason)
	rtn.Status = StatusQueued
	rtn.Message = fmt.Sprintf("%s cannot take it now (%s): the handoff is queued and typed in its terminal when its prompt is "+
		"idle (within an hour). The brief is at %s.", d.to.FirstName, strings.TrimSuffix(reason, "."), d.briefPath)
	return rtn, nil
}

func (m *Manager) hasQueue(blockId string) bool {
	m.lock.Lock()
	defer m.lock.Unlock()
	return len(m.queues[blockId]) > 0
}

// enqueue adds the delivery; the first one of a receiver starts its loop.
func (m *Manager) enqueue(d *delivery) {
	if m.pushQueue(d) {
		go m.runQueue(d.to.BlockId)
	}
}

func (m *Manager) pushQueue(d *delivery) bool {
	m.lock.Lock()
	defer m.lock.Unlock()
	start := len(m.queues[d.to.BlockId]) == 0
	m.queues[d.to.BlockId] = append(m.queues[d.to.BlockId], d)
	return start
}

func (m *Manager) peekQueue(blockId string) *delivery {
	m.lock.Lock()
	defer m.lock.Unlock()
	q := m.queues[blockId]
	if len(q) == 0 {
		return nil
	}
	return q[0]
}

// popQueue removes the head and tells whether more wait.
func (m *Manager) popQueue(blockId string) bool {
	m.lock.Lock()
	defer m.lock.Unlock()
	q := m.queues[blockId]
	if len(q) <= 1 {
		delete(m.queues, blockId)
		return false
	}
	m.queues[blockId] = q[1:]
	return true
}

// dropQueue empties a receiver's queue and returns what was in it.
func (m *Manager) dropQueue(blockId string) []*delivery {
	m.lock.Lock()
	defer m.lock.Unlock()
	q := m.queues[blockId]
	delete(m.queues, blockId)
	return q
}

func (m *Manager) runQueue(blockId string) {
	defer func() {
		if r := recover(); r != nil {
			m.logf("%s queue panic: %v\n", logPrefix, r)
		}
	}()
	lastRefusal := ""
	for {
		d := m.peekQueue(blockId)
		if d == nil {
			return
		}
		run, ok := m.env.Run(blockId)
		if !ok || !run.Running || run.FirstName == "" {
			for _, gone := range m.dropQueue(blockId) {
				receiver := gone.to.callName()
				m.notifyUndelivered(gone, fmt.Sprintf("%s ended before its prompt was idle.", capitalize(receiver)),
					uimsg.Make("handoff.undelivered.ended", "receiver", receiver), true)
			}
			return
		}
		if m.noLongerApplies(d, false) {
			m.logDropped(d)
			if !m.popQueue(blockId) {
				return
			}
			continue
		}
		if m.now().Sub(d.queuedAt) > m.queueTimeout {
			receiver := d.to.callName()
			m.notifyUndelivered(d, fmt.Sprintf("%s's prompt was not idle within an hour.", capitalize(receiver)),
				uimsg.Make("handoff.undelivered.timeout", "receiver", receiver), true)
			if !m.popQueue(blockId) {
				return
			}
			continue
		}
		if receiverBusy(run) {
			m.sleep(m.queuePoll)
			continue
		}
		if m.noLongerApplies(d, true) {
			m.logDropped(d)
			if !m.popQueue(blockId) {
				return
			}
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		out := m.env.TypePrompt(agentrequest.With(ctx, d.about), blockId, d.line)
		cancel()
		if !out.Sent && out.Retry {
			if out.Message != lastRefusal {
				lastRefusal = out.Message
				m.logf("%s to=%q waiting: %s\n", logPrefix, d.to.callName(), out.Message)
			}
			m.sleep(m.queuePoll)
			continue
		}
		if out.Sent {
			m.logf("%s from=%q to=%q delivered from the queue submitted=%v\n", logPrefix, d.from.callName(), d.to.callName(), out.Submitted)
			if !out.Submitted {
				m.notifyTyped(d)
			} else {
				m.settleByReply(d)
			}
		} else {
			m.notifyUndelivered(d, out.Message, out.MessageText, false)
		}
		if !m.popQueue(blockId) {
			return
		}
		m.sleep(afterDeliveryPause)
	}
}

// noLongerApplies asks a MoltenTerm request whether the world it was written for is still there (AppRequest.Applies):
// not more than every appliesEvery unless forced, and only for a request that can say.
func (m *Manager) noLongerApplies(d *delivery, force bool) bool {
	if d.applies == nil {
		return false
	}
	if !force && !d.checkedAt.IsZero() && m.now().Sub(d.checkedAt) < m.appliesEvery {
		return false
	}
	d.checkedAt = m.now()
	ctx, cancel := context.WithTimeout(context.Background(), appliesTimeout)
	defer cancel()
	return !d.applies(ctx)
}

func (m *Manager) logDropped(d *delivery) {
	m.logf("%s from=%q to=%q dropped, it no longer applies (nothing said): %s\n", logPrefix, d.from.callName(), d.to.callName(), d.briefPath)
}

// queuedWithKey is the brief of a request with this task key that still waits for the receiver's prompt.
func (m *Manager) queuedWithKey(blockId string, key string) (string, bool) {
	if key == "" {
		return "", false
	}
	m.lock.Lock()
	defer m.lock.Unlock()
	for _, d := range m.queues[blockId] {
		if d.key == key {
			return d.briefPath, true
		}
	}
	return "", false
}

// HasQueued tells whether a request still waits for the receiver's prompt, through the running handoffs.
func HasQueued(blockId string) bool {
	m := sharedManager()
	return m != nil && m.hasQueue(blockId)
}

// notifyTyped tells the developer a handoff's prompt waits for Enter in the receiver's terminal, behind what may be
// their own unsent words there (#790): the action takes them to it, nothing moves by itself.
func (m *Manager) notifyTyped(d *delivery) {
	if d.receipt {
		return
	}
	receiver := d.to.callName()
	m.env.Notify(molten.NotificationInput{
		Source:      NotificationSource,
		Key:         TypedKeyPrefix + d.to.BlockId,
		Title:       fmt.Sprintf("Typed in %s's prompt: press Enter in its terminal to start", receiver),
		TitleText:   uimsg.Make("handoff.typed.title", "receiver", receiver),
		Message:     fmt.Sprintf("%s's handoff was added after what was already in the prompt. The brief is at %s.", capitalize(d.from.callName()), d.briefPath),
		MessageText: typedMessageText(d),
		Kind:        "warning",
		WorkspaceId: d.to.WorkspaceId,
		TabId:       d.to.TabId,
		BlockId:     d.to.BlockId,
		Actions: []molten.NotificationAction{{
			Id: "goto", Label: "Go to " + receiver, LabelText: uimsg.Make("handoff.typed.goto", "receiver", receiver),
			Kind: "open", WorkspaceId: d.to.WorkspaceId, TabId: d.to.TabId, BlockId: d.to.BlockId,
		}},
	})
	m.watchTyped(d.to.BlockId)
}

// typedSubmitted says the receiver's prompt no longer holds the typed handoff: its main session took a turn (Enter
// pressed, so it works or waits for an answer), or its agent ended and the prompt went with it. MoltenTerm typed only
// into an idle prompt, so a busy state seen afterwards is that turn.
func typedSubmitted(run molten.AgentRunInfo, ok bool) bool {
	return !ok || !run.Running || receiverBusy(run)
}

func (m *Manager) startTypedWatch(blockId string) bool {
	m.lock.Lock()
	defer m.lock.Unlock()
	if m.typedWatch[blockId] {
		return false
	}
	m.typedWatch[blockId] = true
	return true
}

func (m *Manager) endTypedWatch(blockId string) {
	m.lock.Lock()
	defer m.lock.Unlock()
	delete(m.typedWatch, blockId)
}

// watchTyped resolves the receiver's typed notice once its prompt is submitted (#1938), so the developer is not left
// with a task already done. One watch per receiver: later handoffs typed into the same prompt update the same notice.
func (m *Manager) watchTyped(blockId string) {
	if !m.startTypedWatch(blockId) {
		return
	}
	go func() {
		defer func() {
			if r := recover(); r != nil {
				m.logf("%s typed watch panic: %v\n", logPrefix, r)
			}
		}()
		defer m.endTypedWatch(blockId)
		for {
			if typedSubmitted(m.env.Run(blockId)) {
				m.env.ResolveNotification(TypedKeyPrefix + blockId)
				return
			}
			m.sleep(m.queuePoll)
		}
	}()
}

// The sender sits mid-sentence in some languages ("le passage de relais de Camille"): a nameless terminal gets its own
// sentence rather than a placeholder.
func typedMessageText(d *delivery) *uimsg.Text {
	if !d.from.named() {
		return uimsg.Make("handoff.typed.messageterminal", "path", d.briefPath)
	}
	return uimsg.Make("handoff.typed.message", "from", d.from.callName(), "path", d.briefPath)
}

func undeliveredTitleText(d *delivery) *uimsg.Text {
	if !d.from.named() {
		return uimsg.Make("handoff.undelivered.titleterminal", "to", d.to.callName())
	}
	return uimsg.Make("handoff.undelivered.title", "from", d.from.callName(), "to", d.to.callName())
}

// notifyUndelivered tells the developer why a handoff was dropped; reasonText is reason's code, nil when the typing
// path sent none: its English then shows as the detail of a sentence of ours (#1129). expired: it waited for its
// receiver and never got its turn, which asks nothing of the developer (#2145): a MoltenTerm request first checks that
// it still applies, says nothing when it does not, and otherwise says so calmly with the action that sends it again.
func (m *Manager) notifyUndelivered(d *delivery, reason string, reasonText *uimsg.Text, expired bool) {
	m.logf("%s from=%q to=%q not delivered: %s\n", logPrefix, d.from.callName(), d.to.callName(), reason)
	if d.receipt {
		return
	}
	if m.noLongerApplies(d, true) {
		m.logDropped(d)
		return
	}
	if expired && d.from.App {
		m.notifyExpired(d, reason, reasonText)
		return
	}
	if reasonText == nil || reasonText.Code == "" {
		reasonText = uimsg.Make("handoff.undelivered.failed", "detail", strings.TrimSuffix(strings.TrimSpace(reason), "."))
	}
	m.env.Notify(molten.NotificationInput{
		Source:      NotificationSource,
		Title:       capitalize(fmt.Sprintf("%s's handoff to %s was not delivered", d.from.callName(), d.to.callName())),
		TitleText:   undeliveredTitleText(d),
		Message:     fmt.Sprintf("%s The brief is at %s.", reason, d.briefPath),
		MessageText: uimsg.Make("handoff.undelivered.message", "path", d.briefPath).With("reason", reasonText),
		Kind:        "error",
	})
}

// notifyExpired tells the developer that MoltenTerm's request, which still applies, never reached its receiver: calm,
// since nothing needs the developer's approval, with Resend when the request can be sent again.
func (m *Manager) notifyExpired(d *delivery, reason string, reasonText *uimsg.Text) {
	receiver := d.to.callName()
	input := molten.NotificationInput{
		Source:      NotificationSource,
		Title:       capitalize(fmt.Sprintf("%s did not take MoltenTerm's request", receiver)),
		TitleText:   uimsg.Make("handoff.expired.title", "receiver", receiver),
		Message:     fmt.Sprintf("%s It still applies, and nothing needs your approval. The brief is at %s.", reason, d.briefPath),
		MessageText: uimsg.Make("handoff.expired.message", "path", d.briefPath).With("reason", reasonText),
		Kind:        "info",
	}
	if d.resend != nil {
		input.Actions = []molten.NotificationAction{*d.resend}
	}
	m.env.Notify(input)
}
