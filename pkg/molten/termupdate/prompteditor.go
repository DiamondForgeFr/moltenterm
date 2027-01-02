// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"os"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// Reading and rewriting the prompt of a Claude Code (#3197). MoltenTerm presses the agent's editor key (Ctrl+G), and the
// editor is MoltenTerm's own helper (pkg/molten/agenteditor), set for that agent's process when it started: it gives the
// exact text of the prompt, and puts another one in its place in the same call. The prompt is never emptied first: Claude
// Code forgets an image whose mark is gone, even when the mark comes back.
//
// The key goes only to an agent known to have the helper, since any other would open the developer's editor, and only while no
// question, request or menu is known to hold the screen. One that MoltenTerm does not know of swallows the key: nothing calls
// the helper in time, and the answer is "not now".
//
// The race. The agent may read the key long after it was pressed (a busy computer, a computer that slept). Its call then comes
// once the request has expired and been answered "not now", and must neither get the draft's new text nor open the developer's
// editor, which they did not ask for. So an expired key stays known: the first call of that same agent process is told to
// leave its file as it is, and the agent goes on with its prompt unchanged. No other key is pressed behind it while it may
// still wait in the terminal (promptDesk.keyWaits), or they would all be read at once. The ones a person's keys or the time
// let through all the same are counted, and each call is answered so.
//
// The developer's own key wins over both: a call that comes once they pressed Ctrl+G is theirs, during a request too, and a
// control key typed since an expired key may be an editor key they chose. What stays open: an agent that stalls for longer
// than a request while a person types a control key that is no editor key. The developer's editor then opens on their prompt,
// once, and nothing is lost.

const (
	// The results.
	PromptText       = "text"
	PromptWritten    = "written"
	PromptRefused    = "refused"
	PromptNotNow     = "notnow"
	PromptUnreadable = "unreadable"
	// PromptUnsure: the new text was handed over and nothing said that it was written. Read the prompt again.
	PromptUnsure = "unsure"
)

// The reasons, next to the InputReason* ones that say the same thing of a typed line.
const (
	// Not now. Nothing of the agent's answered the key in time: a menu or a question MoltenTerm did not know of, a remapped
	// key, an agent that stalled. Or an editor key pressed earlier may still wait for the agent, and none was pressed.
	PromptReasonNoAnswer = "noanswer"
	// The developer's own editor is open on the prompt.
	PromptReasonEditorOpen = "editoropen"
	// A person is typing or pasting in the terminal.
	PromptReasonTyping = "typing"
	// The key opened another file than the prompt.
	PromptReasonOtherFile = "otherfile"

	// Unreadable. The agent is not one whose prompt MoltenTerm reads, or has not the helper (started by an earlier version, or
	// outside MoltenTerm's launcher).
	PromptReasonOtherAgent = "otheragent"
	PromptReasonNoHelper   = "nohelper"
	// The agent's settings name an editor of their own since it started.
	PromptReasonOwnEditor = "owneditor"
	// The file is not text, or the prompt's part of it was not found.
	PromptReasonNoText = "notext"

	// Refused: nothing changed. The prompt does not hold the expected text: Text is what it holds.
	PromptReasonChanged = "changed"
	// The new text holds the mark of an image or a paste the prompt does not hold.
	PromptReasonUnknownMark = "unknownmark"
	PromptReasonBadText     = "badtext"
	PromptReasonWriteFailed = "writefailed"
)

const (
	// keyEditor opens the prompt in the agent's editor.
	keyEditor  = "\x07"
	promptPoll = 20 * time.Millisecond
	// typingQuiet: the key is not pressed this soon after something a person typed: it would come in the middle of their text,
	// or their own editor is starting. typingWait: how long it waits for them to stop.
	typingQuiet = time.Second
	typingWait  = 3 * time.Second
)

// promptWaits bounds the steps of a request. call: how long the agent has to start the helper; text: how long the helper then
// has to answer; end: how long it has to end, which gives the prompt back to the agent.
type promptWaits struct {
	call time.Duration
	text time.Duration
	end  time.Duration
}

