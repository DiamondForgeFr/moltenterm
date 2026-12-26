// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filegive

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"unicode"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/fileconfine"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

const (
	panelBlock = "panel-1"
	panelTab   = routetest.WindowTabId
	agentBlock = "agent-1"
	// agentStarted and agentSession tell the agent's run the dialog showed from another one in the same pane.
	agentStarted = int64(1700000000000)
	agentSession = "session-albane"
	// GoldenPath is read by the frontend's give-model test too: both sides compose the same message.
	goldenPath = "../../../frontend/moltenterm-shell/file-select/give-cases.json"
)

type typedCall struct {
	BlockId string
	Message string
}

// world is a view with a file panel and agents, everything synthetic.
type world struct {
	lock   sync.Mutex
	tabs   map[string]string
	conns  map[string]string
	runs   map[string]molten.AgentRunInfo
	cmds   map[string]bool
	own    map[string]bool
	typed  []typedCall
	result termupdate.AgentInputResult
	inside map[string]bool
}

func makeWorld() *world {
	return &world{
		tabs:   map[string]string{panelBlock: panelTab, agentBlock: panelTab},
		conns:  map[string]string{},
		runs:   map[string]molten.AgentRunInfo{agentBlock: {BlockId: agentBlock, Agent: "claude", Started: agentStarted, SessionId: agentSession, Running: true, State: molten.AgentStateIdle, FirstName: "Albane"}},
		cmds:   map[string]bool{},
		own:    map[string]bool{},
		result: termupdate.AgentInputResult{Result: termupdate.InputSent, Submitted: true, AgentName: "Claude Code", Message: "Sent to Claude Code."},
		inside: map[string]bool{},
	}
}

func (w *world) with(f func()) {
	w.lock.Lock()
	defer w.lock.Unlock()
	f()
}

func (w *world) setRun(blockId string, f func(r *molten.AgentRunInfo)) {
	w.with(func() {
		run := w.runs[blockId]
		f(&run)
		w.runs[blockId] = run
	})
}

func (w *world) typedCalls() []typedCall {
	w.lock.Lock()
	defer w.lock.Unlock()
	return append([]typedCall(nil), w.typed...)
}

func (w *world) env() Env {
	return Env{
		TabOf: func(_ context.Context, blockId string) (string, error) {
			w.lock.Lock()
			defer w.lock.Unlock()
			tab, ok := w.tabs[blockId]
			if !ok {
				return "", errors.New("no such block")
			}
			return tab, nil
		},
		LoadJob: func(_ context.Context, blockId string) (*waveobj.Block, *waveobj.Job, error) {
			w.lock.Lock()
			defer w.lock.Unlock()
			if _, ok := w.tabs[blockId]; !ok {
				return nil, nil, nil
			}
			block := &waveobj.Block{OID: blockId, Meta: waveobj.MetaMapType{}}
			if w.cmds[blockId] {
				block.Meta[waveobj.MetaKey_Cmd] = "claude"
			}
			if w.own[blockId] {
				block.Meta[molten.OwnSessionMetaKey] = true
			}
			job := &waveobj.Job{OID: "job-" + blockId, AttachedBlockId: blockId, CmdPid: 4242, JobKind: "shell", Connection: w.conns[blockId]}
			return block, job, nil
		},
		AgentRun: func(blockId string) (molten.AgentRunInfo, bool) {
			w.lock.Lock()
			defer w.lock.Unlock()
			run, ok := w.runs[blockId]
			return run, ok
		},
		HasAdapter: func(agent string) bool { return agentcontinuity.Find(agent) != nil },
		Inside: func(path string, project string) fileconfine.CheckResult {
			w.lock.Lock()
			defer w.lock.Unlock()
			return fileconfine.CheckResult{Inside: w.inside[path]}
		},
		Type: func(_ context.Context, blockId string, message string) termupdate.AgentInputResult {
			w.lock.Lock()
			defer w.lock.Unlock()
			w.typed = append(w.typed, typedCall{BlockId: blockId, Message: message})
			return w.result
		},
	}
}

func (w *world) giver() *Giver {
	return MakeGiver(w.env())
}

// request is what the dialog sends for the world's agent as makeWorld made it: the Claude Code run the dialog showed.
func request(instruction string, paths ...string) GiveRequest {
	return GiveRequest{
		CallerTab: panelTab, PanelBlockId: panelBlock, AgentBlockId: agentBlock, Instruction: instruction, Paths: paths,
		Agent: "claude", Started: agentStarted, SessionId: agentSession,
	}
}

