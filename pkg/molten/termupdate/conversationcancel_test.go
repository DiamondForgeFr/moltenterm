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
	c.g = keepawake.MakeGate(keepawake.GateEnv{Now: j.r.Now, AgentRun: j.r.Run, Open: j.r.SetOpenRequests})
	j.u.env.RequestInFlight = c.g.RequestInFlight
	j.u.env.RequestsFollowed = func() bool { return true }
	j.u.env.ConversationRest = func(string) string { return companion.TranscriptLookOf(adapter, c.path).Rest }
	j.u.env.TranscriptLook = func(string) companion.TranscriptLook { return companion.TranscriptLookOf(adapter, c.path) }
	return c
}

// write appends records to the transcript, dated now.
func (c *chained) write(records ...string) {
	c.t.Helper()
	c.tick()
	c.writeDated(c.r.Now(), records...)
}

func (c *chained) writeDated(date time.Time, records ...string) {
	c.t.Helper()
	at := date.UTC().Format("2006-01-02T15:04:05.000Z")
	f, err := os.OpenFile(c.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		c.t.Fatal(err)
	}
	defer f.Close()
	for _, rec := range records {
		line := `{` + rec + `,"sessionId":"` + cancelSession + `","timestamp":"` + at + `"}` + "\n"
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
	c.g.BeginRequest(keepawake.PermissionRequest{BlockId: "b1"})
	c.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, Transcript: c.path, Opened: true})
	c.g.SettleBlock("b1")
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

// #3250: a tool that ran beside the dialog ends, so the pane says working, and the developer presses Escape in the dialog. The
// message waits while nothing says that the dialog closed, and is sent once the transcript does, with or without /clear.
func TestChainedAnEscapeAfterAToolBesideTheDialog(t *testing.T) {
	t.Parallel()
	for _, question := range []bool{false, true} {
		for _, clear := range []bool{false, true} {
			t.Run(fmt.Sprintf("question %v, clear %v", question, clear), func(t *testing.T) {
				t.Parallel()
				forBothRedraws(t, func(t *testing.T, cut bool) {
					c := chainedTerm(t)
					c.started()
					if question {
						// The call of an open question is not in the transcript yet.
						c.write(`"type":"assistant","uuid":"a-0","message":{"id":"msg-0","role":"assistant","content":[{"type":"text","text":"One thing first."}]}`)
						c.opens()
					} else {
						c.askPermission("toolu_1")
					}
					c.r.Advance(time.Second)
					c.hook(molten.AgentStateWorking)
					c.r.Advance(time.Second)
					if !c.g.RequestInFlight("b1") {
						t.Fatal("the dialog is still open")
					}
					c.cancels("\x1b", "toolu_1", cut)
					if c.g.RequestInFlight("b1") {
						t.Fatal("the request is still in flight")
					}
					c.quiet()
					if clear {
						c.key("/clear")
						c.key("\r")
						c.report(molten.AgentStateRequest{State: molten.AgentStateIdle, Start: true, SessionId: "s2"})
						c.redraws(cut)
						c.quiet()
					}
					if run := c.run(); run.State != molten.AgentStateIdle {
						t.Fatalf("the cancellation: %+v", run)
					}
					if clear {
						c.sendsAlone("after Escape and /clear", "Now the receipts")
						return
					}
					c.sendsAfterAStop("after Escape", "Now the receipts")
				})
			})
		}
	}
}

// #3250, the real trial: Escape in the dialog, and a hook of the interrupted turn reports after the record was written, or read.
// said: when the permission hook's report that the agent waits comes.
func TestChainedALateHookAfterAnEscape(t *testing.T) {
	t.Parallel()
	for _, said := range []string{"before", "never", "last"} {
		for _, read := range []bool{false, true} {
			t.Run(fmt.Sprintf("wait said %s, read before %v", said, read), func(t *testing.T) {
				t.Parallel()
				forBothRedraws(t, func(t *testing.T, cut bool) {
					c := chainedTerm(t)
					c.joined.started(false)
					c.write(`"type":"user","uuid":"u1","message":{"role":"user","content":"Push the release"}`)
					c.report(molten.AgentStateRequest{State: molten.AgentStateWorking, Transcript: c.path, SessionId: cancelSession})
					c.write(`"type":"assistant","uuid":"a-1","message":{"id":"msg-1","role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"make push"}}]}`)
					c.g.BeginRequest(keepawake.PermissionRequest{BlockId: "b1", Agent: "claude", ToolCall: "call-1"})
					waits := func() {
						c.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, Transcript: c.path, Opened: true})
					}
					if said == "before" {
						waits()
					}
					c.out(jPermWhole)
					c.r.Advance(time.Second)
					refusal := InputReasonRequestPending
					if said == "before" {
						refusal = InputReasonWaiting
					}
					c.refuses("the dialog is open", "Now the receipts", refusal)
					c.key("\x1b")
					c.out("\x1b[12;1H⎿ Interrupted · What should Claude do instead?")
					c.redraws(cut)
					c.write(
						`"type":"user","uuid":"r-1","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","is_error":true,"content":"The user doesn't want to proceed with this tool use."}]},"toolDenialKind":"user-rejected","toolDenialByPerson":true,"toolDenialBeforeRun":true`,
						`"type":"user","uuid":"i-1","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]},"rowSource":"harness"`,
					)
					if read {
						c.r.Advance(time.Second)
					}
					c.report(molten.AgentStateRequest{State: molten.AgentStateWorking, Transcript: c.path, SessionId: cancelSession, ToolCall: "call-2"})
					if said == "last" {
						waits()
					}
					c.r.Advance(3 * time.Second)
					c.g.SettleBlock("b1")
					if run := c.run(); run.State != molten.AgentStateIdle || c.g.RequestInFlight("b1") {
						t.Fatalf("in flight %v, the run %+v", c.g.RequestInFlight("b1"), run)
					}
					if said == "before" {
						c.sendsAlone("after Escape", "Now the receipts")
						return
					}
					c.sendsAfterAStop("after Escape", "Now the receipts")
				})
			})
		}
	}
}

