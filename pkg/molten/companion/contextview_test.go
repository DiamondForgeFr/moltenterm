// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoices"
	"github.com/wavetermdev/waveterm/pkg/molten/agenttoolkit"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// contextSecret stands for the keys a server's configuration can hold.
const contextSecret = "synthetic-key-0000"

func contextToolkit() agenttoolkit.Toolkit {
	return agenttoolkit.Toolkit{
		Supported: true, Online: true,
		Skills: []agenttoolkit.Skill{
			{Name: "tests", Folder: "tests", Path: "/s/tests/SKILL.md", Scope: agenttoolkit.ScopeUser, Description: "Run the tests."},
			{Name: "review", Folder: "review", Path: "/p/review/SKILL.md", Scope: agenttoolkit.ScopePlugin, Plugin: "kit"},
			{Name: "old", Folder: "old", Path: "/s/old/SKILL.md", Scope: agenttoolkit.ScopeUser, State: agenttoolkit.StateOff},
		},
		Servers: []agenttoolkit.McpServer{
			{Name: "docs", Transport: agenttoolkit.TransportStdio, Scope: agenttoolkit.ScopeUser},
			{Name: "db", Transport: agenttoolkit.TransportStdio, Scope: agenttoolkit.ScopeProject, State: agenttoolkit.StateNeedsApproval},
		},
	}
}

func launchedReport() *molten.AgentIntegrationReport {
	return &molten.AgentIntegrationReport{BlockId: "b1", Agent: "claude", At: 1,
		Added: []molten.IntegrationItem{{Kind: molten.IntegrationBrowser, Name: "MoltenTerm browser"}}}
}

func contextStateOf(agent string) contextState {
	return contextState{agent: agent, running: true, report: launchedReport(), rev: "r1"}
}

func partOf(t *testing.T, list []ContextPart, name string) ContextPart {
	t.Helper()
	i := slices.IndexFunc(list, func(p ContextPart) bool { return p.Name == name })
	if i < 0 {
		t.Fatalf("no %q in %+v", name, list)
	}
	return list[i]
}

func contextManager(t *testing.T) *Manager {
	t.Helper()
	m := MakeManager()
	m.choicesDir = t.TempDir()
	return m
}

func TestContextViewOfClaude(t *testing.T) {
	t.Parallel()
	m := contextManager(t)
	st := contextStateOf("claude")
	percent := 38
	st.percent = &percent
	report := mustReport(t, contextMarkdown)
	report.At = 42
	st.facts = ContextFacts{Reads: []string{"/work/a.go"}, ReadsBefore: 4, Skills: []string{"kit:review", "bundled"}, Commands: []string{"clear", "tests"},
		Tools: []string{"mcp__docs__search", "mcp__claude_ai_Files__open"}, Report: report}
	v := m.contextView("b1", st, contextToolkit())
	if *v.Percent != 38 || v.Room == nil || v.Room.Conversation != 40000 || v.Room.At != 42 || len(v.Room.Files) != 2 || v.ReadsBefore != 4 || !v.Online {
		t.Errorf("%+v", v)
	}
	tests := partOf(t, v.Skills, "tests")
	if !tests.Used || tests.NoSwitch != "" || tests.Tokens == nil || *tests.Tokens != 104 || tests.Path != "/s/tests/SKILL.md" {
		t.Errorf("a skill typed as a command: %+v", tests)
	}
	if p := partOf(t, v.Skills, "review"); !p.Used || p.NoSwitch != agentchoices.ReasonPlugin || *p.Tokens != 1200 {
		t.Errorf("a plugin's skill: %+v", p)
	}
	if p := partOf(t, v.Skills, "old"); !p.Off || p.NoSwitch != agentchoices.ReasonConfig || p.Used {
		t.Errorf("a skill off in the configuration: %+v", p)
	}
	if p := partOf(t, v.Skills, "bundled"); !p.Used || p.NoSwitch != agentchoices.ReasonUnlisted {
		t.Errorf("a skill in no file: %+v", p)
	}
	docs := partOf(t, v.Servers, "docs")
	if docs.Tokens == nil || *docs.Tokens != 12000 || len(docs.Tools) != 2 || docs.Tools[0] != (ContextTool{Name: "search", Used: true}) || docs.Tools[1].Used {
		t.Errorf("a server: %+v", docs)
	}
	if p := partOf(t, v.Servers, "db"); p.NoSwitch != agentchoices.ReasonApproval || !p.Off {
		t.Errorf("a server that waits for an approval: %+v", p)
	}
	if p := partOf(t, v.Servers, mcpbrowser.ServerName); p.Scope != scopeMoltenTerm || p.NoSwitch != "" {
		t.Errorf("MoltenTerm's own: %+v", p)
	}
	if p := partOf(t, v.Servers, "claude_ai_Files"); !p.Used || p.NoSwitch != agentchoices.ReasonUnlisted {
		t.Errorf("an online server: %+v", p)
	}
}

