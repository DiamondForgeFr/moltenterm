// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"encoding/base64"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// The third round of #3097 (findings-3097-3): the real pieces joined. The agent's run is never written by hand here: the real
// agent states (attention.StatesReplay) take the hooks' reports, the keys, the agent's output and the windows' looks, and
// the real input watch and the conversation view's message read the run they tell. Two rounds passed tests that set the run's
// facts by hand and failed in the app.

const (
	joinedPid = int32(4242)
	// What Claude Code (2.1.358) draws. A redraw comes whole, or cut by cursor moves into the cells that changed: the cut
	// one of the prompt has its footer's words and not its glyph.
	jDialogWhole = "\x1b[30;1H\x1b[2K\x1b[2mEnter to select · ↑/↓ to navigate · Esc to cancel\x1b[0m"
	jDialogCut   = "\x1b[30;1HEnter to select\x1b[30;17H·\x1b[30;19H↑/↓ to navigate\x1b[30;36HEsc to cancel"
	jPermWhole   = "\x1b[24;1H\x1b[2KDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n\r\n\x1b[2mEsc to cancel\x1b[0m"
	jPermCut     = "\x1b[24;1HDo you want to proceed?\x1b[25;1H❯ 1. Yes\x1b[26;3H2. No\x1b[28;1HEsc to cancel"
	jPromptWhole = "\x1b[28;1H\x1b[2K╭──────╮\r\n│ >    │\r\n╰──────╯\r\n  \x1b[2m⏸ manual mode on (shift+tab to cycle)\x1b[0m"
	jPromptCut   = "\x1b[28;1H\x1b[2K\x1b[29;3H\x1b[K\x1b[31;5H\x1b[2mmanual mode on\x1b[0m"
	jModelPicker = "\x1b[20;1H\x1b[2KSelect model\r\n❯ 1. Default\r\n  2. Opus\r\n\x1b[2mEnter to confirm · Esc to exit\x1b[0m"
	// The window's answers to Claude Code's questions of the terminal, recorded in the app as /model opened: its colours, then
	// its device attributes. They come through the input path.
	jAnswerFg = "\x1b]10;rgb:e6e6/dfdf/d6d6\x1b\\"
	jAnswerBg = "\x1b]11;rgb:0000/0000/0000\x1b\\"
	jAnswerDA = "\x1b[?1;2c"
)

// joined is a terminal whose agent run, input watch and conversation view are the real ones.
type joined struct {
	t *testing.T
	r *attention.StatesReplay
	f *inputTerm
	w *inputWatch
	u *Updater

	lock     sync.Mutex
	inFlight bool
	rest     string
	// dialogEnd, resultEnd: the times of the transcript's records that end a dialog (companion.TranscriptLook).
	dialogEnd int64
	resultEnd int64
	// undated: the transcript's records are not seen (no proof by them).
	undated bool
}

func joinedTerm(t *testing.T) *joined {
	t.Helper()
	j := &joined{t: t, r: attention.MakeStatesReplay(time.UnixMilli(1_700_000_000_000)), f: claudeInputTerm(), rest: companion.RestNone}
	j.w = makeInputWatch(j.r.Run, j.r.Precise)
	j.w.now = j.r.Now
	j.w.since = j.r.Now().UnixMilli()
	env := j.f.env()
	send := env.SendInput
	env.SendInput = func(blockId string, data []byte) error {
		if err := send(blockId, data); err != nil {
			return err
		}
		// As attention.TerminalInput does: the states, then the observers.
		j.r.Input(blockId, data)
		j.w.input(blockId, data)
		return nil
	}
	env.AgentRun = j.r.Run
	env.InputState = j.w.state
	env.ExpectOwn = j.w.expectOwn
	env.WatchOwn = j.w.watchOwn
	env.RequestInFlight = func(string) bool {
		j.lock.Lock()
		defer j.lock.Unlock()
		return j.inFlight
	}
	// Read at each call: a test may put the real gate there (chainedTerm).
	j.w.requestOpen = func(blockId string) bool { return j.u.env.RequestInFlight(blockId) }
	env.RequestsFollowed = func() bool { return true }
	env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	env.ConversationRest = func(string) string {
		j.lock.Lock()
		defer j.lock.Unlock()
		return j.rest
	}
	env.TranscriptLook = func(string) companion.TranscriptLook {
		j.lock.Lock()
		defer j.lock.Unlock()
		return companion.TranscriptLook{Rest: j.rest, DialogEndAt: j.dialogEnd, ResultEndAt: j.resultEnd}
	}
	j.u = MakeUpdater(env)
	return j
}

