// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"sync/atomic"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// StatesReplay is a set of agent states of its own, apart from wavesrv's: a clock it moves itself, and no store, data folder,
// publisher or notice behind it. The packages that read the agent's run (the conversation view's input watch, #3097) play
// whole sequences of hooks, keys, output and windows' looks through it, so that what they read is what the real states
// tell, never a record a test wrote by hand. Two rounds of #3102 passed tests that set the run's facts by hand and failed
// in the app: the states change them in ways such a test does not foresee (a look turns done into idle, and an idle that is
// no longer the hook's).
//
// The import direction puts those tests in the reading package, which sees only what this package exports; nothing in
// wavesrv uses it.
type StatesReplay struct {
	clock   atomic.Int64
	notices atomic.Int64
	states  *agentStates
	watcher *attentionWatcher
}

func MakeStatesReplay(start time.Time) *StatesReplay {
	r := &StatesReplay{}
	r.clock.Store(start.UnixNano())
	r.states = makeAgentStates()
	r.states.now = r.Now
	r.states.locate = func(blockId string) (string, string, error) { return "tab-" + blockId, "ws-" + blockId, nil }
	r.states.ownBlock = func(string) bool { return false }
	r.states.publish = func(molten.AgentStateInfo) {}
	r.states.notify = func(string, AttentionSignal, string) { r.notices.Add(1) }
	r.watcher = makeAttentionWatcher(func(string, AttentionSignal) {})
	r.watcher.now = r.Now
	r.watcher.agents = r.states
	return r
}

func (r *StatesReplay) Now() time.Time {
	return time.Unix(0, r.clock.Load())
}

// Advance moves the clock, then lets the states settle what their quiet output ends (an interrupted turn) and what a
// transcript says was cancelled (#3101), as wavesrv's ticker does.
func (r *StatesReplay) Advance(d time.Duration) {
	r.clock.Add(int64(d))
	r.states.settleActivity()
	r.states.settleCancelled()
	r.states.settleAsked()
}

// Output is a chunk the terminal's program drew.
func (r *StatesReplay) Output(blockId string, data []byte) {
	r.watcher.handle(blockId, data)
}

// Input is what was sent to the terminal: a person's keys, MoltenTerm's own, or the terminal's answers.
func (r *StatesReplay) Input(blockId string, data []byte) {
	r.states.inputTold(blockId, data)
}

// Report is a hook's report (`molten agent state`).
func (r *StatesReplay) Report(req molten.AgentStateRequest) error {
	_, err := r.states.receiveTold(req)
	return err
}

// AnsweredInWindow is what the function of that name does.
func (r *StatesReplay) AnsweredInWindow(blockId string) {
	r.states.answeredInWindow(blockId)
}

// SetOpenRequests is what the function of that name does.
func (r *StatesReplay) SetOpenRequests(blockId string, requests OpenRequests) {
	r.states.setOpenRequests(blockId, requests)
}

// SubagentsOver is what the companion read of the sub-agents that surely ended: when each did, in Unix milliseconds.
func (r *StatesReplay) SubagentsOver(blockId string, at map[string]int64) {
	r.states.work.SetOver(blockId, at)
}

// SubagentOverAt is what the gate reads of it.
func (r *StatesReplay) SubagentOverAt(blockId string, id string) int64 {
	return r.states.work.OverAt(blockId, id)
}

// Shown is what the windows show of the terminal's agent.
func (r *StatesReplay) Shown(blockId string) molten.AgentStateInfo {
	for _, info := range r.states.snapshot() {
		if info.BlockId == blockId {
			return info
		}
	}
	return molten.AgentStateInfo{}
}

// Notices is how many times the developer was told something.
func (r *StatesReplay) Notices() int {
	return int(r.notices.Load())
}

// Session is the main session the agent's hooks name (noteSession).
func (r *StatesReplay) Session(blockId string, sessionId string) {
	r.states.setSessionId(blockId, "", sessionId)
}

// Rollout is the session file the run's process was found to hold open (SetAgentRollout).
func (r *StatesReplay) Rollout(blockId string, pid int32, pidStart int64, path string) {
	r.states.setRollout(blockId, molten.AgentIdCodex, pid, pidStart, path)
}

// InputHeld is what AgentInputHeld tells.
func (r *StatesReplay) InputHeld(blockId string) string {
	return r.states.inputHeld(blockId)
}

// Process is what the process tree found running in the terminal's foreground.
func (r *StatesReplay) Process(blockId string, found molten.AgentProcess) {
	r.states.processAgent(blockId, found, true)
}

// Seen is a window that showed the terminal's agent at the version it has now (AgentStateSeen).
func (r *StatesReplay) Seen(blockId string) bool {
	for _, info := range r.states.snapshot() {
		if info.BlockId == blockId {
			return r.states.seen(blockId, info.Version)
		}
	}
	return false
}

// Run is what AgentRun tells.
func (r *StatesReplay) Run(blockId string) (molten.AgentRunInfo, bool) {
	return r.states.runOf(blockId)
}

// Precise is what AgentStatesPrecise tells.
func (r *StatesReplay) Precise(blockId string) bool {
	return r.states.precise(blockId)
}
