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

// #3250: a request turned down with Escape in the terminal. Claude Code runs no hook then: it writes the interruption in the
// session's transcript, and that is what ends the request, whatever state the pane shows by then.

const interruptedForTool = "[Request interrupted by user for tool use]"

type interruptedGate struct {
	*statesGate
	path string
}

func makeInterruptedGate(t *testing.T) *interruptedGate {
	g := &interruptedGate{statesGate: makeStatesGate(t), path: filepath.Join(t.TempDir(), "c0000050-0000-0000-0000-000000003250.jsonl")}
	g.write("Run the demo tests")
	return g
}

// write appends a user record to the transcript, dated now.
func (g *interruptedGate) write(text string) {
	g.t.Helper()
	g.writeAt(g.path, text, g.r.Now())
}

func (g *interruptedGate) writeAt(path string, text string, date time.Time) {
	g.t.Helper()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		g.t.Fatal(err)
	}
	defer f.Close()
	at := date.UTC().Format("2006-01-02T15:04:05.000Z")
	if _, err := fmt.Fprintf(f, `{"type":"user","message":{"role":"user","content":[{"type":"text","text":%q}]},"timestamp":%q}`+"\n", text, at); err != nil {
		g.t.Fatal(err)
	}
}

func (g *interruptedGate) opened(path string) {
	g.t.Helper()
	g.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, Opened: true, Transcript: path})
}

// permission is a request of the main session, held beside its dialog.
func (g *interruptedGate) permission() {
	g.t.Helper()
	g.pass(100 * time.Millisecond)
	req := besideRequest("rm build.log")
	req.ToolCall = callOf("rm build.log")
	g.heldUnseen(g.t.Context(), req)
	g.opened(g.path)
}

// question is one the agent's own prompt asks: no window holds it.
func (g *interruptedGate) question() {
	g.t.Helper()
	g.pass(100 * time.Millisecond)
	if a := g.answerNow(askRequest(questionInput())); a.Wait != "" {
		g.t.Fatalf("the question is held: %+v", a)
	}
	g.opened(g.path)
}

func (g *interruptedGate) interrupts() {
	g.t.Helper()
	g.key("\x1b")
	g.write(interruptedForTool)
	g.pass(time.Second)
	// As the states' listener does.
	g.s.gate.SettleBlock("block-1")
}

func (g *interruptedGate) clears() {
	g.t.Helper()
	g.key("/clear")
	g.key("\r")
	g.report(molten.AgentStateRequest{State: molten.AgentStateIdle, Start: true, SessionId: "c0000051-0000-0000-0000-000000003250"})
}

func (g *interruptedGate) writesALot() {
	g.t.Helper()
	g.ran("", "ls")
	long := make([]byte, 1024*1024)
	for i := range long {
		long[i] = 'a'
	}
	for range 5 {
		g.write(string(long))
	}
}

func (g *interruptedGate) notification() {
	g.t.Helper()
	g.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, Reminder: true, Transcript: g.path, Message: "Claude needs your permission to use Bash"})
}

func TestStatesAnEscapeInTheTerminalEndsTheRequest(t *testing.T) {
	t.Parallel()
	asks := map[string]func(g *interruptedGate){
		"a permission": (*interruptedGate).permission,
		"a question":   (*interruptedGate).question,
	}
	before := map[string]func(g *interruptedGate){
		"at once":                  func(g *interruptedGate) {},
		"a tool beside it ended":   func(g *interruptedGate) { g.ran("", "ls") },
		"the terminal said done":   func(g *interruptedGate) { g.r.Output("block-1", []byte("\x1b]9;Backup complete\x07")) },
		"allowed, its tool runs":   func(g *interruptedGate) { g.key("\r") },
		"allowed by its digit":     func(g *interruptedGate) { g.key("1") },
		"the turn wrote a lot":     func(g *interruptedGate) { g.writesALot() },
		"a key long before it":     func(g *interruptedGate) { g.key("\x1b[B"); g.pass(time.Minute) },
		"Claude Code's late alert": func(g *interruptedGate) { g.pass(7 * time.Second); g.notification() },
	}
	for what, ask := range asks {
		for when, happens := range before {
			for _, clear := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s, %s, clear %v", what, when, clear), func(t *testing.T) {
					t.Parallel()
					g := makeInterruptedGate(t)
					ask(g)
					g.pass(time.Second)
					happens(g)
					g.interrupts()
					if clear {
						g.clears()
					}
					g.mustBeInFlight(false, "once the interruption is written")
					g.mustSay(molten.AgentStateIdle, "", "once the interruption is written")
				})
			}
		}
	}
}

