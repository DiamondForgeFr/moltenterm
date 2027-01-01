// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// promptTerm is a terminal whose Claude Code has the prompt helper (#3197). Its editor key does what the real one does: the
// prompt goes to a file, the editor runs, and the prompt is what the file holds then. The agent reads its keys when the
// updater sleeps, as it would in a process of its own.
type promptTerm struct {
	*inputTerm
	u *Updater
	// prompt is what the agent's prompt holds; was: each text it held.
	prompt string
	was    []string
	// takes: how long the agent takes to read a key; swallows: a menu takes the key.
	takes    time.Duration
	swallows bool
	// head comes before the prompt in the file; fileAge: how old the file is when the editor starts.
	head    string
	fileAge time.Duration
	// helperStops: the step the helper ends at, without a word (agenteditor's commands).
	helperStops string
	unread      bool
	// during runs while the helper does.
	during func()
	human  int64
	became []string

	due     []time.Time
	nextPid int32
	// editors: the developer's editors that opened.
	editors int
}

const promptDraft = "first line\n\nlook at [Image #2] and \"this\"\n# not a header\n"

func makePromptTerm(tweak ...func(env *Env)) *promptTerm {
	f := &promptTerm{inputTerm: convTerm(), prompt: promptDraft, takes: 40 * time.Millisecond, nextPid: 300}
	report := holdingReport()
	report.ReadsPrompt, report.Pid = true, 200
	f.u = convUpdater(f.inputTerm, append([]func(env *Env){func(env *Env) {
		env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return report, true }
		env.HumanControlAt = func(string) int64 { return f.human }
		env.PromptBecame = func(_ string, text string, since int64) {
			if since == 0 {
				text = "maybe " + text
			}
			f.became = append(f.became, text)
		}
		send, sleep := env.SendInput, env.Sleep
		env.SendInput = func(blockId string, data []byte) error {
			if err := send(blockId, data); err != nil {
				return err
			}
			if string(data) == keyEditor {
				f.due = append(f.due, env.Now().Add(f.takes))
			}
			return nil
		}
		env.Sleep = func(d time.Duration) {
			sleep(d)
			for len(f.due) > 0 && !env.Now().Before(f.due[0]) {
				f.due = f.due[1:]
				if !f.swallows {
					f.openEditor()
				}
			}
		}
	}}, tweak...)...)
	return f
}

func (f *promptTerm) setProcs(procs []proctree.Proc) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.procs = procs
}

func (f *promptTerm) startProc(p proctree.Proc) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.procs = append(slices.Clone(f.procs), p)
}

func (f *promptTerm) endProc(pid int32) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.procs = slices.DeleteFunc(slices.Clone(f.procs), func(p proctree.Proc) bool { return p.Pid == pid })
}

func (f *promptTerm) nowMs() int64 { return f.u.env.Now().UnixMilli() }

// openEditor is the agent's own editor key: it starts the helper on the prompt's file and waits for it.
func (f *promptTerm) openEditor() {
	f.nextPid++
	helper := proctree.Proc{Pid: f.nextPid, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "molten", StartMs: f.nowMs()}
	f.startProc(helper)
	file := f.head + f.prompt
	if f.during != nil {
		f.during()
	}
	back, ended := f.helper(helper.Pid, file)
	if !ended {
		f.editors++
		return
	}
	f.endProc(helper.Pid)
	if back != file {
		f.prompt = strings.TrimPrefix(back, f.head)
		f.was = append(f.was, f.prompt)
	}
}

// helper does what pkg/molten/agenteditor does with wavesrv's answers; false: the developer's editor took its process.
func (f *promptTerm) helper(pid int32, file string) (string, bool) {
	size := int64(len(file))
	answer := f.u.promptCall("b1", agenteditor.CallRequest{Pid: pid, FileAt: f.nowMs() - f.fileAge.Milliseconds(), Size: size})
	switch {
	case answer.Do == agenteditor.DoEditor:
		return file, false
	case answer.Do != agenteditor.DoText || f.helperStops == agenteditor.CallCommand:
		return file, true
	}
	req := agenteditor.TextRequest{Id: answer.Id, Text: file}
	if f.unread {
		req = agenteditor.TextRequest{Id: answer.Id, Unread: true}
	}
	text := f.u.prompts.text("b1", req)
	if text.Do != agenteditor.DoWrite || f.helperStops == agenteditor.TextCommand {
		return file, true
	}
	f.u.prompts.written("b1", agenteditor.WrittenRequest{Id: answer.Id, Ok: f.helperStops != agenteditor.WrittenCommand})
	if f.helperStops == agenteditor.WrittenCommand {
		return file, true
	}
	return text.Text, true
}