func (j *joined) tick() {
	j.r.Advance(20 * time.Millisecond)
}

// out is what the agent draws, as wavesrv's output path gives it: the states, then the observers.
func (j *joined) out(data string) {
	j.tick()
	j.r.Output("b1", []byte(data))
	j.w.output("b1", []byte(data))
}

// key is what a person types in the terminal, or what the terminal answers through the input path.
func (j *joined) key(data string) {
	j.tick()
	j.r.Input("b1", []byte(data))
	j.w.input("b1", []byte(data))
}

func (j *joined) hook(state string) {
	j.t.Helper()
	j.tick()
	if err := j.r.Report(molten.AgentStateRequest{BlockId: "b1", Agent: "claude", State: state}); err != nil {
		j.t.Fatalf("report %s: %v", state, err)
	}
}

func (j *joined) seen() {
	j.tick()
	j.r.Seen("b1")
}

// transcript is what the session's transcript shows once it wrote its next record, one that ends no dialog (a call, a text,
// or Claude Code's book-keeping: ai-title, last-prompt, mode...).
func (j *joined) transcript(rest string) {
	j.tick()
	j.lock.Lock()
	defer j.lock.Unlock()
	j.rest = rest
}

// ends: the transcript writes a record that ends a dialog, dated now: the turn's end, the interruption ("No" or Escape), or
// a command's record.
func (j *joined) ends(rest string) {
	j.endsAt(rest, 0)
}

// endsAt: as ends, with the record dated at (0: now); a record dated before the footer was written after it.
func (j *joined) endsAt(rest string, at int64) {
	j.tick()
	if at == 0 {
		at = j.r.Now().UnixMilli()
	}
	j.lock.Lock()
	defer j.lock.Unlock()
	j.rest = rest
	if !j.undated {
		j.dialogEnd = max(j.dialogEnd, at)
	}
}

// result: the transcript writes the result of a call after which no call it holds waits, dated now.
func (j *joined) result(rest string) {
	j.resultAt(rest, 0)
}

// resultAt: as result, with the record dated at (0: now).
func (j *joined) resultAt(rest string, at int64) {
	j.tick()
	if at == 0 {
		at = j.r.Now().UnixMilli()
	}
	j.lock.Lock()
	defer j.lock.Unlock()
	j.rest = rest
	if !j.undated {
		j.resultEnd = max(j.resultEnd, at)
	}
}

// asksQuestion: the agent asks a question its hooks do not hold: its state says it works, and the transcript holds no call
// of it until it is answered (the fourth round of #3097).
func (j *joined) asksQuestion() {
	j.hook(molten.AgentStateWorking)
	j.transcript(companion.RestTurn)
	j.out(jDialogWhole)
}

func (j *joined) request(inFlight bool) {
	j.lock.Lock()
	defer j.lock.Unlock()
	j.inFlight = inFlight
}

// quiet: the agent draws nothing for longer than the states wait for an interrupted turn to settle.
func (j *joined) quiet() {
	j.r.Advance(10 * time.Second)
}

func (j *joined) run() molten.AgentRunInfo {
	run, _ := j.r.Run("b1")
	return run
}

// sendsAlone sends a message from the view and expects it typed once and alone: no key that clears, nothing else.
func (j *joined) sendsAlone(what string, text string) {
	j.t.Helper()
	j.sends(what, keys(pasteStart+text+pasteEnd, "\r"), text)
}

// sendsAfterAStop: as sendsAlone, after a key that stopped the turn of a line: what the agent may have put back came with no
// key the watch followed, so its shell mode is not ruled out and Backspace leaves it first (#3094).
func (j *joined) sendsAfterAStop(what string, text string) {
	j.t.Helper()
	j.sends(what, keys(keyBackspace, pasteStart+text+pasteEnd, "\r"), text)
}