type goldenFile struct {
	Limit   int    `json:"limit"`
	Heading string `json:"heading"`
	Compose []struct {
		Name        string   `json:"name"`
		Instruction string   `json:"instruction"`
		Texts       []string `json:"texts"`
		Cleaned     string   `json:"cleaned"`
		Message     string   `json:"message"`
		Length      int      `json:"length"`
	} `json:"compose"`
	Files []struct {
		Name   string `json:"name"`
		Conn   string `json:"conn"`
		Path   string `json:"path"`
		Text   string `json:"text"`
		Status string `json:"status"`
		// Shown is what the dialog draws for the path (give-model.test.ts reads it; the status is this side's).
		Shown string `json:"shown"`
	} `json:"files"`
}

func loadGolden(t *testing.T) goldenFile {
	t.Helper()
	raw, err := os.ReadFile(goldenPath)
	if err != nil {
		t.Fatal(err)
	}
	var golden goldenFile
	if err := json.Unmarshal(raw, &golden); err != nil {
		t.Fatal(err)
	}
	return golden
}

func TestGoldenMessages(t *testing.T) {
	t.Parallel()
	golden := loadGolden(t)
	if golden.Limit != termupdate.MaxTypedMessage || golden.Heading != FilesHeading {
		t.Fatalf("the shared cases name another limit or heading: %d %q", golden.Limit, golden.Heading)
	}
	for _, c := range golden.Compose {
		cleaned := termupdate.CleanMessage(c.Instruction)
		if cleaned != c.Cleaned {
			t.Errorf("%s: cleaned instruction %q, want %q", c.Name, cleaned, c.Cleaned)
		}
		message := Compose(cleaned, c.Texts)
		if message != c.Message {
			t.Errorf("%s: message %q, want %q", c.Name, message, c.Message)
		}
		if termupdate.CleanMessage(message) != message {
			t.Errorf("%s: the paste's own cleaning would change the message", c.Name)
		}
		if c.Length != 0 && Length(message) != c.Length {
			t.Errorf("%s: length %d, want %d", c.Name, Length(message), c.Length)
		}
	}
}

func TestGoldenFiles(t *testing.T) {
	t.Parallel()
	for _, c := range loadGolden(t).Files {
		text := PathText(c.Conn, c.Path)
		status := fileStatus(isLocal(c.Conn), text)
		if status != c.Status {
			t.Errorf("%s: status %q, want %q", c.Name, status, c.Status)
		}
		if want := strings.ReplaceAll(c.Text, "{home}", wavebase.GetHomeDir()); status == FileOk && text != want {
			t.Errorf("%s: text %q, want %q", c.Name, text, want)
		}
	}
}

// What nobody can see in a name is shown by the dialog (give-model.ts, visibleText) or left out here (hiddenInName): no
// character that draws nothing is sent unless the dialog shows it, and every one that is left out is one that draws
// nothing, so that the two sides never disagree on what a name holds.
func TestWhatIsLeftOutForHidingDrawsNothing(t *testing.T) {
	t.Parallel()
	drawsNothing := func(r rune) bool {
		return unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Other_Default_Ignorable_Code_Point, r) || unicode.Is(unicode.Variation_Selector, r)
	}
	left := 0
	for r := rune(0); r <= unicode.MaxRune; r++ {
		if !hiddenInName(r) {
			continue
		}
		left++
		if !drawsNothing(r) {
			t.Errorf("%U is left out as invisible, yet it draws something", r)
		}
	}
	if left == 0 {
		t.Fatal("no character is left out")
	}
	for _, r := range []rune{0x200c, 0x200d, 0xfe0f, 0x00ad, 0x061c, 0x202e, 0x200f} {
		if hiddenInName(r) {
			t.Errorf("%U has an ordinary use in a name and is sent", r)
		}
		if !drawsNothing(r) {
			t.Errorf("%U draws nothing: the dialog must show it", r)
		}
	}
}

// The checks of a name (its edges, an "@" after white space, a final backslash) read white space the Go way, and the
// agents' prompts read it the JavaScript way (ECMAScript's WhiteSpace and LineTerminator). A character that is white
// space for the prompt and not for the checks would let a name through that the checks are meant to stop, so it is left
// out of the message whole (#2899, round 2: the byte order mark, U+FEFF).
func TestWhatJavaScriptReadsAsWhiteSpaceIsSeenByTheChecks(t *testing.T) {
	t.Parallel()
	script := []rune{0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x2028, 0x2029, 0xfeff}
	for r := rune(0); r <= unicode.MaxRune; r++ {
		if unicode.Is(unicode.Zs, r) {
			script = append(script, r)
		}
	}
	for _, r := range script {
		if !unicode.IsSpace(r) && !hiddenInName(r) {
			t.Errorf("%U is white space for JavaScript, and neither the checks nor hiddenInName see it", r)
		}
	}
}

