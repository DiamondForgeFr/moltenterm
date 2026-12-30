// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The second barrier of the paths that type into an agent (#3104). They refuse an agent that works or waits by the state
// its run shows, and a real trial had a wrong one: a Codex shown at rest had an approval open, and the Enter of a panel
// command approved it. So what proves a Codex busy (its own session file, its dialogs) is asked too, whatever the state:
//   - as each path reads the agent's run (agentRun), which gives the refusal its usual words;
//   - right before each key of every path (sendCheckedSteps), which also catches the turn that begins between two keys.
//
// The interrupt key goes through while a turn runs, as it does for the state, never into a dialog.

// heldError: the agent was found busy right before a key, which was not sent. typed: keys before it were.
type heldError struct {
	name  string
	state string
	typed bool
}

func (e heldError) Error() string {
	return e.refusal().Message
}

func (e heldError) refusal() AgentInputResult {
	waiting := e.state == molten.AgentStateWaiting
	if e.typed {
		reason := InputReasonWorking
		if waiting {
			reason = InputReasonWaiting
		}
		text, message := typedBusyText(e.name, waiting)
		r := refused(reason, text, message)
		r.Offer = OfferGoto
		return r
	}
	if waiting {
		return refusedWaiting(e.name)
	}
	return refused(InputReasonWorking, uimsg.Make("termupdate.line.working", "agent", e.name),
		fmt.Sprintf("%s is working: wait for its turn to end.", e.name))
}

// held is why nothing may be typed into the block's agent now, "" for nothing known. interrupt: the key stops a turn.
func (u *Updater) held(blockId string, interrupt bool) string {
	if u.env.InputHeld == nil {
		return ""
	}
	state := u.env.InputHeld(blockId)
	if interrupt && state != molten.AgentStateWaiting {
		return ""
	}
	return state
}

// agentRun is the agent's run as the typing paths read it: at work or waiting when something proves it, whatever it shows.
func (u *Updater) agentRun(blockId string) (molten.AgentRunInfo, bool) {
	state := u.held(blockId, false)
	run, ok := u.env.AgentRun(blockId)
	if ok && state != "" && run.State != molten.AgentStateWaiting {
		run.State, run.StateByHook = state, false
	}
	return run, ok
}
