// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// What MoltenTerm types after a person stopped a turn (#3097), on the simulated prompt of each agent. Claude Code may put
// the turn's message back in its prompt; Codex (rust-v0.180.0, tui/src/chatwidget/input_restore.rs) puts back only what was
// queued or steered during the turn, so its composer is empty, where Ctrl+C quits it; Kimi Code is not known.

// stoppedTurn: a person's message submitted at an idle prompt, then stopped with key. hooked: the agent's hook said it works
// before the stop. putBack: what the agent leaves in its prompt after it; rest: what its transcript shows.
type stoppedTurn struct {
	agent   string
	key     string
	hooked  bool
	putBack string
	rest    string
}

func (s stoppedTurn) play(t *testing.T) *shellTerm {
	t.Helper()
	st := makeShellTerm(t, s.agent)
	st.u.env.ConversationRest = restOf(s.rest)
	st.human("fix the title\r")
	if s.hooked {
		st.run.State, st.run.StateByHook = molten.AgentStateWorking, true
		st.run.HookedAt++
	}
	st.human(s.key)
	st.run.State, st.run.StateByHook = molten.AgentStateIdle, false
	st.sim.text = s.putBack
	st.sim.submitted = nil
	st.sim.quitsOnCtrlC = s.agent == molten.AgentIdCodex
	st.f.input = nil
	return st
}

func (st *shellTerm) typed() string {
	return strings.Join(st.f.input, "|")
}

func (st *shellTerm) command(action string, confirmed bool) AgentInputResult {
	return st.u.AgentInput(context.Background(), AgentInputRequest{BlockId: "b1", Agent: st.run.Agent, Action: action, ConfirmedDraft: confirmed})
}

var allRests = []string{companion.RestUnanswered, companion.RestUnknown, companion.RestNone, companion.RestTurn, companion.RestAtRest}

// Finding 1 of the review of the rebased #3102: a panel command or a restart after a stopped Codex turn never quits Codex
// with Ctrl+C on its empty composer, whose next keys the shell would run.
func TestACommandAfterAStoppedCodexTurnNeverQuitsIt(t *testing.T) {
	for _, rest := range allRests {
		for _, hooked := range []bool{true, false} {
			stop := stoppedTurn{agent: molten.AgentIdCodex, key: "\x1b", hooked: hooked, rest: rest}
			for action, text := range map[string]string{agentcontinuity.ActionNew: "/new", agentcontinuity.ActionCompact: "/compact"} {
				st := stop.play(t)
				out := st.command(action, false)
				if out.Result != InputSent || st.sim.quit || st.typed() != keyClearLine+"|"+text+"|\r" {
					t.Errorf("%s, hooked %v, %s: %+v, quit %v, typed %q", rest, hooked, text, out, st.sim.quit, st.f.input)
				}
			}
			st := stop.play(t)
			st.u.StopAgent("b1", agentcontinuity.Find(molten.AgentIdCodex), molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: 200, StartMs: 4000}, 100)
			if st.sim.quit || st.typed() != keyEscape+"|"+keyClearLine+"|/exit|\r" {
				t.Errorf("%s, hooked %v, the exit: quit %v, typed %q", rest, hooked, st.sim.quit, st.f.input)
			}
		}
	}
}

// Findings 1 and 5: Claude Code and Kimi Code get the keys of an empty prompt once their transcript shows an answer to the
// stopped turn. While it does not, a command waits for the consent, then the whole message put back goes, its lines and its
// shell mode included.
func TestACommandAfterAStoppedTurnFollowsTheTranscript(t *testing.T) {
	for _, key := range []string{"\x1b", "\x03"} {
		for _, hooked := range []bool{true, false} {
			for agent, action := range map[string]string{molten.AgentIdClaude: agentcontinuity.ActionClear, molten.AgentIdKimi: agentcontinuity.ActionCompact} {
				stop := stoppedTurn{agent: agent, key: key, hooked: hooked, rest: companion.RestTurn}
				st := stop.play(t)
				if out := st.command(action, false); out.Result != InputSent || st.f.input[0] != keyClearLine {
					t.Errorf("%s, %q, hooked %v, answered: %+v, typed %q", agent, key, hooked, out, st.f.input)
				}
				stop.rest, stop.putBack = companion.RestUnanswered, "fix the title"
				st = stop.play(t)
				if out := st.command(action, false); out.Reason != InputReasonDraft || len(st.f.input) != 0 {
					t.Errorf("%s, %q, hooked %v, put back: %+v, typed %q", agent, key, hooked, out, st.f.input)
				}
			}
			st := stoppedTurn{agent: molten.AgentIdClaude, key: key, hooked: hooked, putBack: "one\ntwo", rest: companion.RestUnanswered}.play(t)
			st.sim.shell = true
			out := st.command(agentcontinuity.ActionClear, true)
			if got := st.lastSubmitted(t); out.Result != InputSent || got.shell || got.text != "/clear" {
				t.Errorf("claude, %q, hooked %v, confirmed: %+v, submitted %+v, typed %q", key, hooked, out, got, st.f.input)
			}
		}
	}
}