// What an agent does not tell is named as such, and nothing is put in its place.
func TestContextViewSaysOnlyWhatEachAgentTells(t *testing.T) {
	t.Parallel()
	m := contextManager(t)
	percent := 12
	for _, tc := range []struct {
		agent    string
		tells    ContextTells
		noSwitch string
	}{
		{"claude", ContextTells{Total: true, Detail: true, Files: true, SkillsUsed: skillsUsedAll}, ""},
		{"codex", ContextTells{Total: true, SkillsUsed: skillsUsedNamed}, ""},
		{"kimi", ContextTells{Files: true, SkillsUsed: skillsUsedAll}, agentchoices.ReasonAgent},
		{"gemini", ContextTells{}, agentchoices.ReasonAgent},
	} {
		st := contextStateOf(tc.agent)
		if tc.tells.Total {
			st.percent = &percent
		}
		v := m.contextView("b1", st, contextToolkit())
		if v.Tells != tc.tells || v.NoSwitch != tc.noSwitch || v.Room != nil {
			t.Errorf("%s: tells %+v, no switch %q, room %+v", tc.agent, v.Tells, v.NoSwitch, v.Room)
		}
		if (v.Percent != nil) != tc.tells.Total {
			t.Errorf("%s: percent %v", tc.agent, v.Percent)
		}
		for _, p := range v.Skills {
			if p.Tokens != nil {
				t.Errorf("%s: a room nobody told: %+v", tc.agent, p)
			}
		}
	}
	st := contextStateOf("codex")
	st.facts.Reads = []string{"/work/a.go"}
	if v := m.contextView("b1", st, contextToolkit()); v.Reads != nil {
		t.Errorf("Codex does not say which files it read: %q", v.Reads)
	}
}

// A part of the tools' rows only: a server would show less than it takes, so none shows a figure.
func TestAServersRoomIsNeverAPartOfIt(t *testing.T) {
	t.Parallel()
	report := mustReport(t, contextMarkdown)
	keys := []string{"docs"}
	if got := serverRooms(report, keys); got["docs"] != 12000 {
		t.Fatalf("whole list: %v", got)
	}
	report.ToolRows = report.ToolRows[:1]
	if got := serverRooms(report, keys); got != nil {
		t.Errorf("a cut list: %v", got)
	}
}

func TestContextHasNoSwitchWithoutItsLauncher(t *testing.T) {
	t.Parallel()
	m := contextManager(t)
	st := contextStateOf("claude")
	st.report = nil
	if v := m.contextView("b1", st, contextToolkit()); v.NoSwitch != noSwitchLauncher || v.Waiting != 0 {
		t.Errorf("%+v", v)
	}
	st.report = launchedReport()
	st.report.StepAside, st.report.StepAsideText = "you asked for it", uimsg.Make("integration.stepaside.turnedoff", "var", "X")
	if v := m.contextView("b1", st, contextToolkit()); v.NoSwitch != noSwitchStepAside || v.NoSwitchText == nil {
		t.Errorf("%+v", v)
	}
}

type contextEnv struct {
	*conversationFixture
	lock   sync.Mutex
	report *molten.AgentIntegrationReport
	tk     agenttoolkit.Toolkit
	reads  int
}

