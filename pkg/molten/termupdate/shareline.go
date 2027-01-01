// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Share and tell (FR-BRW-011, DS-BRW-017): the browser panel's line about a shared tab is typed into the agent's prompt
// with the guarantees of the command panel's agent input (agentinput.go), and never submitted. The line is built in
// wavesrv from the panel's own copy of the tab (pkg/molten/browseragent), never taken from a window.

const (
	pasteStart = "\x1b[200~"
	pasteEnd   = "\x1b[201~"
	// A line longer than this (in characters) is not a share or hand-off line.
	maxTypedLine = agentrequest.MaxLine
	// MaxTypedMessage is the longest message the developer writes to an agent in a field of MoltenTerm (Brokk's), in
	// characters: his whole text, never cut (#2236). A hand-off line is a short pointer and keeps maxTypedLine.
	MaxTypedMessage = 4000
)

var runningLock sync.Mutex
var runningUpdater *Updater

func setRunningUpdater(u *Updater) {
	runningLock.Lock()
	defer runningLock.Unlock()
	runningUpdater = u
}

func getRunningUpdater() *Updater {
	runningLock.Lock()
	defer runningLock.Unlock()
	return runningUpdater
}

// Running tells whether the updater, and with it the input watch, is started: what NoHumanInput and HumanTyped say
// before that is no proof of anything.
func Running() bool {
	return getRunningUpdater() != nil
}

// TypeShareLine types line into the prompt of the agent running in blockId, without Enter; wavesrv's browser agent
// sessions call it.
func TypeShareLine(ctx context.Context, blockId string, line string) AgentInputResult {
	u := getRunningUpdater()
	if u == nil {
		return refusedCannotType()
	}
	return u.TypeLine(ctx, blockId, line)
}

// TypeHandoffLine types the prompt of a handoff between agents (FR-CONT-015, DS-CONT-029) through the same guarded path,
// and submits it with Enter when no unsent draft of the user's may be in the prompt: a draft would be sent with it.
// Submitted tells which happened.
func TypeHandoffLine(ctx context.Context, blockId string, line string) AgentInputResult {
	u := getRunningUpdater()
	if u == nil {
		return refusedCannotType()
	}
	return u.typeLine(ctx, blockId, line, true)
}

// TypeMessageLine types a message the developer wrote to the agent (Brokk's field, FR-BOSS-009) through the hand-off's
// guarded path, submitted the same way, up to MaxTypedMessage characters rather than a hand-off's short line.
func TypeMessageLine(ctx context.Context, blockId string, line string) AgentInputResult {
	u := getRunningUpdater()
	if u == nil {
		return refusedCannotType()
	}
	return u.typeTextUpTo(ctx, blockId, cleanMessage(line), true, MaxTypedMessage)
}

// CleanMessage is the text TypeMessageLine types for line, so a caller that shows or counts what an agent receives
// reads the same text as the paste (file panel, #2899).
func CleanMessage(line string) string {
	return cleanMessage(line)
}

// cleanMessage keeps the line breaks the developer typed (Shift+Enter, #2237) as line feeds inside the paste, where
// the agent takes them as text: no other control character, so nothing can end the paste or press a key. A carriage
// return would submit, so it becomes a line feed. The line and paragraph separators of Unicode (U+2028, U+2029) end a
// line for some prompts and not for others: they are line feeds too, so that every prompt reads the same lines
// (#2899). A tab is text like the rest: inside a bracketed paste the prompt receives a character, and presses no Tab
// (the input watch reads it so too, TestControlKeysTheWatchDoesNotFollowMarkADraft).
func cleanMessage(text string) string {
	return strings.TrimSpace(plainText(text))
}

// plainText is cleanMessage with the blanks around the text: a draft keeps them while it is written (#3197).
func plainText(text string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	text = strings.ReplaceAll(text, "\u2028", "\n")
	text = strings.ReplaceAll(text, "\u2029", "\n")
	return strings.Map(func(r rune) rune {
		if r != '\n' && r != '\t' && unicode.IsControl(r) {
			return -1
		}
		return r
	}, text)
}