func (f *promptTerm) read() PromptAnswer {
	return f.u.ReadPrompt(context.Background(), "b1")
}

func (f *promptTerm) rewrite(expected string, text string) PromptAnswer {
	return f.u.RewritePrompt(context.Background(), "b1", expected, text)
}

// AC-1: the whole text comes back, several lines, long pastes and image marks included, and the prompt is unchanged.
func TestReadPromptReturnsTheWholeText(t *testing.T) {
	long := promptDraft + strings.Repeat("a pasted line of a long log, with \\ and é\n", 5000) + "[Image #7] end"
	for name, setup := range map[string]func(f *promptTerm){
		"at rest":           func(f *promptTerm) {},
		"while it works":    func(f *promptTerm) { f.run.State = molten.AgentStateWorking },
		"an empty prompt":   func(f *promptTerm) { f.prompt = "" },
		"a long text":       func(f *promptTerm) { f.prompt = long },
		"a slow agent":      func(f *promptTerm) { f.takes = 2500 * time.Millisecond },
		"the shell mode":    func(f *promptTerm) { f.state.Shell = true },
		"after an answer":   func(f *promptTerm) { f.head = contextHead },
		"and an empty rest": func(f *promptTerm) { f.head, f.prompt = contextHead, "" },
	} {
		f := makePromptTerm()
		setup(f)
		want := f.prompt
		out := f.read()
		if out.Result != PromptText || out.Text != want || out.Shell != f.state.Shell {
			t.Errorf("%s: %s, %d bytes, want %d", name, out, len(out.Text), len(want))
		}
		if typedKeys(f.inputTerm) != keyEditor || len(f.was) != 0 || f.editors != 0 || len(f.became) != 0 {
			t.Errorf("%s: typed %q, the prompt became %d texts, %d editors", name, typedKeys(f.inputTerm), len(f.was), f.editors)
		}
	}
}

const contextHead = "# ─── Claude's last response (for reference; removed on save) ───\n# # a title\n#\n# Write your reply below this line, it said\n" +
	"# ─── Write your reply below this line ─────────────\n\n"

// AC-2, AC-3: one call replaces the text, and the prompt never holds anything else.
func TestRewritePromptInOneCall(t *testing.T) {
	for _, tc := range []struct{ head, text string }{
		{"", "another text\nwith [Image #2] moved\n"},
		{"", "the image is dropped on purpose"},
		{"", ""},
		{contextHead, "after the answer [Image #2]"},
	} {
		f := makePromptTerm()
		f.head = tc.head
		if out := f.rewrite(promptDraft, tc.text); out.Result != PromptWritten || out.Text != "" {
			t.Errorf("%q: %s", tc.text, out)
		}
		if f.prompt != tc.text || !slices.Equal(f.was, []string{tc.text}) || typedKeys(f.inputTerm) != keyEditor || !slices.Equal(f.became, []string{tc.text}) {
			t.Errorf("%q: the prompt went through %q, typed %q, the watch was told %q", tc.text, f.was, typedKeys(f.inputTerm), f.became)
		}
	}
	f := makePromptTerm()
	if out := f.rewrite(promptDraft, promptDraft); out.Result != PromptWritten || len(f.was) != 0 {
		t.Errorf("the same text: %s, %q", out, f.was)
	}
}