func (e *contextEnv) start(report *molten.AgentIntegrationReport) {
	e.lock.Lock()
	defer e.lock.Unlock()
	e.report = report
}

func (e *contextEnv) toolkitReads() int {
	e.lock.Lock()
	defer e.lock.Unlock()
	return e.reads
}

// makeContextEnv is a Claude Code in b1, started by MoltenTerm's launcher, with its companion open.
func makeContextEnv(t *testing.T) *contextEnv {
	t.Helper()
	e := &contextEnv{conversationFixture: makeConversationFixture(t, "claude-turns.jsonl"), report: launchedReport(), tk: contextToolkit()}
	e.m.choicesDir = t.TempDir()
	e.m.integrationOf = func(string) (molten.AgentIntegrationReport, bool) {
		e.lock.Lock()
		defer e.lock.Unlock()
		if e.report == nil {
			return molten.AgentIntegrationReport{}, false
		}
		return *e.report, true
	}
	e.m.toolkitOf = func(string, string, *string, string) agenttoolkit.Toolkit {
		e.lock.Lock()
		defer e.lock.Unlock()
		e.reads++
		return e.tk
	}
	if _, err := e.m.Open("b1", "v1"); err != nil {
		t.Fatal(err)
	}
	waitViewLong(t, e.env, "b1", func(v CompanionView) bool { return v.Status == StatusLive && v.Integration != nil })
	return e
}