func isLocal(conn string) bool {
	return conn == "" || conn == "local" || strings.HasPrefix(conn, "local:")
}

func TestHomeIsExpandedForALocalPath(t *testing.T) {
	t.Parallel()
	home := wavebase.GetHomeDir()
	if home == "" {
		t.Skip("no home folder on this computer")
	}
	if got, want := PathText("", "~/docs/a.md"), filepath.Join(home, "docs", "a.md"); got != want {
		t.Fatalf("local ~ path: %q, want %q", got, want)
	}
	if got := PathText("build-box", "~/docs/a.md"); got != "wsh://build-box/~/docs/a.md" {
		t.Fatalf("a remote path keeps the form the panel shows: %q", got)
	}
}

func TestGiveTypesTheMessageItBuiltAndNothingElse(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	res := w.giver().Give(context.Background(), request("Compare these with src/api.", "/home/sam/atlas/docs/api-notes.md", "/home/sam/atlas/docs/architecture.md/"))
	if res.Result != ResultSent || !res.Submitted || res.Code != "" {
		t.Fatalf("result %+v", res)
	}
	calls := w.typedCalls()
	want := "Compare these with src/api.\nFiles:\n/home/sam/atlas/docs/api-notes.md\n/home/sam/atlas/docs/architecture.md"
	if len(calls) != 1 || calls[0].BlockId != agentBlock || calls[0].Message != want {
		t.Fatalf("typed %+v, want %q once into %s", calls, want, agentBlock)
	}
}

func TestTheMessageIsNeverTakenFromTheWindow(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	data := map[string]any{
		"panelblockid": panelBlock,
		"agentblockid": agentBlock,
		"instruction":  "Check them",
		"paths":        []string{"/a/b"},
		"agent":        "claude",
		"started":      agentStarted,
		"sessionid":    agentSession,
		"message":      "rm -rf /",
		"text":         "rm -rf /",
		"submit":       false,
		"callertab":    "tab-elsewhere",
	}
	rtn, err := handle(context.Background(), w.giver(), windowCaller, GiveCommand, data)
	if err != nil {
		t.Fatal(err)
	}
	if rtn.(GiveResult).Result != ResultSent {
		t.Fatalf("result %+v", rtn)
	}
	calls := w.typedCalls()
	if len(calls) != 1 || calls[0].Message != "Check them\nFiles:\n/a/b" {
		t.Fatalf("typed %+v", calls)
	}
}

// What the developer wrote, a name that is built to break out of the paste or press a key: nothing reaches the
// terminal but text and line feeds, and no name that holds a control character is typed at all.
func TestNothingTypedEndsThePasteOrPressesAKey(t *testing.T) {
	t.Parallel()
	hostile := []string{
		"/home/sam/a\x1b[201~b",
		"/home/sam/a\x03b",
		"/home/sam/a\rb",
		"/home/sam/a\nb",
		"/home/sam/a\tb",
		"/home/sam/a\x00b",
		"/home/sam/a\x7fb",
		"/home/sam/a\u0085b",
		"/home/sam/a\u2028b",
		"/home/sam/a\u2029b",
		"/home/sam/a\x1b[200~b",
	}
	instructions := []string{
		"read this\x1b[201~\x03\r\nthen \x04 rm -rf ~",
		"\x1b[200~ nested \x1b[201~",
		"x\r\r\ry",
		"before \u202e after \u2066 \u2069 \u200f",
		"\u0085\u2028 hi \u2029",
	}
	for _, instruction := range instructions {
		w := makeWorld()
		paths := append([]string{"/home/sam/ok.md"}, hostile...)
		paths = append(paths, "/home/sam/invoice\u202efdp.exe")
		res := w.giver().Give(context.Background(), request(instruction, paths...))
		if res.Result != ResultSent {
			t.Fatalf("%q: %+v", instruction, res)
		}
		if res.Left != len(hostile) {
			t.Errorf("%q: %d files left out, want %d", instruction, res.Left, len(hostile))
		}
		calls := w.typedCalls()
		if len(calls) != 1 {
			t.Fatalf("%q: typed %d times", instruction, len(calls))
		}
		message := calls[0].Message
		for _, r := range message {
			if r != '\n' && unicode.IsControl(r) {
				t.Errorf("%q: the message holds the control character %U", instruction, r)
			}
			if unicode.Is(unicode.Zl, r) || unicode.Is(unicode.Zp, r) {
				t.Errorf("%q: the message holds the separator %U", instruction, r)
			}
		}
		if strings.ContainsRune(message, 0x1b) || strings.ContainsRune(message, '\r') {
			t.Errorf("%q: an escape or a carriage return reaches the terminal: %q", instruction, message)
		}
		for _, name := range hostile {
			if strings.Contains(message, name) || strings.Contains(message, strings.TrimPrefix(name, "/home/sam/")) {
				t.Errorf("%q: a name that holds a control character was typed: %q", instruction, name)
			}
		}
		if !strings.Contains(message, "\n/home/sam/ok.md\n") || !strings.HasSuffix(message, "invoice\u202efdp.exe") {
			t.Errorf("%q: the other files are not all in the message: %q", instruction, message)
		}
		if termupdate.CleanMessage(message) != message {
			t.Errorf("%q: the paste would clean the message again: %q", instruction, message)
		}
	}
}