var defaultPromptWaits = promptWaits{call: 3 * time.Second, text: 10 * time.Second, end: 3 * time.Second}

// PromptAnswer is what a reading or a rewrite came to. Text: the prompt's text (PromptText, PromptReasonChanged); Shell: the
// prompt is in the agent's shell mode, whose "!" is not in the text.
type PromptAnswer struct {
	Result string `json:"result"`
	Reason string `json:"reason,omitempty"`
	Text   string `json:"text,omitempty"`
	Shell  bool   `json:"shell,omitempty"`
}

// String leaves the text out: a draft is never written in a log.
func (a PromptAnswer) String() string {
	if a.Reason == "" {
		return a.Result
	}
	return a.Result + " (" + a.Reason + ")"
}

// ReadPrompt reads the whole text in the prompt of the terminal's agent, and changes nothing but a final line break that is the
// only one, which Claude Code drops (heldBack). PromptText: Text is what the prompt holds then. PromptNotNow: try again later.
// PromptUnreadable: this run's prompt cannot be read.
//
// The key waits up to typingWait for a person who types to stop. Once it is pressed the reading goes to its end, whatever
// becomes of ctx: about a quarter of a second, and no longer than promptWaits. Nothing else types in the terminal meanwhile.
func ReadPrompt(ctx context.Context, blockId string) PromptAnswer {
	u := getRunningUpdater()
	if u == nil {
		return PromptAnswer{Result: PromptUnreadable, Reason: InputReasonUnavailable}
	}
	return u.ReadPrompt(ctx, blockId)
}

// RewritePrompt puts text in the place of expected, the text last read, in one call. PromptWritten: the prompt holds text, less
// a final line break that is the only one, which is no difference between expected and the prompt either. PromptRefused: nothing
// changed (a text that is not expected any more, an image mark the prompt does not hold).
func RewritePrompt(ctx context.Context, blockId string, expected string, text string) PromptAnswer {
	u := getRunningUpdater()
	if u == nil {
		return PromptAnswer{Result: PromptUnreadable, Reason: InputReasonUnavailable}
	}
	return u.RewritePrompt(ctx, blockId, expected, text)
}

func (u *Updater) ReadPrompt(ctx context.Context, blockId string) PromptAnswer {
	return u.askPrompt(ctx, blockId, nil)
}

func (u *Updater) RewritePrompt(ctx context.Context, blockId string, expected string, text string) PromptAnswer {
	if reason := rewriteRefusal(expected, text); reason != "" {
		return PromptAnswer{Result: PromptRefused, Reason: reason}
	}
	return u.askPrompt(ctx, blockId, &promptChange{expected: expected, text: heldBack(text)})
}

// askPrompt tries again while a person types, without the terminal's turn meanwhile: their own commands go on.
func (u *Updater) askPrompt(ctx context.Context, blockId string, change *promptChange) PromptAnswer {
	deadline := u.env.Now().Add(typingWait)
	for {
		answer := u.askPromptOnce(ctx, blockId, change)
		if answer.Reason != PromptReasonTyping {
			return answer
		}
		for u.typing(blockId) {
			if ctx.Err() != nil || !u.env.Now().Before(deadline) {
				return answer
			}
			u.env.Sleep(promptPoll)
		}
	}
}

func (u *Updater) typing(blockId string) bool {
	return u.inputState(blockId).Pasting || u.env.Now().UnixMilli()-u.promptKeys(blockId).Typed < typingQuiet.Milliseconds()
}

func (u *Updater) askPromptOnce(ctx context.Context, blockId string, change *promptChange) PromptAnswer {
	if !u.begin(blockId) {
		return PromptAnswer{Result: PromptNotNow, Reason: InputReasonBusy}
	}
	defer u.end(blockId)
	st, out := u.inspect(ctx, blockId)
	if out != nil {
		return PromptAnswer{Result: PromptUnreadable, Reason: refusedUnreadable(out).Reason}
	}
	return u.askInTurn(ctx, blockId, st, change)
}

