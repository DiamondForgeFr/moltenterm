// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"context"
	"fmt"
	"log"
	"slices"
	"strconv"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoices"
	"github.com/wavetermdev/waveterm/pkg/molten/agenttoolkit"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The companion's Context block (FR-LRN-009, #3041): what fills the context of the agent of a terminal, and which of its
// skills and servers the developer turned off for its next start.
//
// Three sources, all read only, and only when an open block asks: what the agent's transcript and status line already said
// (contextfacts.go, contextuse.go), its configuration files as they are now (agenttoolkit), and its launcher's report of
// this run. What an agent does not tell is left out and named as such (contextTells): nothing is estimated.
//
// A server's command, address, environment and headers never reach here: agenttoolkit gives a name, a transport and a
// state. The window asks for a switch by name, and the name is looked up in those lists: it cannot hand MoltenTerm one of
// its own for the agent's command line. It says for which agent and which run too: a choice made on the lists of one run is
// not kept for the agent that replaced it meanwhile.

// Why the whole block has no switch. must match frontend/moltenterm-shell/companion/companion-context-model.ts
const (
	// noSwitchLauncher: the agent was not started by MoltenTerm's launcher, which is what hands it the choice.
	noSwitchLauncher = "launcher"
	// noSwitchStepAside: the launcher left this start as it was typed, and says why.
	noSwitchStepAside = "stepaside"

	skillsUsedAll   = "all"
	skillsUsedNamed = "named"

	// scopeMoltenTerm: the browser server MoltenTerm's launcher adds, which is in no file of the agent.
	scopeMoltenTerm = "moltenterm"

	// The agent's files are read again after this long, or at once when the block opens.
	contextInventoryAge = 10 * time.Second
	contextEnvTimeout   = 2 * time.Second
	// The report rounds each figure to a tenth of a thousand tokens.
	contextRounding = 100
)

// ContextTells is what an agent says of its context. must match companion-context-model.ts
type ContextTells struct {
	// Total: the share of the window used.
	Total bool `json:"total,omitempty"`
	// Detail: the room of each part, in the report of its own /context, once the developer asks for it.
	Detail bool `json:"detail,omitempty"`
	// Files: which files it read.
	Files bool `json:"files,omitempty"`
	// SkillsUsed: which skills it used, all of them or only those the developer named.
	SkillsUsed string `json:"skillsused,omitempty"`
}

// The evidence is in the ticket's provider notes (#3041): Codex reads files, and the skills it picks, with shell commands;
// Kimi Code shows its usage on its own screen only.
var contextTells = map[string]ContextTells{
	molten.AgentIdClaude: {Total: true, Detail: true, Files: true, SkillsUsed: skillsUsedAll},
	molten.AgentIdCodex:  {Total: true, SkillsUsed: skillsUsedNamed},
	molten.AgentIdKimi:   {Files: true, SkillsUsed: skillsUsedAll},
}

// ContextRoom is the room of each part, as the agent's report gave it (contextreport.go).
type ContextRoom struct {
	At           int64        `json:"at,omitempty"`
	Used         int64        `json:"used"`
	Window       int64        `json:"window"`
	Conversation int64        `json:"conversation"`
	Instructions int64        `json:"instructions"`
	Skills       int64        `json:"skills"`
	Servers      int64        `json:"servers"`
	Own          int64        `json:"own"`
	Files        []ContextRow `json:"files,omitempty"`
}

type ContextTool struct {
	Name string `json:"name"`
	Used bool   `json:"used,omitempty"`
}