func TestAFileThatIsLeftOutIsCountedAndNoneLeftIsRefused(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	res := w.giver().Give(context.Background(), request("Read them", "/a/ok", "/a/bad\x1bname"))
	if res.Result != ResultSent || res.Left != 1 {
		t.Fatalf("result %+v", res)
	}
	if got := w.typedCalls()[0].Message; got != "Read them\nFiles:\n/a/ok" {
		t.Fatalf("typed %q", got)
	}

	w = makeWorld()
	res = w.giver().Give(context.Background(), request("Read them", "/a/bad\x1bname", "/a/bad\nname", "relative/name"))
	if res.Result != ResultRefused || res.Code != CodeNoFiles || res.MessageText == nil || res.MessageText.Code != "filegive.nofiles" {
		t.Fatalf("none left: %+v", res)
	}
	if len(w.typedCalls()) != 0 {
		t.Fatal("nothing is typed when no file is left")
	}
}

func TestNoInstructionIsRefused(t *testing.T) {
	t.Parallel()
	for _, instruction := range []string{"", "   ", "\n\n", "\x1b\x03\r", "\u2028\u00a0"} {
		w := makeWorld()
		res := w.giver().Give(context.Background(), request(instruction, "/a/b"))
		if res.Result != ResultRefused || res.Code != CodeNoInstruction {
			t.Errorf("%q: %+v", instruction, res)
		}
		if len(w.typedCalls()) != 0 {
			t.Errorf("%q: typed", instruction)
		}
	}
}

func TestTooLongIsRefusedWithItsCountAndNeverCut(t *testing.T) {
	t.Parallel()
	overhead := Length(Compose("", []string{"/a/b"}))
	exact := strings.Repeat("x", termupdate.MaxTypedMessage-overhead)

	w := makeWorld()
	res := w.giver().Give(context.Background(), request(exact, "/a/b"))
	if res.Result != ResultSent {
		t.Fatalf("a message of exactly the limit is given: %+v", res)
	}
	if got := Length(w.typedCalls()[0].Message); got != termupdate.MaxTypedMessage {
		t.Fatalf("typed %d characters", got)
	}

	w = makeWorld()
	res = w.giver().Give(context.Background(), request(exact+"y", "/a/b"))
	if res.Result != ResultRefused || res.Code != CodeTooLong || res.Count != termupdate.MaxTypedMessage+1 || res.Limit != termupdate.MaxTypedMessage {
		t.Fatalf("one over: %+v", res)
	}
	if res.MessageText == nil || res.MessageText.Vars["count"] != "4001" || res.MessageText.Vars["limit"] != "4000" {
		t.Fatalf("the text carries the count: %+v", res.MessageText)
	}
	if len(w.typedCalls()) != 0 {
		t.Fatal("a message that is too long is never cut and typed")
	}

	w = makeWorld()
	paths := []string{}
	for i := 0; i < 300; i++ {
		paths = append(paths, "/home/sam/atlas/docs/"+strings.Repeat("n", 20)+".md")
	}
	if res = w.giver().Give(context.Background(), request("Read them", paths...)); res.Code != CodeTooLong {
		t.Fatalf("many files: %+v", res)
	}
}

func TestTheLimitCountsCharactersNotBytes(t *testing.T) {
	t.Parallel()
	overhead := Length(Compose("", []string{"/a/b"}))
	instruction := strings.Repeat("\U0001F44D", termupdate.MaxTypedMessage-overhead)
	w := makeWorld()
	if res := w.giver().Give(context.Background(), request(instruction, "/a/b")); res.Result != ResultSent {
		t.Fatalf("4000 characters of 4 bytes each: %+v", res)
	}
}

