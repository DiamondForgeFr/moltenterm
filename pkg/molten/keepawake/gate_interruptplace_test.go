// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3250: an interruption ends what it came after, and never a request that began since (attention/interruptplace.go).

func (g *interruptedGate) asksAlone() {
	g.t.Helper()
	requestBegins["the terminal's alone"](g)
	g.waits()
}

func (g *interruptedGate) mustAsk(when string) {
	g.t.Helper()
	g.mustBeInFlight(true, when)
	if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWaiting {
		g.t.Fatalf("%s: the request waits: %+v", when, run)
	}
}

func (g *interruptedGate) interruptsAndMustEnd() {
	g.t.Helper()
	g.key("\x1b")
	g.refused()
	g.mustBeOver("its own interruption")
}

func TestStatesAnInterruptionDatedAhead(t *testing.T) {
	t.Parallel()
	for _, ahead := range []time.Duration{2 * time.Second, 10 * time.Minute} {
		t.Run(fmt.Sprintf("of a request, by %s", ahead), func(t *testing.T) {
			t.Parallel()
			g := makeInterruptedGate(t)
			g.prompt()
			g.asksAlone()
			g.pass(time.Second)
			g.key("\x1b")
			g.refusedAt(g.r.Now().Add(ahead))
			g.tick()
			g.mustBeInFlight(true, "nothing tells which request it ended")
			g.pass(100 * time.Millisecond)
			g.prompt()
			g.asksAlone()
			g.mustAsk("the next request")
			g.pass(2 * ahead)
			g.mustAsk("the next request, once that date has passed")
			g.pass(100 * time.Millisecond)
			g.interruptsAndMustEnd()
		})
		t.Run(fmt.Sprintf("of a turn that asked nothing, by %s", ahead), func(t *testing.T) {
			t.Parallel()
			g := makeInterruptedGate(t)
			g.prompt()
			g.key("\x1b")
			g.refusedAt(g.r.Now().Add(ahead))
			g.tick()
			g.mustSay(molten.AgentStateIdle, "", "nothing waits: the turn is over")
			g.prompt()
			g.asksAlone()
			g.mustAsk("the next request")
			g.pass(2 * ahead)
			g.mustAsk("the next request, once that date has passed")
			g.interruptsAndMustEnd()
		})
	}
}

// The record was in the transcript when the request began, and is read for the first time after.
func TestStatesAnInterruptionWrittenBeforeTheRequest(t *testing.T) {
	t.Parallel()
	for _, late := range []time.Duration{-50 * time.Millisecond, 0, 50 * time.Millisecond, 500 * time.Millisecond} {
		t.Run(late.String(), func(t *testing.T) {
			t.Parallel()
			g := makeInterruptedGate(t)
			g.prompt()
			// No key typed here is known to interrupt, so nothing reads the transcript before the request.
			now := g.r.Now()
			g.writeAt(g.path, interruptedForTool, now.Add(late))
			requestBegins["the terminal's alone"](g)
			// The first read comes once that date has passed.
			g.tick()
			g.waits()
			g.mustAsk("the request")
			g.key("\x1b[B")
			g.mustAsk("the request, after a key")
		})
	}
}

// A turn is never over later than now: the next request still ends with its own interruption.
func TestStatesAnInterruptionDatedAheadHidesNoLaterOne(t *testing.T) {
	t.Parallel()
	g := makeInterruptedGate(t)
	g.prompt()
	g.key("\x1b")
	g.refusedAt(g.r.Now().Add(time.Hour))
	g.tick()
	g.prompt()
	g.asksAlone()
	g.mustAsk("the next request")
	g.interruptsAndMustEnd()
}

// Two requests of the session, one after the other while the pane waits: the interruption of the first is read after the
// second began.
func TestStatesAnInterruptionReadWhileTheNextRequestWaits(t *testing.T) {
	t.Parallel()
	g := makeInterruptedGate(t)
	g.prompt()
	g.asksAlone()
	g.pass(time.Second)
	g.r.Input("block-1", []byte("\x1b"))
	interrupted := g.r.Now()
	g.pass(100 * time.Millisecond)
	g.asksAlone()
	g.refusedAt(interrupted)
	g.tick()
	if flying := g.s.gate.openOf("block-1", 0); flying.First == 0 || flying.First != flying.Last {
		t.Fatalf("only the second request stays: %+v", flying)
	}
	g.mustAsk("the second request")
}

func (g *interruptedGate) cutTo(text string) {
	g.t.Helper()
	if err := os.WriteFile(g.path, []byte(text), 0o600); err != nil {
		g.t.Fatal(err)
	}
}

