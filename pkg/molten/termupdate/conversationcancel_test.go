// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/keepawake"
)

// #3101 brought into #3097 (findings-3097-6): "No" or Escape on a permission in the terminal runs no hook, and the states
// read the cancellation in the transcript (attention/agentcancel.go). The conversation view's message then goes through the
// whole chain: the real agent states, the real gate's requests in flight (keepawake/flight.go), a real transcript file
// read as wavesrv reads it (companion), the real input watch and the view's message.

const cancelSession = "c0000031-0000-0000-0000-000000003097"

// chained is a joined terminal whose requests in flight, rest and transcript records are the real ones.
type chained struct {
	*joined
	g    *keepawake.Gate
	path string
}

func chainedTerm(t *testing.T) *chained {
	t.Helper()
	j := joinedTerm(t)
	root := t.TempDir()
	dir := filepath.Join(root, "-work-demo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	c := &chained{joined: j, path: filepath.Join(dir, cancelSession+".jsonl")}
	adapter := companion.MakeClaudeAdapter([]string{root})
	c.g = keepawake.MakeGate(keepawake.GateEnv{Now: j.r.Now, AgentRun: j.r.Run})
	j.u.env.RequestInFlight = c.g.RequestInFlight
	j.u.env.RequestDecided = c.g.RequestDecided
	j.u.env.RequestsFollowed = func() bool { return true }
	j.u.env.ConversationRest = func(string) string { return companion.TranscriptLookOf(adapter, c.path).Rest }
	j.u.env.TranscriptLook = func(string) companion.TranscriptLook { return companion.TranscriptLookOf(adapter, c.path) }
	return c
}

func (c *chained) stamp() string {
	return c.r.Now().UTC().Format("2006-01-02T15:04:05.000Z")
}

// write appends records to the transcript, dated now.
func (c *chained) write(records ...string) {
	c.t.Helper()
	c.tick()
	f, err := os.OpenFile(c.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		c.t.Fatal(err)
	}
	defer f.Close()
	for _, rec := range records {
		line := `{` + rec + `,"sessionId":"` + cancelSession + `","timestamp":"` + c.stamp() + `"}` + "\n"
		if _, err := f.WriteString(line); err != nil {
			c.t.Fatal(err)
		}
	}
}

func (c *chained) report(req molten.AgentStateRequest) {
	c.t.Helper()
	c.tick()
	req.BlockId, req.Agent = "b1", "claude"
	if err := c.r.Report(req); err != nil {
		c.t.Fatal(err)
	}
}

// askPermission: the turn calls a tool that needs a permission. The permission hook's first call notes the request in the
// gate; no window holds it, so it goes to the terminal, and the hook reports the wait it opens, naming the transcript.
func (c *chained) askPermission(id string) {
	c.write(`"type":"assistant","uuid":"a-` + id + `","message":{"id":"msg-` + id + `","role":"assistant","content":[{"type":"tool_use","id":"` + id + `","name":"Bash","input":{"command":"make test"}}]}`)
	c.opens()
}

// opens: the permission hook notes the request in the gate, no window holds it, and the hook reports the wait it opens.
func (c *chained) opens() {
	c.g.BeginRequest("b1")
	c.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, Transcript: c.path, Opened: true})
	c.out(jPermWhole)
}

// lateNotification: Claude Code's Notification for the permission, seconds after it opened.
func (c *chained) lateNotification() {
	c.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, Transcript: c.path, Message: "Claude needs your permission to use Bash"})
}

// cancels: the developer cancels the request in the terminal; Claude Code draws its prompt back and writes the refused call
// and the interruption, and runs no hook.
func (c *chained) cancels(key string, id string, cut bool) {
	c.key(key)
	c.out("\x1b[12;1H⎿ Interrupted · What should Claude do instead?")
	c.redraws(cut)
	c.write(
		`"type":"user","uuid":"r-`+id+`","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"`+id+`","is_error":true,"content":"The user doesn't want to proceed with this tool use."}]}`,
		`"type":"user","uuid":"i-`+id+`","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}`,
	)
	// The settle ticker reads the transcript.
	c.r.Advance(time.Second)
}