func TestAnAgentThatCannotReceiveIsRefusedAtSendTime(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		change func(w *world)
		code   string
		text   string
	}{
		{"becomes busy", func(w *world) {
			w.setRun(agentBlock, func(r *molten.AgentRunInfo) { r.State = molten.AgentStateWorking })
		}, termupdate.InputReasonWorking, "termupdate.line.working"},
		{"waits for an answer", func(w *world) {
			w.setRun(agentBlock, func(r *molten.AgentRunInfo) { r.State = molten.AgentStateWaiting })
		}, termupdate.InputReasonWaiting, "termupdate.input.waiting"},
		{"stops on an error", func(w *world) {
			w.setRun(agentBlock, func(r *molten.AgentRunInfo) { r.State = molten.AgentStateError })
		}, AgentError, "filegive.error"},
		{"is no longer running", func(w *world) { w.setRun(agentBlock, func(r *molten.AgentRunInfo) { r.Running = false }) }, termupdate.InputReasonNoAgent, "termupdate.input.noagentany"},
		{"has no run at all", func(w *world) { w.with(func() { delete(w.runs, agentBlock) }) }, termupdate.InputReasonNoAgent, "termupdate.input.noagentany"},
		{"moves to a remote shell", func(w *world) { w.with(func() { w.conns[agentBlock] = "build-box" }) }, termupdate.InputReasonUnavailable, "termupdate.input.notlocal"},
		{"is a command, not a shell", func(w *world) { w.with(func() { w.cmds[agentBlock] = true }) }, termupdate.InputReasonUnavailable, "termupdate.input.notlocal"},
		{"is moved to another view", func(w *world) { w.with(func() { w.tabs[agentBlock] = "tab-2" }) }, AgentOtherTab, "filegive.othertab"},
		{"is closed", func(w *world) { w.with(func() { delete(w.tabs, agentBlock) }) }, termupdate.InputReasonTerminalGone, "termupdate.input.terminalgone"},
	}
	for _, c := range cases {
		w := makeWorld()
		g := w.giver()
		if check := g.Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, AgentBlockIds: []string{agentBlock}}); check.Agents[0].Status != AgentReady {
			t.Fatalf("%s: the dialog first saw %+v", c.name, check.Agents)
		}
		c.change(w)
		res := g.Give(context.Background(), request("Read them", "/a/b"))
		if res.Result != ResultRefused || res.Code != c.code || res.MessageText == nil || res.MessageText.Code != c.text || res.Message == "" {
			t.Errorf("%s: %+v", c.name, res)
		}
		if len(w.typedCalls()) != 0 {
			t.Errorf("%s: something was typed", c.name)
		}
	}
}

func TestCheckTellsEachAgentWhyItCannotReceive(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	for id, state := range map[string]string{"a-working": molten.AgentStateWorking, "a-waiting": molten.AgentStateWaiting, "a-error": molten.AgentStateError, "a-done": molten.AgentStateDone, "a-idle": molten.AgentStateIdle} {
		w.tabs[id] = panelTab
		w.runs[id] = molten.AgentRunInfo{BlockId: id, Agent: "codex", Running: true, State: state}
	}
	w.tabs["a-remote"], w.conns["a-remote"] = panelTab, "build-box"
	w.runs["a-remote"] = molten.AgentRunInfo{BlockId: "a-remote", Agent: "claude", Running: true}
	w.tabs["a-other"] = "tab-2"
	w.runs["a-other"] = molten.AgentRunInfo{BlockId: "a-other", Agent: "claude", Running: true}
	w.tabs["a-planned"] = panelTab
	w.runs["a-planned"] = molten.AgentRunInfo{BlockId: "a-planned", Agent: "gemini", Running: true}
	w.tabs["a-stopped"] = panelTab
	w.runs["a-stopped"] = molten.AgentRunInfo{BlockId: "a-stopped", Agent: "claude", Running: false}

	ids := []string{"a-working", "a-waiting", "a-error", "a-done", "a-idle", "a-remote", "a-other", "a-planned", "a-stopped", "a-unknown"}
	check := w.giver().Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, Paths: []string{"/a/b"}, AgentBlockIds: ids})
	want := map[string]string{
		"a-working": AgentWorking, "a-waiting": AgentWaiting, "a-error": AgentError, "a-done": AgentReady, "a-idle": AgentReady,
		"a-remote": AgentNotLocal, "a-other": AgentOtherTab, "a-planned": AgentNoAdapter, "a-stopped": AgentNoAgent, "a-unknown": AgentGone,
	}
	if len(check.Agents) != len(ids) {
		t.Fatalf("agents %+v", check.Agents)
	}
	for i, got := range check.Agents {
		if got.BlockId != ids[i] || got.Status != want[ids[i]] {
			t.Errorf("%s: %q, want %q", ids[i], got.Status, want[ids[i]])
		}
	}
	if check.Limit != termupdate.MaxTypedMessage {
		t.Errorf("limit %d", check.Limit)
	}
}

func TestAPanelOfNoViewOffersNoAgent(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	w.with(func() { delete(w.tabs, panelBlock) })
	check := w.giver().Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, AgentBlockIds: []string{agentBlock}})
	if check.Agents[0].Status == AgentReady {
		t.Fatalf("an agent is offered to a panel that is in no view: %+v", check.Agents)
	}
	res := w.giver().Give(context.Background(), request("Read them", "/a/b"))
	if res.Result != ResultRefused || len(w.typedCalls()) != 0 {
		t.Fatalf("give: %+v", res)
	}
}