// askInTurn is askPromptOnce for a caller that has the terminal's turn and looked at it already (drafthand.go).
func (u *Updater) askInTurn(ctx context.Context, blockId string, st shellState, change *promptChange) PromptAnswer {
	if reason := u.promptHelper(blockId, st); reason != "" {
		return PromptAnswer{Result: PromptUnreadable, Reason: reason}
	}
	u.loadPrompt(blockId, st.job)
	defer u.keepPrompt(blockId)
	if reason := u.promptHeld(blockId, st); reason != "" {
		return PromptAnswer{Result: PromptNotNow, Reason: reason}
	}
	shell := u.inputState(blockId).Shell
	var r *promptRequest
	held := ""
	before := func() bool {
		if held = u.promptHeld(blockId, st); held != "" {
			return false
		}
		r = u.prompts.open(blockId, st.agent, change, u.env.Now().UnixMilli())
		return true
	}
	sent, err := u.sendCheckedSteps(ctx, blockId, st.agent, st.shell.Pid, []string{keyEditor}, sendOptions{own: true, atOnce: true, before: before})
	if err != nil || !sent {
		if held == "" {
			held = InputReasonNotForeground
			if err != nil {
				held = refusedNotTaken(err).Reason
			}
		}
		if r == nil || !IsInputUnsure(err) {
			u.prompts.drop(blockId)
			return PromptAnswer{Result: PromptNotNow, Reason: held}
		}
		// The terminal failed with the key in its hands: the agent may get it all the same.
		if _, late := u.prompts.giveUp(blockId, r, promptPressed); late {
			return PromptAnswer{Result: PromptNotNow, Reason: held}
		}
	}
	answer := u.awaitPrompt(blockId, r)
	if u.env.PromptBecame != nil {
		switch answer.Result {
		case PromptWritten:
			u.env.PromptBecame(blockId, change.text, r.pressedAt)
		case PromptUnsure:
			u.env.PromptBecame(blockId, change.text, 0)
		}
	}
	answer.Shell = shell
	return answer
}

// promptReport is the report of a run whose editor is the helper.
func (u *Updater) promptReport(blockId string) (molten.AgentIntegrationReport, bool) {
	if u.env.Integration == nil {
		return molten.AgentIntegrationReport{}, false
	}
	report, ok := u.env.Integration(blockId)
	return report, ok && report.ReadsPrompt && report.Agent == molten.AgentIdClaude && report.Pid > 0
}

// promptHelper tells why the prompt of the agent in the foreground cannot be read, "" when the helper is its editor.
func (u *Updater) promptHelper(blockId string, st shellState) string {
	if st.adapter == nil {
		if st.busy != "" {
			return InputReasonNotForeground
		}
		return InputReasonNoAgent
	}
	if st.agent.Agent != molten.AgentIdClaude {
		return PromptReasonOtherAgent
	}
	report, ok := u.promptReport(blockId)
	if !ok || int32(report.Pid) != st.agent.Pid {
		return PromptReasonNoHelper
	}
	if u.env.SettingsSetEditor != nil && u.env.SettingsSetEditor(report, u.env.Cwd(st.agent.Pid)) {
		return PromptReasonOwnEditor
	}
	return ""
}

// promptHeld tells what keeps the agent's prompt from taking the key now, "" when nothing known does. It is asked again right
// before the key.
func (u *Updater) promptHeld(blockId string, st shellState) string {
	if u.foregroundBlocker(st.agent, st.shell.Pid) != "" {
		return InputReasonNotForeground
	}
	if u.editorOpen(blockId, st) {
		return PromptReasonEditorOpen
	}
	run, ok := u.agentRun(blockId)
	if !ok || !run.Running {
		return InputReasonUnsettled
	}
	// A request or a question holds the screen. The key does nothing on a question, and opens the plan's own file when the
	// agent asks to approve a plan.
	if run.State == molten.AgentStateWaiting {
		return InputReasonWaiting
	}
	if run.State != molten.AgentStateWorking && u.rest(blockId) == companion.RestPending {
		return InputReasonWaiting
	}
	if u.env.RequestInFlight == nil || u.env.RequestInFlight(blockId) {
		return InputReasonRequestPending
	}
	in := u.inputState(blockId)
	if in.Menu && !u.menuEndedByTranscript(blockId, in) {
		return InputReasonMenuOpen
	}
	if u.promptKeys(blockId).inAgentList() {
		return InputReasonAgentList
	}
	if u.typing(blockId) {
		return PromptReasonTyping
	}
	if u.prompts.keyWaits(blockId, st.agent, u.promptKeys(blockId), tookAt(run), u.env.Now().UnixMilli()) {
		return PromptReasonNoAnswer
	}
	return ""
}