// AgentTakesLine tells, without typing, whether the agent in blockId would take a typed line with Enter now: it runs,
// its hooks report precise states, and no draft is in its prompt. Brokk's session waits for it before typing the first
// message into an agent it just started (#2028).
func AgentTakesLine(blockId string) bool {
	u := getRunningUpdater()
	if u == nil {
		return false
	}
	return !u.holdsTyped(blockId)
}

// cleanTypedLine keeps one printable line: no control character can end the paste, add a newline or press a key.
func cleanTypedLine(line string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, line))
}

// TypeLine types one line as a bracketed paste with no Enter: the agent must be the shell's foreground program, and
// neither working nor waiting for an answer, which the line would interrupt or answer. A draft the user typed stays:
// the line is added after it.
func (u *Updater) TypeLine(ctx context.Context, blockId string, line string) AgentInputResult {
	return u.typeLine(ctx, blockId, line, false)
}

// typeLine types the line; submit: press Enter after it when the prompt holds no draft the user may still be writing.
//
// Every line of MoltenTerm's own goes through here, and nothing else does: a message the developer wrote is typed by
// TypeMessageLine or by the conversation's own path. So this is where the line gets its opening (#2149), and where the
// record of a request is made (FR-CONV-007, pkg/molten/agentrequest), of the line as it was typed, once it was.
func (u *Updater) typeLine(ctx context.Context, blockId string, line string, submit bool) AgentInputResult {
	if line = cleanTypedLine(line); line != "" {
		line = agentrequest.Signed(ctx, line)
	}
	typing := agentrequest.Begin(ctx, blockId)
	out := u.typeTextUpTo(ctx, blockId, line, submit, maxTypedLine)
	if out.Result == InputSent {
		typing.Typed(out.Agent, line, out.Submitted)
	}
	return out
}

// busyResult is the refusal for an agent that is waiting for an answer or working a turn, the two states a typed line
// would answer or cut; the empty result when it is neither. Every path that types text asks it before the keys that
// could cut or answer something, and asks it again right before each of them.
func (u *Updater) busyResult(blockId string, name string) AgentInputResult {
	run, ok := u.agentRun(blockId)
	if !ok || !run.Running {
		return AgentInputResult{}
	}
	switch run.State {
	case molten.AgentStateWaiting:
		return refusedWaiting(name)
	case molten.AgentStateWorking:
		return refused(InputReasonWorking, uimsg.Make("termupdate.line.working", "agent", name),
			fmt.Sprintf("%s is working: wait for its turn to end.", name))
	}
	return AgentInputResult{}
}

// pressEnter submits the text just pasted, after a second look at the agent: the paste takes a moment to reach the
// terminal (exitEnterDelay), and in that moment the agent may have left, so that the shell reads the Enter and may run
// the text, or asked a question, which Enter would answer. When the second look fails nothing more is typed and the
// result says the text waits in the prompt, without Enter.
func (u *Updater) pressEnter(blockId string, agent molten.AgentProcess, shellPid int32, name string) AgentInputResult {
	if r := u.busyResult(blockId, name); r.Result != "" {
		return typedNotSent(typedBusyText(name, r.Reason == InputReasonWaiting))
	}
	sent, err := u.sendToForegroundAgent(blockId, agent, shellPid, []string{"\r"})
	var held heldError
	if errors.As(err, &held) {
		return typedNotSent(typedBusyText(name, held.state == molten.AgentStateWaiting))
	}
	if err != nil {
		return typedNotSent(uimsg.Make("termupdate.line.typedenter", "agent", name, "detail", uimsg.Detail(err)),
			fmt.Sprintf("Typed in %s's prompt, but the terminal did not take Enter: %v", name, err))
	}
	if !sent {
		return typedNotSent(uimsg.Make("termupdate.line.typedgone", "agent", name),
			fmt.Sprintf("%s left the terminal while the message was on its way: it was typed there without Enter. Check the terminal.", name))
	}
	rtn := sentResult(uimsg.Make("termupdate.line.sent", "agent", name), fmt.Sprintf("Sent to %s.", name))
	rtn.Submitted = true
	return rtn
}