// ContextPart is a skill or a server of the agent.
type ContextPart struct {
	molten.AgentPart
	Scope       string `json:"scope,omitempty"`
	Transport   string `json:"transport,omitempty"`
	Description string `json:"description,omitempty"`
	// Path: a skill's file, which the window opens.
	Path string `json:"path,omitempty"`
	// Off: the running agent was started without it. WantOff: the developer turned it off for this agent. Waiting: the two
	// differ until the next start.
	Off     bool `json:"off,omitempty"`
	WantOff bool `json:"wantoff,omitempty"`
	Waiting bool `json:"waiting,omitempty"`
	// NoSwitch: why it cannot be turned off here (agentchoices.Reason…).
	NoSwitch string `json:"noswitch,omitempty"`
	// KeptOn: why this start still has it although it was turned off.
	KeptOn     string        `json:"kepton,omitempty"`
	KeptOnText *uimsg.Text   `json:"keptontext,omitempty"`
	Used       bool          `json:"used,omitempty"`
	Tools      []ContextTool `json:"tools,omitempty"`
	// Tokens: its room, when the agent's report gives it.
	Tokens *int64 `json:"tokens,omitempty"`
}

type ContextView struct {
	BlockId   string `json:"blockid"`
	Rev       string `json:"rev"`
	Agent     string `json:"agent,omitempty"`
	AgentName string `json:"agentname,omitempty"`
	// Run: which start of the agent this is, sent back with a change.
	Run int64 `json:"run,omitempty"`
	// Running: the agent runs now, so it can be restarted, or asked to compact.
	Running bool         `json:"running,omitempty"`
	Tells   ContextTells `json:"tells"`
	Percent *int         `json:"percent,omitempty"`
	Room    *ContextRoom `json:"room,omitempty"`
	// Reads: the files read since the last compaction, the latest first; ReadsBefore: how many were read before it.
	Reads       []string `json:"reads,omitempty"`
	ReadsBefore int      `json:"readsbefore,omitempty"`
	// Compactions grows when the conversation is replaced by its summary: it says that one was made, not how many.
	Compactions int `json:"compactions,omitempty"`
	// Listed: the agent's files were read, so an empty list is an empty one.
	Listed bool `json:"listed,omitempty"`
	// Online: the agent may also have servers of the user's online account, which no file lists.
	Online  bool          `json:"online,omitempty"`
	Skills  []ContextPart `json:"skills,omitempty"`
	Servers []ContextPart `json:"servers,omitempty"`
	// NoSwitch: why nothing can be turned off for this agent, "" when it can.
	NoSwitch     string      `json:"noswitch,omitempty"`
	NoSwitchBy   string      `json:"noswitchby,omitempty"`
	NoSwitchText *uimsg.Text `json:"noswitchtext,omitempty"`
	// Waiting: how many changes the next start will apply.
	Waiting int `json:"waiting,omitempty"`
}

// contextSwitchRequest turns a skill or a server of the block's agent off for its next start, or on again.
type contextSwitchRequest struct {
	contextRun
	molten.AgentPart
	Off bool `json:"off"`
}

// contextRun names the run whose lists the window showed.
type contextRun struct {
	BlockId string `json:"blockid"`
	Agent   string `json:"agent"`
	Run     int64  `json:"run"`
}

type contextRequest struct {
	BlockId string `json:"blockid"`
	// Refresh: the block opens: the agent's files are read now.
	Refresh bool `json:"refresh,omitempty"`
}

type contextInventory struct {
	key string
	at  time.Time
	tk  agenttoolkit.Toolkit
}

// contextState is what the block shows of a watcher, copied under its lock.
type contextState struct {
	agent   string
	run     int64
	cwd     string
	running bool
	report  *molten.AgentIntegrationReport
	facts   ContextFacts
	percent *int
	rev     string
}

// contextRevLocked changes with anything the block shows but the agent's files, so an open block asks again only then. The
// caller holds the watcher's lock and its session's.
func (w *watcher) contextRevLocked() string {
	facts, at := int64(0), int64(0)
	if w.session != nil {
		facts = w.session.contextRev()
	}
	if w.integration != nil {
		at = w.integration.At
	}
	percent := "-"
	if p := w.contextPercentLocked(); p != nil {
		percent = strconv.Itoa(*p)
	}
	return fmt.Sprintf("%s.%d.%t.%d.%d.%s.%d", w.agent, w.runStarted, w.ended, at, facts, percent, w.m.choicesRev(w.blockId))
}