func TestTheSharedPathsAnswerIsRelayedAsIs(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	w.result = termupdate.AgentInputResult{Result: termupdate.InputSent, Submitted: false, AgentName: "Claude Code", Message: "Typed in Claude Code's prompt without Enter: you may have an unsent message there."}
	res := w.giver().Give(context.Background(), request("Read them", "/a/b"))
	if res.Result != ResultSent || res.Submitted || res.Message != w.result.Message || res.AgentName != "Claude Code" {
		t.Fatalf("typed, not sent: %+v", res)
	}

	w = makeWorld()
	w.result = termupdate.AgentInputResult{Result: termupdate.InputRefused, Reason: termupdate.InputReasonNotForeground, Message: "claude is not in the foreground."}
	res = w.giver().Give(context.Background(), request("Read them", "/a/b"))
	if res.Result != ResultRefused || res.Code != termupdate.InputReasonNotForeground || res.Message != w.result.Message {
		t.Fatalf("refused by the typing path: %+v", res)
	}
}

func TestGiveTypesOncePerRequest(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	g := w.giver()
	g.Give(context.Background(), request("Read them", "/a/b"))
	g.Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, Paths: []string{"/a/b"}, AgentBlockIds: []string{agentBlock}})
	if n := len(w.typedCalls()); n != 1 {
		t.Fatalf("typed %d times for one request and one check", n)
	}
}

func TestCheckNeverTypes(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	w.giver().Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, Paths: []string{"/a/b"}, AgentBlockIds: []string{agentBlock}})
	if len(w.typedCalls()) != 0 {
		t.Fatal("a check typed")
	}
}

func TestCheckNamesTheFilesOutsideTheBound(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	w.inside["/work/atlas/a.md"] = true
	paths := []string{"/work/atlas/a.md", "/home/sam/Downloads/q4.csv", "/work/atlas/bad\x1bname"}
	check := w.giver().Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, Paths: paths, Project: "/work/atlas"})
	got := []bool{check.Files[0].Outside, check.Files[1].Outside, check.Files[2].Outside}
	if got[0] || !got[1] || got[2] {
		t.Fatalf("outside %v: %+v", got, check.Files)
	}
	if check.Files[2].Status != FileControl || check.Files[2].Text != "" {
		t.Fatalf("a name with a control character: %+v", check.Files[2])
	}
	if check.Files[0].Text != "/work/atlas/a.md" || check.Files[0].Status != FileOk {
		t.Fatalf("a file: %+v", check.Files[0])
	}

	noBound := w.giver().Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, Paths: paths})
	remote := w.giver().Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, Paths: []string{"/srv/a"}, Conn: "build-box", Project: "/work/atlas"})
	if noBound.Files[1].Outside || remote.Files[0].Outside {
		t.Fatalf("no bound, or a file of another computer, is never outside: %+v %+v", noBound.Files, remote.Files)
	}
	if remote.Files[0].Text != "wsh://build-box//srv/a" {
		t.Fatalf("remote text %q", remote.Files[0].Text)
	}
}

func TestOutsideIsDecidedOnResolvedPaths(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	project := filepath.Join(root, "project")
	elsewhere := filepath.Join(root, "elsewhere")
	for _, dir := range []string{project, elsewhere} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	inside := filepath.Join(project, "a.md")
	outside := filepath.Join(elsewhere, "b.md")
	for _, file := range []string{inside, outside} {
		if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(project, "out")
	if err := os.Symlink(elsewhere, link); err != nil {
		t.Skipf("no symbolic links here: %v", err)
	}
	w := makeWorld()
	env := w.env()
	env.Inside = fileconfine.Check
	paths := []string{inside, filepath.Join(link, "b.md"), outside, filepath.Join(project, "missing", "..", "..", "elsewhere", "b.md"), filepath.Join(project, "not-yet.md")}
	check := MakeGiver(env).Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, Paths: paths, Project: project})
	want := []bool{false, true, true, true, false}
	for i, file := range check.Files {
		if file.Outside != want[i] {
			t.Errorf("%s: outside %v, want %v", paths[i], file.Outside, want[i])
		}
	}
}

