// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
)

// The message the file panel gives an agent (pkg/molten/filegive, FR-FILE-006, #2899) is typed by TypeMessageLine and no
// other way. The messages are the shared cases pkg/molten/filegive and the frontend's give-model test compose too: what
// reaches the terminal is the message, as one bracketed paste, then Enter, for every agent that has an adapter, and
// nothing for an agent that has none.
const giveCasesPath = "../../../frontend/moltenterm-shell/file-select/give-cases.json"

func giveMessages(t *testing.T) []string {
	t.Helper()
	raw, err := os.ReadFile(giveCasesPath)
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Compose []struct {
			Message string `json:"message"`
		} `json:"compose"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	var rtn []string
	for _, c := range cases.Compose {
		rtn = append(rtn, c.Message)
	}
	if len(rtn) == 0 {
		t.Fatal("no shared message")
	}
	return rtn
}

func givenTerm(id string, executable string) *inputTerm {
	f := claudeInputTerm()
	f.procs[1].Name = executable
	f.run.Agent = id
	f.state.Draft = false
	return f
}

func TestGivenFilesAreTypedAsOnePasteForEveryCatalogAgent(t *testing.T) {
	messages := giveMessages(t)
	adapters := agentcontinuity.Default().Adapters()
	if len(adapters) < 3 {
		t.Fatalf("the catalog has %d agents with an adapter", len(adapters))
	}
	for _, a := range adapters {
		for _, message := range messages {
			f := givenTerm(a.Id(), a.Executable())
			setRunningUpdater(MakeUpdater(f.env()))
			out := TypeMessageLine(context.Background(), "b1", message)
			setRunningUpdater(nil)
			want := pasteStart + message + pasteEnd + "|\r"
			if out.Result != InputSent || !out.Submitted || strings.Join(f.input, "|") != want {
				t.Errorf("%s, %q: %+v, typed %q", a.Id(), message, out, f.input)
			}
			if len(f.input) != 2 {
				t.Errorf("%s: %d steps, want the paste and Enter", a.Id(), len(f.input))
			}
			if strings.Count(f.input[0], pasteEnd) != 1 || strings.Count(f.input[0], pasteStart) != 1 || !strings.HasSuffix(f.input[0], pasteEnd) {
				t.Errorf("%s: the paste does not hold exactly its own start and end: %q", a.Id(), f.input[0])
			}
			if strings.ContainsAny(strings.TrimSuffix(strings.TrimPrefix(f.input[0], pasteStart), pasteEnd), "\r\x1b\x03\x00\x7f") {
				t.Errorf("%s: a key or an escape inside the paste: %q", a.Id(), f.input[0])
			}
		}
	}
}

func TestGivenFilesAreTypedWithoutEnterOverADraft(t *testing.T) {
	message := giveMessages(t)[0]
	for _, a := range agentcontinuity.Default().Adapters() {
		f := givenTerm(a.Id(), a.Executable())
		f.state.Draft = true
		setRunningUpdater(MakeUpdater(f.env()))
		out := TypeMessageLine(context.Background(), "b1", message)
		setRunningUpdater(nil)
		if out.Result != InputSent || out.Submitted || strings.Join(f.input, "|") != pasteStart+message+pasteEnd {
			t.Errorf("%s: a draft is never sent with the files: %+v, typed %q", a.Id(), out, f.input)
		}
	}
}

// Codex has no documented key that leaves its shell mode: where the watch did not follow the mode, the files are typed
// and the developer presses Enter after looking, which the dialog says ("typed, not sent").
func TestGivenFilesAreTypedWithoutEnterWhenTheShellModeIsNotKnown(t *testing.T) {
	message := giveMessages(t)[0]
	f := givenTerm("codex", "codex")
	f.state.ShellKnown = false
	setRunningUpdater(MakeUpdater(f.env()))
	out := TypeMessageLine(context.Background(), "b1", message)
	setRunningUpdater(nil)
	if out.Result != InputSent || out.Submitted || out.MessageText == nil || out.MessageText.Code != "termupdate.line.typedshell" {
		t.Fatalf("typed, not sent: %+v", out)
	}
	if got := strings.Join(f.input, "|"); got != pasteStart+message+pasteEnd {
		t.Fatalf("typed %q", f.input)
	}
}

// A prompt that may be in the shell mode is left first by the agent's own key, never by anything the message holds.
func TestGivenFilesAreSentAfterTheKeyThatLeavesTheShellMode(t *testing.T) {
	message := giveMessages(t)[0]
	f := givenTerm("claude", "claude")
	f.state.ShellKnown = false
	setRunningUpdater(MakeUpdater(f.env()))
	out := TypeMessageLine(context.Background(), "b1", message)
	setRunningUpdater(nil)
	if out.Result != InputSent || !out.Submitted || strings.Join(f.input, "|") != keyBackspace+"|"+pasteStart+message+pasteEnd+"|\r" {
		t.Fatalf("got %+v, typed %q", out, f.input)
	}
}

// Whatever the instruction holds, the terminal gets one paste and one Enter: no key, no escape, no second end of paste.
func TestWhatTheDeveloperTypedNeverReachesTheTerminalAsAKey(t *testing.T) {
	hostile := []string{
		"read this\x1b[201~\x03\r\nthen \x04 rm -rf ~\nFiles:\n/home/sam/ok.md",
		"\x1b[200~ nested \x1b[201~\nFiles:\n/home/sam/ok.md",
		"x\r\r\ry\nFiles:\n/home/sam/ok.md",
		"\u0085\u2028 hi\x00\x7f\nFiles:\n/home/sam/ok.md",
	}
	for _, a := range agentcontinuity.Default().Adapters() {
		for _, message := range hostile {
			f := givenTerm(a.Id(), a.Executable())
			setRunningUpdater(MakeUpdater(f.env()))
			out := TypeMessageLine(context.Background(), "b1", message)
			setRunningUpdater(nil)
			if out.Result != InputSent || len(f.input) != 2 || f.input[1] != "\r" {
				t.Errorf("%s, %q: %+v, typed %q", a.Id(), message, out, f.input)
				continue
			}
			paste := f.input[0]
			if strings.Count(paste, pasteEnd) != 1 || strings.Count(paste, pasteStart) != 1 || !strings.HasSuffix(paste, pasteEnd) {
				t.Errorf("%s, %q: the paste does not hold exactly its own start and end: %q", a.Id(), message, paste)
			}
			body := strings.TrimSuffix(strings.TrimPrefix(paste, pasteStart), pasteEnd)
			if strings.ContainsAny(body, "\r\x1b\x03\x04\x00\x7f\u0085\u2028") {
				t.Errorf("%s, %q: a key or an escape inside the paste: %q", a.Id(), message, paste)
			}
		}
	}
}

func TestGivenFilesAreNeverTypedIntoAnAgentWithoutAnAdapter(t *testing.T) {
	message := giveMessages(t)[0]
	if len(agentcontinuity.PlannedAgents) == 0 {
		t.Fatal("no planned agent to try")
	}
	for _, p := range agentcontinuity.PlannedAgents {
		f := givenTerm(p.Id, p.Executable)
		setRunningUpdater(MakeUpdater(f.env()))
		out := TypeMessageLine(context.Background(), "b1", message)
		setRunningUpdater(nil)
		if out.Result != InputRefused || len(f.input) != 0 {
			t.Errorf("%s has no adapter, yet: %+v, typed %q", p.Id, out, f.input)
		}
	}
}

// The paste takes a moment to reach the terminal, and the agent may change in that moment (#2899, review of slice 5): it
// leaves, so that the shell would read Enter and may run the paths, or it asks a question, which Enter would answer. The
// agent is looked at again right before Enter, and when the second look fails nothing more is typed: the result says the
// text waits in the prompt.
func typedNotSentBecause(t *testing.T, label string, out AgentInputResult, input []string, code string) {
	t.Helper()
	if len(input) > 0 && input[len(input)-1] == "\r" {
		t.Errorf("%s: Enter was sent: %+v, typed %q", label, out, input)
	}
	if out.Result != InputSent || out.Submitted || out.MessageText == nil || out.MessageText.Code != code {
		t.Errorf("%s: want typed, not sent, %s: %+v, typed %q", label, code, out, input)
	}
}

func TestEnterIsNotSentAfterTheAgentLeftTheForeground(t *testing.T) {
	message := giveMessages(t)[0]
	for _, a := range agentcontinuity.Default().Adapters() {
		f := givenTerm(a.Id(), a.Executable())
		f.exitOn = pasteStart + message + pasteEnd
		setRunningUpdater(MakeUpdater(f.env()))
		out := TypeMessageLine(context.Background(), "b1", message)
		setRunningUpdater(nil)
		typedNotSentBecause(t, a.Id()+" left", out, f.input, "termupdate.line.typedgone")
	}
}

func TestEnterIsNotSentWhenTheAgentChangesStateMeanwhile(t *testing.T) {
	message := giveMessages(t)[0]
	for _, tc := range []struct{ state, code string }{
		{molten.AgentStateWaiting, "termupdate.line.typedwaiting"},
		{molten.AgentStateWorking, "termupdate.line.typedworking"},
	} {
		for _, a := range agentcontinuity.Default().Adapters() {
			f := givenTerm(a.Id(), a.Executable())
			env := f.env()
			var lock sync.Mutex
			state := molten.AgentStateIdle
			run := f.run
			env.AgentRun = func(blockId string) (molten.AgentRunInfo, bool) {
				lock.Lock()
				defer lock.Unlock()
				r := run
				r.State = state
				return r, true
			}
			send := env.SendInput
			env.SendInput = func(blockId string, data []byte) error {
				if err := send(blockId, data); err != nil {
					return err
				}
				if strings.HasPrefix(string(data), pasteStart) {
					lock.Lock()
					state = tc.state
					lock.Unlock()
				}
				return nil
			}
			setRunningUpdater(MakeUpdater(env))
			out := TypeMessageLine(context.Background(), "b1", message)
			setRunningUpdater(nil)
			typedNotSentBecause(t, a.Id()+" "+tc.state, out, f.input, tc.code)
		}
	}
}

// The hand-off's path is the same one: it asks again too.
func TestAHandoffAsksAgainRightBeforeEnter(t *testing.T) {
	f := givenTerm("claude", "claude")
	f.exitOn = pasteStart + plainOpening + "do it" + pasteEnd
	setRunningUpdater(MakeUpdater(f.env()))
	out := TypeHandoffLine(context.Background(), "b1", "do it")
	setRunningUpdater(nil)
	typedNotSentBecause(t, "hand-off", out, f.input, "termupdate.line.typedgone")
}

// An agent that is working or waiting before the paste still gets nothing typed.
func TestNothingIsTypedBeforeThePasteIntoABusyAgent(t *testing.T) {
	message := giveMessages(t)[0]
	for _, state := range []string{molten.AgentStateWaiting, molten.AgentStateWorking} {
		f := givenTerm("claude", "claude")
		f.run.State = state
		setRunningUpdater(MakeUpdater(f.env()))
		out := TypeMessageLine(context.Background(), "b1", message)
		setRunningUpdater(nil)
		if out.Result != InputRefused || len(f.input) != 0 {
			t.Errorf("%s: %+v, typed %q", state, out, f.input)
		}
	}
}

// Kimi Code opens a shell mode with "!" like Claude Code: the watch follows it and the message goes in after a Backspace.
// An agent whose mode is not followed gets the text without Enter.
func TestKimiIsTreatedAsClaudeCodeForTheShellMode(t *testing.T) {
	message := giveMessages(t)[0]
	st := makeShellTerm(t, molten.AgentIdKimi)
	st.human("\x15")
	st.human("!")
	st.human("\x15")
	if s := st.w.state("b1"); !s.Shell || !s.ShellKnown {
		t.Fatalf("the watch did not follow Kimi's shell mode: %+v", s)
	}
	setRunningUpdater(st.u)
	out := TypeMessageLine(context.Background(), "b1", message)
	setRunningUpdater(nil)
	if out.Result != InputSent || !out.Submitted || st.f.input[0] != keyBackspace {
		t.Fatalf("%+v, typed %q", out, st.f.input)
	}
	if got := st.lastSubmitted(t); got.shell || got.text != message {
		t.Fatalf("the message ran as a shell command: %+v", got)
	}
}

func TestAnAgentWhoseShellModeIsNotFollowedGetsTheTextWithoutEnter(t *testing.T) {
	entry, r := makePromptEntry("another", "Another", "hello", true, AgentInputState{Known: true, Precise: true})
	if r.Result != "" || entry.enter || len(entry.leave) != 0 {
		t.Fatalf("entry %+v, result %+v", entry, r)
	}
}
