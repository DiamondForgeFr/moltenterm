// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/keepawake"
)

// The real trial of #3102's sixth round (findings-3097-7): a permission allowed in the view, then a message while the same
// turn goes on, which waits for the turn's end since the fifth review (findings-3097-9). And the fourth review
// (findings-3097-8): the signs the input watch notes after a cancellation are compared with its end, not with the hook before
// it. Through the whole chain, as in conversationcancel_test.go.

// callsTool: the turn calls a tool that needs a permission; its record is written.
func (c *chained) callsTool(id string) {
	c.write(`"type":"assistant","uuid":"a-` + id + `","message":{"id":"msg-` + id + `","role":"assistant","content":[{"type":"tool_use","id":"` + id + `","name":"Bash","input":{"command":"make test"}}]}`)
}

// holds: the permission hook's first call notes the request, a window holds it, so the agent's hook says it works, and the
// agent draws its dialog. It gives the request's number.
func (c *chained) holds(footer string) int64 {
	seq := c.g.BeginRequest(keepawake.PermissionRequest{BlockId: "b1"})
	c.hook(molten.AgentStateWorking)
	c.out(footer)
	return seq
}

// allowed: the developer allows the request in the view: the allow goes back to the hook, the agent runs the call, its
// PostToolUse hook reports, and it writes the call's result.
func (c *chained) allowed(seq int64, id string) {
	c.g.DecideRequest("b1", seq, keepawake.PermissionAllow)
	c.hook(molten.AgentStateWorking)
	c.runsOn(id)
}

// runsOn: the call's result is written, and the agent goes on with its turn: it draws its work and its prompt, cut.
func (c *chained) runsOn(id string) {
	c.write(`"type":"user","uuid":"r-` + id + `","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"` + id + `","content":"ok"}]}`)
	c.out("\x1b[12;1H⏺ Bash(make test)")
	c.out(jPromptCut)
}

// waitsForTheTurn sends a message from the view and expects it refused by the dialog's footer while the agent works: the
// message waits for the end of the turn (termupdate.conversation.menuworking), with nothing typed.
func (c *chained) waitsForTheTurn(what string) {
	c.t.Helper()
	c.f.lock.Lock()
	c.f.input = nil
	c.f.lock.Unlock()
	out := convSend(c.u, "Now the receipts")
	if out.Result == InputSent || out.Reason != InputReasonWorking || out.MessageText == nil ||
		out.MessageText.Code != "termupdate.conversation.menuworking" || typedKeys(c.f) != "" {
		c.t.Fatalf("%s: got %s %s %+v, typed %q (run %+v, prompt %+v)", what, out.Result, out.Reason, out.MessageText, typedKeys(c.f), c.run(), c.w.state("b1"))
	}
}

// The trial, after the fifth review (findings-3097-9): allowed 1.5 s after the call, the result written 1 s after, the message
// 1 s after that while the agent works. The screen cannot tie the footer it saw to the request the gate answered, so the
// message waits for the end of the turn, and is sent once the turn ended.
func TestChainedAPermissionAllowedInTheViewThenAMessage(t *testing.T) {
	t.Parallel()
	c := chainedTerm(t)
	c.started()
	c.callsTool("toolu_1")
	seq := c.holds(jPermWhole)
	c.r.Advance(1500 * time.Millisecond)
	c.allowed(seq, "toolu_1")
	c.r.Advance(time.Second)
	if run := c.run(); run.State != molten.AgentStateWorking {
		t.Fatalf("the turn goes on: %+v", run)
	}
	c.waitsForTheTurn("a message while the turn goes on after an allow in the view")
	c.out("\x1b[12;1H⏺ The tests pass.")
	c.hook(molten.AgentStateDone)
	c.out(jPromptCut)
	c.sendsAlone("a message once the turn ended", "Now the receipts")
}

// A dialog that runs no hook (an MCP server's question) whose footer shows 1 s before the request the gate answers, while it
// is in flight, or after its decision, and one with a later automatic allow of another request: while the agent works, each
// waits for the end of the turn (the rule that tied a footer to the gate's answer by time was removed).
func TestChainedADialogWithNoHookAroundAnAllow(t *testing.T) {
	t.Parallel()
	for _, when := range []string{"1 s before the request", "while it is in flight", "after its decision", "with a later automatic allow"} {
		t.Run(when, func(t *testing.T) {
			t.Parallel()
			c := chainedTerm(t)
			c.started()
			c.hook(molten.AgentStateWorking)
			if when == "1 s before the request" {
				c.out(jDialogWhole)
				c.r.Advance(time.Second)
			}
			c.callsTool("toolu_1")
			seq := c.holds(jPermWhole)
			if when == "while it is in flight" {
				c.r.Advance(500 * time.Millisecond)
				c.out(jDialogWhole)
			}
			c.r.Advance(time.Second)
			c.g.DecideRequest("b1", seq, keepawake.PermissionAllow)
			c.hook(molten.AgentStateWorking)
			if when == "after its decision" || when == "with a later automatic allow" {
				c.out(jDialogWhole)
			}
			c.runsOn("toolu_1")
			if when == "with a later automatic allow" {
				c.callsTool("toolu_2")
				c.g.DecideRequest("b1", c.g.BeginRequest(keepawake.PermissionRequest{BlockId: "b1"}), keepawake.PermissionAllow)
				c.hook(molten.AgentStateWorking)
				c.runsOn("toolu_2")
			}
			c.r.Advance(time.Second)
			c.waitsForTheTurn("a dialog with no hook, " + when)
		})
	}
}

