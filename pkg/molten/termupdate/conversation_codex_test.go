// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// FR-CONV-004 (#3071): the conversation view reads a Codex session, and writes nothing into its terminal. A key is typed only
// where every check of the message path has a real source of truth for the agent, and for Codex the open menu has none (see
// ConversationWrites). Each test below gives the terminal every sign Claude Code's message needs, so that what stops the
// message is the agent and nothing else.

// codexConvTerm is a Codex terminal that would take a message if it were Claude Code's: its hooks report its states, the prompt
// was seen emptied, nothing waits, no request is in flight, no menu is open and the transcript is at rest.
func codexConvTerm() *inputTerm {
	f := convTerm()
	f.procs[1].Name = "codex"
	f.run.Agent = molten.AgentIdCodex
	return f
}

func codexHoldingReport() molten.AgentIntegrationReport {
	r := holdingReport()
	r.Agent = molten.AgentIdCodex
	return r
}

func codexUpdater(f *inputTerm, tweak ...func(env *Env)) *Updater {
	base := func(env *Env) {
		env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return codexHoldingReport(), true }
		env.ConversationRest = restOf(companion.RestAtRest)
	}
	return convUpdater(f, append([]func(env *Env){base}, tweak...)...)
}

func codexSend(u *Updater, req ConversationRequest) ConversationResult {
	if req.BlockId == "" {
		req.BlockId = "b1"
	}
	return u.typeConversation(context.Background(), req)
}

// wantNotYet: nothing was typed, nothing is in the prompt, and the refusal says why and offers the way to the terminal.
func wantNotYet(t *testing.T, name string, f *inputTerm, out ConversationResult) {
	t.Helper()
	if out.Result != InputRefused || out.Reason != InputReasonNotYet || out.Offer != OfferGoto || out.Typed || out.Pasted || out.Submitted {
		t.Errorf("%s: got %+v", name, out)
	}
	if got := typedKeys(f); got != "" {
		t.Errorf("%s: typed %q", name, got)
	}
	if out.MessageText == nil || out.MessageText.Code != "termupdate.conversation.notyet" || out.AgentName != "Codex" {
		t.Errorf("%s: the refusal does not say whose terminal takes the message: %+v", name, out)
	}
}

func TestConversationNeverWritesToCodex(t *testing.T) {
	for _, tc := range []struct {
		name string
		req  ConversationRequest
	}{
		{"a message", ConversationRequest{Text: "Fix the cart total"}},
		{"a message with several lines", ConversationRequest{Text: "first line\nsecond line"}},
		{"a message that names the run it was written for", ConversationRequest{Text: "hello", Agent: "codex", RunStarted: 1_700_000_000_000}},
		{"a command Claude Code has", ConversationRequest{Text: "/compact"}},
		{"a command of Claude Code that opens a menu", ConversationRequest{Text: "/model"}},
		{"a command Codex has, which MoltenTerm does not list", ConversationRequest{Text: "/status"}},
		{"a command with a name that only Codex's skills could have", ConversationRequest{Text: "/review"}},
		{"a message that starts like a mode", ConversationRequest{Text: "!ls"}},
		{"a message that ends with a mention", ConversationRequest{Text: "look at @src/app"}},
		{"a message with the writer's gesture to clear the prompt", ConversationRequest{Text: "hello", ClearConfirmed: true}},
	} {
		f := codexConvTerm()
		wantNotYet(t, tc.name, f, codexSend(codexUpdater(f), tc.req))
	}
}

// A Codex that works is written to by no one, the permission hook or not: the queue a message waits in while Claude Code works
// is Claude Code's, and "the hook was added" does not say that Codex's hook runs (it runs once the developer trusted it).
func TestConversationNeverQueuesAMessageForCodex(t *testing.T) {
	f := codexConvTerm()
	f.run.State = molten.AgentStateWorking
	out := codexSend(codexUpdater(f), ConversationRequest{Text: "and also the footer"})
	wantNotYet(t, "a message while Codex works", f, out)
}

func TestConversationNeverWritesAnImageToCodex(t *testing.T) {
	fx := makeImageFixture()
	fx.f.procs[1].Name = "codex"
	fx.f.run.Agent = molten.AgentIdCodex
	u := fx.updater(func(env *Env) {
		env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return codexHoldingReport(), true }
		env.ConversationRest = restOf(companion.RestAtRest)
	}, fx.agentDraws(firstNew))
	fx.prime()
	out := codexSend(u, ConversationRequest{Text: "what is wrong here?", Images: []string{"img1"}})
	wantNotYet(t, "a message with an image", fx.f, out)
	out = codexSend(u, ConversationRequest{Images: []string{"img1", "img2"}})
	wantNotYet(t, "two images alone", fx.f, out)
}