// #3250: an interruption dated ahead of the clock ends no dialog drawn after it, even once that date has passed: no message is
// typed in it. gated: the request is the gate's; otherwise only its footer on the screen tells of it.
func TestChainedAnInterruptionDatedAhead(t *testing.T) {
	t.Parallel()
	for _, gated := range []bool{false, true} {
		t.Run(fmt.Sprintf("gated %v", gated), func(t *testing.T) {
			t.Parallel()
			forBothRedraws(t, func(t *testing.T, cut bool) {
				c := chainedTerm(t)
				c.started()
				c.askPermission("toolu_1")
				c.r.Advance(time.Second)
				c.key("\x1b")
				c.redraws(cut)
				c.writeDated(c.r.Now().Add(time.Minute), `"type":"user","uuid":"i-1","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}`)
				c.r.Advance(time.Second)
				c.key("Check the receipts")
				c.key("\r")
				c.write(`"type":"user","uuid":"u2","message":{"role":"user","content":"Check the receipts"}`)
				c.report(molten.AgentStateRequest{State: molten.AgentStateWorking, Transcript: c.path, SessionId: cancelSession})
				if gated {
					c.askPermission("toolu_2")
				} else {
					c.report(molten.AgentStateRequest{State: molten.AgentStateDone, Transcript: c.path, SessionId: cancelSession})
					c.g.SettleBlock("b1")
					c.out(jPermWhole)
				}
				for range 3 {
					if gated && !c.g.RequestInFlight("b1") {
						t.Fatal("the new request is in flight")
					}
					reason := InputReasonMenuOpen
					if gated {
						reason = InputReasonWaiting
					}
					c.refuses("with the new dialog open", "Now the receipts", reason)
					c.r.Advance(time.Minute)
					c.g.SettleBlock("b1")
				}
			})
		})
	}
}

// #3250: Escape on a request, then a turn that starts by itself asks before the interruption is read. The Escape answered the
// first request: a tool that ends beside the second dialog does not confirm it as an answer to that one.
func TestChainedASecondDialogBeforeTheRead(t *testing.T) {
	t.Parallel()
	for _, escapes := range []int{1, 2} {
		t.Run(fmt.Sprintf("%d Escape", escapes), func(t *testing.T) {
			t.Parallel()
			forBothRedraws(t, func(t *testing.T, cut bool) {
				c := chainedTerm(t)
				c.started()
				c.askPermission("toolu_1")
				c.r.Advance(time.Second)
				c.key("\x1b")
				c.redraws(cut)
				c.write(`"type":"user","uuid":"i-1","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}`)
				for range escapes - 1 {
					c.tick()
					c.key("\x1b")
				}
				c.write(`"type":"user","uuid":"u2","message":{"role":"user","content":"<task-notification><task-id>bdemo1</task-id><status>completed</status></task-notification>"}`)
				// Not c.report, which lets the states read the transcript.
				c.tick()
				c.g.BeginRequest(keepawake.PermissionRequest{BlockId: "b1", Agent: "claude", ToolCall: "call-2"})
				if err := c.r.Report(molten.AgentStateRequest{BlockId: "b1", Agent: "claude", State: molten.AgentStateWaiting, Transcript: c.path, Opened: true}); err != nil {
					t.Fatal(err)
				}
				c.out(jPermWhole)
				c.r.Advance(time.Second)
				c.g.SettleBlock("b1")
				c.report(molten.AgentStateRequest{State: molten.AgentStateWorking, Transcript: c.path, SessionId: cancelSession, ToolCall: "call-3"})
				c.g.SettleBlock("b1")
				if !c.g.RequestInFlight("b1") {
					t.Fatal("the second request is in flight")
				}
				c.refuses("with the second dialog open", "Now the receipts", InputReasonRequestPending)
			})
		})
	}
}

// A footer on the screen, and a record dated ahead: nothing tells that it came after the footer.
func TestJoinedARecordDatedAheadEndsNoDialog(t *testing.T) {
	t.Parallel()
	for what, writes := range map[string]func(j *joined, at int64){
		"the end of a dialog": func(j *joined, at int64) { j.endsAt(companion.RestAtRest, at) },
		"a result":            func(j *joined, at int64) { j.resultAt(companion.RestAtRest, at) },
	} {
		t.Run(what, func(t *testing.T) {
			t.Parallel()
			j := joinedTerm(t)
			j.started(false)
			j.hook(molten.AgentStateWorking)
			j.hook(molten.AgentStateDone)
			j.out(jDialogWhole)
			writes(j, j.r.Now().Add(time.Minute).UnixMilli())
			j.refuses(what, "Now the receipts", InputReasonMenuOpen)
		})
	}
}

func TestChainedAnEscapeNothingConfirms(t *testing.T) {
	t.Parallel()
	c := chainedTerm(t)
	c.started()
	c.opens()
	c.r.Advance(time.Second)
	c.hook(molten.AgentStateWorking)
	c.key("\x1b")
	c.quiet()
	if run := c.run(); run.State != molten.AgentStateIdle {
		t.Fatalf("the pane went quiet: %+v", run)
	}
	c.refuses("nothing says that the dialog closed", "Now the receipts", InputReasonRequestPending)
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
