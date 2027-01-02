// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// The calls of the agents' editor (#3197). The helper tells wavesrv it was started, without the text of its file; wavesrv
// decides here whether the call is the work of its own key. Only that call is asked for its text, once. Every other one (the
// developer's own key, a program of the agent's shell, another agent) gets the developer's editor.

const (
	// The steps of a request: the key is pressed; the helper called and its text is awaited; the new text was handed over;
	// the answer is there.
	promptPressed = "pressed"
	promptClaimed = "claimed"
	promptWriting = "writing"
	promptDone    = "done"

	// A key nothing answered waits in the terminal until the agent reads it. Once something shows that the agent reads its keys
	// (readSign), the call comes within readSignQuiet, or most likely never. What it printed less than lateKeyLife after the key
	// may be from before it stalled.
	lateKeyLife   = time.Minute
	readSignQuiet = 5 * time.Second
	// keyRetry: an agent at rest may never show it. So one more key goes this long after the last one.
	keyRetry = 10 * time.Minute

	// The prompt's file is made after the key. Its time may be a little older than the clock's, and a whole second on a file
	// system that keeps no more.
	fileTimeSlackMs      = 50
	fileTimeWholeSlackMs = 1000
)

// commandShells: what a program may start its editor through.
var commandShells = []string{"sh", "bash", "zsh", "dash", "fish", "ksh"}

type promptChange struct {
	expected string
	text     string
}

type promptRequest struct {
	id        string
	agent     molten.AgentProcess
	pressedAt int64
	// change: nil for a reading.
	change *promptChange
	state  string
	answer PromptAnswer
	helper helperProcess
	// What open changed, for drop.
	settledBefore int64
	sinceBefore   int64
}

type helperProcess struct {
	pid     int32
	startMs int64
}

// sameAgent: start times are compared as proctree.Table.Same does.
func sameAgent(a molten.AgentProcess, b molten.AgentProcess) bool {
	diff := a.StartMs - b.StartMs
	return a.Pid == b.Pid && diff > -1000 && diff < 1000
}

// promptEditor is a developer's editor open on the prompt of agent: the helper that took the call, whose process it keeps.
type promptEditor struct {
	agent   molten.AgentProcess
	process helperProcess
}

// lateKeys are MoltenTerm's keys that no call answered in time. The agent reads them all at once, one call each.
type lateKeys struct {
	agent molten.AgentProcess
	count int
	// pressedAt: the last one. readAt: when the agent was seen to read them, 0 before: it called, or the editor it opened for
	// the first one ended. The other calls come right behind (readSignQuiet).
	pressedAt int64
	readAt    int64
	// since: what a person types from then on tells whose the next call is. Before readAt it is any control key, which may be an
	// editor key of theirs, and their editor opens; after it, an editor key alone, so that no second one does.
	since int64
}

func (l lateKeys) theirs(keys PromptKeys) bool {
	if l.readAt != 0 {
		return keys.Editor > l.since
	}
	return keys.Control >= l.since
}

// promptPane is what is known of one terminal. It holds at most one request: the updater's turn (begin) is held for its
// whole life.
type promptPane struct {
	request *promptRequest
	late    lateKeys
	editor  promptEditor
	// calledAt: when the agent last called, or its editor ended. settledAt: the developer's own editor keys typed up to then
	// wait for no call.
	calledAt  int64
	settledAt int64
	// signAt: when the agent was seen to read the key pressed at signOf (unread).
	signOf int64
	signAt int64
	// pressed counts the keys.
	pressed int
	// loaded: what an earlier wavesrv kept was read; kept: what the terminal's job holds (promptkept.go).
	loaded bool
	kept   keptPrompt
}

type promptDesk struct {
	lock  sync.Mutex
	panes map[string]*promptPane
	// keeping: one writer at a time, so that the job holds the last state.
	keeping sync.Mutex
}

func makePromptDesk() *promptDesk {
	return &promptDesk{panes: map[string]*promptPane{}}
}

func (d *promptDesk) paneLocked(blockId string) *promptPane {
	p := d.panes[blockId]
	if p == nil {
		p = &promptPane{}
		d.panes[blockId] = p
	}
	return p
}

// open registers the request right before its key is pressed. What the developer typed before it was read (keyWaits), or is
// not an editor key.
func (d *promptDesk) open(blockId string, agent molten.AgentProcess, change *promptChange, at int64) *promptRequest {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	r := &promptRequest{id: uuid.NewString(), agent: agent, change: change, state: promptPressed, pressedAt: at,
		settledBefore: p.settledAt, sinceBefore: p.late.since}
	p.request, p.settledAt, p.late.since = r, at, at
	p.pressed++
	return r
}