// typedBusyText: the text was typed and the agent asked for an answer, or began a turn, before Enter.
func typedBusyText(name string, waiting bool) (*uimsg.Text, string) {
	if waiting {
		return uimsg.Make("termupdate.line.typedwaiting", "agent", name),
			fmt.Sprintf("Typed in %s's prompt without Enter: it asked for an answer while the message was on its way. Check it, then press Enter.", name)
	}
	return uimsg.Make("termupdate.line.typedworking", "agent", name),
		fmt.Sprintf("Typed in %s's prompt without Enter: it started a turn while the message was on its way. Check it, then press Enter.", name)
}

// typedNotSent: the text was typed and Enter was not pressed, for a reason the second look found.
func typedNotSent(text *uimsg.Text, message string) AgentInputResult {
	return sentResult(text, message)
}

// typeTextUpTo types an already cleaned text of at most limit characters.
func (u *Updater) typeTextUpTo(ctx context.Context, blockId string, line string, submit bool, limit int) AgentInputResult {
	if line == "" || utf8.RuneCountInString(line) > limit {
		return refused(InputReasonUnknownAction, uimsg.Make("termupdate.line.none"), "There is no line to type: nothing was typed.")
	}
	if !u.beginMessage(ctx, blockId) {
		return refusedBusy()
	}
	lifted := false
	defer func() {
		u.end(blockId)
		if lifted {
			u.laysAgain(blockId)
		}
	}()
	st, out := u.inspect(ctx, blockId)
	if out != nil {
		return u.unreadable(blockId, out)
	}
	if st.adapter == nil {
		if st.busy != "" {
			return refusedNotForeground(st.busy, "")
		}
		return refusedNoAgent("")
	}
	agent, name := st.agent.Agent, st.adapter.Name()
	base := func(r AgentInputResult) AgentInputResult {
		r.Agent, r.AgentName = agent, name
		return r
	}
	if blocker := u.foregroundBlocker(st.agent, st.shell.Pid); blocker != "" {
		return base(refusedBlocked(blocker, name))
	}
	if r := u.busyResult(blockId, name); r.Result != "" {
		return base(r)
	}
	if submit {
		var r *AgentInputResult
		if lifted, r = u.liftLaid(ctx, blockId, st, false); r != nil {
			// The reason every caller tries again on: the line never goes behind the images.
			r.Reason = InputReasonBusy
			return base(*r)
		}
	}
	in := u.inputState(blockId)
	// A prompt believed empty may still be in the shell mode (#3094): what leaves it goes first, never where a draft
	// may be, whose last character it would delete, nor where the agent may have put a stopped message back (#3097).
	entry, r := makePromptEntry(agent, name, line, !u.holdsDraft(blockId), in)
	if r.Result != "" {
		return base(r)
	}
	if len(entry.leave) > 0 {
		sent, err := u.sendToForegroundAgent(blockId, st.agent, st.shell.Pid, entry.leave)
		if err != nil {
			return base(refusedNotTaken(err))
		}
		if !sent {
			return base(refusedGone(name))
		}
	}
	empty := !u.holdsDraft(blockId)
	enter := submit && empty && entry.enter
	sent, err := u.sendToForegroundAgent(blockId, st.agent, st.shell.Pid, []string{entry.paste})
	if err != nil {
		return base(refusedNotTaken(err))
	}
	if !sent {
		return base(refusedGone(name))
	}
	if enter {
		return base(u.pressEnter(blockId, st.agent, st.shell.Pid, name))
	}
	if submit && empty {
		return base(typedShellUnknown(name))
	}
	if submit {
		return base(sentResult(uimsg.Make("termupdate.line.typeddraft", "agent", name),
			fmt.Sprintf("Typed in %s's prompt without Enter: the user may have an unsent message there.", name)))
	}
	return base(sentResult(uimsg.Make("termupdate.line.typed", "agent", name),
		fmt.Sprintf("Typed in %s's prompt: add what to do and press Enter.", name)))
}
