// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"bytes"
	"slices"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The dialogs of a Codex pane (#3104). One list, rec.dialogs, holds every dialog the pane may show, one entry per request.
// It is empty for any other agent, whose states never come through here.
//
// The state. While the list holds a dialog, it alone gives the pane's state, whatever any other source asks for
// (setStateLocked, the one place): waiting while a dialog has had no answer, working while the last answer is not
// confirmed yet. Never a rest: nothing is typed into a pane whose dialog may be open.
//
// What opens one (openDialogLocked), by whose it is:
//   - main: a waiting report of the main session; a notification of the terminal that says a question is asked, or an
//     approval no hook reported (a pane whose PermissionRequest hook is trusted has each request reported by it, before the
//     terminal's own notification of the same dialog);
//   - sub: a waiting report that names a sub-agent (WaitFor), one entry for each of its requests; or such a notification
//     while the main session runs no turn;
//   - plan: "Implement this plan?", which Codex draws after a turn that completed a plan and names in no hook: known from
//     the turn's done, its end record, or the terminal's own notification.
//
// What closes one:
//
//	proof                               main                  sub                    plan
//	Enter                               yes                   yes                    yes
//	a lone Escape, Ctrl-C               no: its turn's end    yes                    yes
//	a shortcut (y, n, a digit...)       its turn holds it     once confirmed         once confirmed
//	a report of its own session         the main one works    the sub-agent stopped  the main one works on another turn
//	its turn's end                      yes                   no                     only a turn_aborted
//	a later turn of the main session    ends its turn         after a prompt typed   yes
//	another process or agent            yes                   yes                    yes
//
// Answers are counted, not matched. Nothing tells which of several dialogs is on top, so a key adds one answer
// (dialogAnswers), and the pane waits until there are as many answers as dialogs. A proof that names its dialog takes that
// dialog off with one answer, its own. So the count never says fewer dialogs than are open; at worst it says one more,
// which the next proof ends.
//
// A key answers a dialog only if Codex has drawn one: it holds a dialog back until the developer has stopped typing in the
// prompt for a second, while its hook reports at once. A key typed before that is the prompt's (dialogDrawDelay).
//
// A shortcut is one lone character, which may also be the first of a text. It is an answer not confirmed yet
// (dialogChar): the pane is working meanwhile, so that nobody is told to answer and nothing is typed. More text takes it
// back; a report of a sub-agent with a dialog open confirms it. With neither, dialogCharGrace later, y and n, which every
// approval of Codex takes at once, are confirmed, and any other goes back to waiting: Codex takes a digit or a letter at
// once too, but only when the dialog has that option, which nothing here tells. A main dialog whose turn is open is confirmed by any of them: that turn keeps the pane at
// work until it ends, dialog or not.
//
// Another agent's work beside a main dialog proves nothing: a late PostToolUse of an earlier tool looks the same, so the
// main session's work closes its dialogs only when no other kind is open.

const (
	dialogMain = "main"
	dialogSub  = "sub"
	dialogPlan = "plan"

	// dialogDrawDelay: Codex draws no dialog until 1 s after the last typing in its prompt; the rest is margin.
	dialogDrawDelay = 1200 * time.Millisecond
	dialogCharGrace = 5 * time.Second
)

const (
	shortcutNone  = ""
	shortcutMaybe = "maybe"
	shortcutSure  = "sure"
)

// The words Codex's own notifications of a dialog start with (0.167.0, tui/src/chatwidget/notifications.rs). An approval's
// text goes on with the command, which may hold any word, "done" included. A question is announced as a "Plan mode prompt"
// too, followed by its header or by how many there are: only the plan's own title makes it the plan's dialog.
var (
	codexApprovalWords = []string{"Approval requested", "Codex wants to edit"}
	codexQuestionWords = []string{"Plan mode prompt"}
	codexPlanWords     = []string{"Plan mode prompt: " + rolloutPlanMessage, rolloutPlanMessage}
)

// codexDialog is one request the pane may show.
type codexDialog struct {
	kind string
	// owner: the sub-agent of a sub dialog. turn: the turn a main dialog's report named, or the plan's turn, "" if unknown.
	owner   string
	turn    string
	message string
	at      int64
	// hooked: a hook reported it. drawn: Codex has drawn it, so keys go to it.
	hooked bool
	drawn  bool
	// promptAt: when an Enter that ended a typed text came after it was drawn. A turn begun since took that prompt.
	promptAt int64
}

func (rec *agentRecord) hasDialog(kind string) bool {
	return slices.ContainsFunc(rec.dialogs, func(d codexDialog) bool { return d.kind == kind })
}

func (rec *agentRecord) onlyDialogs(kind string) bool {
	return !slices.ContainsFunc(rec.dialogs, func(d codexDialog) bool { return d.kind != kind })
}

// charCounts: a shortcut was typed and is still taken for an answer.
func (rec *agentRecord) charCounts(now int64) bool {
	return rec.dialogChar != 0 && now-rec.dialogChar < dialogCharGrace.Milliseconds()
}

// dialogsUnanswered is how many dialogs have had no answer.
func (rec *agentRecord) dialogsUnanswered(now int64) int {
	n := len(rec.dialogs) - rec.dialogAnswers
	if rec.charCounts(now) {
		n--
	}
	return n
}

// dialogState is the state the list gives; the list is not empty.
func (rec *agentRecord) dialogState(now int64) (string, string) {
	if rec.dialogsUnanswered(now) > 0 {
		return molten.AgentStateWaiting, rec.dialogs[len(rec.dialogs)-1].message
	}
	return molten.AgentStateWorking, ""
}

func (rec *agentRecord) forgetDialogs() {
	rec.dialogs, rec.dialogAnswers, rec.dialogChar, rec.dialogCharSure, rec.dialogText = nil, 0, 0, false, false
}

func (a *agentStates) openDialogLocked(blockId string, rec *agentRecord, d codexDialog) {
	d.at = a.now().UnixMilli()
	if d.kind == dialogPlan && !rec.hasDialog(dialogSub) {
		// The plan's turn is over, and the stops of its sub-agents may never come (subagents.go).
		a.forgetSubagentsLocked(blockId, rec)
	}
	rec.dialogs = append(rec.dialogs, d)
	if d.kind == dialogSub {
		// The windows are told who asks (askingSubagents), even when the pane waited already.
		a.markDirtyLocked(blockId)
	}
}

// closeDialogs takes off the dialogs a proof names, each with one answer.
func (rec *agentRecord) closeDialogs(proved func(d codexDialog) bool) bool {
	before := len(rec.dialogs)
	rec.dialogs = slices.DeleteFunc(rec.dialogs, proved)
	closed := before - len(rec.dialogs)
	if len(rec.dialogs) == 0 {
		rec.forgetDialogs()
		return closed > 0
	}
	if closed > rec.dialogAnswers {
		rec.dialogChar = 0
	}
	rec.dialogAnswers = max(rec.dialogAnswers-closed, 0)
	return closed > 0
}

// answerDialogsLocked adds confirmed answers. Once every dialog has one, the list is empty and the main session's own state
// shows again.
func (a *agentStates) answerDialogsLocked(blockId string, rec *agentRecord, answers int, enter bool) {
	rec.dialogAnswers += answers
	rec.dialogChar = 0
	if rec.dialogAnswers < len(rec.dialogs) {
		a.showDialogsLocked(blockId, rec)
		return
	}
	plan := rec.hasDialog(dialogPlan)
	rec.forgetDialogs()
	if plan && enter {
		// Enter most often accepts the plan, whose turn starts a moment later: the pane works from the key on, never at
		// rest in between; a working of no turn, it is the output's to end when the answer was to stay in Plan mode.
		a.setStateLocked(blockId, rec, molten.AgentStateWorking, "")
		rec.fromRollout = rec.rollout != nil
		if rec.rollout == nil {
			a.leaveToOutputLocked(blockId, rec)
		}
		return
	}
	a.dialogsClosedLocked(blockId, rec, true)
}

// showDialogsLocked publishes the state the list gives.
func (a *agentStates) showDialogsLocked(blockId string, rec *agentRecord) {
	a.setStateLocked(blockId, rec, rec.state, rec.message)
}

// dialogsClosedLocked: no dialog is left: the main turn goes on if it is open, else the pane is at rest.
func (a *agentStates) dialogsClosedLocked(blockId string, rec *agentRecord, answered bool) {
	if rec.rollout != nil {
		if t := rec.rollout.open(); t != nil {
			a.rolloutWorkLocked(blockId, rec, t)
			return
		}
	}
	if a.setStateLocked(blockId, rec, molten.AgentStateIdle, "") {
		rec.answered = answered
	}
}

// dropDialogsLocked: another agent or another process runs in the pane, so what the previous one showed is gone.
func (a *agentStates) dropDialogsLocked(blockId string, rec *agentRecord) {
	if len(rec.dialogs) == 0 {
		return
	}
	rec.forgetDialogs()
	a.setStateLocked(blockId, rec, molten.AgentStateIdle, "")
}

// mainDialogTurn is the open turn of a main dialog of the pane, nil when there is none or its turn is not known.
func (rec *agentRecord) mainDialogTurn() *rolloutTurn {
	if rec.rollout == nil {
		return nil
	}
	for _, d := range rec.dialogs {
		if d.kind != dialogMain {
			continue
		}
		if t := rec.rollout.dialogTurn(d); t != nil && t.end == 0 {
			return t
		}
	}
	return nil
}

func isPaste(data []byte) bool {
	return bytes.HasPrefix(data, []byte("\x1b[200~"))
}

// isTypedText: the input holds text, not a control key or a terminal's own sequence (an arrow, a focus or mouse report).
func isTypedText(data []byte) bool {
	if isPaste(data) {
		return true
	}
	return len(data) > 0 && data[0] != 0x1b && bytes.ContainsFunc(data, func(r rune) bool { return r >= 0x20 && r != 0x7f })
}

// notePromptTyping keeps when the developer last typed in Codex's prompt: a character, Enter, Tab, Backspace or Delete, as
// Codex counts it.
func (rec *agentRecord) notePromptTyping(now int64, data []byte) {
	if isTypedText(data) || bytes.ContainsAny(data, "\r\n\t\b\x7f") || string(data) == "\x1b[3~" {
		rec.promptTypedAt = now
	}
}

// shortcut tells whether a lone character answers the dialogs open: every one of them surely, maybe, or none.
func (rec *agentRecord) shortcut(data []byte) string {
	if len(data) != 1 {
		return shortcutNone
	}
	digit := data[0] >= '1' && data[0] <= '9'
	if !digit && !strings.ContainsRune("ynapdc", rune(data[0])) {
		return shortcutNone
	}
	switch {
	case rec.onlyDialogs(dialogMain):
		if rec.mainDialogTurn() == nil {
			return shortcutNone
		}
		return shortcutSure
	case rec.onlyDialogs(dialogPlan):
		if !digit {
			return shortcutNone
		}
	case rec.onlyDialogs(dialogSub):
		if data[0] == 'y' || data[0] == 'n' {
			return shortcutSure
		}
	}
	return shortcutMaybe
}

// dialogKeyLocked reads what the developer types while the list holds a dialog.
func (a *agentStates) dialogKeyLocked(blockId string, rec *agentRecord, data []byte) {
	now := a.now().UnixMilli()
	drawn := false
	for i := range rec.dialogs {
		d := &rec.dialogs[i]
		d.drawn = d.drawn || now-rec.promptTypedAt >= dialogDrawDelay.Milliseconds()
		drawn = drawn || d.drawn
	}
	if !drawn {
		rec.notePromptTyping(now, data)
		return
	}
	sureChar := 0
	if rec.dialogChar != 0 && rec.dialogCharSure {
		sureChar = 1
	}
	repeated := rec.charCounts(now) && rec.dialogsUnanswered(now) == 0
	if s := rec.shortcut(data); s != shortcutNone && (!repeated || rec.onlyDialogs(dialogMain)) {
		// A second shortcut while another dialog waits answers that one. With none left, it is text, or the next question of
		// the one main dialog, which still is one answer.
		rec.dialogAnswers = min(rec.dialogAnswers+sureChar, len(rec.dialogs)-1)
		rec.dialogChar, rec.dialogCharSure = now, s == shortcutSure
		a.showDialogsLocked(blockId, rec)
		return
	}
	if isTypedText(data) {
		rec.dialogText = true
		rec.dialogChar, sureChar = 0, 0
	}
	enter := bytes.ContainsAny(data, "\r\n") && (!isPaste(data) || bytes.HasSuffix(data, []byte("\r")))
	if enter && rec.dialogText {
		rec.dialogText = false
		for i := range rec.dialogs {
			if rec.dialogs[i].drawn {
				rec.dialogs[i].promptAt = now
			}
		}
	}
	if enter || (isInterruptKey(data) && !rec.hasDialog(dialogMain)) {
		a.answerDialogsLocked(blockId, rec, sureChar+1, enter)
		return
	}
	a.showDialogsLocked(blockId, rec)
}

// settleDialogs judges the shortcuts nothing confirmed or took back.
func (a *agentStates) settleDialogs() {
	now := a.now().UnixMilli()
	a.lock.Lock()
	defer a.lock.Unlock()
	for blockId, rec := range a.records {
		if rec.dialogChar == 0 || rec.charCounts(now) {
			continue
		}
		if rec.dialogCharSure {
			a.answerDialogsLocked(blockId, rec, 1, false)
			continue
		}
		a.showDialogsLocked(blockId, rec)
	}
}

func hasAnyPrefix(text string, words []string) bool {
	return slices.ContainsFunc(words, func(w string) bool { return strings.HasPrefix(text, w) })
}

// dialogSignalLocked reads a notification of Codex's terminal. False when it is about no dialog: a rest to apply.
func (a *agentStates) dialogSignalLocked(blockId string, rec *agentRecord, signal AttentionSignal) bool {
	d := codexDialog{kind: dialogMain}
	switch {
	case hasAnyPrefix(signal.Title, codexPlanWords):
		if rec.hasDialog(dialogPlan) {
			return true
		}
		d.kind, d.message = dialogPlan, rolloutPlanMessage
		if rec.rollout != nil {
			if t := rec.rollout.latestBegun(); t != nil {
				d.turn, t.planShown = t.id, true
			}
		}
	case hasAnyPrefix(signal.Title, codexQuestionWords):
	case hasAnyPrefix(signal.Title, codexApprovalWords):
		if slices.ContainsFunc(rec.dialogs, func(d codexDialog) bool { return d.hooked }) {
			return true
		}
	case molten.AttentionAgentState(signal.Title, signal.Message) != molten.AgentStateWaiting:
		done := molten.AgentStateRequest{State: molten.AgentStateDone}
		return rolloutLateReportLocked(rec, done) || a.dialogReportLocked(blockId, rec, done)
	default:
		if len(rec.dialogs) > 0 {
			return true
		}
	}
	if f := rec.rollout; f != nil && d.kind == dialogMain && f.latestBegun() != nil && f.open() == nil {
		// The main session runs no turn, so it asks nothing: a sub-agent does, whose hook is not trusted.
		d.kind = dialogSub
	}
	a.openDialogLocked(blockId, rec, d)
	a.showDialogsLocked(blockId, rec)
	return true
}

// dialogReportLocked applies to the dialogs a report of the main session's work or rest. True when the report says nothing
// more: a rest while another dialog is open (nothing is published, nothing notified), or a late one of the plan's own turn.
func (a *agentStates) dialogReportLocked(blockId string, rec *agentRecord, req molten.AgentStateRequest) bool {
	if rec.agent != molten.AgentIdCodex || req.Subagent != "" || req.Start || req.WaitFor != "" {
		return false
	}
	if atRest(req.State) {
		a.rolloutPlanDoneLocked(blockId, rec, req)
		rec.closeDialogs(func(d codexDialog) bool { return d.kind == dialogMain })
		if len(rec.dialogs) == 0 {
			return false
		}
		a.rolloutReportedLocked(rec, req)
		a.showDialogsLocked(blockId, rec)
		return true
	}
	ofPlan := func(d codexDialog) bool {
		return d.kind == dialogPlan && (req.TurnId == "" || req.TurnId == d.turn)
	}
	if slices.ContainsFunc(rec.dialogs, ofPlan) {
		return true
	}
	rec.closeDialogs(func(d codexDialog) bool { return d.kind == dialogPlan })
	if req.State == molten.AgentStateWorking && rec.onlyDialogs(dialogMain) {
		rec.forgetDialogs()
	}
	return false
}

// dialogSubagentLocked applies to the dialogs a sub-agent's own report: one that stopped asks nothing more, one that goes on
// confirms the shortcut typed.
func (a *agentStates) dialogSubagentLocked(blockId string, rec *agentRecord, id string, state string) {
	its := func(d codexDialog) bool { return d.kind == dialogSub && d.owner == id }
	if !slices.ContainsFunc(rec.dialogs, its) {
		return
	}
	if state == molten.AgentStateWorking {
		if rec.dialogChar != 0 {
			a.answerDialogsLocked(blockId, rec, 1, false)
		}
		return
	}
	if !atRest(state) {
		return
	}
	rec.closeDialogs(its)
	if len(rec.dialogs) > 0 {
		a.markDirtyLocked(blockId)
		a.showDialogsLocked(blockId, rec)
		return
	}
	a.dialogsClosedLocked(blockId, rec, true)
}

// dialogRecordsLocked applies to the dialogs what the rollout's records say. True while the list gives the state, or gave it
// until these records.
func (a *agentStates) dialogRecordsLocked(blockId string, rec *agentRecord, f *rolloutFollow) bool {
	a.rolloutPlanEndLocked(blockId, rec, f)
	if len(rec.dialogs) == 0 {
		return false
	}
	latest := f.latestBegun()
	var end int64
	closed := rec.closeDialogs(func(d codexDialog) bool {
		switch d.kind {
		case dialogMain:
			t := f.dialogTurn(d)
			if t == nil || t.end == 0 {
				return false
			}
			end = max(end, t.end)
			return true
		case dialogPlan:
			if t := f.turn(d.turn); t != nil && t.aborted {
				end = max(end, t.end)
				return true
			}
			return latest != nil && latest.id != d.turn && (d.turn != "" || latest.start > d.at)
		}
		return d.promptAt != 0 && latest != nil && latest.start >= d.promptAt
	})
	switch {
	case len(rec.dialogs) > 0:
		if closed {
			a.markDirtyLocked(blockId)
		}
		a.showDialogsLocked(blockId, rec)
	case end != 0 && f.open() == nil:
		a.rolloutRestLocked(blockId, rec, end)
	default:
		a.dialogsClosedLocked(blockId, rec, false)
	}
	return true
}