// Finding 2: a stopped Codex turn puts nothing back and changes no mode, so Codex takes the next message, with Enter.
func TestCodexTakesAMessageAfterAStoppedTurn(t *testing.T) {
	for _, rest := range allRests {
		for _, key := range []string{"\x1b", "\x03"} {
			for _, hooked := range []bool{true, false} {
				for _, path := range submitPaths {
					st := stoppedTurn{agent: molten.AgentIdCodex, key: key, hooked: hooked, rest: rest}.play(t)
					out := path.send(st, "hello")
					if !out.Submitted || st.typed() != pasteStart+"hello"+pasteEnd+"|\r" {
						t.Errorf("%s, %q, hooked %v, %s: %+v, typed %q", rest, key, hooked, path.name, out, st.f.input)
					}
				}
			}
		}
	}
}

// Finding 3: a person's message the agent put back is their draft: no character of it is erased and it is never submitted by
// a hand-off, a message line or Brokk's message. Kimi Code is not known to put one back, so it is treated the same.
func TestAMessagePutBackIsADraftForEveryLine(t *testing.T) {
	const message = "fix the title"
	t.Cleanup(func() { setRunningUpdater(nil) })
	for _, agent := range []string{molten.AgentIdClaude, molten.AgentIdKimi} {
		for _, rest := range []string{companion.RestUnanswered, companion.RestUnknown, companion.RestNone} {
			for _, key := range []string{"\x1b", "\x03"} {
				for _, hooked := range []bool{true, false} {
					stop := stoppedTurn{agent: agent, key: key, hooked: hooked, putBack: message, rest: rest}
					for _, path := range submitPaths {
						st := stop.play(t)
						out := path.send(st, "hello")
						if out.Submitted || len(st.sim.submitted) != 0 || !strings.HasPrefix(st.sim.text, message) || slices.Contains(st.f.input, keyBackspace) {
							t.Errorf("%s, %s, %q, hooked %v, %s: %+v, prompt %q, typed %q", agent, rest, key, hooked, path.name, out, st.sim.text, st.f.input)
						}
					}
					st := stop.play(t)
					setRunningUpdater(st.u)
					if AgentTakesLine("b1") {
						t.Errorf("%s, %s, %q, hooked %v: the agent is said to take a line", agent, rest, key, hooked)
					}
					st.u.env.ConversationRest = restOf(companion.RestTurn)
					if !AgentTakesLine("b1") {
						t.Errorf("%s, %q, hooked %v: an answered turn puts nothing back", agent, key, hooked)
					}
				}
			}
		}
	}
}

// Finding 4: an Escape before any hook said the agent works may put a message back with no key the watch followed, so the
// shell mode is not known, and Backspace goes first once the transcript rules the message out. Codex's mode stays known.
func TestAStopBeforeAnyHookLeavesTheShellModeUnknown(t *testing.T) {
	for _, agent := range []string{molten.AgentIdClaude, molten.AgentIdKimi} {
		stop := stoppedTurn{agent: agent, key: "\x1b", rest: companion.RestTurn}
		if s := stop.play(t).w.state("b1"); s.ShellKnown || !s.Restored {
			t.Errorf("%s: %+v", agent, s)
		}
		for _, path := range submitPaths {
			st := stop.play(t)
			st.sim.shell = true
			out := path.send(st, "hello")
			if got := st.lastSubmitted(t); !out.Submitted || got.shell || got.text != "hello" || st.f.input[0] != keyBackspace {
				t.Errorf("%s, %s: %+v, submitted %+v, typed %q", agent, path.name, out, got, st.f.input)
			}
		}
	}
	if s := (stoppedTurn{agent: molten.AgentIdCodex, key: "\x1b"}).play(t).w.state("b1"); !s.ShellKnown || s.Restored {
		t.Errorf("codex: %+v", s)
	}
}