// started: the session at rest after a first turn the view sent, then a message the developer typed in the terminal, which
// the agent works on.
func (c *chained) started() {
	c.joined.started(false)
	c.write(`"type":"user","uuid":"u1","message":{"role":"user","content":"Check the invoice totals"}`)
	c.hook(molten.AgentStateWorking)
}

// The permission cancelled in the terminal with "No" (its digit) or Escape, 1 s after it opened (before Claude Code's
// Notification, which then comes late) or 10 s after (once it came): the next message from the view is sent.
func TestChainedAPermissionCancelledInTheTerminal(t *testing.T) {
	t.Parallel()
	for _, key := range []string{"3", "\x1b"} {
		for _, after := range []time.Duration{time.Second, 10 * time.Second} {
			t.Run(fmt.Sprintf("%q after %s", key, after), func(t *testing.T) {
				t.Parallel()
				forBothRedraws(t, func(t *testing.T, cut bool) {
					c := chainedTerm(t)
					c.started()
					c.askPermission("toolu_1")
					notified := after > 6*time.Second
					if notified {
						c.r.Advance(6 * time.Second)
						c.lateNotification()
						c.r.Advance(after - 6*time.Second)
					} else {
						c.r.Advance(after)
					}
					c.cancels(key, "toolu_1", cut)
					if !notified {
						c.r.Advance(5 * time.Second)
						c.lateNotification()
					}
					c.quiet()
					if run := c.run(); run.State != molten.AgentStateIdle {
						t.Fatalf("the cancellation: %+v", run)
					}
					c.sendsAlone(fmt.Sprintf("after %q %s after the request", key, after), "Now the receipts")
				})
			})
		}
	}
}

// A sub-agent's dialog still open when the main session's request is cancelled: the cancellation is disarmed, and the
// message is refused.
func TestChainedACancellationWithASubagentsDialogOpen(t *testing.T) {
	t.Parallel()
	forBothRedraws(t, func(t *testing.T, cut bool) {
		c := chainedTerm(t)
		c.started()
		c.askPermission("toolu_1")
		c.r.Advance(time.Second)
		c.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, WaitFor: "sub-7", Message: "Claude needs your permission to use Read"})
		c.cancels("\x1b", "toolu_1", cut)
		c.quiet()
		if run := c.run(); run.State != molten.AgentStateWaiting {
			t.Fatalf("a sub-agent's dialog keeps the wait: %+v", run)
		}
		c.refuses("with a sub-agent's dialog open", "Now the receipts", InputReasonWaiting)
	})
}

// A turn that starts by itself right after the cancellation (a background job's end, with no hook) and asks: its request
// waits, the question shows, and the message is refused. Its records may not be written yet: the hook that opens the dialog
// is never taken for the cancelled request's late report, written or not.
func TestChainedATurnThatAsksRightAfterACancellation(t *testing.T) {
	t.Parallel()
	for _, written := range []bool{false, true} {
		t.Run(fmt.Sprintf("its records written %v", written), func(t *testing.T) {
			t.Parallel()
			forBothRedraws(t, func(t *testing.T, cut bool) {
				c := chainedTerm(t)
				c.started()
				c.askPermission("toolu_1")
				c.r.Advance(time.Second)
				c.cancels("\x1b", "toolu_1", cut)
				if written {
					c.write(`"type":"user","uuid":"u2","message":{"role":"user","content":"<task-notification><task-id>bdemo1</task-id><status>completed</status></task-notification>"}`)
					c.askPermission("toolu_2")
				} else {
					c.opens()
				}
				c.asksStill(cut)
			})
		})
	}
}

// asksStill: Claude Code's Notification for the new request comes, and the window settles: the request waits and is in
// flight, so the question shows and the message is refused.
func (c *chained) asksStill(cut bool) {
	c.t.Helper()
	c.r.Advance(2 * time.Second)
	c.lateNotification()
	c.quiet()
	if run := c.run(); run.State != molten.AgentStateWaiting {
		c.t.Fatalf("the new request waits (cut %v): %+v", cut, run)
	}
	if !c.g.RequestInFlight("b1") {
		c.t.Fatal("the new request is in flight")
	}
	c.refuses("a turn that asks after the cancellation", "Now the receipts", InputReasonWaiting)
}