// A transcript written again, shorter: the places known in it mean nothing any more.
func TestStatesATranscriptCut(t *testing.T) {
	t.Parallel()
	g := makeInterruptedGate(t)
	g.prompt()
	g.writesALot()
	g.key("\x1b")
	ahead := g.r.Now().Add(2 * time.Second)
	g.refusedAt(ahead)
	g.tick()
	g.prompt()
	g.asksAlone()
	g.cutTo("")
	g.writeAt(g.path, interruptedForTool, ahead)
	g.pass(5 * time.Second)
	g.mustAsk("the interruption written again is the old one")
	g.interruptsAndMustEnd()
}

// Requests of two sessions are on the screen at once: an interruption in one transcript says nothing of the other's dialog.
func TestStatesTwoSessionsAsk(t *testing.T) {
	t.Parallel()
	g := makeInterruptedGate(t)
	other := filepath.Join(filepath.Dir(g.path), "c0000055-0000-0000-0000-000000003250.jsonl")
	g.writeAt(other, "Run the other tests", g.r.Now())
	g.prompt()
	g.asksAlone()
	g.pass(100 * time.Millisecond)
	requestBegins["the terminal's alone"](g)
	g.opened(other)
	// A tool's end, so the wait itself is not read (agentcancel.go).
	g.ran("", "ls")
	g.pass(time.Second)
	// No key: an Escape typed here answers one of the two.
	g.refused()
	g.pass(3 * time.Second)
	g.s.gate.SettleBlock("block-1")
	if flying := g.s.gate.openOf("block-1", 0); flying.First == 0 || flying.First == flying.Last {
		t.Fatalf("both requests stay: %+v", flying)
	}
}

// The interruption is read once the next turn runs: it ends the old turn's request, and the next turn goes on.
func TestStatesAnInterruptionReadInTheNextTurn(t *testing.T) {
	t.Parallel()
	next := map[string]func(g *interruptedGate, interrupted time.Time){
		"a prompt reported it": func(g *interruptedGate, interrupted time.Time) {
			g.prompt()
			g.refusedAt(interrupted)
		},
		"only the transcript tells it": func(g *interruptedGate, interrupted time.Time) {
			// The tool that ended says working.
			g.toolEnd("ls")
			g.writeAt(g.path, interruptedForTool, interrupted)
			g.write("Now the receipts")
		},
		"only its output tells it": func(g *interruptedGate, interrupted time.Time) {
			g.pass(100 * time.Millisecond)
			if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateIdle {
				g.t.Fatalf("allowed in the terminal: %+v", run)
			}
			for range 200 {
				g.r.Output("block-1", []byte("\x1b]0;⠂ Receipts\x07\x1b[10;1H✻ Thinking…"))
				g.pass(200 * time.Millisecond)
			}
			if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWorking {
				g.t.Fatalf("the pane draws: %+v", run)
			}
			g.writeAt(g.path, interruptedForTool, interrupted)
			g.r.Output("block-1", []byte("\x1b[10;1H✻ Thinking…"))
		},
	}
	for what, happens := range next {
		t.Run(what, func(t *testing.T) {
			t.Parallel()
			g := makeInterruptedGate(t)
			g.prompt()
			g.asksAlone()
			g.pass(time.Second)
			interrupted := g.r.Now()
			// Allowed with Enter: no hook says that the agent goes on, and its tool is interrupted.
			if what == "only its output tells it" {
				g.r.Input("block-1", []byte("\r"))
			}
			g.pass(10 * time.Millisecond)
			happens(g, interrupted)
			g.pass(100 * time.Millisecond)
			g.s.gate.SettleBlock("block-1")
			if g.inFlight() {
				t.Fatal("the old request is over")
			}
			if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWorking {
				t.Fatalf("the next turn goes on: %+v", run)
			}
		})
	}
}

// A call that left a command in the background, and whose hook is late: the turn stays over, and the command is followed.
func TestStatesALateCallThatLeftACommand(t *testing.T) {
	t.Parallel()
	for _, read := range []bool{false, true} {
		t.Run(fmt.Sprintf("read before %v", read), func(t *testing.T) {
			t.Parallel()
			g := makeInterruptedGate(t)
			g.prompt()
			g.asksAlone()
			g.pass(time.Second)
			interrupted := g.r.Now()
			g.key("\x1b")
			if read {
				g.refused()
				g.tick()
			}
			g.says(molten.AgentStateRequest{State: molten.AgentStateWorking, ToolCall: callOf("make watch"), BackgroundTask: "bdemo1", BackgroundDescription: "Watch the demo", BackgroundService: true})
			if !read {
				g.refusedAt(interrupted)
			}
			g.tick()
			g.mustBeInFlight(false, "the interruption")
			if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateIdle {
				t.Fatalf("the turn is over: %+v", run)
			}
			if shown := g.r.Shown("block-1"); len(shown.Services) != 1 {
				t.Fatalf("the command is followed: %+v", shown)
			}
		})
	}
}
