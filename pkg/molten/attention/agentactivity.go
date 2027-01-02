// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// Output activity (#217): an agent whose hooks never reported in its pane shows working while its pane keeps
// producing output (its spinner, its streamed text), and idle again once the output stays quiet. Only when output
// comes is used, never what it says.
//
// A run is a sequence of output chunks no further apart than activityGap. It means working once it lasted
// activitySustain and counted activityMinChunks chunks: a one-off redraw (the agent showing its prompt again) is
// one short burst and never gets there. The echo of what the user types and the redraw of a resize, output within
// activityEchoWindow of the input or resize in that pane, are not counted. An agent idling at its prompt sends
// nothing, so it settles on idle activityQuiet after the last counted chunk (#201's endless pulse came from a
// working state nothing ended).
//
// Once the hooks reported in a pane they say when a turn starts and ends, and its output is ignored while they say it
// goes on. A turn they do not announce (#2871: Claude Code's turn on a background job's end, without UserPromptSubmit)
// still shows: after their done or idle, a run lasting activityHookedSustain means working (hookedActivityLocked).

const (
	activityEchoWindow = 400 * time.Millisecond
	activityGap        = 1500 * time.Millisecond
	activitySustain    = 2 * time.Second
	activityMinChunks  = 5
	activityQuiet      = 4 * time.Second
	// activityHookedSustain: how long a run must last in a pane whose hooks report (#2871). Longer than the spinner
	// Claude Code draws while its other Stop hooks run, shorter than a turn's thinking or a tool call.
	activityHookedSustain = 8 * time.Second
	// activityStoppedChunks: how many chunks in a run keep an interrupted agent working (interruptedOutputLocked). Three
	// frames of a spinner come within a second; a stopped agent's redraws come one or two at a time.
	activityStoppedChunks = 3
	// How often a working state from output activity is checked for quiet.
	activitySettleEvery = time.Second
)

// paneActivity is what the output activity needs to know of a pane. It outlives the agent's record, so that an
// agent whose hooks reported once keeps them authoritative when it runs again in the same pane.
type paneActivity struct {
	// hookedAgent: the agent a hook reported for in this pane; its output activity is ignored.
	hookedAgent string
	// hookedDone: that agent's hooks reported a done in this pane (its Stop hook runs), so a turn end from Codex's
	// notify adds nothing (#988). A pane whose Stop hook was left to the user's own keeps notify's done.
	hookedDone bool
	typed      time.Time
	runStart   time.Time
	lastOut    time.Time
	chunks     int
	// After an interrupt (interruptedLocked): the run of output since, which keeps the working state only while it goes on.
	stoppedChunks int
	stoppedLast   time.Time
}

func (a *agentStates) paneLocked(blockId string) *paneActivity {
	p := a.panes[blockId]
	if p == nil {
		p = &paneActivity{}
		a.panes[blockId] = p
	}
	return p
}

// typedLocked notes that the user sent input to the pane, or resized it: the output that follows right after is its
// echo or its redraw, and a run of output only counts from there.
func (a *agentStates) typedLocked(blockId string, now time.Time) {
	if a.records[blockId] == nil {
		return
	}
	p := a.paneLocked(blockId)
	p.typed = now
	p.chunks = 0
}

func (a *agentStates) resized(blockId string) {
	now := a.now()
	a.lock.Lock()
	defer a.lock.Unlock()
	a.typedLocked(blockId, now)
}

func (a *agentStates) hookedLocked(blockId string, agent string) {
	p := a.paneLocked(blockId)
	if p.hookedAgent != agent {
		p.hookedDone = false
	}
	p.hookedAgent = agent
	p.chunks = 0
}

// output sees that a chunk of output came for a terminal, after its signals and marks applied.
func (a *agentStates) output(blockId string) {
	now := a.now()
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil || !rec.running {
		return
	}
	p := a.paneLocked(blockId)
	hooked := p.hookedAgent == rec.agent
	if hooked && rec.fromActivity && rec.state == molten.AgentStateWorking {
		interruptedOutputLocked(p, now)
		return
	}
	if hooked && !hookedTurnEnded(rec.state) {
		return
	}
	if now.Sub(p.typed) < activityEchoWindow {
		return
	}
	if p.chunks == 0 || now.Sub(p.lastOut) > activityGap {
		p.runStart = now
		p.chunks = 0
	}
	p.lastOut = now
	p.chunks++
	if hooked {
		a.hookedActivityLocked(blockId, rec, p, now)
		return
	}
	// Waiting and done stay until the user answers (Enter, agentStates.input): an agent that asked for a
	// permission may still redraw its question.
	if rec.state != molten.AgentStateIdle {
		return
	}
	if p.chunks < activityMinChunks || now.Sub(p.runStart) < activitySustain {
		return
	}
	a.setStateLocked(blockId, rec, molten.AgentStateWorking, "")
	rec.fromActivity = true
}