func (j *joined) sends(what string, want string, text string) {
	j.t.Helper()
	j.f.lock.Lock()
	j.f.input = nil
	j.f.lock.Unlock()
	out := convSend(j.u, text)
	if out.Result != InputSent || typedKeys(j.f) != want {
		j.t.Fatalf("%s: got %s %s, typed %q (run %+v, prompt %+v)", what, out.Result, out.Reason, typedKeys(j.f), j.run(), j.w.state("b1"))
	}
}

// refuses sends a message from the view and expects it refused for reason, with nothing typed.
func (j *joined) refuses(what string, text string, reason string) {
	j.t.Helper()
	j.f.lock.Lock()
	j.f.input = nil
	j.f.lock.Unlock()
	out := convSend(j.u, text)
	if out.Result == InputSent || out.Reason != reason || typedKeys(j.f) != "" {
		j.t.Fatalf("%s: got %s %s, typed %q, want %s (run %+v, prompt %+v)", what, out.Result, out.Reason, typedKeys(j.f), reason, j.run(), j.w.state("b1"))
	}
}

func shellCommandMark(cmd string) string {
	return fmt.Sprintf("\x1b]16162;C;{\"cmd64\":\"%s\"}\x07", base64.StdEncoding.EncodeToString([]byte(cmd)))
}

// started: the developer ran claude in the terminal, a new session began, and the view sent its first message, which the agent
// is working on. pidLate: the session's hook made the run's record (no mark of the shell's), and the process tree found the
// agent after it (300 ms to 1 s later in the app).
func (j *joined) started(pidLate bool) {
	j.t.Helper()
	j.key("claude\r")
	processStart := j.r.Now().UnixMilli() + 5
	process := func() {
		j.r.Process("b1", molten.AgentProcess{Agent: "claude", Pid: joinedPid, StartMs: processStart})
	}
	if !pidLate {
		j.out(shellCommandMark("claude"))
		process()
	}
	j.tick()
	if err := j.r.Report(molten.AgentStateRequest{BlockId: "b1", Agent: "claude", State: molten.AgentStateIdle, Start: true, SessionId: "s1"}); err != nil {
		j.t.Fatal(err)
	}
	j.out("\x1b[2J\x1b[H✻ Welcome to Claude Code" + jPromptWhole)
	if pidLate {
		// The prompt was looked at before the process tree found the agent.
		j.w.state("b1")
		j.r.Advance(500 * time.Millisecond)
		process()
	}
	j.sendsAlone("the first message of a new session", "Check the invoice totals")
	j.hook(molten.AgentStateWorking)
	j.transcript(companion.RestUnanswered)
	j.out("\x1b[10;1H✻ Thinking…")
	j.transcript(companion.RestTurn)
}

// asks: the agent asks something in a dialog; MoltenTerm's permission hook holds the request, so the agent's state says it
// works, and the view shows the card.
func (j *joined) asks(footer string) {
	j.hook(molten.AgentStateWorking)
	j.transcript(companion.RestPending)
	j.request(true)
	j.out(footer)
}

// redraws: the dialog closed, and the agent draws its prompt again, whole or cut.
func (j *joined) redraws(cut bool) {
	if cut {
		j.out(jPromptCut)
		return
	}
	j.out(jPromptWhole)
}

// finishes: the agent writes its answer and its Stop hook ends the turn; the window showing the terminal sees it at once.
func (j *joined) finishes(cut bool) {
	j.out("\x1b[12;1H⏺ The totals match.")
	j.redraws(cut)
	j.hook(molten.AgentStateDone)
	j.ends(companion.RestAtRest)
	j.seen()
}

// stops: "No" or Escape in a dialog, or Escape while the agent works: Claude Code writes the interruption, and no hook runs.
func (j *joined) stops(cut bool) {
	j.out("\x1b[12;1H⎿ Interrupted · What should Claude do instead?")
	j.redraws(cut)
	j.ends(companion.RestAtRest)
	j.quiet()
}