func TestStatesAnEscapeOnARequestThatCameBeforeTheTranscript(t *testing.T) {
	t.Parallel()
	g := &interruptedGate{statesGate: makeStatesGate(t), path: filepath.Join(t.TempDir(), "c0000053-0000-0000-0000-000000003250.jsonl")}
	g.permission()
	g.interrupts()
	g.mustBeInFlight(false, "once the interruption is written")
	g.mustSay(molten.AgentStateIdle, "", "once the interruption is written")
}

// The transcript is read while Claude Code writes in it.
func TestStatesAnInterruptionReadHalfWritten(t *testing.T) {
	t.Parallel()
	g := makeInterruptedGate(t)
	g.permission()
	g.ran("", "ls")
	g.key("\x1b")
	before, err := os.ReadFile(g.path)
	if err != nil {
		t.Fatal(err)
	}
	g.write(interruptedForTool)
	whole, err := os.ReadFile(g.path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(g.path, whole[:len(before)+20], 0o600); err != nil {
		t.Fatal(err)
	}
	g.mustBeInFlight(true, "half of the record is written")
	if err := os.WriteFile(g.path, whole, 0o600); err != nil {
		t.Fatal(err)
	}
	g.mustBeInFlight(false, "the record is whole")
}

func (g *interruptedGate) mustWait() {
	g.t.Helper()
	g.pass(2 * time.Second)
	if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWaiting {
		g.t.Fatalf("the new request waits: %+v", run)
	}
}

// Nothing says that the dialog closed: a message would be typed into it.
func TestStatesARequestStaysWhileNothingSaysItWasInterrupted(t *testing.T) {
	t.Parallel()
	cases := map[string]func(g *interruptedGate){
		"Escape alone": func(g *interruptedGate) {
			g.permission()
			g.key("\x1b")
		},
		"Escape alone, a tool beside it": func(g *interruptedGate) {
			g.question()
			g.ran("", "ls")
			g.key("\x1b")
		},
		"a record that quotes one": func(g *interruptedGate) {
			g.permission()
			g.key("\x1b")
			g.write("the words [Request interrupted by user] are only quoted here")
		},
		"an interruption before it": func(g *interruptedGate) {
			g.write(interruptedForTool)
			g.permission()
			g.ran("", "ls")
			g.key("\x1b")
		},
		"a request of a sub-agent": func(g *interruptedGate) {
			g.permission()
			g.asks("a-1", "go test ./a")
			g.interrupts()
			// The Escape answered the main session's dialog: the next turn's hook does not take it for the sub-agent's.
			g.report(molten.AgentStateRequest{State: molten.AgentStateWorking})
		},
		"a new request": func(g *interruptedGate) {
			g.permission()
			g.ran("", "ls")
			g.interrupts()
			g.write("Now the receipts")
			g.question()
			g.mustWait()
		},
		"a new request before the read": func(g *interruptedGate) {
			g.permission()
			g.ran("", "ls")
			g.key("\x1b")
			interrupted := g.r.Now()
			g.question()
			g.writeAt(g.path, interruptedForTool, interrupted)
			g.mustWait()
		},
		"two sessions ask": func(g *interruptedGate) {
			other := filepath.Join(filepath.Dir(g.path), "c0000052-0000-0000-0000-000000003250.jsonl")
			g.writeAt(other, "Run the other tests", g.r.Now())
			g.permission()
			g.opened(other)
			g.interrupts()
		},
	}
	for name, play := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := makeInterruptedGate(t)
			play(g)
			g.mustBeInFlight(true, name)
		})
	}
}