func (w *watcher) contextPercentLocked() *int {
	share := w.m.contexts.of(w.blockId, transcriptSessionId(w.path))
	if share == nil && w.session != nil {
		share = w.session.ContextShare()
	}
	if share == nil {
		return nil
	}
	return &share.Percent
}

func (w *watcher) contextState() contextState {
	paneCwd := ""
	if w.m.blockInfo != nil {
		if info, err := w.m.blockInfo(w.blockId); err == nil {
			paneCwd = info.cwd
		}
	}
	pid := int32(0)
	if w.m.runOf != nil {
		if run, ok := w.m.runOf(w.blockId); ok && run.Running {
			pid = run.Pid
		}
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	defer w.lockSession()()
	st := contextState{agent: w.agent, run: w.runStarted, running: w.hasRun && !w.ended && w.agent != "", report: w.integration, percent: w.contextPercentLocked(), rev: w.contextRevLocked()}
	if w.session != nil {
		st.facts = w.session.ContextFacts()
		st.cwd = w.session.Cwd
	}
	// The process says it best: a session's own records follow the folder of its last shell command.
	if pid != 0 && w.m.procCwd != nil {
		if cwd := w.m.procCwd(pid); cwd != "" {
			st.cwd = cwd
		}
	}
	if st.cwd == "" {
		st.cwd = paneCwd
	}
	return st
}

func (m *Manager) choicesRev(blockId string) int64 {
	m.lock.Lock()
	defer m.lock.Unlock()
	return m.choiceRevs[blockId]
}

func (m *Manager) choicesChanged(blockId string) {
	m.lock.Lock()
	defer m.lock.Unlock()
	if m.choiceRevs == nil {
		m.choiceRevs = map[string]int64{}
	}
	m.choiceRevs[blockId]++
}

func (m *Manager) cachedInventory(blockId string, key string) (agenttoolkit.Toolkit, bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	inv, ok := m.inventories[blockId]
	if !ok || inv.key != key || m.now().Sub(inv.at) >= contextInventoryAge {
		return agenttoolkit.Toolkit{}, false
	}
	return inv.tk, true
}

func (m *Manager) keepInventory(blockId string, key string, tk agenttoolkit.Toolkit) {
	m.lock.Lock()
	defer m.lock.Unlock()
	if m.inventories == nil {
		m.inventories = map[string]contextInventory{}
	}
	m.inventories[blockId] = contextInventory{key: key, at: m.now(), tk: tk}
}

// inventory lists the skills and the servers of the agent's files, in the folder it runs in and with the configuration its
// launcher saw.
func (m *Manager) inventory(blockId string, st contextState, refresh bool) agenttoolkit.Toolkit {
	if m.toolkitOf == nil || st.agent == "" {
		return agenttoolkit.Toolkit{}
	}
	var configDir *string
	if st.report != nil {
		configDir = st.report.ConfigDir
	}
	key := st.agent + "\x00" + st.cwd
	if configDir != nil {
		key += "\x00" + *configDir
	}
	if !refresh {
		if tk, ok := m.cachedInventory(blockId, key); ok {
			return tk
		}
	}
	tk := m.toolkitOf(blockId, st.agent, configDir, st.cwd)
	m.keepInventory(blockId, key, tk)
	return tk
}

// readContextToolkit reads an agent's files with the environment of its run.
func readContextToolkit(blockId string, agent string, configDir *string, cwd string) agenttoolkit.Toolkit {
	reader := agenttoolkit.ReaderFor(agent)
	if agent == molten.AgentIdKimi {
		reader = agenttoolkit.ReadKimi
	}
	if reader == nil {
		return agenttoolkit.Toolkit{}
	}
	ctx, cancel := context.WithTimeout(context.Background(), contextEnvTimeout)
	defer cancel()
	env, err := agentaccounts.EnvForRun(ctx, blockId, agent, configDir)
	if err != nil {
		return agenttoolkit.Toolkit{}
	}
	return reader(env, cwd)
}

// Context is what the block shows now. The companion must be open: it is what follows the session.
func (m *Manager) Context(blockId string, refresh bool) (ContextView, error) {
	w := m.watcher(blockId)
	if w == nil {
		return ContextView{}, errNotOpen()
	}
	st := w.contextState()
	return m.contextView(blockId, st, m.inventory(blockId, st, refresh)), nil
}

func (m *Manager) chosenOff(blockId string, agent string) []agentchoices.Item {
	if !agentchoices.CanChoose(agent) {
		return nil
	}
	off, err := agentchoices.Load(m.choicesDir, blockId, agent)
	if err != nil {
		log.Printf("molten: the choices of a terminal could not be read: %v\n", err)
	}
	return off
}

func (m *Manager) contextView(blockId string, st contextState, tk agenttoolkit.Toolkit) ContextView {
	v := ContextView{
		BlockId: blockId, Rev: st.rev, Agent: st.agent, Run: st.run, Running: st.running, Tells: contextTells[st.agent], Percent: st.percent,
		ReadsBefore: st.facts.ReadsBefore, Compactions: st.facts.Compactions, Listed: tk.Supported, Online: tk.Online,
	}
	if st.agent == "" {
		return v
	}
	v.AgentName = molten.AgentDisplayName(st.agent)
	if v.Tells.Files {
		v.Reads = st.facts.Reads
	}
	if r := st.facts.Report; r != nil {
		v.Room = &ContextRoom{At: r.At, Used: r.Used, Window: r.Window, Conversation: r.Conversation, Instructions: r.Instructions,
			Skills: r.Skills, Servers: r.Servers, Own: r.Own, Files: r.Files}
	}
	switch {
	case !agentchoices.CanChoose(st.agent):
		v.NoSwitch = agentchoices.ReasonAgent
	case st.report == nil:
		v.NoSwitch = noSwitchLauncher
	case st.report.StepAside != "":
		v.NoSwitch, v.NoSwitchBy, v.NoSwitchText = noSwitchStepAside, st.report.StepAside, st.report.StepAsideText
	}
	run := contextChoice{report: st.report, off: m.chosenOff(blockId, st.agent), switches: v.NoSwitch == ""}
	v.Skills = contextSkills(st, tk, run)
	v.Servers = contextServers(st, tk, run)
	for _, p := range slices.Concat(v.Skills, v.Servers) {
		if p.Waiting {
			v.Waiting++
		}
	}
	return v
}

// contextChoice is what a part's switch is worked out from: what the start left out, and what the developer chose since.
type contextChoice struct {
	report   *molten.AgentIntegrationReport
	off      []agentchoices.Item
	switches bool
}

func findOff(parts []molten.AgentPartOff, part molten.AgentPart) *molten.AgentPartOff {
	for i := range parts {
		if parts[i].AgentPart == part {
			return &parts[i]
		}
	}
	return nil
}

// settledState is the state of a part whose files do not say whether it is there, once something else does: this start left
// it out, or the developer turned it off, which the next one applies whatever the files mean.
func settledState(state string, part molten.AgentPart, report *molten.AgentIntegrationReport, off []agentchoices.Item) string {
	if state == agenttoolkit.StateUnknown && (agentchoices.Has(off, part) || (report != nil && findOff(report.TurnedOff, part) != nil)) {
		return ""
	}
	return state
}

func settledServer(s agenttoolkit.McpServer, report *molten.AgentIntegrationReport, off []agentchoices.Item) agenttoolkit.McpServer {
	s.State = settledState(s.State, molten.AgentPart{Kind: molten.AgentPartServer, Name: s.Name, Plugin: s.Plugin}, report, off)
	return s
}

func settledSkill(s agenttoolkit.Skill, report *molten.AgentIntegrationReport, off []agentchoices.Item) agenttoolkit.Skill {
	s.State = settledState(s.State, molten.AgentPart{Kind: molten.AgentPartSkill, Name: s.Name, Plugin: s.Plugin}, report, off)
	return s
}

func (r contextChoice) settle(p *ContextPart, state string) {
	p.Off = state != "" && state != agenttoolkit.StateUnknown
	if !r.switches || p.NoSwitch != "" {
		return
	}
	applied := findOff(r.report.TurnedOff, p.AgentPart) != nil
	p.Off = applied
	p.WantOff = agentchoices.Has(r.off, p.AgentPart)
	if kept := findOff(r.report.KeptOn, p.AgentPart); kept != nil && p.WantOff {
		p.KeptOn, p.KeptOnText = kept.Reason, kept.ReasonText
		return
	}
	p.Waiting = p.WantOff != applied
}

func skillNames(s agenttoolkit.Skill) []string {
	if s.Plugin != "" {
		return []string{s.Plugin + ":" + s.Name, s.Plugin + ":" + s.Folder}
	}
	return []string{s.Name, s.Folder}
}

func contextSkills(st contextState, tk agenttoolkit.Toolkit, run contextChoice) []ContextPart {
	var rtn []ContextPart
	known := map[string]bool{}
	for _, s := range tk.Skills {
		s = settledSkill(s, st.report, run.off)
		item, reason := agentchoices.SkillItem(st.agent, s, tk.Skills)
		p := ContextPart{AgentPart: item.AgentPart, Scope: s.Scope, Description: s.Description, Path: s.Path, NoSwitch: reason}
		for _, name := range skillNames(s) {
			known[name] = true
			p.Used = p.Used || slices.Contains(st.facts.Skills, name) || slices.Contains(st.facts.Commands, name)
		}
		if st.facts.Report != nil {
			for _, row := range st.facts.Report.SkillRows {
				if slices.Contains(skillNames(s), row.Name) {
					p.Tokens = &row.Tokens
					break
				}
			}
		}
		run.settle(&p, s.State)
		rtn = append(rtn, p)
	}
	for _, name := range slices.Sorted(slices.Values(st.facts.Skills)) {
		if !known[name] {
			rtn = append(rtn, ContextPart{AgentPart: molten.AgentPart{Kind: molten.AgentPartSkill, Name: name}, Used: true, NoSwitch: agentchoices.ReasonUnlisted})
		}
	}
	return rtn
}

// serverKey is how the names of a server's tools start, after mcp__.
func serverKey(agent string, s agenttoolkit.McpServer) string {
	if agent == molten.AgentIdClaude && s.Plugin != "" {
		return mcpKey(agenttoolkit.ClaudePluginServerName(s.Plugin, s.Name))
	}
	return mcpKey(s.Name)
}

// hasBrowserServer tells whether the browser server of this run is the one MoltenTerm adds: this start got it, or it was
// left out because the developer turned it off.
func hasBrowserServer(report *molten.AgentIntegrationReport) bool {
	if report == nil || report.StepAside != "" {
		return false
	}
	if slices.ContainsFunc(report.Added, func(it molten.IntegrationItem) bool { return it.Kind == molten.IntegrationBrowser }) {
		return true
	}
	return findOff(report.TurnedOff, molten.AgentPart{Kind: molten.AgentPartServer, Name: mcpbrowser.ServerName}) != nil
}

func contextServers(st contextState, tk agenttoolkit.Toolkit, run contextChoice) []ContextPart {
	servers := slices.Clone(tk.Servers)
	own := func(s agenttoolkit.McpServer) bool { return s.Name == mcpbrowser.ServerName && s.Plugin == "" }
	if hasBrowserServer(st.report) && !slices.ContainsFunc(servers, own) {
		servers = append(servers, agenttoolkit.McpServer{Name: mcpbrowser.ServerName, Transport: agenttoolkit.TransportStdio, Scope: scopeMoltenTerm})
	}
	count := map[string]int{}
	for _, s := range servers {
		count[serverKey(st.agent, s)]++
	}
	var keys []string
	for key, n := range count {
		// Two servers whose tools have the same names cannot be told apart: neither gets them.
		if n == 1 {
			keys = append(keys, key)
		}
	}
	tools, others := contextToolsOf(st.facts, keys)
	rooms := serverRooms(st.facts.Report, keys)
	var rtn []ContextPart
	for _, s := range servers {
		s = settledServer(s, st.report, run.off)
		item, reason := agentchoices.ServerItem(st.agent, s)
		p := ContextPart{AgentPart: item.AgentPart, Scope: s.Scope, Transport: s.Transport, NoSwitch: reason}
		key := serverKey(st.agent, s)
		if count[key] == 1 {
			p.Tools = tools[key]
			if tokens, ok := rooms[key]; ok {
				p.Tokens = &tokens
			}
		}
		p.Used = slices.ContainsFunc(p.Tools, func(t ContextTool) bool { return t.Used })
		run.settle(&p, s.State)
		rtn = append(rtn, p)
	}
	for _, name := range slices.Sorted(mapKeys(others)) {
		rtn = append(rtn, ContextPart{AgentPart: molten.AgentPart{Kind: molten.AgentPartServer, Name: name}, Tools: others[name],
			Used: true, NoSwitch: agentchoices.ReasonUnlisted})
	}
	return rtn
}

func mapKeys(m map[string][]ContextTool) func(yield func(string) bool) {
	return func(yield func(string) bool) {
		for k := range m {
			if !yield(k) {
				return
			}
		}
	}
}

// contextToolsOf shares the tools known of the conversation between the servers: those it called, and those the agent's
// report lists. others: the called ones whose server is in no list, by the name they give it.
func contextToolsOf(facts ContextFacts, keys []string) (map[string][]ContextTool, map[string][]ContextTool) {
	byServer, others := map[string][]ContextTool{}, map[string][]ContextTool{}
	add := func(list []ContextTool, name string, used bool) []ContextTool {
		if name == "" || slices.ContainsFunc(list, func(t ContextTool) bool { return t.Name == name }) {
			return list
		}
		return append(list, ContextTool{Name: name, Used: used})
	}
	for _, tool := range slices.Sorted(slices.Values(facts.Tools)) {
		key := serverOfTool(tool, keys)
		if key != "" {
			byServer[key] = add(byServer[key], tool[len(mcpToolPrefix)+len(key)+len("__"):], true)
			continue
		}
		server, name := toolParts(tool)
		others[server] = add(others[server], name, true)
	}
	if facts.Report != nil {
		for _, row := range facts.Report.ToolRows {
			if key := serverOfTool(row.Name, keys); key != "" {
				byServer[key] = add(byServer[key], row.Name[len(mcpToolPrefix)+len(key)+len("__"):], false)
			}
		}
	}
	return byServer, others
}

// serverRooms adds up the room of each server's tools. The report keeps the largest rows of a long list: a sum that is not
// the whole of the part it is in would give some servers less than they take, so none is given then.
func serverRooms(report *ContextReport, keys []string) map[string]int64 {
	if report == nil || len(report.ToolRows) == 0 {
		return nil
	}
	rtn := map[string]int64{}
	sum := int64(0)
	for _, row := range report.ToolRows {
		sum += row.Tokens
		key := serverOfTool(row.Name, keys)
		if key == "" {
			for _, name := range []string{row.Source, row.Name} {
				if k := mcpKey(name); name != "" && slices.Contains(keys, k) {
					key = k
					break
				}
			}
		}
		if key != "" {
			rtn[key] += row.Tokens
		}
	}
	slack := int64(contextRounding * (len(report.ToolRows) + 1))
	if diff := sum - report.Servers; diff > slack || diff < -slack {
		return nil
	}
	return rtn
}

// contextItem finds what turns a part off among the agent's own lists.
func contextItem(agent string, tk agenttoolkit.Toolkit, report *molten.AgentIntegrationReport, part molten.AgentPart) (agentchoices.Item, bool) {
	if part.Kind == molten.AgentPartSkill {
		for _, s := range tk.Skills {
			if item, reason := agentchoices.SkillItem(agent, settledSkill(s, report, nil), tk.Skills); reason == "" && item.AgentPart == part {
				return item, true
			}
		}
		return agentchoices.Item{}, false
	}
	servers := tk.Servers
	if hasBrowserServer(report) {
		servers = append(slices.Clone(servers), agenttoolkit.McpServer{Name: mcpbrowser.ServerName})
	}
	for _, s := range servers {
		if item, reason := agentchoices.ServerItem(agent, settledServer(s, report, nil)); reason == "" && item.AgentPart == part {
			return item, true
		}
	}
	return agentchoices.Item{}, false
}

func errNoContextPart(name string) error {
	return uimsg.Errorf(uimsg.Make("companion.context.nopart", "name", name), "%q cannot be turned off for this agent", name)
}

// changedRun is the state of the run the window showed, or why its change cannot be kept: another agent, or another start of
// the same one, whose skills and servers may be others, took its place.
func (m *Manager) changedRun(req contextRun) (*watcher, contextState, error) {
	w := m.watcher(req.BlockId)
	if w == nil {
		return nil, contextState{}, errNotOpen()
	}
	st := w.contextState()
	if st.agent == "" || st.agent != req.Agent || st.run != req.Run {
		return nil, contextState{}, uimsg.Errorf(uimsg.Make("companion.context.otherrun"), "this is not the agent the list was read for: nothing changed")
	}
	return w, st, nil
}

// SwitchContextPart turns a skill or a server off for the block's agent at its next start, or on again.
func (m *Manager) SwitchContextPart(req contextSwitchRequest) (ContextView, error) {
	w, st, err := m.changedRun(req.contextRun)
	if err != nil {
		return ContextView{}, err
	}
	tk := m.inventory(req.BlockId, st, false)
	view := m.contextView(req.BlockId, st, tk)
	if view.NoSwitch != "" || !req.AgentPart.Valid() {
		return ContextView{}, errNoContextPart(req.Name)
	}
	item := agentchoices.Item{AgentPart: req.AgentPart}
	if req.Off {
		found, ok := contextItem(st.agent, tk, st.report, req.AgentPart)
		if !ok {
			return ContextView{}, errNoContextPart(req.Name)
		}
		item = found
	}
	if _, err := agentchoices.Set(m.choicesDir, req.BlockId, st.agent, item, req.Off); err != nil {
		return ContextView{}, errChoiceNotKept(err)
	}
	return m.contextChanged(w, tk)
}

func errChoiceNotKept(err error) error {
	return uimsg.Errorf(uimsg.Make("companion.context.notkept", "detail", uimsg.Detail(err)), "the change could not be kept: %w", err)
}

func (m *Manager) contextChanged(w *watcher, tk agenttoolkit.Toolkit) (ContextView, error) {
	m.choicesChanged(w.blockId)
	w.poke()
	return m.contextView(w.blockId, w.contextState(), tk), nil
}

// UndoContextSwitches goes back to what the running agent was started with: nothing waits for its next start any more.
func (m *Manager) UndoContextSwitches(req contextRun) (ContextView, error) {
	w, st, err := m.changedRun(req)
	if err != nil {
		return ContextView{}, err
	}
	tk := m.inventory(req.BlockId, st, false)
	if st.report != nil && agentchoices.CanChoose(st.agent) {
		chosen := m.chosenOff(req.BlockId, st.agent)
		var back []agentchoices.Item
		for _, part := range slices.Concat(st.report.TurnedOff, st.report.KeptOn) {
			if i := slices.IndexFunc(chosen, func(it agentchoices.Item) bool { return it.AgentPart == part.AgentPart }); i >= 0 {
				back = append(back, chosen[i])
			} else if item, ok := contextItem(st.agent, tk, st.report, part.AgentPart); ok {
				back = append(back, item)
			}
		}
		if _, err := agentchoices.Replace(m.choicesDir, req.BlockId, st.agent, back); err != nil {
			return ContextView{}, errChoiceNotKept(err)
		}
	}
	return m.contextChanged(w, tk)
}
