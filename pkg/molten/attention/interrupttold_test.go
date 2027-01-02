// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3250: the gate reads the end of a request when it is told, so an interruption that the states kept to themselves would leave
// the message waiting until something else happens. Not parallel: the listener is the process's.
func TestAnInterruptionIsToldToTheGate(t *testing.T) {
	const block = "told-3250"
	var told atomic.Int64
	SetAnswerListener(func(blockId string) {
		if blockId == block {
			told.Add(1)
		}
	})
	t.Cleanup(func() { SetAnswerListener(nil) })
	for _, state := range []string{molten.AgentStateWaiting, molten.AgentStateWorking} {
		s := makeClaudeSession(t)
		r := MakeStatesReplay(time.UnixMilli(1_700_000_000_000))
		report := func(req molten.AgentStateRequest) {
			req.BlockId, req.Agent, req.Transcript = block, "claude", s.path
			if err := r.Report(req); err != nil {
				t.Fatal(err)
			}
			r.Advance(time.Second)
		}
		s.write(userPrompt(r.Now(), "Run the demo tests"))
		report(molten.AgentStateRequest{State: molten.AgentStateWorking})
		at := r.Now().UnixMilli()
		r.SetOpenRequests(block, OpenRequests{InFlight: true, Since: at, First: at, Last: at})
		report(molten.AgentStateRequest{State: molten.AgentStateWaiting, Opened: true})
		if state == molten.AgentStateWorking {
			report(molten.AgentStateRequest{State: state, ToolCall: "call-1"})
		}
		r.Input(block, []byte("\x1b"))
		r.Advance(time.Millisecond)
		s.write(userText(r.Now(), interruptedForTool))
		before := told.Load()
		r.Advance(time.Second)
		if told.Load() == before {
			t.Fatalf("read while the pane shows %s: the gate was not told", state)
		}
	}
}