func forBothRedraws(t *testing.T, play func(t *testing.T, cut bool)) {
	for _, cut := range []bool{false, true} {
		name := "whole"
		if cut {
			name = "cut"
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			play(t, cut)
		})
	}
}

// 1. A question answered in the view, the turn's end, the window's look: the next message goes (A).
func TestJoinedAQuestionAnsweredInTheView(t *testing.T) {
	t.Parallel()
	forBothRedraws(t, func(t *testing.T, cut bool) {
		j := joinedTerm(t)
		j.started(false)
		footer := jDialogWhole
		if cut {
			footer = jDialogCut
		}
		j.asks(footer)
		j.request(false)
		j.hook(molten.AgentStateWorking)
		j.transcript(companion.RestTurn)
		j.finishes(cut)
		j.sendsAlone("after a question answered in the view", "Now the receipts")
	})
}

// A alone: the prompt comes back cut and the transcript's time is not known, so only the hooks' facts end the dialog's footer:
// the turn's end (EndedAt), and an answer typed in the dialog that a hook confirmed (Answered). The window's look has made the
// state idle, no longer the hook's.
func TestJoinedTheHooksFactsAloneEndADialog(t *testing.T) {
	t.Parallel()
	for _, answer := range []string{"view", "terminal"} {
		t.Run(answer, func(t *testing.T) {
			t.Parallel()
			j := joinedTerm(t)
			j.undated = true
			j.started(false)
			j.asks(jDialogWhole)
			if answer == "terminal" {
				// The request is not held: the agent's Notification hook says it waits, and the answer is typed there.
				j.hook(molten.AgentStateWaiting)
				j.key("\r")
			}
			j.request(false)
			j.hook(molten.AgentStateWorking)
			j.transcript(companion.RestTurn)
			if answer == "terminal" {
				// The hook after the answer confirms it, before any end of the turn.
				j.redraws(true)
				j.quiet()
				if run := j.run(); run.Answered == 0 || run.EndedAt != 0 {
					t.Fatalf("the run: %+v", run)
				}
				j.sendsAlone("after an answer a hook confirmed", "Now the receipts")
				return
			}
			j.finishes(true)
			if run := j.run(); run.StateByHook || run.EndedAt == 0 {
				t.Fatalf("the run: %+v", run)
			}
			j.sendsAlone("after the turn's end, seen by the window", "Now the receipts")
		})
	}
}

// C, each sign alone: "No" typed in the dialog ends the turn with no hook. The prompt's footer drawn whole, with its glyph,
// ends the dialog's; drawn cut, it does not, and the interruption the transcript records after the footer does. With neither
// (cut, and no record seen), the message stays refused: nothing says the dialog closed.
func TestJoinedThePromptOrTheTranscriptEndsADialogWithNoHook(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name         string
		cut, undated bool
		sent         bool
	}{
		{"the footer drawn whole", false, true, true},
		{"the interruption recorded after the footer", true, false, true},
		{"neither", true, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			j := joinedTerm(t)
			j.undated = tc.undated
			j.started(false)
			j.asks(jPermWhole)
			j.key("\x1b[B")
			j.key("\r")
			j.request(false)
			j.stops(tc.cut)
			if tc.sent {
				j.sendsAlone("after No, "+tc.name, "Now the receipts")
				return
			}
			// The hook's "working" stays until the next hook ("No" runs none): the footer's refusal is the working one.
			j.refuses("after No, "+tc.name, "Now the receipts", InputReasonWorking)
		})
	}
}

// A, in turnEnded: the turn's end (its Stop hook), seen by the window, ends the turn of the line even though the state is no
// longer the hook's: an Escape at the prompt after it is no stop of that line.
func TestJoinedAnEscapeAfterTheTurnsEndPutsNothingBack(t *testing.T) {
	t.Parallel()
	j := joinedTerm(t)
	j.started(false)
	j.finishes(true)
	j.key("\x1b")
	if st := j.w.state("b1"); st.Restored {
		t.Fatalf("an Escape after the turn's end: %+v", st)
	}
}

