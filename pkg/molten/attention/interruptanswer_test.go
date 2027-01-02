// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"fmt"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3250: Escape on a request, and another one that began before the interruption is read. What the Escape answered is over with
// the read itself, before the gate is told: the end of a tool beside the second dialog confirms no answer. A key typed since the
// second one began still answers.
func TestAnInterruptionSpendsTheKeyThatAnswered(t *testing.T) {
	t.Parallel()
	// works: a tool ended before the read, so the pane shows working (askedRead) instead of waiting (cancelled).
	for _, works := range []bool{false, true} {
		for keys, answered := range map[string]int{"Escape": 0, "Escape twice": 0, "Escape, then Enter on the second": 1} {
			t.Run(fmt.Sprintf("%s, works %v", keys, works), func(t *testing.T) {
				t.Parallel()
				const block = "b1"
				s := makeClaudeSession(t)
				r := MakeStatesReplay(time.UnixMilli(1_700_000_000_000))
				report := func(req molten.AgentStateRequest) {
					t.Helper()
					req.BlockId, req.Agent, req.Transcript = block, "claude", s.path
					if err := r.Report(req); err != nil {
						t.Fatal(err)
					}
				}
				// The clock alone, so that nothing is read.
				tick := func() { r.clock.Add(int64(10 * time.Millisecond)) }
				s.write(userPrompt(r.Now(), "Run the demo tests"))
				report(molten.AgentStateRequest{State: molten.AgentStateWorking})
				first := r.Now().UnixMilli()
				r.SetOpenRequests(block, OpenRequests{InFlight: true, First: first, Last: first})
				report(molten.AgentStateRequest{State: molten.AgentStateWaiting, Opened: true})
				r.Advance(time.Second)
				if works {
					report(molten.AgentStateRequest{State: molten.AgentStateWorking, ToolCall: "call-1"})
				}
				tick()
				r.Input(block, []byte("\x1b"))
				tick()
				s.write(userText(r.Now(), interruptedForTool))
				tick()
				if keys == "Escape twice" {
					r.Input(block, []byte("\x1b"))
					tick()
				}
				r.SetOpenRequests(block, OpenRequests{InFlight: true, First: first, Last: r.Now().UnixMilli()})
				tick()
				if answered > 0 {
					r.Input(block, []byte("\r"))
				}
				r.Advance(time.Second)
				report(molten.AgentStateRequest{State: molten.AgentStateWorking, ToolCall: "call-2"})
				run, _ := r.Run(block)
				if run.EndedAt == 0 || run.Answered != answered {
					t.Fatalf("%d answers confirmed, want %d: %+v", run.Answered, answered, run)
				}
			})
		}
	}
}