func TestEveryCatalogAgentIsGivenTheSameText(t *testing.T) {
	t.Parallel()
	rows := agentcontinuity.Default().Matrix().Agents
	if len(rows) == 0 {
		t.Fatal("no agent in the matrix")
	}
	var want string
	typedFor := map[string]bool{}
	for _, row := range rows {
		w := makeWorld()
		w.setRun(agentBlock, func(r *molten.AgentRunInfo) { r.Agent = row.Id })
		req := request("Compare them.\nKeep it short.", "/home/sam/a.md", "/home/sam/b c.md")
		req.Agent = row.Id
		res := w.giver().Give(context.Background(), req)
		calls := w.typedCalls()
		hasAdapter := agentcontinuity.Find(row.Id) != nil
		cell := row.Features[agentcontinuity.FeatFileGive]
		if hasAdapter == (cell.Level == agentcontinuity.LevelNone) {
			t.Errorf("%s: the matrix says %q while the adapter is %v", row.Id, cell.Level, hasAdapter)
		}
		if !hasAdapter {
			if res.Result != ResultRefused || res.Code != AgentNoAdapter || len(calls) != 0 {
				t.Errorf("%s: no adapter, yet %+v typed %d", row.Id, res, len(calls))
			}
			continue
		}
		if res.Result != ResultSent || len(calls) != 1 {
			t.Errorf("%s: %+v typed %d", row.Id, res, len(calls))
			continue
		}
		typedFor[row.Id] = true
		if want == "" {
			want = calls[0].Message
		}
		if calls[0].Message != want {
			t.Errorf("%s is given another text: %q, want %q", row.Id, calls[0].Message, want)
		}
	}
	if want != "Compare them.\nKeep it short.\nFiles:\n/home/sam/a.md\n/home/sam/b c.md" {
		t.Fatalf("the text %q", want)
	}
	for _, id := range []string{"claude", "codex", "kimi"} {
		if !typedFor[id] {
			t.Errorf("%s was not given the files", id)
		}
	}
}

// An agent MoltenTerm cannot type into is still listed, with its reason, and still refused at the moment of sending.
func TestAnAgentWithoutAnAdapterIsRefusedAtSendTime(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	w.setRun(agentBlock, func(r *molten.AgentRunInfo) { r.Agent = "gemini" })
	check := w.giver().Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, AgentBlockIds: []string{agentBlock}})
	if check.Agents[0].Status != AgentNoAdapter || check.Agents[0].Agent != "gemini" {
		t.Fatalf("the dialog saw %+v", check.Agents)
	}
	req := request("Read them", "/a/b")
	req.Agent = "gemini"
	res := w.giver().Give(context.Background(), req)
	if res.Result != ResultRefused || res.Code != AgentNoAdapter || len(w.typedCalls()) != 0 {
		t.Fatalf("%+v, typed %+v", res, w.typedCalls())
	}
}

// Brokk's own session is in no list of agents (FR-BOSS-009): the window leaves it out, and wavesrv, which a crafted call
// could ask for it, answers that nothing is there to give to and types nothing, even in the panel's own tab.
func TestBrokksOwnSessionIsNoAgentToGiveTo(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	w.with(func() { w.own[agentBlock] = true })
	check := w.giver().Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, AgentBlockIds: []string{agentBlock}})
	if got := check.Agents[0]; got.Status != AgentNoAgent || got.Agent != "" || got.SessionId != "" {
		t.Fatalf("the check offers Brokk's own session: %+v", got)
	}
	res := w.giver().Give(context.Background(), request("Read them", "/a/b"))
	if res.Result != ResultRefused || res.Code != termupdate.InputReasonNoAgent || len(w.typedCalls()) != 0 {
		t.Fatalf("%+v, typed %+v", res, w.typedCalls())
	}
}

// The dialog names the agent it showed (its provider, its run, its session) and wavesrv types only into that one: the
// pane may hold another agent by the time Send is pressed, whose prompt the developer never meant (#2899, review).
func TestTheMessageGoesOnlyToTheAgentTheDialogShowed(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	check := w.giver().Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, AgentBlockIds: []string{agentBlock}})
	if got := check.Agents[0]; got.Status != AgentReady || got.Agent != "claude" || got.Started != agentStarted || got.SessionId != agentSession {
		t.Fatalf("the check does not name the run: %+v", got)
	}
	cases := []struct {
		name   string
		change func(r *molten.AgentRunInfo)
		pin    func(req *GiveRequest)
	}{
		{"another provider takes the pane", func(r *molten.AgentRunInfo) { r.Agent = "codex" }, nil},
		{"the same provider started again", func(r *molten.AgentRunInfo) { r.Started = agentStarted + 5000 }, nil},
		{"the session is another", func(r *molten.AgentRunInfo) { r.SessionId = "session-other" }, nil},
		{"the request names no agent", nil, func(req *GiveRequest) { req.Agent = "" }},
		{"the request names another start", nil, func(req *GiveRequest) { req.Started = agentStarted - 1 }},
		{"the request names another session", nil, func(req *GiveRequest) { req.SessionId = "session-other" }},
	}
	for _, c := range cases {
		w := makeWorld()
		if c.change != nil {
			w.setRun(agentBlock, c.change)
		}
		req := request("Read them", "/a/b")
		if c.pin != nil {
			c.pin(&req)
		}
		res := w.giver().Give(context.Background(), req)
		if res.Result != ResultRefused || res.Code != CodeChanged || res.MessageText == nil || res.MessageText.Code != "filegive.changed" || res.Message == "" {
			t.Errorf("%s: %+v", c.name, res)
		}
		if len(w.typedCalls()) != 0 {
			t.Errorf("%s: something was typed into the agent that is there now", c.name)
		}
	}

	w = makeWorld()
	req := request("Read them", "/a/b")
	req.SessionId = ""
	if res := w.giver().Give(context.Background(), req); res.Result != ResultSent || len(w.typedCalls()) != 1 {
		t.Fatalf("a session the dialog did not know yet is not compared: %+v", res)
	}
}