// 2. A permission allowed in the view, and one denied there.
func TestJoinedAPermissionAnsweredInTheView(t *testing.T) {
	t.Parallel()
	for _, allowed := range []bool{true, false} {
		forBothRedraws(t, func(t *testing.T, cut bool) {
			j := joinedTerm(t)
			j.started(false)
			footer := jPermWhole
			if cut {
				footer = jPermCut
			}
			j.asks(footer)
			j.request(false)
			if allowed {
				// PostToolUse.
				j.hook(molten.AgentStateWorking)
			}
			j.transcript(companion.RestTurn)
			j.finishes(cut)
			j.sendsAlone(fmt.Sprintf("after a permission answered in the view (allowed %v)", allowed), "Now the receipts")
		})
	}
}

// 3. A question or a permission answered in the terminal: Enter on its first choice, "No" (the arrow to it, then Enter), and
// Escape. "No" and Escape end the turn with no hook at all: the agent stops, and only what it draws and writes tells it.
func TestJoinedADialogAnsweredInTheTerminal(t *testing.T) {
	t.Parallel()
	for _, footer := range []string{jDialogWhole, jPermWhole} {
		for _, answer := range []string{"enter", "no", "escape"} {
			forBothRedraws(t, func(t *testing.T, cut bool) {
				j := joinedTerm(t)
				j.started(false)
				j.asks(footer)
				switch answer {
				case "enter":
					j.key("\r")
					j.request(false)
					j.hook(molten.AgentStateWorking)
					j.transcript(companion.RestTurn)
					j.finishes(cut)
				case "no":
					j.key("\x1b[B")
					j.key("\r")
					j.request(false)
					j.stops(cut)
				case "escape":
					j.key("\x1b")
					j.request(false)
					j.stops(cut)
				}
				if answer == "escape" {
					j.sendsAfterAStop("after a dialog answered in the terminal with "+answer, "Now the receipts")
					return
				}
				j.sendsAlone("after a dialog answered in the terminal with "+answer, "Now the receipts")
			})
		}
	}
}

// 4. A turn stopped while the agent works, after a question answered in the view.
func TestJoinedATurnStoppedAfterAnAnsweredQuestion(t *testing.T) {
	t.Parallel()
	forBothRedraws(t, func(t *testing.T, cut bool) {
		j := joinedTerm(t)
		j.started(false)
		j.asks(jDialogWhole)
		j.request(false)
		j.hook(molten.AgentStateWorking)
		j.transcript(companion.RestTurn)
		j.out("\x1b[12;1H⏺ Reading the receipts…")
		j.key("\x1b")
		j.stops(cut)
		j.sendsAfterAStop("after a turn stopped after an answered question", "Now the receipts")
	})
}

// 5. /model typed in the terminal, the window's answers to the agent's questions of the terminal, then Escape (B).
func TestJoinedTheModelPickerClosedWithEscape(t *testing.T) {
	t.Parallel()
	forBothRedraws(t, func(t *testing.T, cut bool) {
		j := joinedTerm(t)
		j.started(false)
		j.hook(molten.AgentStateWorking)
		j.finishes(false)
		j.key("/model")
		j.key("\r")
		j.out(jModelPicker)
		j.key(jAnswerFg)
		j.key(jAnswerBg)
		j.key(jAnswerDA)
		j.key("\x1b")
		j.redraws(cut)
		// Claude Code writes the command and what it said in the transcript.
		j.ends(companion.RestAtRest)
		j.quiet()
		j.sendsAlone("after /model closed with Escape", "Now the receipts")
	})
}

// The window's answers may come in the middle of a chunk, or cut between two: never text.
func TestJoinedTheTerminalsAnswersAreNeverText(t *testing.T) {
	t.Parallel()
	for _, chunks := range [][]string{
		{jAnswerFg + jAnswerBg + jAnswerDA},
		{"\x1b[I" + jAnswerFg, jAnswerBg},
		{"\x1b]10;rgb:e6e6/df", "df/d6d6\x1b\\"},
		{"\x1b]11;rgb:0000/0000/0000\x07"},
		{"\x1bP1$r0m\x1b\\"},
		{"\x1b_Gi=1;OK\x1b\\"},
	} {
		j := joinedTerm(t)
		j.started(false)
		j.hook(molten.AgentStateWorking)
		j.finishes(false)
		for _, chunk := range chunks {
			j.key(chunk)
		}
		j.sendsAlone(fmt.Sprintf("after the terminal answered %q", chunks), "Now the receipts")
	}
}