// AC-2: nothing changes when the prompt holds something the caller did not know of, or the new text something it does not.
func TestRewritePromptRefusals(t *testing.T) {
	for _, tc := range []struct {
		name     string
		prompt   string
		expected string
		text     string
		reason   string
		pressed  bool
	}{
		{"text typed since", promptDraft + "more", promptDraft, "new", PromptReasonChanged, true},
		{"an image pasted since", promptDraft + "[Image #3]", promptDraft, "new [Image #2]", PromptReasonChanged, true},
		{"emptied since", "", promptDraft, "new", PromptReasonChanged, true},
		{"an unknown image", promptDraft, promptDraft, "see [Image #3]", PromptReasonUnknownMark, false},
		{"an image twice", promptDraft, promptDraft, "[Image #2] [Image #2]", PromptReasonUnknownMark, false},
		{"an unknown paste", promptDraft, promptDraft, "[Pasted text #1 +40 lines]", PromptReasonUnknownMark, false},
		{"an escape sequence", promptDraft, promptDraft, "a\x1b[2Jb", PromptReasonBadText, false},
		{"not text", promptDraft, promptDraft, "a\xff", PromptReasonBadText, false},
		{"too long", promptDraft, promptDraft, strings.Repeat("x", agenteditor.MaxTextBytes+1), InputReasonTooLong, false},
	} {
		f := makePromptTerm()
		f.prompt = tc.prompt
		out := f.rewrite(tc.expected, tc.text)
		if out.Result != PromptRefused || out.Reason != tc.reason || (tc.reason == PromptReasonChanged && out.Text != tc.prompt) {
			t.Errorf("%s: %s, text %q", tc.name, out, out.Text)
		}
		if f.prompt != tc.prompt || len(f.was) != 0 || len(f.became) != 0 || (typedKeys(f.inputTerm) == keyEditor) != tc.pressed {
			t.Errorf("%s: the prompt went through %q, typed %q", tc.name, f.was, typedKeys(f.inputTerm))
		}
	}
	// A control character the prompt holds already may stay.
	f := makePromptTerm()
	f.prompt = "a\x01b"
	if out := f.rewrite("a\x01b", "a\x01c"); out.Result != PromptWritten {
		t.Errorf("a character that was there: %s", out)
	}
}

// AC-6: the key is not pressed while a question, a request or a menu is known to be open.
func TestPromptIsNotReadNow(t *testing.T) {
	for _, tc := range []struct {
		name   string
		setup  func(f *promptTerm)
		reason string
	}{
		{"a question or a request", func(f *promptTerm) { f.run.State = molten.AgentStateWaiting }, InputReasonWaiting},
		{"a call waits in the transcript", func(f *promptTerm) { f.u.env.ConversationRest = restOf(companion.RestPending) }, InputReasonWaiting},
		{"a request in flight", func(f *promptTerm) { f.u.env.RequestInFlight = func(string) bool { return true } }, InputReasonRequestPending},
		{"requests are not followed", func(f *promptTerm) { f.u.env.RequestInFlight = nil }, InputReasonRequestPending},
		{"a menu", func(f *promptTerm) { f.state.Menu = true }, InputReasonMenuOpen},
		{"no run yet", func(f *promptTerm) { f.run = molten.AgentRunInfo{} }, InputReasonUnsettled},
		{"a paste comes in", func(f *promptTerm) { f.state.Pasting = true }, PromptReasonTyping},
		{"a control key just now", func(f *promptTerm) { f.human = f.nowMs() - 200 }, PromptReasonTyping},
		{"vim under the agent", func(f *promptTerm) {
			f.startProc(proctree.Proc{Pid: 290, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "vim", StartMs: 5000})
		}, InputReasonNotForeground},
		{"something else is typed", func(f *promptTerm) { f.u.begin("b1") }, InputReasonBusy},
	} {
		f := makePromptTerm()
		tc.setup(f)
		for _, out := range []PromptAnswer{f.read(), f.rewrite(promptDraft, "new")} {
			if out.Result != PromptNotNow || out.Reason != tc.reason || typedKeys(f.inputTerm) != "" {
				t.Errorf("%s: %s, typed %q", tc.name, out, typedKeys(f.inputTerm))
			}
		}
	}
	// What opens between the first look and the key stops it too.
	f := makePromptTerm()
	f.u.env.Attach = func(context.Context, string) error {
		f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWaiting })
		return nil
	}
	if out := f.read(); out.Result != PromptNotNow || out.Reason != InputReasonWaiting || typedKeys(f.inputTerm) != "" {
		t.Errorf("a question that came meanwhile: %s, typed %q", out, typedKeys(f.inputTerm))
	}
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateIdle })
	f.u.env.Attach = nil
	if out := f.read(); out.Result != PromptText {
		t.Errorf("once it is answered: %s", out)
	}
}