// pressed is how many keys were pressed in the terminal.
func (d *promptDesk) pressed(blockId string) int {
	d.lock.Lock()
	defer d.lock.Unlock()
	return d.paneLocked(blockId).pressed
}

// drop forgets a request whose key was surely not pressed.
func (d *promptDesk) drop(blockId string) {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	if r := p.request; r != nil {
		p.request, p.settledAt, p.late.since = nil, r.settledBefore, r.sinceBefore
		p.pressed--
	}
}

func (d *promptDesk) look(r *promptRequest) (string, PromptAnswer, helperProcess) {
	d.lock.Lock()
	defer d.lock.Unlock()
	return r.state, r.answer, r.helper
}

// giveUp ends a request that is still at state, so that nothing of it is given any more; false: it went on meanwhile.
func (d *promptDesk) giveUp(blockId string, r *promptRequest, state string) (PromptAnswer, bool) {
	d.lock.Lock()
	defer d.lock.Unlock()
	if r.state != state {
		return PromptAnswer{}, false
	}
	p := d.paneLocked(blockId)
	r.state, p.request = promptDone, nil
	r.answer = PromptAnswer{Result: PromptNotNow, Reason: PromptReasonNoAnswer}
	switch state {
	case promptPressed:
		p.addLate(r)
	case promptWriting:
		r.answer = PromptAnswer{Result: PromptUnsure, Reason: PromptReasonNoAnswer}
	}
	return r.answer, true
}

// addLate: the agent may still be about to read the key of r. The call it makes then is answered, and opens nothing (call).
func (p *promptPane) addLate(r *promptRequest) {
	count := 1
	if sameAgent(p.late.agent, r.agent) {
		count += p.late.count
	}
	p.late = lateKeys{agent: r.agent, count: count, pressedAt: r.pressedAt, since: r.pressedAt}
}

// finish: its helper, if any, just ended, and the agent goes on with its keys.
func (d *promptDesk) finish(blockId string, r *promptRequest, now int64) {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	if p.request == r {
		p.request = nil
	}
	if r.helper.pid != 0 && p.late.readAt != 0 {
		p.late.readAt = now
	}
}

func (d *promptDesk) keepEditor(blockId string, editor promptEditor) {
	d.lock.Lock()
	defer d.lock.Unlock()
	d.paneLocked(blockId).editor = editor
}

func (d *promptDesk) editor(blockId string) promptEditor {
	d.lock.Lock()
	defer d.lock.Unlock()
	return d.paneLocked(blockId).editor
}

// editorEnded: the agent goes on with its keys, a second editor key among them, just now.
func (d *promptDesk) editorEnded(blockId string, editor promptEditor, now int64) {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	if p.editor != editor {
		return
	}
	p.editor, p.calledAt = promptEditor{}, now
	if p.late.readAt != 0 {
		p.late.readAt, p.late.since = now, now
	}
}

// forgetEditor: the agent that waited for it is gone.
func (d *promptDesk) forgetEditor(blockId string, editor promptEditor) {
	d.lock.Lock()
	defer d.lock.Unlock()
	if p := d.paneLocked(blockId); p.editor == editor {
		p.editor = promptEditor{}
	}
}

// keyWaits tells whether an editor key may still wait in the terminal for the agent to read it: one of MoltenTerm's that
// nothing answered, or the developer's own. Another one behind it would be answered late too, or take the call of theirs.
// tookAt: when the agent last took a line, or ended its turn.
func (d *promptDesk) keyWaits(blockId string, agent molten.AgentProcess, keys PromptKeys, tookAt int64, now int64) bool {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	p.forgetLate(agent, now)
	// One that seems read stays counted: on a loaded computer its helper may still be starting, and its call is not theirs.
	if p.late.count > 0 && p.late.readAt == 0 && !p.late.theirs(keys) && p.unread(p.late.pressedAt, keys, tookAt, now) {
		return true
	}
	if keys.Editor <= p.settledAt || keys.Editor < agent.StartMs {
		return false
	}
	switch {
	case keys.Control > keys.Editor:
		// They went on: the editor key was typed in their editor, or on a menu they then closed.
	case p.calledAt >= keys.Editor:
		if now < p.calledAt+readSignQuiet.Milliseconds() {
			return true
		}
	case p.unread(keys.Editor, keys, tookAt, now):
		return true
	}
	p.settledAt = keys.Editor
	return false
}

// earlierWaits tells whether a key of MoltenTerm's that nothing answered may still wait, whatever a person typed since. The call
// it makes would answer the next key, and tell of the prompt without their words.
func (d *promptDesk) earlierWaits(blockId string, agent molten.AgentProcess, keys PromptKeys, tookAt int64, now int64) bool {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	p.forgetLate(agent, now)
	return p.late.count > 0 && p.late.readAt == 0 && p.unread(p.late.pressedAt, keys, tookAt, now)
}

