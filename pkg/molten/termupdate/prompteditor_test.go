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
	"os/exec"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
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
	// during runs while the helper does, before its call; claimed and writing run once it has its id, before its text and before
	// it says that it wrote the new one.
	during  func()
	claimed func(id string)
	writing func(id string)
	// lostKey: the terminal takes the next key and says it failed. ticks runs at each step of the clock.
	lostKey error
	ticks   func()
	keys    PromptKeys
	became  []string
	// meta is the terminal's job's, which outlives wavesrv.
	meta waveobj.MetaMapType

	due     []time.Time
	nextPid int32
	// editors: the developer's editors that opened; open: the one still there, which the agent waits for. ended: who waits for
	// the end of a process.
	editors int
	open    int32
	ended   map[int32]func()
}

const promptDraft = "first line\n\nlook at [Image #2] and \"this\"\n# not a header"

func makePromptTerm(tweak ...func(env *Env)) *promptTerm {
	f := &promptTerm{inputTerm: convTerm(), prompt: promptDraft, takes: 40 * time.Millisecond, nextPid: 300, meta: waveobj.MetaMapType{}, ended: map[int32]func(){}}
	report := holdingReport()
	report.ReadsPrompt, report.Pid = true, 200
	f.u = convUpdater(f.inputTerm, append([]func(env *Env){func(env *Env) {
		env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return report, true }
		env.PromptKeys = func(string) PromptKeys { return f.keys }
		env.IsPromptHelper = func(pid int32) bool {
			f.lock.Lock()
			defer f.lock.Unlock()
			return slices.ContainsFunc(f.procs, func(p proctree.Proc) bool { return p.Pid == pid && p.Name == agenteditor.ProgramName })
		}
		env.KeepPrompt = func(_ string, kept keptPrompt) error {
			f.meta = waveobj.MetaMapType{}
			// The store hands it back as it reads JSON.
			if meta := kept.meta(); meta[PromptMetaKey] != nil {
				return utilfn.ReUnmarshal(&f.meta, meta)
			}
			return nil
		}
		env.WhenEnded = func(pid int32, ended func()) { f.ended[pid] = ended }
		loadJob := env.LoadJob
		env.LoadJob = func(ctx context.Context, blockId string) (*waveobj.Block, *waveobj.Job, error) {
			block, job, err := loadJob(ctx, blockId)
			if job != nil {
				job.Meta = f.meta
			}
			return block, job, err
		}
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
			err := f.lostKey
			f.lostKey = nil
			return err
		}
		env.Sleep = func(d time.Duration) {
			sleep(d)
			if f.ticks != nil {
				f.ticks()
			}
			f.readKeys()
		}
	}}, tweak...)...)
	return f
}

// readKeys: the agent reads none while an editor is open.
func (f *promptTerm) readKeys() {
	for f.open == 0 && len(f.due) > 0 && f.nowMs() >= f.due[0].UnixMilli() {
		f.due = f.due[1:]
		if !f.swallows {
			f.openEditor()
		}
	}
}

// types is a person at the terminal.
func (f *promptTerm) types(keys string) {
	if f.typesInEditor(keys) {
		f.due = append(f.due, f.u.env.Now().Add(f.takes))
	}
}

// typesInEditor: the agent does not get these keys, an editor in the terminal does.
func (f *promptTerm) typesInEditor(keys string) bool {
	w := &inputWatch{typed: map[string]heardKeys{}, now: f.u.env.Now}
	w.noteTypedLocked("b1", []byte(keys))
	at := w.typed["b1"].PromptKeys
	f.keys.Typed, f.keys.Control, f.keys.Editor = at.Typed, max(f.keys.Control, at.Control), max(f.keys.Editor, at.Editor)
	return at.Editor != 0
}

// draws: the agent prints something, a moment later.
func (f *promptTerm) draws() {
	f.pass(50 * time.Millisecond)
	f.keys.Drawn = f.nowMs()
}

// restart is a new wavesrv: what was typed is forgotten with the rest.
func (f *promptTerm) restart() {
	f.u, f.keys, f.ended = MakeUpdater(f.u.env), PromptKeys{}, map[int32]func(){}
}

func (f *promptTerm) pass(d time.Duration) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.fakeTerm.now = f.fakeTerm.now.Add(d)
}

// closeEditor ends the developer's editor, and gives the keys back to the agent. MoltenTerm hears of the end after the agent.
func (f *promptTerm) closeEditor() {
	pid := f.open
	f.endProc(pid)
	f.open = 0
	f.readKeys()
	if ended := f.ended[pid]; ended != nil {
		ended()
	}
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
	helper := proctree.Proc{Pid: f.nextPid, Ppid: 200, Pgid: 200, Tpgid: 200, Name: agenteditor.ProgramName, StartMs: f.nowMs()}
	f.startProc(helper)
	file := f.head + f.prompt
	if f.during != nil {
		f.during()
	}
	back, ended := f.helper(helper.Pid, file)
	if !ended {
		f.editors, f.open = f.editors+1, helper.Pid
		return
	}
	f.endProc(helper.Pid)
	if back = takenBack(back); back != file {
		f.prompt = strings.TrimPrefix(back, f.head)
		f.was = append(f.was, f.prompt)
	}
}

// takenBack is the prompt Claude Code makes of its editor's file, changed or not (measured on 2.1.358).
func takenBack(file string) string {
	if rest, one := strings.CutSuffix(file, "\n"); one && !strings.HasSuffix(rest, "\n") {
		return rest
	}
	return file
}