// Whatever else is true of the terminal, the agent is checked before a key: a Codex whose prompt nobody saw, whose state is
// unknown or whose request is in flight is still told "write in its terminal", never typed into.
func TestConversationCodexRefusalComesBeforeEveryOtherCheck(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setup func(f *inputTerm)
		tweak func(env *Env)
	}{
		{name: "the prompt is not known", setup: func(f *inputTerm) { f.state.Known = false }},
		{name: "the hooks never reported", setup: func(f *inputTerm) { f.run.HookedAt = 0 }},
		{name: "a request is in flight", tweak: func(env *Env) { env.RequestInFlight = func(string) bool { return true } }},
		{name: "a menu is open", setup: func(f *inputTerm) { f.state.Menu = true }},
		{name: "a human's text is in the prompt", setup: func(f *inputTerm) { f.state.Draft, f.state.Foreign = true, true }},
		{name: "the transcript shows a call waiting", tweak: func(env *Env) { env.ConversationRest = restOf(companion.RestPending) }},
		{name: "it waits for an answer", setup: func(f *inputTerm) { f.run.State = molten.AgentStateWaiting }},
	} {
		f := codexConvTerm()
		if tc.setup != nil {
			tc.setup(f)
		}
		var tweaks []func(*Env)
		if tc.tweak != nil {
			tweaks = append(tweaks, tc.tweak)
		}
		wantNotYet(t, tc.name, f, codexSend(codexUpdater(f, tweaks...), ConversationRequest{Text: "hello"}))
	}
}

// What it does for Claude Code stays as it was: the same terminal, with Claude Code's name, is typed into.
func TestConversationStillWritesToClaudeCodeWhereCodexIsRefused(t *testing.T) {
	f := convTerm()
	out := convSend(convUpdater(f), "Fix the cart total")
	if out.Result != InputSent || !out.Submitted || typedKeys(f) != pasteStart+"Fix the cart total"+pasteEnd+"|\r" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// The table that decides and the matrix that tells the window (the field is read-only for an agent whose conversationwrite cell
// is none) say the same, for every agent the matrix knows. An agent added to the table without its cell, or the other way
// round, fails here.
func TestTheWritingTableAgreesWithTheMatrix(t *testing.T) {
	matrix := agentcontinuity.Default().Matrix()
	for _, row := range matrix.Agents {
		cell := row.Features[agentcontinuity.FeatConversationWrite]
		celled := cell.Level == agentcontinuity.LevelNative || cell.Level == agentcontinuity.LevelAdapted
		writes, queues := ConversationWrites(row.Id)
		if writes != celled {
			t.Errorf("%s: the table says writes=%v, the matrix says %s", row.Id, writes, cell.Level)
		}
		if queues && !writes {
			t.Errorf("%s queues the messages of an agent it does not write to", row.Id)
		}
		read := row.Features[agentcontinuity.FeatConversation]
		if writes && read.Level != agentcontinuity.LevelNative && read.Level != agentcontinuity.LevelAdapted {
			t.Errorf("%s is written to from a view that does not read its session", row.Id)
		}
	}
	if writes, _ := ConversationWrites(molten.AgentIdCodex); writes {
		t.Error("Codex is written to: every check of the message path needs a source of truth for its terminal first")
	}
	if writes, queues := ConversationWrites(molten.AgentIdClaude); !writes || !queues {
		t.Error("Claude Code is no longer written to as it was")
	}
	if writes, _ := ConversationWrites(""); writes {
		t.Error("no agent is written to")
	}
}

// The words of the refusal exist in both languages (the window gives them back to the writer).
func TestTheNotYetRefusalHasItsWords(t *testing.T) {
	f := codexConvTerm()
	out := codexSend(codexUpdater(f), ConversationRequest{Text: "hello"})
	if !strings.Contains(out.Message, "Codex") || !strings.Contains(out.Message, "terminal") || !strings.Contains(out.Message, "Nothing was typed") {
		t.Errorf("the message: %q", out.Message)
	}
	if out.MessageText == nil || out.MessageText.Vars["agent"] != "Codex" {
		t.Errorf("the code carries the agent's name: %+v", out.MessageText)
	}
}
