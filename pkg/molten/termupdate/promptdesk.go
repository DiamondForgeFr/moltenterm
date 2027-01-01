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

	// A key nothing answered waits in the terminal until the agent reads it. Once the agent printed something more than
	// lateKeyLife after the key, it reads its keys again, and the call comes within readSignQuiet or never.
	lateKeyLife   = time.Minute
	readSignQuiet = 5 * time.Second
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

// lateKeys are MoltenTerm's keys that no call answered in time.
type lateKeys struct {
	agent molten.AgentProcess
	count int
	// pressedAt: the last one. since: what a person types from then on tells whose the next call is: any control key, which
	// may be an editor key of theirs, or once it took a call that came for one of these (spare), an editor key alone, since
	// they type in their editor then.
	pressedAt int64
	since     int64
	spare     bool
}

func (l lateKeys) theirs(keys PromptKeys) bool {
	if l.spare {
		return keys.Editor > l.since
	}
	return keys.Control >= l.since
}

// promptPane is what is known of one terminal. It holds at most one request: the updater's turn (begin) is held for its
// whole life.
type promptPane struct {
	request *promptRequest
	late    lateKeys
	// editor: the helper that took the agent's own call to the developer's editor. The editor keeps the process.
	editor helperProcess
	// calledAt: when the agent last called. settledAt: the developer's own editor keys typed up to then wait for no call.
	calledAt  int64
	settledAt int64
	// signAt: when the agent printed something again after the key pressed at signOf (unread).
	signOf int64
	signAt int64
}

type promptDesk struct {
	lock  sync.Mutex
	panes map[string]*promptPane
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
	r := &promptRequest{id: uuid.NewString(), agent: agent, change: change, state: promptPressed, pressedAt: at}
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	p.request, p.settledAt = r, at
	p.late.pressedAt, p.late.since, p.late.spare = at, at, false
	return r
}

// drop forgets a request whose key was surely not pressed.
func (d *promptDesk) drop(blockId string) {
	d.lock.Lock()
	defer d.lock.Unlock()
	d.paneLocked(blockId).request = nil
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

func (d *promptDesk) finish(blockId string, r *promptRequest) {
	d.lock.Lock()
	defer d.lock.Unlock()
	if p := d.paneLocked(blockId); p.request == r {
		p.request = nil
	}
}

func (d *promptDesk) keepEditor(blockId string, editor helperProcess) {
	d.lock.Lock()
	defer d.lock.Unlock()
	d.paneLocked(blockId).editor = editor
}

func (d *promptDesk) editor(blockId string) helperProcess {
	d.lock.Lock()
	defer d.lock.Unlock()
	return d.paneLocked(blockId).editor
}

// editorEnded: the agent goes on with its keys, a second editor key among them, just now.
func (d *promptDesk) editorEnded(blockId string, now int64) {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	p.editor, p.calledAt = helperProcess{}, now
}

// keyWaits tells whether an editor key may still wait in the terminal for the agent to read it: one of MoltenTerm's that
// nothing answered, or the developer's own. Another one behind it would open an editor nobody asked for, or take the call of
// theirs.
func (d *promptDesk) keyWaits(blockId string, agent molten.AgentProcess, keys PromptKeys, now int64) bool {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	switch {
	case p.late.count == 0:
	case !sameAgent(p.late.agent, agent):
		p.late = lateKeys{}
	case p.calledAt > p.late.pressedAt:
		// The agent reads its keys, so none waits behind the call for long.
		if now >= p.calledAt+readSignQuiet.Milliseconds() {
			p.late = lateKeys{}
		}
	case p.late.theirs(keys):
	case p.unread(p.late.pressedAt, keys.Drawn, now):
		return true
	default:
		p.late = lateKeys{}
	}
	if keys.Editor <= p.settledAt || keys.Editor < agent.StartMs {
		return false
	}
	if p.unread(keys.Editor, keys.Drawn, now) {
		return true
	}
	p.settledAt = keys.Editor
	return false
}

// unread tells whether a key pressed at may still wait. An agent that is stopped, or starved by the computer, prints nothing.
func (p *promptPane) unread(at int64, drawnAt int64, now int64) bool {
	if p.signOf != at {
		p.signOf, p.signAt = at, 0
	}
	if p.signAt == 0 && drawnAt >= at+lateKeyLife.Milliseconds() {
		p.signAt = drawnAt
	}
	return p.signAt == 0 || now < p.signAt+readSignQuiet.Milliseconds()
}

// promptCaller is who started a helper: isAgent, the agent the terminal's report names; same: that very agent process.
type promptCaller struct {
	isAgent bool
	same    func(agent molten.AgentProcess) bool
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
	if r := p.request; r != nil && r.state == promptPressed && caller.same(r.agent) {
		p.calledAt = now
		switch {
		case keys.Editor >= r.pressedAt:
			// The developer pressed their own key meanwhile: the call is theirs, whichever of the two keys it came for, and
			// the other one opens nothing.
			r.state, r.answer = promptDone, PromptAnswer{Result: PromptNotNow, Reason: PromptReasonEditorOpen}
			p.addLate(r)
			return p.handOver(helper, now)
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
		return agenteditor.CallAnswer{Do: agenteditor.DoText, Id: r.id}
	}
	if p.late.count > 0 && caller.same(p.late.agent) && ofKey(p.late.pressedAt) {
		if !p.late.theirs(keys) {
			p.late.count--
			p.calledAt = now
			return leave
		}
		if keys.Editor < p.late.since {
			// An editor key the agent's settings chose, which leaves Ctrl+G without effect.
			p.late = lateKeys{}
		}
	}
	if !caller.isAgent {
		return agenteditor.CallAnswer{Do: agenteditor.DoEditor}
	}
	return p.handOver(helper, now)
}

// handOver gives a call of the agent to the developer's editor.
func (p *promptPane) handOver(helper helperProcess, now int64) agenteditor.CallAnswer {
	p.editor, p.calledAt, p.settledAt = helper, now, now
	p.late.since, p.late.spare = now, true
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
	}
	switch {
	case !ok:
		r.answer = PromptAnswer{Result: PromptUnreadable, Reason: PromptReasonNoText}
	case r.change == nil:
		r.answer = PromptAnswer{Result: PromptText, Text: text}
	case text != r.change.expected:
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
	caller := promptCaller{
		isAgent: ok && int32(report.Pid) == by.Pid,
		same: func(agent molten.AgentProcess) bool {
			return by.Pid == agent.Pid && table.Same(agent.Pid, agent.StartMs)
		},
	}
	process := helperProcess{pid: helper.Pid, startMs: helper.StartMs}
	answer := u.prompts.call(blockId, process, caller, req, u.env.Now().UnixMilli(), u.promptKeys(blockId))
	if answer.Do == agenteditor.DoEditor && caller.isAgent && u.env.KeepPromptEditor != nil {
		u.env.KeepPromptEditor(blockId, process.pid, process.startMs)
	}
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