// 6. A new session whose process the tree finds after its hook reported: its first message is sent (E), then the next.
func TestJoinedANewSessionWhoseProcessComesLate(t *testing.T) {
	t.Parallel()
	j := joinedTerm(t)
	j.started(true)
	j.finishes(false)
	j.sendsAlone("the next message of a session whose process came late", "Now the receipts")
}

// Refused: a dialog's footer still on screen while a parallel call reports, and the transcript writes that call's result
// (test 2 of the fourth round): the question's own call is not in it yet, so no call waits there, but the agent works.
func TestJoinedADialogStillOpenDuringAParallelCallIsRefused(t *testing.T) {
	t.Parallel()
	for _, question := range []bool{false, true} {
		t.Run(fmt.Sprintf("question %v", question), func(t *testing.T) {
			t.Parallel()
			forBothRedraws(t, func(t *testing.T, cut bool) {
				j := joinedTerm(t)
				j.started(false)
				if question {
					j.asksQuestion()
				} else {
					j.asks(jPermWhole)
				}
				// The developer answered nothing; another call of the same message reports, and its result is written.
				j.request(false)
				j.hook(molten.AgentStateWorking)
				j.result(companion.RestTurn)
				if cut {
					j.out(jPromptCut)
				}
				j.quiet()
				// The agent works: the footer's refusal says the dialog may be open, or the message waits for the turn's end.
				j.refuses(fmt.Sprintf("a dialog still open during a parallel call (question %v)", question), "Now the receipts", InputReasonWorking)
			})
		})
	}
}

// Point 1 of the third independent review: a command that answers at once and starts no turn, submitted in the terminal, then
// Escape: nothing was put back, and the next message goes alone. A command that makes the agent work (/init) stays a turn's
// line: stopped before the agent wrote anything, it is refused as a message put back.
func TestJoinedACommandThatStartsNoTurnThenEscape(t *testing.T) {
	t.Parallel()
	for _, command := range []string{"/clear", "/context", "/cost", "/vim", "/release-notes", "/init"} {
		t.Run(command, func(t *testing.T) {
			t.Parallel()
			forBothRedraws(t, func(t *testing.T, cut bool) {
				j := joinedTerm(t)
				j.started(false)
				j.hook(molten.AgentStateWorking)
				j.finishes(false)
				j.key(command)
				j.key("\r")
				// What the transcript then tells is no proof: /clear starts a session not written yet, and a command's records
				// may not be read (the review's case). Only the watch rules the line out.
				if command == "/clear" {
					j.transcript(companion.RestNone)
				} else {
					j.transcript(companion.RestUnknown)
				}
				j.out("\x1b[14;1H⎿ done")
				j.key("\x1b")
				j.redraws(cut)
				j.quiet()
				if command == "/init" {
					j.transcript(companion.RestUnanswered)
					j.refuses("after "+command+" then Escape", "Now the receipts", InputReasonHumanDraft)
					return
				}
				j.sendsAlone("after "+command+" then Escape", "Now the receipts")
			})
		})
	}
}

// Point 2 of the third independent review: text typed after Alt+] (and the other keys that start a terminal string) is a
// person's while the string stays open: refused, and never cleared, even with the writer's gesture. A terminal's answer cut
// in two that ends is no text (TestJoinedTheTerminalsAnswersAreNeverText).
func TestJoinedTextAfterAnOpenStringIsAPersons(t *testing.T) {
	t.Parallel()
	for _, start := range []string{"\x1b]", "\x1bP", "\x1b_", "\x1bX", "\x1b^"} {
		t.Run(fmt.Sprintf("%q", start), func(t *testing.T) {
			t.Parallel()
			j := joinedTerm(t)
			j.started(false)
			j.hook(molten.AgentStateWorking)
			j.finishes(false)
			j.key(start)
			j.key("and the vat")
			j.refuses("text after "+fmt.Sprintf("%q", start), "Now the receipts", InputReasonHumanDraft)
			j.f.lock.Lock()
			j.f.input = nil
			j.f.lock.Unlock()
			out := j.u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "claude", Text: "Now the receipts", ClearConfirmed: true})
			if out.Result == InputSent || out.Reason != InputReasonHumanDraft || typedKeys(j.f) != "" {
				t.Fatalf("clear and send after %q: got %s %s, typed %q", start, out.Result, out.Reason, typedKeys(j.f))
			}
		})
	}
}