// hookedTurnEnded: the hooks said the turn ended (done, or idle once it was seen or answered), so nothing they report
// covers a turn the agent starts by itself.
func hookedTurnEnded(state string) bool {
	return state == molten.AgentStateIdle || state == molten.AgentStateDone
}

// hookedActivityLocked: in a pane whose hooks report, a turn they did not announce (#2871). Claude Code starts one when
// a background job or a background sub-agent ends, without UserPromptSubmit, and its first hook comes when its first
// tool ends: until then the hooks' done or idle stands while the agent thinks and runs that tool. Its spinner, drawn
// for longer than activityHookedSustain, is the evidence; a shorter run (its spinner while its other Stop hooks run)
// is not. It ends as any working from output does: quiet output (settleActivity), or the hooks' next report. A lead
// whose sub-agents or background commands work keeps its own state: the pane already shows that work in the
// background, and its free prompt still takes a handoff (#1092). A session with no turn since its start has no job of
// its own to end, and only its welcome screen to draw: nothing there is a turn (noTurn, #3101).
func (a *agentStates) hookedActivityLocked(blockId string, rec *agentRecord, p *paneActivity, now time.Time) {
	if rec.noTurn || p.chunks < activityMinChunks || now.Sub(p.runStart) < activityHookedSustain {
		return
	}
	if n, _ := a.subagentWorkOf(blockId, rec); n+boundedCommands(rec) > 0 {
		return
	}
	a.setStateLocked(blockId, rec, molten.AgentStateWorking, "")
	rec.fromActivity = true
}

// isInterruptKey: the keys that stop an agent's turn, typed alone (an arrow key also starts with Escape).
func isInterruptKey(data []byte) bool {
	return len(data) == 1 && (data[0] == 0x1b || data[0] == 0x03)
}

// interruptedLocked: an interrupt key typed while the agent works (#915). Claude Code reports no end of turn when it
// is interrupted, so a hook's working would last until its next turn ends. The key alone proves nothing (Escape also
// closes the agent's own menus): the working state is left to the output activity, which keeps it while the agent
// draws its spinner and returns it to idle once the pane stays quiet. A hook reporting again takes it back.
func (a *agentStates) interruptedLocked(blockId string, now time.Time) {
	rec := a.records[blockId]
	// A turn the rollout shows open ends on its own record (codexrollout.go): Escape may only close one of Codex's menus.
	if rec == nil || !rec.running || rec.state != molten.AgentStateWorking || rec.fromActivity || rolloutOpenTurnLocked(rec) != nil {
		return
	}
	rec.fromActivity = true
	p := a.paneLocked(blockId)
	p.lastOut = now
	p.stoppedChunks = 0
}

// interruptedOutputLocked: a chunk of output after an interrupt, in a pane whose hooks report. Only a run of output that goes
// on (activityStoppedChunks chunks, none further apart than activityGap) says the agent still works: its spinner. A stopped
// agent still redraws now and then (the message it puts back in its prompt, its footer, #3097), and each such redraw kept the
// working state for one more activityQuiet, so a turn stopped before any answer never left "Working".
func interruptedOutputLocked(p *paneActivity, now time.Time) {
	if now.Sub(p.typed) < activityEchoWindow {
		return
	}
	if p.stoppedChunks == 0 || now.Sub(p.stoppedLast) > activityGap {
		p.stoppedChunks = 0
	}
	p.stoppedLast = now
	p.stoppedChunks++
	if p.stoppedChunks >= activityStoppedChunks {
		p.lastOut = now
	}
}

// settleActivity sends back to idle the agents whose working state came from output that has stayed quiet.
func (a *agentStates) settleActivity() {
	now := a.now()
	a.lock.Lock()
	defer a.lock.Unlock()
	for blockId, rec := range a.records {
		if !rec.fromActivity || rec.state != molten.AgentStateWorking {
			continue
		}
		p := a.panes[blockId]
		if p != nil && now.Sub(p.lastOut) < activityQuiet {
			continue
		}
		// The turn ended without a hook (an interrupt, the only activity working a hooked pane gets): its sub-agents'
		// stops may never come (#1771).
		a.forgetSubagentsLocked(blockId, rec)
		a.setStateLocked(blockId, rec, molten.AgentStateIdle, "")
	}
}

func (a *agentStates) runSettle() {
	defer func() {
		panichandler.PanicHandler("molten:agentActivity", recover())
	}()
	ticker := time.NewTicker(activitySettleEvery)
	defer ticker.Stop()
	for range ticker.C {
		a.settleActivity()
		a.settleCancelled()
		a.settleAsked()
		a.settleRollouts()
	}
}