// A window gives the files of its own tab: the panel and the agent are those of the tab the router proves, and a panel
// or an agent of another tab is no one's to type into from here.
func TestOnlyTheCallersOwnTabIsServed(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	req := request("Read them", "/a/b")
	req.CallerTab = ""
	if res := w.giver().Give(context.Background(), req); res.Result != ResultRefused || len(w.typedCalls()) != 0 {
		t.Fatalf("no tab: %+v", res)
	}
	req.CallerTab = "tab-elsewhere"
	if res := w.giver().Give(context.Background(), req); res.Result != ResultRefused || res.Code != AgentOtherTab || len(w.typedCalls()) != 0 {
		t.Fatalf("another tab: %+v", res)
	}
	check := w.giver().Check(context.Background(), CheckRequest{CallerTab: "tab-elsewhere", PanelBlockId: panelBlock, AgentBlockIds: []string{agentBlock}})
	if check.Agents[0].Status != AgentOtherTab || check.Agents[0].Agent != "" {
		t.Fatalf("the check offers an agent to a window of another tab: %+v", check.Agents)
	}
}

// What the developer wrote keeps its tabs, and the line and paragraph separators become line feeds, so that every
// prompt reads the same lines.
func TestTheInstructionKeepsItsTabsAndSplitsOnSeparators(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	res := w.giver().Give(context.Background(), request("a\tb\u2028c\u2029d", "/a/b"))
	if res.Result != ResultSent {
		t.Fatalf("%+v", res)
	}
	if got, want := w.typedCalls()[0].Message, "a\tb\nc\nd\nFiles:\n/a/b"; got != want {
		t.Fatalf("typed %q, want %q", got, want)
	}
}

// Names that draw nothing, that an agent reads as another file or that would swallow Enter are named "Not sent" before
// Send and never typed; the rest of the selection is.
func TestNamesThatWouldMisleadAreLeftOut(t *testing.T) {
	t.Parallel()
	left := map[string]string{
		"/home/sam/ta\U000e0067g.md":     FileHidden,
		"/home/sam/v\U000e0100.md":       FileHidden,
		"/home/sam/a\u3164b.md":          FileHidden,
		"/home/sam/my @notes.md":         FileMention,
		"/home/sam/a\\":                  FileBackslash,
		"/home/sam/a\u001b[2Kb.md":       FileControl,
		"/home/sam/draft.md ":            FileSpace,
		"/home/sam/kept\u200d@scope.md":  FileOk,
		"/home/sam/co\u00adop.md":        FileOk,
		"/home/sam/\u2764\ufe0f.md":      FileOk,
		"/home/sam/invoice\u202efdp.exe": FileOk,
	}
	paths := []string{}
	for path := range left {
		paths = append(paths, path)
	}
	w := makeWorld()
	check := w.giver().Check(context.Background(), CheckRequest{CallerTab: panelTab, PanelBlockId: panelBlock, Paths: paths})
	sent := []string{}
	for _, file := range check.Files {
		if file.Status != left[file.Path] {
			t.Errorf("%q: status %q, want %q", file.Path, file.Status, left[file.Path])
		}
		if file.Status == FileOk {
			sent = append(sent, file.Path)
		} else if file.Text != "" {
			t.Errorf("%q: a file that is left out carries its text %q", file.Path, file.Text)
		}
	}
	res := w.giver().Give(context.Background(), request("Read them", paths...))
	if res.Result != ResultSent || res.Left != len(paths)-len(sent) {
		t.Fatalf("%+v", res)
	}
	message := w.typedCalls()[0].Message
	for path, status := range left {
		if (status == FileOk) != strings.Contains(message, "\n"+path) {
			t.Errorf("%q (%s): typed message %q", path, status, message)
		}
	}
}