// AC-7: an agent without the helper is said unreadable, and the key never goes to it.
func TestPromptOfAnAgentWithoutTheHelper(t *testing.T) {
	report := func(fn func(r *molten.AgentIntegrationReport)) func(f *promptTerm) {
		return func(f *promptTerm) {
			r, ok := f.u.env.Integration("b1")
			fn(&r)
			f.u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return r, ok }
		}
	}
	for _, tc := range []struct {
		name   string
		setup  func(f *promptTerm)
		reason string
	}{
		{"started before this version", report(func(r *molten.AgentIntegrationReport) { r.ReadsPrompt = false }), PromptReasonNoHelper},
		{"another run's report", report(func(r *molten.AgentIntegrationReport) { r.Pid = 199 }), PromptReasonNoHelper},
		{"no report", func(f *promptTerm) { f.u.env.Integration = nil }, PromptReasonNoHelper},
		{"its settings name an editor", func(f *promptTerm) {
			f.u.env.SettingsSetEditor = func(r molten.AgentIntegrationReport, cwd string) bool { return r.Pid == 200 && cwd == "/work/agent" }
		}, PromptReasonOwnEditor},
		{"Codex", func(f *promptTerm) {
			f.procs[1].Name, f.run.Agent = "codex", "codex"
		}, PromptReasonOtherAgent},
		{"the shell at its prompt", func(f *promptTerm) { f.setProcs([]proctree.Proc{shellAt(true)}) }, InputReasonNoAgent},
		{"the terminal is closed", func(f *promptTerm) { f.closed = true }, InputReasonTerminalGone},
		{"the processes cannot be read", func(f *promptTerm) {
			f.u.env.ReadTable = func() (*proctree.Table, error) { return nil, proctree.ErrUnsupported }
		}, InputReasonUnavailable},
	} {
		f := makePromptTerm()
		tc.setup(f)
		for _, out := range []PromptAnswer{f.read(), f.rewrite(promptDraft, "new")} {
			if out.Result != PromptUnreadable || out.Reason != tc.reason || typedKeys(f.inputTerm) != "" {
				t.Errorf("%s: %s, typed %q", tc.name, out, typedKeys(f.inputTerm))
			}
		}
	}
	if out := ReadPrompt(context.Background(), "b1"); out.Result != PromptUnreadable {
		t.Errorf("no updater: %s", out)
	}
}

// AC-6: a menu MoltenTerm did not know of takes the key: not now, nothing erased, and the developer's own key still opens
// their editor.
func TestAMenuThatTakesTheKey(t *testing.T) {
	f := makePromptTerm()
	f.swallows = true
	if out := f.rewrite(promptDraft, "new"); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer {
		t.Fatalf("%s", out)
	}
	if f.prompt != promptDraft || typedKeys(f.inputTerm) != keyEditor {
		t.Fatalf("the prompt is %q, typed %q", f.prompt, typedKeys(f.inputTerm))
	}
	f.human = f.nowMs()
	f.openEditor()
	if f.editors != 1 || f.prompt != promptDraft {
		t.Fatalf("the developer's key opened %d editors, the prompt is %q", f.editors, f.prompt)
	}
}

// AC-5 and the race: the call of a key that expired gets nothing and opens no editor, once. The developer's own key, another
// agent process and time each end that.
func TestTheCallOfAnExpiredKey(t *testing.T) {
	expired := func(t *testing.T) *promptTerm {
		f := makePromptTerm()
		f.takes = time.Hour
		if out := f.rewrite(promptDraft, "new"); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer {
			t.Fatalf("%s", out)
		}
		return f
	}
	f := expired(t)
	f.openEditor()
	if f.editors != 0 || f.prompt != promptDraft {
		t.Errorf("the late call: %d editors, the prompt is %q", f.editors, f.prompt)
	}
	f.openEditor()
	if f.editors != 1 {
		t.Errorf("the next call is the developer's: %d editors", f.editors)
	}
	for name, setup := range map[string]func(f *promptTerm){
		"a control key typed since": func(f *promptTerm) { f.human = f.nowMs() },
		"a minute later":            func(f *promptTerm) { f.fakeTerm.now = f.fakeTerm.now.Add(lateKeyLife) },
		"another file":              func(f *promptTerm) { f.fileAge = time.Hour },
		"another agent process": func(f *promptTerm) {
			f.procs[1].StartMs += 60_000
		},
	} {
		f := expired(t)
		setup(f)
		f.openEditor()
		if f.editors != 1 || f.prompt != promptDraft {
			t.Errorf("%s: %d editors, the prompt is %q", name, f.editors, f.prompt)
		}
	}
	// An agent that stalled on one key and got another reads both: one answers, the other opens nothing.
	f = expired(t)
	f.takes, f.due = 40*time.Millisecond, nil
	if out := f.read(); out.Result != PromptText || out.Text != promptDraft {
		t.Errorf("the second key: %s", out)
	}
	f.openEditor()
	if f.editors != 0 {
		t.Errorf("the first key opened an editor")
	}
}

