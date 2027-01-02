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
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
)

// #3250: the real trial of the first fix. Every hook is a process of its own, beside the developer's: one may report 23 ms after
// the date of the interruption, or after it was read, and the report that the agent waits may never come, or come last.

const lateCommand = "git push --force origin release"

func (g *interruptedGate) append(line string) {
	g.t.Helper()
	f, err := os.OpenFile(g.path, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		g.t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.WriteString(line + "\n"); err != nil {
		g.t.Fatal(err)
	}
}

func stampOf(date time.Time) string {
	return date.UTC().Format("2006-01-02T15:04:05.000Z")
}

// refused writes what Claude Code 2.1.358 writes for an Escape in a dialog.
func (g *interruptedGate) refused() {
	g.t.Helper()
	g.refusedAt(g.r.Now())
}

func (g *interruptedGate) refusedAt(date time.Time) {
	g.t.Helper()
	g.append(fmt.Sprintf(`{"parentUuid":"a-1","isSidechain":false,"promptId":"p-1","type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"The user doesn't want to proceed with this tool use.","is_error":true,"tool_use_id":"toolu_demo"}]},"uuid":"r-1","timestamp":%q,"toolUseResult":"User rejected tool use","toolDenialKind":"user-rejected","toolDenialByPerson":true,"toolDenialBeforeRun":true,"sourceToolAssistantUUID":"a-1"}`, stampOf(date)))
	g.pass(time.Millisecond)
	g.append(fmt.Sprintf(`{"parentUuid":"x-1","isSidechain":false,"promptId":"p-1","type":"user","message":{"role":"user","content":[{"type":"text","text":%q}]},"uuid":"i-1","timestamp":%q,"rowSource":"harness"}`, interruptedForTool, stampOf(date.Add(time.Millisecond))))
}

// says is a report of a hook, 23 ms after what came before.
func (g *interruptedGate) says(req molten.AgentStateRequest) {
	g.t.Helper()
	g.pass(23 * time.Millisecond)
	req.BlockId, req.Agent, req.Transcript = "block-1", molten.AgentIdClaude, g.path
	if err := g.r.Report(req); err != nil {
		g.t.Fatal(err)
	}
	g.s.gate.SettleBlock("block-1")
}

func (g *interruptedGate) prompt() {
	g.t.Helper()
	g.says(molten.AgentStateRequest{State: molten.AgentStateWorking})
}

func (g *interruptedGate) toolEnd(command string) {
	g.t.Helper()
	g.says(molten.AgentStateRequest{State: molten.AgentStateWorking, ToolCall: callOf(command)})
}

// nameless is the report of `molten agent state working` in a hook the developer set by hand: the same for a prompt and for
// the end of a tool.
func (g *interruptedGate) nameless() {
	g.t.Helper()
	g.pass(23 * time.Millisecond)
	if err := g.r.Report(molten.AgentStateRequest{BlockId: "block-1", Agent: molten.AgentIdClaude, State: molten.AgentStateWorking}); err != nil {
		g.t.Fatal(err)
	}
	g.s.gate.SettleBlock("block-1")
}

func (g *interruptedGate) waits() {
	g.t.Helper()
	g.says(molten.AgentStateRequest{State: molten.AgentStateWaiting, Opened: true})
}

// requestBegins is the permission hook's first call, before it says that the agent waits.
var requestBegins = map[string]func(g *interruptedGate){
	"held beside its dialog": func(g *interruptedGate) {
		req := besideRequest(lateCommand)
		req.ToolCall = callOf(lateCommand)
		g.heldUnseen(g.t.Context(), req)
	},
	"the terminal's alone": func(g *interruptedGate) {
		req := besideRequest(lateCommand)
		req.ToolCall = callOf(lateCommand)
		req.HoldMs = 0
		if a := g.answerNow(req); a.Wait != "" {
			g.t.Fatalf("held: %+v", a)
		}
	},
	"a question": func(g *interruptedGate) {
		if a := g.answerNow(askRequest(questionInput())); a.Wait != "" {
			g.t.Fatalf("held: %+v", a)
		}
	},
}

func (g *interruptedGate) tick() {
	g.pass(time.Second)
	g.s.gate.SettleBlock("block-1")
}

func (g *interruptedGate) mustBeOver(when string) {
	g.t.Helper()
	g.tick()
	g.mustBeInFlight(false, when)
	g.mustSay(molten.AgentStateIdle, "", when)
	g.mustShowNone(when)
	g.pass(time.Minute)
	g.mustSay(molten.AgentStateIdle, "", when+", a minute later")
}

func TestStatesALateHookIsNoNewTurn(t *testing.T) {
	t.Parallel()
	waitSaid := []string{"before", "never", "last"}
	runs := map[string]func(g *interruptedGate){
		"in the dialog":         func(g *interruptedGate) {},
		"while its tool runs":   func(g *interruptedGate) { g.key("\r"); g.pass(5 * time.Second) },
		"allowed by its digit":  func(g *interruptedGate) { g.key("1"); g.pass(5 * time.Second) },
		"another tool ended":    func(g *interruptedGate) { g.toolEnd("ls") },
		"long after it started": func(g *interruptedGate) { g.pass(2 * time.Minute) },
	}
	ends := map[string]func(g *interruptedGate){
		"no hook":                         func(g *interruptedGate) { g.refused() },
		"23 ms after the record":          func(g *interruptedGate) { g.refused(); g.toolEnd(lateCommand) },
		"another's after it":              func(g *interruptedGate) { g.refused(); g.toolEnd("ls") },
		"after its date, not read yet":    func(g *interruptedGate) { at := g.r.Now(); g.toolEnd("ls"); g.refusedAt(at) },
		"by hand, not read yet":           func(g *interruptedGate) { at := g.r.Now(); g.nameless(); g.refusedAt(at) },
		"before the record":               func(g *interruptedGate) { g.toolEnd("ls"); g.refused() },
		"its own before":                  func(g *interruptedGate) { g.toolEnd(lateCommand); g.refused() },
		"once the record was read":        func(g *interruptedGate) { g.refused(); g.tick(); g.toolEnd(lateCommand) },
		"one set by hand":                 func(g *interruptedGate) { g.refused(); g.nameless() },
		"one set by hand, before":         func(g *interruptedGate) { g.nameless(); g.refused() },
		"one set by hand, once read":      func(g *interruptedGate) { g.refused(); g.tick(); g.nameless() },
		"one set by hand, a minute after": func(g *interruptedGate) { g.refused(); g.pass(time.Minute); g.nameless() },
		"a minute after": func(g *interruptedGate) {
			g.refused()
			g.pass(time.Minute)
			g.s.gate.SettleBlock("block-1")
			g.toolEnd("ls")
		},
	}
	for what, begin := range requestBegins {
		for _, said := range waitSaid {
			for when, happens := range runs {
				for how, end := range ends {
					t.Run(fmt.Sprintf("%s, wait said %s, %s, %s", what, said, when, how), func(t *testing.T) {
						t.Parallel()
						g := makeInterruptedGate(t)
						g.prompt()
						g.pass(time.Second)
						begin(g)
						if said == "before" {
							g.waits()
						}
						g.pass(time.Second)
						happens(g)
						g.pass(time.Second)
						g.key("\x1b")
						end(g)
						if said == "last" {
							g.waits()
						}
						g.mustBeOver("once the interruption is written")
					})
				}
			}
		}
	}
}

// What requestBegins after the interruption is a new turn, and an open dialog holds the messages.
func TestStatesANewTurnAfterAnInterruption(t *testing.T) {
	t.Parallel()
	for _, read := range []bool{false, true} {
		for what, begin := range requestBegins {
			t.Run(fmt.Sprintf("%s, read before %v", what, read), func(t *testing.T) {
				t.Parallel()
				g := makeInterruptedGate(t)
				g.prompt()
				g.pass(time.Second)
				requestBegins["the terminal's alone"](g)
				g.waits()
				g.pass(time.Second)
				g.key("\x1b")
				g.refused()
				if read {
					g.tick()
				}
				g.toolEnd(lateCommand)
				g.prompt()
				g.tick()
				g.mustBeInFlight(false, "a new prompt")
				g.mustSay(molten.AgentStateWorking, "", "a new prompt")
				begin(g)
				g.mustBeInFlight(true, "a new request, before its hook says so")
				g.waits()
				g.mustBeInFlight(true, "a new request")
				if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWaiting {
					t.Fatalf("the new request waits: %+v", run)
				}
			})
			// A turn may start by itself, with no hook and nothing written yet (#2871).
			t.Run(fmt.Sprintf("%s by itself, read before %v", what, read), func(t *testing.T) {
				t.Parallel()
				g := makeInterruptedGate(t)
				g.prompt()
				g.pass(time.Second)
				requestBegins["the terminal's alone"](g)
				g.waits()
				g.pass(time.Second)
				g.key("\x1b")
				g.refused()
				if read {
					g.tick()
				}
				g.pass(100 * time.Millisecond)
				begin(g)
				g.waits()
				g.mustBeInFlight(true, "a new request")
				if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWaiting {
					t.Fatalf("the new request waits: %+v", run)
				}
			})
		}
	}
}

// A permission hook set by hand never calls the gate: its request after an interruption is not taken for a late one.
func TestStatesARequestTheGateNeverSees(t *testing.T) {
	t.Parallel()
	g := makeInterruptedGate(t)
	g.prompt()
	g.pass(time.Second)
	g.waits()
	g.pass(time.Second)
	g.key("\x1b")
	g.refused()
	g.mustBeOver("the interruption")
	g.r.SetOpenRequests("block-1", attention.OpenRequests{})
	g.waits()
	if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWaiting {
		t.Fatalf("the new request waits: %+v", run)
	}
}

// A hook set by hand says the same for a prompt: the Enter typed since tells it from the end of the old turn's tool.
func TestStatesAPromptAHookSetByHandReports(t *testing.T) {
	t.Parallel()
	for _, read := range []bool{false, true} {
		t.Run(fmt.Sprintf("read before %v", read), func(t *testing.T) {
			t.Parallel()
			g := makeInterruptedGate(t)
			g.prompt()
			requestBegins["the terminal's alone"](g)
			g.waits()
			g.pass(time.Second)
			g.key("\x1b")
			interrupted := g.r.Now()
			if read {
				g.refused()
				g.tick()
			}
			g.key("Now the receipts")
			g.key("\r")
			g.nameless()
			if !read {
				g.refusedAt(interrupted)
			}
			g.tick()
			g.mustBeInFlight(false, "a new prompt")
			g.mustSay(molten.AgentStateWorking, "", "a new prompt")
		})
	}
}

// The transcript to read is the new session's, even when the Escape that came before /clear is still followed.
func TestStatesAnInterruptionInTheNextSession(t *testing.T) {
	t.Parallel()
	g := makeInterruptedGate(t)
	g.prompt()
	g.key("\x1b")
	g.clears()
	g.path = filepath.Join(filepath.Dir(g.path), "c0000054-0000-0000-0000-000000003250.jsonl")
	g.writeAt(g.path, "Run the demo tests", g.r.Now())
	g.prompt()
	requestBegins["the terminal's alone"](g)
	g.pass(time.Second)
	g.key("\x1b")
	g.refused()
	g.mustBeOver("the interruption of the next session")
}

// The tools of a turn that began since say that the agent works.
func TestStatesAToolOfTheNextTurnCounts(t *testing.T) {
	t.Parallel()
	g := makeInterruptedGate(t)
	g.prompt()
	requestBegins["the terminal's alone"](g)
	g.waits()
	g.pass(time.Second)
	g.key("\x1b")
	g.refused()
	g.mustBeOver("the interruption")
	g.write("Now the receipts")
	g.toolEnd("ls receipts")
	g.mustSay(molten.AgentStateWorking, "", "a tool of the next turn")
}