// Check 6, before the footer is read: a question of the same turn still open, held or handed back to the terminal, is a
// request in flight, refused.
func TestChainedAnAllowWithAParallelQuestionStillOpen(t *testing.T) {
	t.Parallel()
	c := chainedTerm(t)
	c.started()
	c.holds(jDialogWhole)
	c.callsTool("toolu_1")
	seq := c.holds(jPermWhole)
	c.r.Advance(1500 * time.Millisecond)
	c.allowed(seq, "toolu_1")
	c.r.Advance(time.Second)
	c.refuses("a question still open", "Now the receipts", InputReasonRequestPending)
}

// Check 6, before the footer is read: a sub-agent's dialog open when the main session's request is allowed is a request in
// flight, refused.
func TestChainedAnAllowWithASubagentsDialogOpen(t *testing.T) {
	t.Parallel()
	c := chainedTerm(t)
	c.started()
	c.callsTool("toolu_1")
	seq := c.holds(jPermWhole)
	c.g.BeginRequest(keepawake.PermissionRequest{BlockId: "b1"})
	c.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, WaitFor: "sub-7", Message: "Claude needs your permission to use Read"})
	c.r.Advance(1500 * time.Millisecond)
	c.allowed(seq, "toolu_1")
	c.r.Advance(time.Second)
	c.refuses("a sub-agent's dialog open", "Now the receipts", InputReasonRequestPending)
}

// The working check, before the footer is read: with the permission hook not active, a message while the agent works is
// refused, as before.
func TestChainedAnAllowWithThePermissionHookNotActive(t *testing.T) {
	t.Parallel()
	c := chainedTerm(t)
	c.u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return molten.AgentIntegrationReport{}, false }
	c.started()
	c.callsTool("toolu_1")
	seq := c.holds(jPermWhole)
	c.r.Advance(1500 * time.Millisecond)
	c.allowed(seq, "toolu_1")
	c.r.Advance(time.Second)
	c.refuses("the permission hook not active", "Now the receipts", InputReasonWorking)
}

// Points 1 and 2 of findings-3097-8, and 3 through them: after a cancellation, what the watch notes is compared with the
// cancellation's end, not with the hook before it.

// A turn that starts by itself right after the cancellation and draws a dialog that runs no hook: refused.
func TestChainedADialogWithNoHookRightAfterACancellation(t *testing.T) {
	t.Parallel()
	forBothRedraws(t, func(t *testing.T, cut bool) {
		c := chainedTerm(t)
		c.started()
		c.askPermission("toolu_1")
		c.r.Advance(time.Second)
		c.cancels("\x1b", "toolu_1", cut)
		c.r.Advance(5 * time.Second)
		c.lateNotification()
		c.quiet()
		c.out(jDialogWhole)
		c.r.Advance(time.Second)
		c.refuses("a dialog with no hook after a cancellation", "Now the receipts", InputReasonMenuOpen)
	})
}

// Point 4: a request that began after the interruption was written and before the states read it is the next turn's: the
// cancellation ends the turn at the interruption's own date, so that request stays in flight and the message is refused.
func TestChainedARequestBetweenTheInterruptionAndItsRead(t *testing.T) {
	t.Parallel()
	c := chainedTerm(t)
	c.started()
	c.askPermission("toolu_1")
	c.r.Advance(time.Second)
	c.key("\x1b")
	c.out("\x1b[12;1H⎿ Interrupted · What should Claude do instead?")
	c.redraws(true)
	c.write(
		`"type":"user","uuid":"r-toolu_1","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","is_error":true,"content":"The user doesn't want to proceed with this tool use."}]}`,
		`"type":"user","uuid":"i-toolu_1","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}`,
	)
	c.r.Advance(200 * time.Millisecond)
	c.g.BeginRequest(keepawake.PermissionRequest{BlockId: "b1"})
	c.r.Advance(time.Second)
	run := c.run()
	if run.State != molten.AgentStateIdle || run.EndedAt == 0 || run.EndedAt >= c.r.Now().UnixMilli()-time.Second.Milliseconds() {
		t.Fatalf("the turn ends at the interruption's date: %+v", run)
	}
	if !c.g.RequestInFlight("b1") {
		t.Fatal("the request that began after the interruption ended with it")
	}
	c.refuses("a request after the interruption", "Now the receipts", InputReasonRequestPending)
}

// A message the developer typed in the terminal after a cancellation, stopped with Escape before its UserPromptSubmit hook:
// the agent may have put it back, a person's, so it is refused and never cleared.
func TestChainedEscapeBeforeTheHookAfterACancellation(t *testing.T) {
	t.Parallel()
	forBothRedraws(t, func(t *testing.T, cut bool) {
		c := chainedTerm(t)
		c.started()
		c.askPermission("toolu_1")
		c.r.Advance(time.Second)
		c.cancels("\x1b", "toolu_1", cut)
		c.r.Advance(5 * time.Second)
		c.lateNotification()
		c.quiet()
		c.key("Use the short suite")
		c.key("\r")
		c.write(`"type":"user","uuid":"u3","message":{"role":"user","content":"Use the short suite"}`)
		c.key("\x1b")
		c.redraws(cut)
		c.quiet()
		if st := c.w.state("b1"); !st.Restored || !st.RestoredForeign {
			t.Fatalf("the stopped message: %+v (run %+v, rest %s)", st, c.run(), c.u.rest("b1"))
		}
		c.refuses("a person's message put back after a cancellation", "Now the receipts", InputReasonHumanDraft)
		out := c.u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "claude", Text: "Now the receipts", ClearConfirmed: true})
		if out.Result == InputSent || typedKeys(c.f) != "" {
			t.Fatalf("cleared with the writer's gesture: got %s %s, typed %q", out.Result, out.Reason, typedKeys(c.f))
		}
	})
}