// AC-5: a call that is not the agent's own gets the developer's editor, takes nothing, and leaves the request to the agent.
func TestAForeignCallGetsNothing(t *testing.T) {
	for _, tc := range []struct {
		name  string
		block string
		procs []proctree.Proc
	}{
		{"git in the agent's shell", "b1", []proctree.Proc{
			{Pid: 400, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "zsh"}, {Pid: 401, Ppid: 400, Pgid: 200, Tpgid: 200, Name: "git"}, {Pid: 402, Ppid: 401, Pgid: 200, Tpgid: 200, Name: "molten"}}},
		{"a nested claude", "b1", []proctree.Proc{
			{Pid: 400, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "zsh"}, {Pid: 401, Ppid: 400, Pgid: 200, Tpgid: 200, Name: "claude"}, {Pid: 402, Ppid: 401, Pgid: 200, Tpgid: 200, Name: "molten"}}},
		{"behind the terminal's foreground", "b1", []proctree.Proc{{Pid: 402, Ppid: 200, Pgid: 402, Tpgid: 200, Name: "molten"}}},
		{"no terminal", "b1", []proctree.Proc{{Pid: 402, Ppid: 200, Pgid: 402, Name: "molten"}}},
		{"another terminal", "b2", []proctree.Proc{{Pid: 402, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "molten"}}},
		{"a process that is not there", "b1", nil},
	} {
		f := makePromptTerm()
		var got agenteditor.CallAnswer
		f.during = func() {
			for _, p := range tc.procs {
				f.startProc(p)
			}
			got = f.u.promptCall(tc.block, agenteditor.CallRequest{Pid: 402, FileAt: f.nowMs(), Size: 3})
			if stolen := f.u.prompts.text(tc.block, agenteditor.TextRequest{Id: "guess", Text: "forged"}); stolen.Do != agenteditor.DoLeave || stolen.Text != "" {
				t.Errorf("%s: a text with another id got %+v", tc.name, stolen.Do)
			}
			for _, p := range tc.procs {
				f.endProc(p.Pid)
			}
		}
		out := f.rewrite(promptDraft, "new")
		if got.Do != agenteditor.DoEditor || got.Id != "" {
			t.Errorf("%s: answered %q", tc.name, got.Do)
		}
		if out.Result != PromptWritten || f.prompt != "new" {
			t.Errorf("%s: the agent's own call then: %s, the prompt is %q", tc.name, out, f.prompt)
		}
	}
}

// AC-5: a request answers one call; the one after it is the developer's.
func TestARequestAnswersOneCall(t *testing.T) {
	f := makePromptTerm()
	if out := f.read(); out.Result != PromptText {
		t.Fatalf("%s", out)
	}
	f.openEditor()
	if f.editors != 1 {
		t.Fatalf("the next call was answered without an editor")
	}
	// That editor holds the prompt: no key goes to it until it is closed.
	if out := f.read(); out.Result != PromptNotNow || out.Reason != PromptReasonEditorOpen || typedKeys(f.inputTerm) != keyEditor {
		t.Fatalf("the developer's editor is open: %s, typed %q", out, typedKeys(f.inputTerm))
	}
	f.endProc(f.nextPid)
	if out := f.read(); out.Result != PromptText {
		t.Fatalf("once it is closed: %s", out)
	}
}

// The helper may go through one shell: an agent that starts its editor with `sh -c` is the agent still.
func TestTheEditorThroughAShell(t *testing.T) {
	f := makePromptTerm()
	f.during = func() {
		f.lock.Lock()
		defer f.lock.Unlock()
		procs := slices.Clone(f.procs)
		procs[len(procs)-1].Ppid = 390
		f.procs = append(procs, proctree.Proc{Pid: 390, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "sh"})
	}
	if out := f.read(); out.Result != PromptText || out.Text != promptDraft {
		t.Fatalf("%s", out)
	}
}

