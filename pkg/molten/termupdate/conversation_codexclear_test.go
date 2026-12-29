// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// The view writes to no Codex yet (ConversationWrites). These tests open it, as the step that will allow it does, to hold its
// message and its "Clear and send" to what every other caller obeys with Codex (#3152): no Ctrl+C on a composer that may be
// empty, no key into its start-up questions, no key once it left the foreground.

// opened makes the view write to the agent of q, with every check of the message path met: only its prompt decides.
func (q *quitTerm) opened() *quitTerm {
	env := &q.u.env
	env.ConversationWrites = func(string) (bool, bool) { return true, true }
	env.PermissionHookRan = func(string) bool { return true }
	env.RequestInFlight = func(string) bool { return false }
	env.RequestsFollowed = func() bool { return true }
	env.Integration = func(string) (molten.AgentIntegrationReport, bool) {
		r := holdingReport()
		r.Agent = q.sim.agent
		return r, true
	}
	env.Repository = func(string) string { return "/work" }
	env.ConversationRest = restOf(companion.RestAtRest)
	env.AgentRun = func(string) (molten.AgentRunInfo, bool) { return *q.run, true }
	q.run.StateByHook = true
	if q.run.HookedAt == 0 {
		q.run.HookedAt = q.run.Started + 1
	}
	return q
}

func (q *quitTerm) converse(text string, clear bool) ConversationResult {
	return codexSend(q.u, ConversationRequest{Agent: q.sim.agent, Text: text, ClearConfirmed: clear})
}

// A prompt nobody knows is refused with the words every caller gives, and never with an offer to clear that could only fail.
func TestTheConversationNeverClearsACodexPromptNobodyKnows(t *testing.T) {
	for _, tc := range codexPrompts {
		for _, clear := range []bool{false, true} {
			q := makeQuitTerm(t, molten.AgentIdCodex).opened()
			tc.setup(q)
			q.sim.text, q.sim.shell = tc.holds, false
			before := len(q.sim.submitted)
			out := q.converse("hello", clear)
			if out.Result != InputRefused || out.Reason != InputReasonClearUnsafe || out.Offer != "" {
				t.Errorf("%s, clear %v: %+v", tc.name, clear, out)
			}
			if len(q.f.input) != 0 || q.gone || q.sim.text != tc.holds || len(q.sim.submitted) != before {
				t.Errorf("%s, clear %v: typed %q, composer %q", tc.name, clear, q.f.input, q.sim.text)
			}
		}
	}
}

func TestTheConversationNeverAnswersTheQuestionsOfAStartingCodex(t *testing.T) {
	for _, keys := range [][]string{nil, {"\r"}, {"2"}} {
		for _, clear := range []bool{false, true} {
			q, accepted := startupQuestions(t, false, keys...)
			q.opened()
			q.run.HookedAt = 0
			out := q.converse("hello", clear)
			if *accepted || len(q.f.input) != 0 || out.MessageText == nil || out.MessageText.Code != "termupdate.line.mayask" {
				t.Errorf("%q, clear %v: accepted %v, %+v, typed %q", keys, clear, *accepted, out, q.f.input)
			}
		}
	}
}

// A message after a normal turn is sent as it is. What an earlier message left is emptied whole, by a Ctrl+C that never
// finds the composer empty.
func TestTheConversationWritesToACodexPromptItKnows(t *testing.T) {
	q := makeQuitTerm(t, molten.AgentIdCodex).opened()
	q.human("done\r")
	if out := q.converse("hello", false); out.Result != InputSent || q.lastSubmitted(t) != (simLine{text: "hello"}) || slices.Contains(q.f.input, "\x03") {
		t.Fatalf("%+v, typed %q", out, q.f.input)
	}
	left := pasteStart + "left\nover" + pasteEnd
	for _, stays := range []bool{true, false} {
		q = makeQuitTerm(t, molten.AgentIdCodex).opened()
		q.human("done\r")
		q.w.expectOwn("b1", []byte(left))
		q.human(left)
		if !stays {
			q.sim.text = ""
		}
		out := q.converse("hello", false)
		if out.Result != InputSent || q.emptyCtrlC || q.gone || q.lastSubmitted(t) != (simLine{text: "hello"}) {
			t.Errorf("a leftover, still there %v: %+v, typed %q", stays, out, q.f.input)
		}
	}
}

// Codex's shell mode has no key that leaves it before a paste: the message waits for the writer's clear, which is offered
// because it can be done here, and the text never runs as a command.
func TestTheConversationLeavesCodexsShellModeOnlyByItsClear(t *testing.T) {
	q := makeQuitTerm(t, molten.AgentIdCodex).opened()
	q.human("done\r")
	q.human("!")
	q.human("\x15")
	out := q.converse("hello", false)
	if out.Reason != InputReasonShellMode || out.Offer != OfferClear || len(q.f.input) != 0 {
		t.Fatalf("%+v, typed %q", out, q.f.input)
	}
	out = q.converse("hello", true)
	if out.Result != InputSent || q.emptyCtrlC || q.lastSubmitted(t) != (simLine{text: "hello"}) {
		t.Fatalf("the clear: %+v, typed %q, submitted %+v", out, q.f.input, q.sim.submitted)
	}
}

// The foreground is read again before every key of the view too: an agent that leaves after any of them gets nothing more,
// and the shell gets none of the message.
func TestNothingOfTheConversationReachesTheShellWhenTheAgentLeaves(t *testing.T) {
	text := pasteStart + "rm -r build" + pasteEnd
	for agent, keys := range map[string][]string{
		molten.AgentIdClaude: {"\x03", keyBackspace, text},
		molten.AgentIdCodex:  {pasteStart + " " + pasteEnd, "\x03", text},
	} {
		for _, after := range keys {
			q := makeQuitTerm(t, agent).opened()
			q.human("done\r")
			left := pasteStart + "!left" + pasteEnd
			q.w.expectOwn("b1", []byte(left))
			q.human(left)
			q.leaveAfter = after
			out := q.converse("rm -r build", false)
			if !q.gone || len(q.toShell) != 0 || out.Result != InputRefused {
				t.Errorf("%s, after %q: %+v, typed %q, to the shell %q", agent, after, out, q.f.input, q.toShell)
			}
		}
	}
}

// An image Codex does not take is emptied by the same rule: a Ctrl+C that never finds the composer empty.
func TestAnImageCodexDoesNotTakeIsEmptiedByItsOwnKeys(t *testing.T) {
	fx := makeImageFixture()
	fx.f.procs[1].Name = "codex"
	fx.f.run.Agent = molten.AgentIdCodex
	fx.f.run.HookedAt = fx.f.run.PidStartMs + 1
	u := fx.updater(func(env *Env) {
		env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return codexHoldingReport(), true }
		env.ConversationRest = restOf(companion.RestAtRest)
		env.ConversationWrites = func(string) (bool, bool) { return true, true }
	}, fx.live(), fx.agentEchoes())
	fx.prime()
	out := codexSend(u, ConversationRequest{Text: "what is wrong here?", Images: []string{"img1"}})
	if out.Reason != InputReasonImageMissing || !strings.HasSuffix(typedKeys(fx.f), "|"+pasteStart+" "+pasteEnd+"|\x03") {
		t.Fatalf("%+v, typed %q", out, typedKeys(fx.f))
	}
}