// unread tells whether a key pressed at, that no call followed, may still wait; not for longer than keyRetry when nothing shows
// it. An agent that is stopped, or starved by the computer, prints nothing, answers no key a person types, and takes no line.
func (p *promptPane) unread(at int64, keys PromptKeys, tookAt int64, now int64) bool {
	if p.signOf != at {
		p.signOf, p.signAt = at, 0
	}
	if p.signAt == 0 {
		p.signAt = readSign(at, keys, tookAt)
	}
	if p.signAt == 0 {
		return now < at+keyRetry.Milliseconds()
	}
	return now < p.signAt+readSignQuiet.Milliseconds()
}

// readSign is when something showed that the agent reads its keys again after the one pressed at, 0 when nothing did.
func readSign(at int64, keys PromptKeys, tookAt int64) int64 {
	drawn := keys.Drawn >= at+lateKeyLife.Milliseconds() || (keys.Typed > at && keys.Drawn > keys.Typed)
	took := tookAt > at
	if keys.Answered > at {
		return keys.Answered
	}
	switch {
	case drawn && took:
		return min(keys.Drawn, tookAt)
	case drawn:
		return keys.Drawn
	case took:
		return tookAt
	}
	return 0
}

// forgetLate drops the late keys of an agent that is gone, and those that were read and made no call.
func (p *promptPane) forgetLate(agent molten.AgentProcess, now int64) {
	held := p.editor.process.pid != 0 || p.request != nil
	over := p.late.readAt != 0 && !held && now >= p.late.readAt+readSignQuiet.Milliseconds()
	if over || !sameAgent(p.late.agent, agent) {
		p.late = lateKeys{}
	}
}

// promptCaller is who started a helper. isAgent: it is the agent the terminal's report names.
type promptCaller struct {
	agent   molten.AgentProcess
	isAgent bool
}

func (c promptCaller) same(agent molten.AgentProcess) bool {
	return sameAgent(c.agent, agent)
}

// call answers a helper that was started.
func (d *promptDesk) call(blockId string, helper helperProcess, caller promptCaller, req agenteditor.CallRequest, now int64, keys PromptKeys) agenteditor.CallAnswer {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	ofKey := func(pressedAt int64) bool {
		slack := int64(fileTimeSlackMs)
		if req.FileAt%1000 == 0 {
			slack = fileTimeWholeSlackMs
		}
		return req.FileAt+slack >= pressedAt
	}
	leave := agenteditor.CallAnswer{Do: agenteditor.DoLeave}
	if caller.isAgent {
		p.forgetLate(caller.agent, now)
	}
	if r := p.request; r != nil && r.state == promptPressed && caller.same(r.agent) {
		p.calledAt = now
		switch {
		case keys.Editor >= r.pressedAt, !ofKey(r.pressedAt) && keys.Control >= r.pressedAt:
			// The developer pressed their own key meanwhile, or opened an older file (/memory, a plan): the call is theirs,
			// whichever of the two keys it came for, and the other one opens nothing.
			r.state, r.answer = promptDone, PromptAnswer{Result: PromptNotNow, Reason: PromptReasonEditorOpen}
			p.addLate(r)
			return p.handOver(helper, caller, now)
		case !ofKey(r.pressedAt):
			// The key opened something else than the prompt: a plan the agent asks to approve is a file of its own.
			r.state, r.answer = promptDone, PromptAnswer{Result: PromptNotNow, Reason: PromptReasonOtherFile}
			r.helper = helper
			return leave
		case req.Size > agenteditor.MaxTextBytes:
			r.state, r.answer = promptDone, PromptAnswer{Result: PromptUnreadable, Reason: InputReasonTooLong}
			r.helper = helper
			return leave
		}
		r.state, r.helper = promptClaimed, helper
		if p.late.readAt == 0 {
			p.late.readAt = now
		}
		return agenteditor.CallAnswer{Do: agenteditor.DoText, Id: r.id}
	}
	if p.late.count > 0 && caller.same(p.late.agent) && ofKey(p.late.pressedAt) {
		theirs := p.late.theirs(keys)
		if !theirs || keys.Editor < p.late.since {
			// It came for one of the late keys. With an editor key of theirs, as many calls as late keys are still to come.
			p.late.count--
		}
		if !theirs {
			p.late.readAt, p.calledAt = now, now
			return leave
		}
	}
	if !caller.isAgent {
		return agenteditor.CallAnswer{Do: agenteditor.DoEditor}
	}
	return p.handOver(helper, caller, now)
}

// handOver gives a call of the agent to the developer's editor. One is enough: the calls of the late keys behind it open
// nothing (lateKeys.theirs).
func (p *promptPane) handOver(helper helperProcess, caller promptCaller, now int64) agenteditor.CallAnswer {
	p.editor, p.calledAt, p.settledAt = promptEditor{agent: caller.agent, process: helper}, now, now
	p.late.readAt, p.late.since = now, now
	return agenteditor.CallAnswer{Do: agenteditor.DoEditor}
}