// What the helper cannot do is said, and the prompt stays as it was.
func TestAHelperThatStops(t *testing.T) {
	for _, tc := range []struct {
		name   string
		setup  func(f *promptTerm)
		result string
		reason string
	}{
		{"before the text", func(f *promptTerm) { f.helperStops = agenteditor.CallCommand }, PromptNotNow, PromptReasonNoAnswer},
		{"after the new text", func(f *promptTerm) { f.helperStops = agenteditor.TextCommand }, PromptUnsure, PromptReasonNoAnswer},
		{"the file is not written", func(f *promptTerm) { f.helperStops = agenteditor.WrittenCommand }, PromptRefused, PromptReasonWriteFailed},
		{"the file is no text", func(f *promptTerm) { f.unread = true }, PromptUnreadable, PromptReasonNoText},
		{"the prompt is not found in it", func(f *promptTerm) { f.head = "# ─── Claude's last response ───\n# cut\n\n" }, PromptUnreadable, PromptReasonNoText},
		{"a plan's file", func(f *promptTerm) { f.fileAge = 3 * time.Second }, PromptNotNow, PromptReasonOtherFile},
		{"a file that is too long", func(f *promptTerm) { f.prompt = strings.Repeat("x", agenteditor.MaxTextBytes+1) }, PromptUnreadable, InputReasonTooLong},
	} {
		f := makePromptTerm()
		tc.setup(f)
		start := f.nowMs()
		out := f.rewrite(f.prompt, "new")
		if out.Result != tc.result || out.Reason != tc.reason || len(f.was) != 0 || f.editors != 0 {
			t.Errorf("%s: %s, the prompt went through %d texts, %d editors", tc.name, out, len(f.was), f.editors)
		}
		// On the clock of the test: a helper that is gone is not waited for.
		if took := f.nowMs() - start; took >= promptCallWait.Milliseconds() {
			t.Errorf("%s: the turn was held %d ms", tc.name, took)
		}
		var became []string
		if tc.result == PromptUnsure {
			became = []string{"maybe new"}
		}
		if !slices.Equal(f.became, became) {
			t.Errorf("%s: the watch was told %q", tc.name, f.became)
		}
	}
}

// A helper that hangs holds the turn for promptTextWait, and what it says afterwards changes nothing.
func TestAHelperThatHangs(t *testing.T) {
	f := makePromptTerm()
	var answer agenteditor.CallAnswer
	f.u.env.Sleep = func(d time.Duration) {
		f.lock.Lock()
		f.fakeTerm.now = f.fakeTerm.now.Add(d)
		f.lock.Unlock()
		if answer.Do == "" {
			f.startProc(proctree.Proc{Pid: 301, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "molten", StartMs: f.nowMs()})
			answer = f.u.promptCall("b1", agenteditor.CallRequest{Pid: 301, FileAt: f.nowMs(), Size: 3})
		}
	}
	if out := f.rewrite(promptDraft, "new"); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer || answer.Do != agenteditor.DoText {
		t.Fatalf("%s, the call got %q", out, answer.Do)
	}
	if late := f.u.prompts.text("b1", agenteditor.TextRequest{Id: answer.Id, Text: promptDraft}); late.Do != agenteditor.DoLeave || late.Text != "" {
		t.Fatalf("the late text got %q", late.Do)
	}
	// It still holds the prompt: no key until it ends.
	if out := f.read(); out.Result != PromptNotNow || out.Reason != PromptReasonEditorOpen {
		t.Fatalf("while it hangs: %s", out)
	}
}

// No key of MoltenTerm's comes between the editor key and the prompt's return.
func TestNothingIsTypedDuringAReading(t *testing.T) {
	f := makePromptTerm()
	var others []string
	f.during = func() {
		others = append(others,
			f.u.AgentInput(context.Background(), AgentInputRequest{BlockId: "b1", Agent: "claude", Action: agentcontinuity.ActionClear}).Reason,
			convSend(f.u, "hello").Reason,
			f.read().Reason)
	}
	if out := f.read(); out.Result != PromptText {
		t.Fatalf("%s", out)
	}
	if !slices.Equal(others, []string{InputReasonBusy, InputReasonBusy, InputReasonBusy}) || typedKeys(f.inputTerm) != keyEditor {
		t.Fatalf("answered %q, typed %q", others, typedKeys(f.inputTerm))
	}
}