// tookAt is when the agent last showed, by its own hooks, that it goes on: it took a line, or ended its turn.
func tookAt(run molten.AgentRunInfo) int64 {
	if state, since := run.OwnState(); run.StateByHook && state == molten.AgentStateWorking {
		return max(since, run.EndedAt)
	}
	return run.EndedAt
}

// editorOpen tells whether the developer's editor is open on the prompt of this very agent: one that an earlier agent left
// holds nothing. A graphical editor shows nothing in the terminal: its process is the helper's, known from the call.
func (u *Updater) editorOpen(blockId string, st shellState) bool {
	editor := u.prompts.editor(blockId)
	switch {
	case editor.process.pid == 0:
	case !sameAgent(editor.agent, st.agent):
		u.prompts.forgetEditor(blockId, editor)
	case u.processEnded(editor.process):
		u.editorEnded(blockId, editor)
	default:
		return true
	}
	return false
}

func (u *Updater) promptKeys(blockId string) PromptKeys {
	if u.env.PromptKeys == nil {
		return PromptKeys{}
	}
	return u.env.PromptKeys(blockId)
}

// awaitPrompt waits for the helper's answer, then for its end: until then the agent does not read its keys, and the next one
// MoltenTerm types would be read before the prompt is back.
func (u *Updater) awaitPrompt(blockId string, r *promptRequest) PromptAnswer {
	defer func() { u.prompts.finish(blockId, r, u.env.Now().UnixMilli()) }()
	called, answered := u.env.Now().Add(u.waits.call), u.env.Now().Add(u.waits.call+u.waits.text)
	for {
		state, answer, helper := u.prompts.look(r)
		if state == promptDone {
			u.awaitHelperEnd(blockId, r.agent, helper)
			return answer
		}
		deadline := answered
		if state == promptPressed {
			deadline = called
		}
		// A helper that ended without its answer (Ctrl+C typed in the terminal) gives none any more.
		if !u.env.Now().Before(deadline) || (helper.pid != 0 && u.processEnded(helper)) {
			if answer, gone := u.prompts.giveUp(blockId, r, state); gone {
				u.awaitHelperEnd(blockId, r.agent, helper)
				return answer
			}
			continue
		}
		u.env.Sleep(promptPoll)
	}
}

// processEnded: false too when the processes cannot be read.
func (u *Updater) processEnded(p helperProcess) bool {
	table, err := u.env.ReadTable()
	return err == nil && table != nil && !table.Same(p.pid, p.startMs)
}

func (u *Updater) awaitHelperEnd(blockId string, agent molten.AgentProcess, helper helperProcess) {
	if helper.pid == 0 {
		return
	}
	deadline := u.env.Now().Add(u.waits.end)
	for !u.processEnded(helper) {
		if !u.env.Now().Before(deadline) {
			// It holds the prompt as an editor does.
			editor := promptEditor{agent: agent, process: helper}
			u.prompts.keepEditor(blockId, editor)
			u.watchEditor(blockId, editor)
			return
		}
		u.env.Sleep(promptPoll)
	}
	// The agent reads the file back once the helper ended.
	u.env.Sleep(exitEnterDelay)
}

// settingsSetEditor reads the settings files of a running Claude Code again, in the folders of that run.
func settingsSetEditor(report molten.AgentIntegrationReport, cwd string) bool {
	home, _ := os.UserHomeDir()
	env := molten.AgentEnv{Home: home, Getenv: func(name string) string {
		if name == "CLAUDE_CONFIG_DIR" && report.ConfigDir != nil {
			return *report.ConfigDir
		}
		return ""
	}}
	return agentlaunch.ClaudeSettingsSetEditor(env, cwd)
}