// text takes the text of the helper that was asked for it. For a rewrite, it is compared here with the one the caller read
// last: whatever came into the prompt since then is never dropped.
func (d *promptDesk) text(blockId string, pid int32, req agenteditor.TextRequest) agenteditor.TextAnswer {
	d.lock.Lock()
	defer d.lock.Unlock()
	leave := agenteditor.TextAnswer{Do: agenteditor.DoLeave}
	r := d.paneLocked(blockId).request
	if !r.answeredBy(pid, req.Id, promptClaimed) {
		return leave
	}
	r.state = promptDone
	head, text, ok := "", "", false
	if !req.Unread {
		head, text, ok = splitPromptFile(req.Text)
		text = heldBack(text)
	}
	switch {
	case !ok:
		r.answer = PromptAnswer{Result: PromptUnreadable, Reason: PromptReasonNoText}
	case r.change == nil:
		r.answer = PromptAnswer{Result: PromptText, Text: text}
	case text != heldBack(r.change.expected):
		r.answer = PromptAnswer{Result: PromptRefused, Reason: PromptReasonChanged, Text: text}
	case text == r.change.text:
		r.answer = PromptAnswer{Result: PromptWritten}
	default:
		r.state = promptWriting
		return agenteditor.TextAnswer{Do: agenteditor.DoWrite, Text: head + r.change.text}
	}
	return leave
}

func (d *promptDesk) written(blockId string, pid int32, req agenteditor.WrittenRequest) {
	d.lock.Lock()
	defer d.lock.Unlock()
	r := d.paneLocked(blockId).request
	if !r.answeredBy(pid, req.Id, promptWriting) {
		return
	}
	r.state, r.answer = promptDone, PromptAnswer{Result: PromptWritten}
	if !req.Ok {
		r.answer = PromptAnswer{Result: PromptRefused, Reason: PromptReasonWriteFailed}
	}
}

// answeredBy tells whether pid is the helper whose call the request took, at the step state.
func (r *promptRequest) answeredBy(pid int32, id string, state string) bool {
	return r != nil && r.id == id && r.state == state && pid != 0 && r.helper.pid == pid
}

// promptCall answers the helper of a terminal. pid is the process at the other end of the connection, as the system names it:
// every program of a terminal holds its token, and could say that it is another one. It must run MoltenTerm's own helper, or
// it gets nothing and says nothing: what it would give for the prompt, or say written, would be believed. The call is the
// agent's own when the agent, and not a program of its shell or another agent under it, started the helper in the terminal's
// foreground.
func (u *Updater) promptCall(blockId string, pid int32, req agenteditor.CallRequest) agenteditor.CallAnswer {
	nothing := agenteditor.CallAnswer{Do: agenteditor.DoEditor}
	if pid <= 0 || u.env.IsPromptHelper == nil || !u.env.IsPromptHelper(pid) {
		return nothing
	}
	table, err := u.env.ReadTable()
	if err != nil || table == nil {
		return nothing
	}
	helper := table.Get(pid)
	by := startedBy(table, helper)
	if by == nil || helper.Zombie || helper.Tpgid <= 0 || helper.Pgid != helper.Tpgid {
		return nothing
	}
	report, ok := u.promptReport(blockId)
	caller := promptCaller{agent: molten.AgentProcess{Pid: by.Pid, StartMs: by.StartMs}, isAgent: ok && int32(report.Pid) == by.Pid}
	u.loadPromptOf(blockId)
	// The agent waited for its editor until just now.
	if editor := u.prompts.editor(blockId); caller.isAgent && caller.same(editor.agent) && !table.Same(editor.process.pid, editor.process.startMs) {
		u.editorEnded(blockId, editor)
	}
	process := helperProcess{pid: helper.Pid, startMs: helper.StartMs}
	answer := u.prompts.call(blockId, process, caller, req, u.env.Now().UnixMilli(), u.promptKeys(blockId))
	if answer.Do == agenteditor.DoEditor && caller.isAgent {
		u.watchEditor(blockId, promptEditor{agent: caller.agent, process: process})
	}
	u.keepPrompt(blockId)
	return answer
}

// startedBy is the process that started the helper, past the one shell it may have gone through.
func startedBy(table *proctree.Table, helper *proctree.Proc) *proctree.Proc {
	if helper == nil {
		return nil
	}
	by := table.Get(helper.Ppid)
	if by != nil && slices.Contains(commandShells, strings.TrimPrefix(filepath.Base(by.Name), "-")) {
		by = table.Get(by.Ppid)
	}
	return by
}