// AC-9: nothing of a reading or a rewrite is logged with its text, and an answer that a caller logs says none.
func TestPromptTextIsNeverLogged(t *testing.T) {
	var logged bytes.Buffer
	log.SetOutput(&logged)
	defer log.SetOutput(os.Stderr)
	for _, setup := range []func(f *promptTerm){
		func(f *promptTerm) {},
		func(f *promptTerm) { f.prompt += "typed since" },
		func(f *promptTerm) { f.helperStops = agenteditor.TextCommand },
		func(f *promptTerm) { f.helperStops = agenteditor.WrittenCommand },
		func(f *promptTerm) { f.swallows = true },
		func(f *promptTerm) { f.sendErr = errors.New("gone") },
	} {
		f := makePromptTerm()
		setup(f)
		f.read()
		f.rewrite(promptDraft, "a secret rewrite")
	}
	for _, word := range []string{"first line", "typed since", "secret"} {
		if strings.Contains(logged.String(), word) {
			t.Errorf("the log holds %q", word)
		}
	}
	a := PromptAnswer{Result: PromptRefused, Reason: PromptReasonChanged, Text: "a secret draft"}
	for _, format := range []string{"%v", "%+v", "%s"} {
		if got := fmt.Sprintf(format, a); got != "refused (changed)" {
			t.Errorf("%s: %q", format, got)
		}
	}
}

// The watch follows a prompt MoltenTerm rewrote: the text is the developer's, and an emptied prompt is known empty. Its own
// editor key is no key of theirs.
func TestTheInputWatchFollowsARewrite(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	run := molten.AgentRunInfo{BlockId: "b1", Agent: "claude", Running: true, State: molten.AgentStateIdle, Started: 1, Pid: 200, PidStartMs: 1}
	make := func() *inputWatch {
		w := makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return run, true }, func(string) bool { return true })
		w.now = func() time.Time { return now }
		return w
	}
	w := make()
	w.input("b1", []byte("\r"))
	now = now.Add(time.Second)
	before, control := w.state("b1"), w.humanControlAt("b1")
	pressed := now.UnixMilli()
	w.expectOwn("b1", []byte(keyEditor))
	w.input("b1", []byte(keyEditor))
	if after := w.state("b1"); after.Draft != before.Draft || after.Known != before.Known || after.ShellKnown != before.ShellKnown || w.humanControlAt("b1") != control {
		t.Errorf("MoltenTerm's key changed what is known: %+v, was %+v", after, before)
	}
	var told []bool
	w.watchOwn("b1", func(foreign bool) { told = append(told, foreign) })
	w.promptBecame("b1", "/model\nmore", pressed)
	if in := w.state("b1"); !in.Draft || !in.Foreign || in.Own || !in.Known || !in.Holds {
		t.Errorf("a text: %+v", in)
	}
	w.promptBecame("b1", "", pressed)
	if in := w.state("b1"); in.Draft || in.Foreign || !in.Known || in.Holds {
		t.Errorf("emptied: %+v", in)
	}
	if !slices.Equal(told, []bool{true, false}) {
		t.Errorf("the owner was told %v", told)
	}
	// The line put there opens a menu like one that was typed.
	w.promptBecame("b1", "/model", pressed)
	w.input("b1", []byte("\r"))
	if in := w.state("b1"); !in.Menu {
		t.Errorf("/model sent from a rewritten prompt opens its menu: %+v", in)
	}
	// Keys typed since the key was pressed: what the prompt holds is not known.
	w = make()
	w.input("b1", []byte("x"))
	w.promptBecame("b1", "", now.UnixMilli())
	if in := w.state("b1"); in.Known || !in.Draft {
		t.Errorf("typed meanwhile: %+v", in)
	}
	// The developer's own editor key, and a paste in progress.
	w.input("b1", []byte(keyEditor))
	if w.humanControlAt("b1") != now.UnixMilli() {
		t.Errorf("the developer's key was not noted")
	}
	w.input("b1", []byte(pasteStart+"cut"))
	if in := w.state("b1"); !in.Pasting {
		t.Errorf("a paste in progress: %+v", in)
	}
	w.input("b1", []byte(pasteEnd))
	if in := w.state("b1"); in.Pasting {
		t.Errorf("a paste that ended: %+v", in)
	}
}
