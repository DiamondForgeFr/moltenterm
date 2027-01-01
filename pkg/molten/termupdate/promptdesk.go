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

	// lateKeyLife bounds how long a call may still be the work of a key that got none in time. Past it, the agent took the key
	// for nothing.
	lateKeyLife = time.Minute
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

// lateKey is a key of MoltenTerm's that no call answered in time.
type lateKey struct {
	agent     molten.AgentProcess
	pressedAt int64
}

// promptDesk holds at most one request per terminal: the updater's turn (begin) is held for its whole life.
type promptDesk struct {
	lock     sync.Mutex
	requests map[string]*promptRequest
	late     map[string]lateKey
	// editors: the helpers that took the agent's own call to the developer's editor. The editor keeps the process.
	editors map[string]helperProcess
}

func makePromptDesk() *promptDesk {
	return &promptDesk{requests: map[string]*promptRequest{}, late: map[string]lateKey{}, editors: map[string]helperProcess{}}
}

// open registers the request right before its key is pressed. A late key stays known: an agent that reads both answers this
// request with the first, and opens nothing with the second.
func (d *promptDesk) open(blockId string, agent molten.AgentProcess, change *promptChange, at int64) *promptRequest {
	r := &promptRequest{id: uuid.NewString(), agent: agent, change: change, state: promptPressed, pressedAt: at}
	d.lock.Lock()
	defer d.lock.Unlock()
	d.requests[blockId] = r
	return r
}

// drop forgets a request whose key was not pressed.
func (d *promptDesk) drop(blockId string) {
	d.lock.Lock()
	defer d.lock.Unlock()
	delete(d.requests, blockId)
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
	r.state = promptDone
	delete(d.requests, blockId)
	r.answer = PromptAnswer{Result: PromptNotNow, Reason: PromptReasonNoAnswer}
	switch state {
	case promptPressed:
		// The agent may still be about to read the key: the call it makes then is answered, and opens nothing (call).
		d.late[blockId] = lateKey{agent: r.agent, pressedAt: r.pressedAt}
	case promptWriting:
		r.answer = PromptAnswer{Result: PromptUnsure, Reason: PromptReasonNoAnswer}
	}
	return r.answer, true
}

func (d *promptDesk) finish(blockId string, r *promptRequest) {
	d.lock.Lock()
	defer d.lock.Unlock()
	if d.requests[blockId] == r {
		delete(d.requests, blockId)
	}
}

func (d *promptDesk) keepEditor(blockId string, p helperProcess) {
	d.lock.Lock()
	defer d.lock.Unlock()
	d.editors[blockId] = p
}

func (d *promptDesk) editor(blockId string) helperProcess {
	d.lock.Lock()
	defer d.lock.Unlock()
	return d.editors[blockId]
}

// promptCaller is who started a helper: isAgent, the agent the terminal's report names; same: that very agent process.
type promptCaller struct {
	isAgent bool
	same    func(agent molten.AgentProcess) bool
}

// call answers a helper that was started. humanAt: when a person last typed a control key in the terminal.
func (d *promptDesk) call(blockId string, helper helperProcess, caller promptCaller, req agenteditor.CallRequest, now int64, humanAt int64) agenteditor.CallAnswer {
	d.lock.Lock()
	defer d.lock.Unlock()
	ofKey := func(pressedAt int64) bool {
		slack := int64(fileTimeSlackMs)
		if req.FileAt%1000 == 0 {
			slack = fileTimeWholeSlackMs
		}
		return req.FileAt+slack >= pressedAt
	}
	leave := agenteditor.CallAnswer{Do: agenteditor.DoLeave}
	if r := d.requests[blockId]; r != nil && r.state == promptPressed && caller.same(r.agent) {
		r.helper = helper
		switch {
		case !ofKey(r.pressedAt):
			// The key opened something else than the prompt: a plan the agent asks to approve is a file of its own.
			r.state, r.answer = promptDone, PromptAnswer{Result: PromptNotNow, Reason: PromptReasonOtherFile}
			return leave
		case req.Size > agenteditor.MaxTextBytes:
			r.state, r.answer = promptDone, PromptAnswer{Result: PromptUnreadable, Reason: InputReasonTooLong}
			return leave
		}
		r.state = promptClaimed
		return agenteditor.CallAnswer{Do: agenteditor.DoText, Id: r.id}
	}
	if late, ok := d.late[blockId]; ok {
		// A control key typed since may be the developer's own editor key: from then on, a call is theirs.
		if now-late.pressedAt >= lateKeyLife.Milliseconds() || humanAt >= late.pressedAt {
			delete(d.late, blockId)
		} else if caller.same(late.agent) && ofKey(late.pressedAt) {
			delete(d.late, blockId)
			return leave
		}
	}
	if caller.isAgent {
		d.editors[blockId] = helper
	}
	return agenteditor.CallAnswer{Do: agenteditor.DoEditor, Agent: caller.isAgent}
}

// text takes the text of the helper that was asked for it. For a rewrite, it is compared here with the one the caller read
// last: whatever came into the prompt since then is never dropped.
func (d *promptDesk) text(blockId string, req agenteditor.TextRequest) agenteditor.TextAnswer {
	d.lock.Lock()
	defer d.lock.Unlock()
	leave := agenteditor.TextAnswer{Do: agenteditor.DoLeave}
	r := d.requests[blockId]
	if r == nil || r.id != req.Id || r.state != promptClaimed {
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

func (d *promptDesk) written(blockId string, req agenteditor.WrittenRequest) {
	d.lock.Lock()
	defer d.lock.Unlock()
	r := d.requests[blockId]
	if r == nil || r.id != req.Id || r.state != promptWriting {
		return
	}
	r.state, r.answer = promptDone, PromptAnswer{Result: PromptWritten}
	if !req.Ok {
		r.answer = PromptAnswer{Result: PromptRefused, Reason: PromptReasonWriteFailed}
	}
}

// promptCall answers the helper of a terminal. The process it names is read in the process table: a call is the agent's own
// when the agent, and not a program of its shell or another agent under it, started the helper in the terminal's foreground.
func (u *Updater) promptCall(blockId string, req agenteditor.CallRequest) agenteditor.CallAnswer {
	table, err := u.env.ReadTable()
	if err != nil || table == nil {
		return agenteditor.CallAnswer{Do: agenteditor.DoEditor}
	}
	helper := table.Get(req.Pid)
	by := startedBy(table, helper)
	if by == nil || helper.Zombie || helper.Tpgid <= 0 || helper.Pgid != helper.Tpgid {
		return agenteditor.CallAnswer{Do: agenteditor.DoEditor}
	}
	report, ok := u.promptReport(blockId)
	caller := promptCaller{
		isAgent: ok && int32(report.Pid) == by.Pid,
		same: func(agent molten.AgentProcess) bool {
			return by.Pid == agent.Pid && table.Same(agent.Pid, agent.StartMs)
		},
	}
	process := helperProcess{pid: helper.Pid, startMs: helper.StartMs}
	return u.prompts.call(blockId, process, caller, req, u.env.Now().UnixMilli(), u.humanControlAt(blockId))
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