func (e *contextEnv) mustContext(t *testing.T) ContextView {
	t.Helper()
	v, err := e.m.Context("b1", false)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// shown is the run whose lists a window of b1 shows now.
func (e *contextEnv) shown(t *testing.T) contextRun {
	t.Helper()
	v := e.mustContext(t)
	return contextRun{BlockId: "b1", Agent: v.Agent, Run: v.Run}
}

func (e *contextEnv) mustSwitch(t *testing.T, kind string, name string, off bool) ContextView {
	t.Helper()
	v, err := e.m.SwitchContextPart(contextSwitchRequest{contextRun: e.shown(t), AgentPart: molten.AgentPart{Kind: kind, Name: name}, Off: off})
	if err != nil {
		t.Fatalf("%s %v: %v", name, off, err)
	}
	return v
}

// The life of a choice: it waits for the next start, the start applies it, turning it on again waits too, and undoing goes
// back to what the running agent has.
func TestAChoiceWaitsForTheNextStart(t *testing.T) {
	e := makeContextEnv(t)
	rev := e.mustContext(t).Rev
	v := e.mustSwitch(t, molten.AgentPartServer, "docs", true)
	if p := partOf(t, v.Servers, "docs"); !p.WantOff || p.Off || !p.Waiting || v.Waiting != 1 {
		t.Fatalf("chosen: %+v (%d wait)", p, v.Waiting)
	}
	if v.Rev == rev {
		t.Error("another window would not ask again")
	}
	if v = e.mustSwitch(t, molten.AgentPartServer, "docs", false); v.Waiting != 0 {
		t.Errorf("changed back: %d wait", v.Waiting)
	}
	e.mustSwitch(t, molten.AgentPartServer, "docs", true)
	if v = e.mustSwitch(t, molten.AgentPartSkill, "tests", true); v.Waiting != 2 {
		t.Errorf("two choices: %d wait", v.Waiting)
	}
	off, err := agentchoices.Load(e.m.choicesDir, "b1", "claude")
	if err != nil || len(off) != 2 {
		t.Fatalf("the launcher reads %+v %v", off, err)
	}

	started := launchedReport()
	started.At = 2
	started.TurnedOff = []molten.AgentPartOff{{AgentPart: molten.AgentPart{Kind: molten.AgentPartServer, Name: "docs"}}}
	started.KeptOn = []molten.AgentPartOff{{AgentPart: molten.AgentPart{Kind: molten.AgentPartSkill, Name: "tests"}, Reason: "kept", ReasonText: uimsg.Make("integration.reason.offmanaged")}}
	e.start(started)
	waitViewLong(t, e.env, "b1", func(v CompanionView) bool { return v.Integration != nil && v.Integration.At == 2 })
	v = e.mustContext(t)
	if p := partOf(t, v.Servers, "docs"); !p.Off || p.Waiting || v.Waiting != 0 {
		t.Errorf("applied: %+v (%d wait)", p, v.Waiting)
	}
	if p := partOf(t, v.Skills, "tests"); p.Off || p.Waiting || p.KeptOn != "kept" || p.KeptOnText == nil {
		t.Errorf("a choice the start could not apply waits for nothing, and says why: %+v", p)
	}

	if v = e.mustSwitch(t, molten.AgentPartServer, "docs", false); v.Waiting != 1 || partOf(t, v.Servers, "docs").WantOff {
		t.Errorf("on again: %+v", v.Servers)
	}
	v, err = e.m.UndoContextSwitches(e.shown(t))
	if err != nil || v.Waiting != 0 || !partOf(t, v.Servers, "docs").WantOff {
		t.Errorf("undone: %+v %v", v.Servers, err)
	}
	if off, _ = agentchoices.Load(e.m.choicesDir, "b1", "claude"); len(off) != 2 {
		t.Errorf("undoing lost what the running agent was started without: %+v", off)
	}
}

func TestUndoBeforeAnyRestartForgetsEveryChoice(t *testing.T) {
	e := makeContextEnv(t)
	e.mustSwitch(t, molten.AgentPartServer, "docs", true)
	e.mustSwitch(t, molten.AgentPartServer, mcpbrowser.ServerName, true)
	v, err := e.m.UndoContextSwitches(e.shown(t))
	if err != nil || v.Waiting != 0 {
		t.Fatalf("%d wait, %v", v.Waiting, err)
	}
	if off, _ := agentchoices.Load(e.m.choicesDir, "b1", "claude"); off != nil {
		t.Errorf("left: %+v", off)
	}
}

// The window sends a name: only one of the agent's own lists, with a switch, is ever kept for the command line.
func TestOnlyThePartsOfTheAgentCanBeSwitched(t *testing.T) {
	e := makeContextEnv(t)
	for _, part := range []molten.AgentPart{
		{Kind: molten.AgentPartServer, Name: "unknown"},
		{Kind: molten.AgentPartServer, Name: "db"},
		{Kind: molten.AgentPartSkill, Name: "review", Plugin: "kit"},
		{Kind: molten.AgentPartSkill, Name: "docs"},
		{Kind: "hook", Name: "docs"},
		{Kind: molten.AgentPartServer, Name: "docs\n"},
		{Kind: molten.AgentPartServer, Name: `docs"`},
	} {
		_, err := e.m.SwitchContextPart(contextSwitchRequest{contextRun: e.shown(t), AgentPart: part, Off: true})
		if err == nil || uimsg.TextOf(err).Code != "companion.context.nopart" {
			t.Errorf("%+v: %v", part, err)
		}
	}
	if off, _ := agentchoices.Load(e.m.choicesDir, "b1", "claude"); off != nil {
		t.Errorf("kept: %+v", off)
	}
	other := e.shown(t)
	other.BlockId = "b9"
	if _, err := e.m.SwitchContextPart(contextSwitchRequest{contextRun: other, AgentPart: molten.AgentPart{Kind: molten.AgentPartServer, Name: "docs"}, Off: true}); err == nil {
		t.Error("a terminal with no companion open was changed")
	}
}

// The lists are those of one run: a click made on them after another agent, or another start, took its place changes nothing.
func TestAChangeIsForTheRunTheWindowShows(t *testing.T) {
	e := makeContextEnv(t)
	docs := molten.AgentPart{Kind: molten.AgentPartServer, Name: "docs"}
	e.mustSwitch(t, docs.Kind, docs.Name, true)
	now := e.shown(t)
	if now.Agent != "claude" || now.Run == 0 {
		t.Fatalf("the window is not told which run it shows: %+v", now)
	}
	for name, run := range map[string]contextRun{
		"another agent":    {BlockId: "b1", Agent: "codex", Run: now.Run},
		"an earlier start": {BlockId: "b1", Agent: now.Agent, Run: now.Run - 1},
		"no run told":      {BlockId: "b1"},
	} {
		_, errSwitch := e.m.SwitchContextPart(contextSwitchRequest{contextRun: run, AgentPart: docs, Off: false})
		_, errUndo := e.m.UndoContextSwitches(run)
		for _, err := range []error{errSwitch, errUndo} {
			if err == nil || uimsg.TextOf(err).Code != "companion.context.otherrun" {
				t.Errorf("%s: %v", name, err)
			}
		}
	}
	if off, _ := agentchoices.Load(e.m.choicesDir, "b1", "claude"); len(off) != 1 {
		t.Errorf("the choice made on the right run is lost: %+v", off)
	}
	if off, _ := agentchoices.Load(e.m.choicesDir, "b1", "codex"); off != nil {
		t.Errorf("kept for the other agent: %+v", off)
	}
}

// Files that do not say whether a server runs: the block says that it cannot tell, and shows it neither on nor off.
func TestAServerWhoseFilesDoNotSay(t *testing.T) {
	t.Parallel()
	m := contextManager(t)
	st := contextStateOf("codex")
	docs := molten.AgentPart{Kind: molten.AgentPartServer, Name: "docs"}
	tk := agenttoolkit.Toolkit{Supported: true, Servers: []agenttoolkit.McpServer{{Name: "docs", Scope: agenttoolkit.ScopeProject, State: agenttoolkit.StateUnknown}}}
	if p := partOf(t, m.contextView("b1", st, tk).Servers, "docs"); p.Off || p.NoSwitch != agentchoices.ReasonUnknown {
		t.Errorf("unknown: %+v", p)
	}
	if _, ok := contextItem("codex", tk, st.report, docs); ok {
		t.Error("a switch nobody shows was taken")
	}
	// Once this start left it out, that much is known, and it can be turned on again.
	st.report.TurnedOff = []molten.AgentPartOff{{AgentPart: docs}}
	if p := partOf(t, m.contextView("b1", st, tk).Servers, "docs"); !p.Off || p.NoSwitch != "" || !p.Waiting {
		t.Errorf("left out: %+v", p)
	}
	// So is what the next start does with one that is chosen off.
	st.report.TurnedOff = nil
	if _, err := agentchoices.Set(m.choicesDir, "b1", "codex", agentchoices.Item{AgentPart: docs, Keys: []string{"docs"}}, true); err != nil {
		t.Fatal(err)
	}
	if p := partOf(t, m.contextView("b1", st, tk).Servers, "docs"); !p.WantOff || p.NoSwitch != "" || !p.Waiting {
		t.Errorf("chosen off: %+v", p)
	}
}

// The agent's files are read when the block opens, then not at each of its questions.
func TestTheAgentsFilesAreNotReadAtEachQuestion(t *testing.T) {
	e := makeContextEnv(t)
	if n := e.toolkitReads(); n != 0 {
		t.Fatalf("the files are read with no block open: %d", n)
	}
	if _, err := e.m.Context("b1", true); err != nil {
		t.Fatal(err)
	}
	first := e.toolkitReads()
	for range 50 {
		e.mustContext(t)
	}
	if n := e.toolkitReads(); first != 1 || n > 10 {
		t.Errorf("read %d times on opening, %d in all", first, n)
	}
}

func TestClosingATerminalForgetsItsChoices(t *testing.T) {
	e := makeContextEnv(t)
	e.mustSwitch(t, molten.AgentPartServer, "docs", true)
	e.m.ForgetBlock("b1")
	agentchoices.Forget(e.m.choicesDir, "b1")
	if off, _ := agentchoices.Load(e.m.choicesDir, "b1", "claude"); off != nil {
		t.Errorf("left: %+v", off)
	}
}

// NFR of the brief: the configurations can hold keys and tokens. Read for real, from files that hold some, the block's
// answer and what is kept for the launcher carry names only.
func TestContextNeverCarriesAKey(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	project := filepath.Join(home, "work", "app")
	for path, text := range map[string]string{
		filepath.Join(home, ".claude.json"):                         `{"mcpServers":{"docs":{"command":"docs-server","args":["--key","` + contextSecret + `"],"env":{"K":"` + contextSecret + `"}},"web":{"type":"http","url":"https://example.test/` + contextSecret + `","headers":{"Authorization":"Bearer ` + contextSecret + `"}}}}`,
		filepath.Join(project, ".mcp.json"):                         `{"mcpServers":{"local":{"command":"x","env":{"K":"` + contextSecret + `"}}}}`,
		filepath.Join(home, ".codex", "config.toml"):                "[mcp_servers.docs]\ncommand = \"docs-server\"\nenv = { K = \"" + contextSecret + "\" }\n",
		filepath.Join(home, ".codex", "auth.json"):                  `{"K":"` + contextSecret + `"}`,
		filepath.Join(home, ".kimi-code", "mcp.json"):               `{"mcpServers":{"docs":{"url":"https://example.test/` + contextSecret + `"}}}`,
		filepath.Join(home, ".kimi-code", "config.toml"):            "api_key = \"" + contextSecret + "\"\n",
		filepath.Join(home, ".claude", "skills", "s1", "SKILL.md"):  "---\nname: s1\ndescription: One.\n---\nBody " + contextSecret + "\n",
		filepath.Join(home, ".claude", "settings.json"):             `{"env":{"K":"` + contextSecret + `"}}`,
		filepath.Join(home, ".agents", "skills", "s2", "SKILL.md"):  "---\nname: s2\ndescription: Two.\n---\nBody\n",
		filepath.Join(project, ".git", "config"):                    "",
		filepath.Join(home, ".codex", "skills", "s3", "SKILL.md"):   "---\nname: s3\ndescription: Three.\n---\nBody\n",
		filepath.Join(project, ".kimi-code", "skills", "single.md"): "---\nname: single\ndescription: Four.\n---\nBody\n",
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	env := agenttoolkit.Env{Home: home, Getenv: func(string) string { return "" }}
	m := contextManager(t)
	for agent, read := range map[string]agenttoolkit.Reader{"claude": agenttoolkit.ReadClaude, "codex": agenttoolkit.ReadCodex, "kimi": agenttoolkit.ReadKimi} {
		tk := read(env, project)
		if len(tk.Servers) == 0 || len(tk.Skills) == 0 {
			t.Fatalf("%s: nothing was read: %+v", agent, tk)
		}
		for _, s := range tk.Servers {
			if item, reason := agentchoices.ServerItem(agent, s); reason == "" {
				if _, err := agentchoices.Set(m.choicesDir, "b1", agent, item, true); err != nil {
					t.Fatal(err)
				}
			}
		}
		st := contextStateOf(agent)
		data, err := json.Marshal(m.contextView("b1", st, tk))
		if err != nil {
			t.Fatal(err)
		}
		for _, leak := range []string{contextSecret, "docs-server", "example.test", "Bearer"} {
			if strings.Contains(string(data), leak) {
				t.Errorf("%s: the answer carries %q: %s", agent, leak, data)
			}
		}
	}
	filepath.WalkDir(m.choicesDir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, _ := os.ReadFile(path)
		if strings.Contains(string(data), contextSecret) || strings.Contains(string(data), "docs-server") || !strings.Contains(string(data), "docs") {
			t.Errorf("the choices hold %s", data)
		}
		return nil
	})
}

// An agent cannot turn a tool on or off for itself, nor read another one's context: the windows alone ask.
func TestOnlyAWindowAsksForTheContext(t *testing.T) {
	e := routetest.Make(t)
	link, err := localroute.MakeLink(e.Router, (&routeLink{}).route())
	if err != nil {
		t.Fatal(err)
	}
	data := map[string]any{"blockid": routetest.TerminalBlock, "kind": "server", "name": "docs", "off": true}
	for _, command := range []string{molten.CompanionContextCommand, molten.CompanionContextSwitchCommand, molten.CompanionContextUndoCommand} {
		routetest.MustRefuse(t, link, e.NonWindows(), command, data)
	}
}