// Test 3 of the fourth round: "No" or Escape in a question the transcript held no call of, and the interruption is written:
// the next message goes, whether the prompt comes back whole or cut.
func TestJoinedAQuestionStoppedWithTheInterruptionWritten(t *testing.T) {
	t.Parallel()
	for _, answer := range []string{"no", "escape"} {
		t.Run(answer, func(t *testing.T) {
			t.Parallel()
			forBothRedraws(t, func(t *testing.T, cut bool) {
				j := joinedTerm(t)
				j.started(false)
				j.asksQuestion()
				if answer == "no" {
					j.key("\x1b[B")
					j.key("\r")
				} else {
					j.key("\x1b")
				}
				// The refusal's result first, then the interruption.
				j.result(companion.RestTurn)
				j.stops(cut)
				if answer == "escape" {
					j.sendsAfterAStop("after a question stopped with "+answer, "Now the receipts")
					return
				}
				j.sendsAlone("after a question stopped with "+answer, "Now the receipts")
			})
		})
	}
}

// Refused (test 4 of the fourth round): records dated before the footer was seen, written after it: an end and a result that
// came before the dialog prove nothing of it.
func TestJoinedARecordDatedBeforeTheFooterEndsNoDialog(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"end", "result"} {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()
			forBothRedraws(t, func(t *testing.T, cut bool) {
				j := joinedTerm(t)
				j.started(false)
				before := j.r.Now().UnixMilli()
				j.asksQuestion()
				j.quiet()
				if kind == "end" {
					j.endsAt(companion.RestAtRest, before)
				} else {
					j.resultAt(companion.RestTurn, before)
				}
				if cut {
					j.out(jPromptCut)
				}
				// The agent works (the question its hooks do not hold): the footer's refusal is the working one.
				j.refuses("a record dated before the footer ("+kind+")", "Now the receipts", InputReasonWorking)
			})
		})
	}
}

// Refused: a person's text in the prompt.
func TestJoinedAPersonsTextInThePromptIsRefused(t *testing.T) {
	t.Parallel()
	forBothRedraws(t, func(t *testing.T, cut bool) {
		j := joinedTerm(t)
		j.started(false)
		j.asks(jDialogWhole)
		j.request(false)
		j.hook(molten.AgentStateWorking)
		j.finishes(cut)
		j.key("and the vat")
		j.out("\x1b[29;5Hand the vat")
		j.refuses("a person's text in the prompt", "Now the receipts", InputReasonHumanDraft)
	})
}

// Refused: a person's message put back in the prompt by a stop before the agent wrote anything for it, even when the stop
// came before the agent's hook said it works (D).
func TestJoinedAPersonsMessagePutBackIsRefused(t *testing.T) {
	t.Parallel()
	for _, hooked := range []bool{true, false} {
		forBothRedraws(t, func(t *testing.T, cut bool) {
			j := joinedTerm(t)
			j.started(false)
			j.hook(molten.AgentStateWorking)
			j.finishes(false)
			j.key("check the vat too")
			j.key("\r")
			if hooked {
				j.hook(molten.AgentStateWorking)
			}
			j.transcript(companion.RestUnanswered)
			j.key("\x1b")
			j.out("\x1b[29;5Hcheck the vat too")
			j.redraws(cut)
			j.quiet()
			j.refuses(fmt.Sprintf("a person's message put back (hooked %v)", hooked), "Now the receipts", InputReasonHumanDraft)
		})
	}
}