// helper does what pkg/molten/agenteditor does with wavesrv's answers; false: the developer's editor took its process.
func (f *promptTerm) helper(pid int32, file string) (string, bool) {
	size := int64(len(file))
	answer := f.u.promptCall("b1", pid, agenteditor.CallRequest{FileAt: f.nowMs() - f.fileAge.Milliseconds(), Size: size})
	switch {
	case answer.Do == agenteditor.DoEditor:
		return file, false
	case answer.Do != agenteditor.DoText || f.helperStops == agenteditor.CallCommand:
		return file, true
	}
	if f.claimed != nil {
		f.claimed(answer.Id)
	}
	req := agenteditor.TextRequest{Id: answer.Id, Text: file}
	if f.unread {
		req = agenteditor.TextRequest{Id: answer.Id, Unread: true}
	}
	text := f.u.prompts.text("b1", pid, req)
	if text.Do == agenteditor.DoWrite && f.writing != nil {
		f.writing(answer.Id)
	}
	if text.Do != agenteditor.DoWrite || f.helperStops == agenteditor.TextCommand {
		return file, true
	}
	f.u.prompts.written("b1", pid, agenteditor.WrittenRequest{Id: answer.Id, Ok: f.helperStops != agenteditor.WrittenCommand})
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
		{"", "another text\nwith [Image #2] moved"},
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

// Claude Code drops a final line break that is the only one: what MoltenTerm answers and records is what the prompt holds then,
// and such a line break is no change of the prompt.
func TestTheFinalLineBreaks(t *testing.T) {
	for _, tc := range []struct{ ends, held string }{{"", ""}, {"\n", ""}, {"\n\n", "\n\n"}, {"\n\n\n", "\n\n\n"}} {
		f := makePromptTerm()
		f.prompt = "alpha\nbeta" + tc.ends
		for range 2 {
			if out := f.read(); out.Result != PromptText || out.Text != "alpha\nbeta"+tc.held || out.Text != f.prompt {
				t.Errorf("read with %q: %s, %q, the prompt is %q", tc.ends, out, out.Text, f.prompt)
			}
		}
		f = makePromptTerm()
		for _, text := range []string{"one" + tc.ends, tc.ends, "two" + tc.ends} {
			was := f.prompt
			if out := f.rewrite(was, text); out.Result != PromptWritten {
				t.Errorf("rewritten with %q: %s", text, out)
			}
			want := strings.TrimSuffix(text, tc.ends) + tc.held
			if f.prompt != want || f.became[len(f.became)-1] != want {
				t.Errorf("rewritten with %q: the prompt is %q, the watch was told %q", text, f.prompt, f.became)
			}
		}
	}
	for _, tc := range []struct {
		prompt, expected string
		same             bool
	}{
		{"alpha\n", "alpha", true},
		{"alpha", "alpha\n", true},
		{"alpha\n", "alpha\n", true},
		{"\n", "", true},
		{"alpha\n\n", "alpha", false},
		{"alpha", "alpha\n\n", false},
		{"alpha\n\n", "alpha\n", false},
		{"alpha\n\n\n", "alpha\n\n", false},
	} {
		f := makePromptTerm()
		f.prompt = tc.prompt
		out := f.rewrite(tc.expected, "new")
		if tc.same && (out.Result != PromptWritten || f.prompt != "new") {
			t.Errorf("%q expected, the prompt is %q: %s", tc.expected, tc.prompt, out)
		}
		if !tc.same && (out.Reason != PromptReasonChanged || out.Text != f.prompt || f.prompt != tc.prompt) {
			t.Errorf("%q expected, the prompt is %q: %s, %q", tc.expected, tc.prompt, out, out.Text)
		}
	}
	// Nothing but that line break is asked for: there is nothing to write.
	f := makePromptTerm()
	f.prompt = "alpha"
	if out := f.rewrite("alpha", "alpha\n"); out.Result != PromptWritten || len(f.was) != 0 || !slices.Equal(f.became, []string{"alpha"}) {
		t.Errorf("one more line break: %s, the prompt went through %q, the watch was told %q", out, f.was, f.became)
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
		{"a paste twice", "[Pasted text #1 +2 lines]", "[Pasted text #1 +2 lines]", "[Pasted text #1 +2 lines] [Pasted text #1 +2 lines]", PromptReasonUnknownMark, false},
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
	f.swallows, f.takes = false, 0
	f.types(keyEditor)
	f.readKeys()
	if f.editors != 1 || f.prompt != promptDraft {
		t.Fatalf("the developer's key opened %d editors, the prompt is %q", f.editors, f.prompt)
	}
	f.closeEditor()
	// The menu closed by a key of theirs: the prompt is read again, as often as it is asked.
	f = makePromptTerm()
	f.swallows = true
	f.read()
	f.swallows = false
	f.types("\x1b")
	for i := range 4 {
		if out := f.read(); out.Result != PromptText {
			t.Fatalf("reading %d once the menu is closed: %s", i, out)
		}
	}
	if f.editors != 0 {
		t.Fatalf("%d editors opened", f.editors)
	}
}

// expiredKey is a terminal whose agent stalled on MoltenTerm's key: nothing read it, and it still waits.
func expiredKey(t *testing.T) *promptTerm {
	t.Helper()
	f := makePromptTerm()
	f.takes = 1000 * time.Hour
	if out := f.rewrite(promptDraft, "new"); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer {
		t.Fatalf("%s", out)
	}
	return f
}

// wakes: the agent reads everything it was sent.
func (f *promptTerm) wakes() {
	f.takes = 40 * time.Millisecond
	for i := range f.due {
		f.due[i] = time.Time{}
	}
	f.readKeys()
}

// AC-5 and the race: the call of a key that expired gets nothing and opens no editor, once, however late it is. The
// developer's own key and another agent process each end that.
func TestTheCallOfAnExpiredKey(t *testing.T) {
	for _, late := range []time.Duration{0, lateKeyLife, 24 * time.Hour} {
		f := expiredKey(t)
		f.pass(late)
		f.wakes()
		if f.editors != 0 || f.prompt != promptDraft {
			t.Errorf("the call %v late: %d editors, the prompt is %q", late, f.editors, f.prompt)
		}
		f.openEditor()
		if f.editors != 1 {
			t.Errorf("the next call is the developer's: %d editors", f.editors)
		}
	}
	for name, setup := range map[string]func(f *promptTerm){
		"a control key typed since": func(f *promptTerm) { f.types("\r") },
		"another file":              func(f *promptTerm) { f.fileAge = 48 * time.Hour },
		"another agent process": func(f *promptTerm) {
			f.procs[1].StartMs += 60_000
		},
	} {
		f := expiredKey(t)
		setup(f)
		f.wakes()
		if f.editors != 1 || f.prompt != promptDraft {
			t.Errorf("%s: %d editors, the prompt is %q", name, f.editors, f.prompt)
		}
	}
}

// A key that nothing answered may still wait in the terminal: no other one is pressed behind it but one every ten minutes, and
// an agent that stalled for long opens nothing when it goes on.
func TestUnansweredKeysDoNotPileUp(t *testing.T) {
	f := expiredKey(t)
	start, pressed := f.nowMs(), 1
	for range 60 {
		f.pass(time.Minute)
		if out := f.read(); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer {
			t.Fatalf("while the key waits: %s", out)
		}
		keys := strings.Count(typedKeys(f.inputTerm), keyEditor)
		if most := 1 + int((f.nowMs()-start)/keyRetry.Milliseconds()); keys > most {
			t.Fatalf("%d keys after %d ms", keys, f.nowMs()-start)
		}
		pressed = keys
	}
	if pressed < 2 {
		t.Fatal("no other key was tried in an hour")
	}
	f.wakes()
	if f.editors != 0 || f.prompt != promptDraft {
		t.Fatalf("once it goes on: %d editors, the prompt is %q", f.editors, f.prompt)
	}
	if out := f.read(); out.Result != PromptText {
		t.Fatalf("then: %s", out)
	}

	// An agent that works again long after the key and calls nothing took it for nothing (a menu). Within the minute, or right
	// after the first sign, its call may still come.
	f = expiredKey(t)
	f.due, f.takes = nil, 40*time.Millisecond
	for _, step := range []struct {
		after time.Duration
		drawn bool
		held  bool
	}{
		{10 * time.Second, true, true},
		{lateKeyLife, false, true},
		{time.Second, true, true},
		{time.Second, true, true},
		{readSignQuiet, true, false},
	} {
		f.pass(step.after)
		if step.drawn {
			f.keys.Drawn = f.nowMs()
		}
		if out := f.read(); (out.Reason == PromptReasonNoAnswer) != step.held {
			t.Fatalf("%+v: %s", step, out)
		}
	}
	// A person who typed a control key since may have closed the menu. Both keys are read then: one answers, no editor opens.
	f = expiredKey(t)
	f.types("\x1b")
	for i := range f.due {
		f.due[i] = f.u.env.Now().Add(2 * time.Second)
	}
	f.takes = 2 * time.Second
	if out := f.read(); out.Result != PromptText || out.Text != promptDraft {
		t.Fatalf("the second key: %s", out)
	}
	f.wakes()
	if f.editors != 0 || f.prompt != promptDraft {
		t.Fatalf("the other key opened %d editors, the prompt is %q", f.editors, f.prompt)
	}
}

// An agent at rest prints nothing: the key that took its editor key for nothing must not hold the next ones for ever. Each
// case ends with an agent that reads its keys, and with no key left.
func TestNothingHoldsTheKeyOnceItWasRead(t *testing.T) {
	menuTakes := func(f *promptTerm, press func()) {
		f.swallows = true
		press()
		f.pass(time.Second)
		f.readKeys()
		f.swallows = false
	}
	theirKey := func(f *promptTerm) func() { return func() { f.types(keyEditor) } }
	ourKey := func(f *promptTerm) func() {
		return func() {
			if out := f.read(); out.Reason != PromptReasonNoAnswer {
				t.Errorf("a menu that takes the key: %s", out)
			}
		}
	}
	inTheirEditor := func(f *promptTerm, keys string, close string) {
		f.takes = 0
		f.types(keyEditor)
		f.readKeys()
		f.takes = 40 * time.Millisecond
		f.pass(5 * time.Second)
		f.typesInEditor(keys)
		f.pass(5 * time.Second)
		f.typesInEditor(close)
		f.closeEditor()
	}
	for _, tc := range []struct {
		name string
		// after: how long the next reading may have to wait.
		after time.Duration
		do    func(f *promptTerm)
	}{
		{"Ctrl+G in vim, then :q", readSignQuiet, func(f *promptTerm) { inTheirEditor(f, keyEditor, ":q\r") }},
		{"Ctrl+G in vim, then ZQ", readSignQuiet, func(f *promptTerm) { inTheirEditor(f, keyEditor, "ZQ") }},
		{"Ctrl+X Ctrl+E in emacs, closed by its window", readSignQuiet, func(f *promptTerm) { inTheirEditor(f, "\x18\x05", "") }},
		{"Ctrl+G on a menu, then Escape", typingQuiet, func(f *promptTerm) {
			menuTakes(f, theirKey(f))
			f.types("\x1b")
		}},
		{"Ctrl+G on a menu, then a digit", readSignQuiet, func(f *promptTerm) {
			menuTakes(f, theirKey(f))
			f.types("1")
			f.draws()
		}},
		{"Ctrl+G on a menu, then a message of theirs", typingQuiet, func(f *promptTerm) {
			menuTakes(f, theirKey(f))
			f.types("1")
			f.types("go on\r")
		}},
		{"MoltenTerm's key on a menu, then a digit", readSignQuiet, func(f *promptTerm) {
			menuTakes(f, ourKey(f))
			f.types("1")
			f.draws()
		}},
		{"MoltenTerm's key on a menu, then a line MoltenTerm sends", readSignQuiet, func(f *promptTerm) {
			menuTakes(f, ourKey(f))
			now := f.nowMs()
			f.setRun(func(run *molten.AgentRunInfo) {
				run.State, run.StateByHook, run.StateSince = molten.AgentStateWorking, true, now
			})
		}},
		{"MoltenTerm's key on a menu, then a turn that ends", readSignQuiet, func(f *promptTerm) {
			menuTakes(f, ourKey(f))
			f.pass(20 * time.Second)
			now := f.nowMs()
			f.setRun(func(run *molten.AgentRunInfo) { run.EndedAt = now })
		}},
		{"MoltenTerm's key on a menu, and nothing since", keyRetry, func(f *promptTerm) { menuTakes(f, ourKey(f)) }},
		{"Ctrl+G on a menu, and nothing since", keyRetry, func(f *promptTerm) { menuTakes(f, theirKey(f)) }},
		{"a terminal with no controller", 0, func(f *promptTerm) {
			f.sendErr = ErrNoController
			if out := f.read(); out.Result != PromptNotNow || out.Reason != InputReasonTerminalGone {
				t.Errorf("no controller: %s", out)
			}
			f.sendErr = nil
		}},
		{"a terminal whose job is not connected", 0, func(f *promptTerm) {
			f.sendErr = errors.New("job is not connected")
			f.read()
			f.sendErr = nil
		}},
	} {
		f := makePromptTerm()
		tc.do(f)
		editors := f.editors
		// The first look may be what sees the sign.
		if out := f.read(); out.Result == PromptText {
			continue
		}
		f.pass(tc.after)
		if out := f.read(); out.Result != PromptText || out.Text != promptDraft || f.editors != editors {
			t.Errorf("%s: %s, %d editors opened", tc.name, out, f.editors-editors)
		}
	}
}

// An agent that stalled reads all its keys at once. The ones that a person's keys, a restart or the time let through behind
// the first open no editor of their own: one opens at most, when the developer's keys ask for it.
func TestOneEditorAtMostBehindAStalledAgent(t *testing.T) {
	theyGoOn := func(f *promptTerm) {
		f.types("\x1b")
		f.pass(2 * time.Second)
	}
	for _, tc := range []struct {
		name    string
		between func(f *promptTerm)
		last    string
		keys    int
		editors int
	}{
		{"Escape between two readings", theyGoOn, "", 4, 0},
		{"Escape between two readings, then Enter", theyGoOn, "\r", 4, 1},
		{"Escape between two readings, then Ctrl+G", theyGoOn, keyEditor, 4, 1},
		{"wavesrv restarts", func(f *promptTerm) { f.restart() }, "", 1, 0},
		{"wavesrv restarts, then Enter", func(f *promptTerm) { f.restart() }, "\r", 1, 1},
		{"wavesrv restarts for an hour", func(f *promptTerm) {
			f.pass(20 * time.Minute)
			f.restart()
		}, "", 4, 0},
		{"wavesrv restarts for an hour, then Enter", func(f *promptTerm) {
			f.pass(20 * time.Minute)
			f.restart()
		}, "\r", 4, 1},
	} {
		f := expiredKey(t)
		for range 3 {
			tc.between(f)
			if out := f.read(); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer {
				t.Errorf("%s: %s", tc.name, out)
			}
		}
		if keys := strings.Count(typedKeys(f.inputTerm), keyEditor); keys != tc.keys {
			t.Errorf("%s: %d keys, want %d", tc.name, keys, tc.keys)
		}
		if tc.last != "" {
			f.types(tc.last)
			f.pass(time.Second)
		}
		f.wakes()
		if f.open != 0 {
			// It stays open for long, and wavesrv restarts meanwhile.
			f.pass(time.Hour)
			if out := f.read(); out.Reason != PromptReasonEditorOpen {
				t.Errorf("%s: while the editor is open: %s", tc.name, out)
			}
			f.restart()
			f.read()
			f.closeEditor()
		}
		if f.editors != tc.editors || f.open != 0 || len(f.due) != 0 || f.prompt != promptDraft {
			t.Errorf("%s: %d editors, %d keys unread, the prompt is %q", tc.name, f.editors, len(f.due), f.prompt)
		}
		f.pass(time.Minute)
		if out := f.read(); out.Result != PromptText {
			t.Errorf("%s: then %s", tc.name, out)
		}
		f.types(keyEditor)
		f.wakes()
		if f.editors != tc.editors+1 {
			t.Errorf("%s: the developer's next key opened %d editors", tc.name, f.editors-tc.editors)
		}
	}
}

// On a loaded computer the agent reads the key, goes on, and its helper still takes long to start. The signs that the key was
// read let another one go, and both calls come in the end: neither is the developer's.
func TestAHelperThatStartsLate(t *testing.T) {
	for name, sign := range map[string]func(f *promptTerm){
		"the turn ends": func(f *promptTerm) {
			now := f.nowMs()
			f.setRun(func(run *molten.AgentRunInfo) { run.EndedAt = now })
		},
		"a letter is drawn": func(f *promptTerm) {
			f.types("a")
			f.draws()
		},
		"it prints long after": func(f *promptTerm) {
			f.pass(lateKeyLife)
			f.draws()
		},
	} {
		f := expiredKey(t)
		f.pass(time.Second)
		sign(f)
		f.read()
		f.pass(readSignQuiet)
		if out := f.read(); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer {
			t.Errorf("%s: %s", name, out)
		}
		if keys := strings.Count(typedKeys(f.inputTerm), keyEditor); keys != 2 {
			t.Errorf("%s: %d keys, want 2", name, keys)
		}
		f.wakes()
		if f.editors != 0 || len(f.due) != 0 || f.prompt != promptDraft {
			t.Errorf("%s: %d editors nobody asked for, %d keys unread, the prompt is %q", name, f.editors, len(f.due), f.prompt)
			continue
		}
		f.pass(readSignQuiet)
		if out := f.read(); out.Result != PromptText {
			t.Errorf("%s: then %s", name, out)
		}
		f.types(keyEditor)
		f.wakes()
		if f.editors != 1 {
			t.Errorf("%s: the developer's key opened %d editors", name, f.editors)
		}
	}
}

// The developer opens another file than the prompt while a reading waits for its call (/memory, a plan): it is theirs, and
// MoltenTerm's key, which the agent reads once they close it, opens nothing.
func TestAnotherFileTheyOpenDuringAReading(t *testing.T) {
	f := makePromptTerm()
	f.takes = 500 * time.Millisecond
	at := f.nowMs() + 200
	f.ticks = func() {
		if at != 0 && f.nowMs() >= at {
			at = 0
			f.types("\r")
			f.fileAge = 48 * time.Hour
			f.openEditor()
			f.fileAge = 0
		}
	}
	if out := f.read(); out.Result != PromptNotNow || out.Reason != PromptReasonEditorOpen || f.editors != 1 {
		t.Fatalf("%s, %d editors", out, f.editors)
	}
	f.pass(time.Minute)
	f.closeEditor()
	if f.editors != 1 || len(f.due) != 0 {
		t.Fatalf("once it is closed: %d editors, %d keys unread", f.editors, len(f.due))
	}
	f.pass(readSignQuiet)
	if out := f.read(); out.Result != PromptText {
		t.Fatalf("then: %s", out)
	}

	// The menu they opened it from took MoltenTerm's key: their next Ctrl+G, long after they closed it, is not its call.
	f = makePromptTerm()
	f.ticks = func() {
		if f.editors == 0 {
			f.due = nil
			f.types("\r")
			f.fileAge = 48 * time.Hour
			f.openEditor()
			f.fileAge = 0
		}
	}
	if out := f.read(); out.Reason != PromptReasonEditorOpen || f.editors != 1 {
		t.Fatalf("from a menu: %s, %d editors", out, f.editors)
	}
	f.pass(time.Minute)
	f.closeEditor()
	f.pass(time.Minute)
	f.types(keyEditor)
	f.wakes()
	if f.editors != 2 {
		t.Fatalf("their next key opened %d editors", f.editors-1)
	}
}

// An agent that ended leaves its editor open: it holds nothing of the next one's prompt, after a restart of wavesrv too.
func TestTheEditorOfAnAgentThatIsGone(t *testing.T) {
	for _, restart := range []bool{false, true} {
		f := makePromptTerm()
		f.takes = 0
		f.types(keyEditor)
		f.readKeys()
		f.takes = 40 * time.Millisecond
		if out := f.read(); out.Reason != PromptReasonEditorOpen {
			t.Fatalf("while its agent waits: %s", out)
		}
		left := f.open
		f.open = 0
		f.procs[1].StartMs = f.nowMs()
		f.pass(time.Minute)
		if restart {
			f.restart()
		}
		if out := f.read(); out.Result != PromptText {
			t.Errorf("restart %v: the next agent: %s", restart, out)
		}
		// Its end, later, says nothing of the next agent's own editor.
		f.openEditor()
		f.endProc(left)
		if ended := f.ended[left]; ended != nil {
			ended()
		}
		if out := f.read(); out.Reason != PromptReasonEditorOpen || f.editors != 2 {
			t.Errorf("restart %v: the next agent's editor: %s", restart, out)
		}
	}
}

// A graphical editor open on the prompt is not seen in the terminal: it is known after a restart of wavesrv too.
func TestAnEditorOpenThroughARestart(t *testing.T) {
	f := makePromptTerm()
	f.takes = 0
	f.types(keyEditor)
	f.readKeys()
	f.pass(time.Minute)
	f.restart()
	if out := f.read(); f.editors != 1 || out.Result != PromptNotNow || out.Reason != PromptReasonEditorOpen || typedKeys(f.inputTerm) != "" {
		t.Fatalf("after the restart: %s, typed %q", out, typedKeys(f.inputTerm))
	}
	f.closeEditor()
	if out := f.read(); out.Result != PromptText {
		t.Fatalf("once it is closed: %s", out)
	}
}

// The developer's own editor key wins over a request that waits for its call: their editor opens once, and MoltenTerm's key,
// which the agent reads next, opens nothing.
func TestTheDevelopersKeyWins(t *testing.T) {
	for _, tc := range []struct {
		name string
		keys string
	}{
		{"Ctrl+G", keyEditor},
		{"Ctrl+X Ctrl+E", "\x18\x05"},
		{"Ctrl+G as kitty reports it", "\x1b[103;5u"},
	} {
		f := makePromptTerm()
		f.takes = 500 * time.Millisecond
		at := f.nowMs() + 300
		f.ticks = func() {
			if at != 0 && f.nowMs() >= at {
				at = 0
				f.types(tc.keys)
			}
		}
		out := f.rewrite(promptDraft, "new")
		if out.Result != PromptNotNow || out.Reason != PromptReasonEditorOpen || f.editors != 1 || f.prompt != promptDraft {
			t.Errorf("%s: %s, %d editors, the prompt is %q", tc.name, out, f.editors, f.prompt)
			continue
		}
		// What they type in their editor says nothing of who calls next.
		f.pass(10 * time.Minute)
		f.types(":wq\r")
		f.closeEditor()
		f.pass(time.Second)
		f.readKeys()
		if f.editors != 1 || len(f.due) != 0 || typedKeys(f.inputTerm) != keyEditor {
			t.Errorf("%s: %d editors once it is closed, %d keys unread, typed %q", tc.name, f.editors, len(f.due), typedKeys(f.inputTerm))
		}
		f.pass(time.Minute)
		f.types(keyEditor)
		f.wakes()
		if f.editors != 2 {
			t.Errorf("%s: the next key of theirs opened no editor", tc.name)
		}
	}
	// Both keys wait for an agent that stalled, MoltenTerm's first: the developer still gets one editor.
	f := expiredKey(t)
	f.types(keyEditor)
	f.wakes()
	f.closeEditor()
	if f.editors != 1 {
		t.Errorf("a stalled agent: %d editors", f.editors)
	}
	// Another control key typed during a request opens nothing.
	f = makePromptTerm()
	f.takes = 500 * time.Millisecond
	f.ticks = func() {
		if len(f.due) > 0 {
			f.types("\r")
		}
	}
	if out := f.read(); out.Result != PromptText || f.editors != 0 {
		t.Errorf("Enter during a request: %s, %d editors", out, f.editors)
	}
	// Their key that waits for a stalled agent: MoltenTerm's would get its call. One goes all the same after a long while, and
	// their editor opens once.
	for after, pressed := range map[time.Duration]string{keyRetry / 2: "", keyRetry: keyEditor} {
		f = makePromptTerm()
		f.takes = time.Hour
		f.types(keyEditor)
		f.pass(after)
		if out := f.read(); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer || typedKeys(f.inputTerm) != pressed {
			t.Errorf("behind the developer's key for %v: %s, typed %q", after, out, typedKeys(f.inputTerm))
		}
		f.wakes()
		f.closeEditor()
		if f.editors != 1 || len(f.due) != 0 {
			t.Errorf("the developer's key opened %d editors after %v, %d keys unread", f.editors, after, len(f.due))
		}
	}
}

// A key reported as failed may have reached the agent: its call opens nothing, and no other key goes behind it.
func TestAKeyReportedAsFailed(t *testing.T) {
	f := makePromptTerm()
	f.takes, f.lostKey = time.Hour, InputUnsure(errors.New("the connection ended"))
	if out := f.read(); out.Result != PromptNotNow || out.Text != "" {
		t.Fatalf("%s", out)
	}
	if out := f.read(); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer || typedKeys(f.inputTerm) != keyEditor {
		t.Fatalf("while it may wait: %s, typed %q", out, typedKeys(f.inputTerm))
	}
	f.wakes()
	if f.editors != 0 || f.prompt != promptDraft {
		t.Fatalf("its call: %d editors, the prompt is %q", f.editors, f.prompt)
	}
	// A key that was surely not sent leaves nothing behind.
	f = makePromptTerm()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if out := f.u.ReadPrompt(ctx, "b1"); out.Result != PromptNotNow || typedKeys(f.inputTerm) != "" {
		t.Fatalf("a caller that left: %s, typed %q", out, typedKeys(f.inputTerm))
	}
	if out := f.read(); out.Result != PromptText {
		t.Fatalf("the next one: %s", out)
	}
}

// The key does not come in the middle of what a person types: it waits for a second of quiet, for a bounded time.
func TestTheKeyWaitsForTheTypist(t *testing.T) {
	for _, keys := range []string{"a", "\r", pasteStart + "two\nlines" + pasteEnd} {
		f := makePromptTerm()
		f.types(keys)
		f.pass(200 * time.Millisecond)
		typed, pressed := f.keys.Typed, int64(0)
		send := f.u.env.SendInput
		f.u.env.SendInput = func(blockId string, data []byte) error {
			pressed = f.nowMs()
			return send(blockId, data)
		}
		if out := f.read(); out.Result != PromptText || pressed-typed < typingQuiet.Milliseconds() {
			t.Errorf("%q: %s, the key came %d ms after it", keys, out, pressed-typed)
		}
	}
	// What is typed while the terminal is looked at counts too.
	f := makePromptTerm()
	once := true
	f.u.env.Attach = func(context.Context, string) error {
		if once {
			once = false
			f.types("b")
		}
		return nil
	}
	start := f.nowMs()
	if out := f.read(); out.Result != PromptText || f.nowMs()-start < typingQuiet.Milliseconds() {
		t.Errorf("typed right before the key: %s after %d ms", out, f.nowMs()-start)
	}
	// Someone who goes on typing is not waited for: no key, and the terminal is free meanwhile.
	f = makePromptTerm()
	busy := false
	f.types("a")
	f.ticks = func() {
		f.types("a")
		if f.u.begin("b1") {
			f.u.end("b1")
		} else {
			busy = true
		}
	}
	start = f.nowMs()
	out := f.read()
	if out.Result != PromptNotNow || out.Reason != PromptReasonTyping || typedKeys(f.inputTerm) != "" || busy {
		t.Errorf("while they type: %s, typed %q, the turn held: %v", out, typedKeys(f.inputTerm), busy)
	}
	if took := f.nowMs() - start; took > 2*typingWait.Milliseconds() {
		t.Errorf("waited %d ms", took)
	}
}

// AC-5: a call that is not the agent's own gets the developer's editor, takes nothing, and leaves the request to the agent.
func TestAForeignCallGetsNothing(t *testing.T) {
	const helper = agenteditor.ProgramName
	for _, tc := range []struct {
		name  string
		block string
		procs []proctree.Proc
	}{
		{"git in the agent's shell", "b1", []proctree.Proc{
			{Pid: 400, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "zsh"}, {Pid: 401, Ppid: 400, Pgid: 200, Tpgid: 200, Name: "git"}, {Pid: 402, Ppid: 401, Pgid: 200, Tpgid: 200, Name: helper}}},
		{"a nested claude", "b1", []proctree.Proc{
			{Pid: 400, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "zsh"}, {Pid: 401, Ppid: 400, Pgid: 200, Tpgid: 200, Name: "claude"}, {Pid: 402, Ppid: 401, Pgid: 200, Tpgid: 200, Name: helper}}},
		{"behind the terminal's foreground", "b1", []proctree.Proc{{Pid: 402, Ppid: 200, Pgid: 402, Tpgid: 200, Name: helper}}},
		{"no terminal", "b1", []proctree.Proc{{Pid: 402, Ppid: 200, Pgid: 402, Name: helper}}},
		{"another terminal", "b2", []proctree.Proc{{Pid: 402, Ppid: 200, Pgid: 200, Tpgid: 200, Name: helper}}},
		{"a process that is not there", "b1", nil},
		{"another program the agent started", "b1", []proctree.Proc{{Pid: 402, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "node"}}},
	} {
		f := makePromptTerm()
		var got agenteditor.CallAnswer
		f.during = func() {
			for _, p := range tc.procs {
				f.startProc(p)
			}
			got = f.u.promptCall(tc.block, 402, agenteditor.CallRequest{FileAt: f.nowMs(), Size: 3})
			if stolen := f.u.prompts.text(tc.block, 402, agenteditor.TextRequest{Id: "guess", Text: "forged"}); stolen.Do != agenteditor.DoLeave || stolen.Text != "" {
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

// A program the agent runs holds the terminal's token, as every other one there. It gets no draft, its text is not the
// prompt's, the prompt is not said written for it, and it does not make the terminal look busy.
func TestAProgramThatTakesTheHelpersPlace(t *testing.T) {
	// Nothing says which process it is when the system does not.
	for _, pid := range []int32{402, 0} {
		f := makePromptTerm()
		f.startProc(proctree.Proc{Pid: 402, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "node", StartMs: f.nowMs()})
		if got := f.u.promptCall("b1", pid, agenteditor.CallRequest{FileAt: f.nowMs(), Size: 3}); got.Do != agenteditor.DoEditor {
			t.Errorf("%d: with no request it got %q", pid, got.Do)
		}
		f.takes = time.Hour
		f.ticks = func() {
			got := f.u.promptCall("b1", pid, agenteditor.CallRequest{FileAt: f.nowMs(), Size: 3})
			if got.Do != agenteditor.DoEditor || got.Id != "" {
				t.Errorf("%d: it got %q during a request", pid, got.Do)
			}
		}
		if out := f.rewrite(promptDraft, "a secret rewrite"); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer {
			t.Errorf("%d: %s", pid, out)
		}
	}

	// It knows the id of the request the helper answers.
	f := makePromptTerm()
	f.startProc(proctree.Proc{Pid: 402, Ppid: 200, Pgid: 200, Tpgid: 200, Name: "node", StartMs: f.nowMs()})
	f.claimed = func(id string) {
		if got := f.u.prompts.text("b1", 402, agenteditor.TextRequest{Id: id, Text: promptDraft}); got.Do != agenteditor.DoLeave || got.Text != "" {
			t.Errorf("it got the new text (%q)", got.Do)
		}
	}
	f.writing = func(id string) { f.u.prompts.written("b1", 402, agenteditor.WrittenRequest{Id: id, Ok: true}) }
	f.helperStops = agenteditor.TextCommand
	if out := f.rewrite(promptDraft, "new"); out.Result != PromptUnsure || f.prompt != promptDraft {
		t.Errorf("a helper that wrote nothing: %s, the prompt is %q", out, f.prompt)
	}
	f.helperStops = ""
	if out := f.rewrite(promptDraft, "new"); out.Result != PromptWritten || f.prompt != "new" {
		t.Errorf("the helper's own answer: %s, the prompt is %q", out, f.prompt)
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
	f.closeEditor()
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
		if took := f.nowMs() - start; took >= f.u.waits.call.Milliseconds() {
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

// A helper that hangs holds the turn for a bounded time, and what it says afterwards changes nothing.
func TestAHelperThatHangs(t *testing.T) {
	f := makePromptTerm()
	var answer agenteditor.CallAnswer
	f.u.env.Sleep = func(d time.Duration) {
		f.lock.Lock()
		f.fakeTerm.now = f.fakeTerm.now.Add(d)
		f.lock.Unlock()
		if answer.Do == "" {
			f.startProc(proctree.Proc{Pid: 301, Ppid: 200, Pgid: 200, Tpgid: 200, Name: agenteditor.ProgramName, StartMs: f.nowMs()})
			answer = f.u.promptCall("b1", 301, agenteditor.CallRequest{FileAt: f.nowMs(), Size: 3})
		}
	}
	if out := f.rewrite(promptDraft, "new"); out.Result != PromptNotNow || out.Reason != PromptReasonNoAnswer || answer.Do != agenteditor.DoText {
		t.Fatalf("%s, the call got %q", out, answer.Do)
	}
	if late := f.u.prompts.text("b1", 301, agenteditor.TextRequest{Id: answer.Id, Text: promptDraft}); late.Do != agenteditor.DoLeave || late.Text != "" {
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
	before, keys := w.state("b1"), w.promptKeys("b1")
	pressed := now.UnixMilli()
	w.expectOwn("b1", []byte(keyEditor))
	w.input("b1", []byte(keyEditor))
	if after := w.state("b1"); after.Draft != before.Draft || after.Known != before.Known || after.ShellKnown != before.ShellKnown || w.promptKeys("b1") != keys {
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
	// A paste in progress.
	w.input("b1", []byte(pasteStart+"cut"))
	if in := w.state("b1"); !in.Pasting {
		t.Errorf("a paste in progress: %+v", in)
	}
	w.input("b1", []byte(pasteEnd))
	if in := w.state("b1"); in.Pasting {
		t.Errorf("a paste that ended: %+v", in)
	}
}

// Alt+] and Alt+Shift+P start like a string of the terminal's that has no end. They hold the prompt's key for a moment only,
// and a paste for as long as it lasts.
func TestAltKeysAreNoPaste(t *testing.T) {
	for _, tc := range []struct {
		name  string
		start string
		more  string
		end   string
		long  bool
	}{
		{name: "Alt+]", start: "\x1b]"},
		{name: "Alt+Shift+P", start: "\x1bP"},
		{name: "Alt+] and text", start: "\x1b]", more: "text"},
		{name: "an answer of the terminal's cut in two", start: "\x1b]11;rgb:00", end: "00/0000/0000\x1b\\"},
		{name: "a paste", start: pasteStart + "cut", more: "more", end: pasteEnd, long: true},
	} {
		now := time.Unix(1_800_000_000, 0)
		run := molten.AgentRunInfo{BlockId: "b1", Agent: "claude", Running: true, State: molten.AgentStateIdle, Started: 1, Pid: 200, PidStartMs: 1}
		w := makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return run, true }, func(string) bool { return true })
		w.now = func() time.Time { return now }
		w.input("b1", []byte(tc.start))
		if !w.state("b1").Pasting {
			t.Errorf("%s: no paste as it starts", tc.name)
		}
		if tc.more != "" {
			now = now.Add(typingQuiet)
			w.input("b1", []byte(tc.more))
			if !w.state("b1").Pasting {
				t.Errorf("%s: no paste as it goes on", tc.name)
			}
		}
		if tc.end != "" && !tc.long {
			w.input("b1", []byte(tc.end))
		}
		now = now.Add(typingQuiet)
		if got := w.state("b1").Pasting; got != tc.long {
			t.Errorf("%s: a paste in progress later: %v", tc.name, got)
		}
		if tc.long {
			w.input("b1", []byte(tc.end))
			if w.state("b1").Pasting {
				t.Errorf("%s: a paste once it ended", tc.name)
			}
		}
	}
}

// What holds the prompt goes through the real store and comes back, and leaves nothing once nothing holds it.
func TestWhatHoldsThePromptIsKeptInTheJob(t *testing.T) {
	f := makeOptionNotesFixture(t)
	ctx := context.Background()
	job := makeJob("", 0, 0)
	job.OID = "job-of-" + f.blockId
	if err := wstore.DBInsert(ctx, job); err != nil {
		t.Fatal(err)
	}
	if err := wstore.DBUpdateFn(ctx, f.blockId, func(b *waveobj.Block) { b.JobId = job.OID }); err != nil {
		t.Fatal(err)
	}
	const at = 1_800_000_000_123
	for _, want := range []keptPrompt{
		{Agent: 200, AgentAt: at, Editor: 301, EditorAt: at + 1, Keys: 3, KeysAt: at + 2, ReadAt: at + 3},
		{Agent: 200, AgentAt: at, Keys: 1, KeysAt: at + 4},
		{},
	} {
		if err := storePrompt(f.blockId, want); err != nil {
			t.Fatal(err)
		}
		_, stored, err := loadJob(ctx, f.blockId)
		if err != nil {
			t.Fatal(err)
		}
		if got := keptPromptOf(stored); got != want {
			t.Errorf("kept %+v, want %+v", got, want)
		}
		if _, held := stored.Meta[PromptMetaKey]; held != (want != keptPrompt{}) {
			t.Errorf("the job's meta holds the key: %v, for %+v", held, want)
		}
	}
}

// whenEnded follows a real process to its end.
func TestWhenEnded(t *testing.T) {
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer write.Close()
	cmd := exec.Command("cat")
	cmd.Stdin = read
	if err := cmd.Start(); err != nil {
		t.Skipf("no cat: %v", err)
	}
	read.Close()
	ended := make(chan struct{})
	whenEnded(int32(cmd.Process.Pid), func() { close(ended) })
	select {
	case <-ended:
		t.Error("it ended while the process runs")
	default:
	}
	write.Close()
	cmd.Wait()
	select {
	case <-ended:
	case <-time.After(time.Minute):
		t.Fatal("the end was not seen")
	}
}
