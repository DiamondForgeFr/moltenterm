// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// A message written in the conversation view (FR-CONV-003, #3070) is typed into the agent's terminal, which makes this the
// most sensitive path of the epic: it presses Enter in a real agent. It is built on the own-session path (ownmessage.go) and
// refuses, with the reason, whenever one of its checks cannot be sure; the window then gives the text back to the writer.
//
// Each check is read again right before each key (the clear, the text, Enter), since a minute of the agent's life is a long
// time next to the 300 ms between two of them:
//  1. the agent is the terminal's foreground program and no full-screen program runs under it;
//  2. the agent's state is known: its hooks report it, or its transcript shows it at rest;
//  3. it does not wait for an answer (a question, a permission, a menu owns the screen);
//  4. it does not work, unless it queues typed messages and its permission hook is active, so that a request it makes
//     meanwhile is seen (the message is then queued by the agent, never sent later by MoltenTerm);
//  5. the prompt holds no text of a human: it is never sent, never cleared and never changed, but by the writer's explicit
//     "clear the terminal's prompt and send" (ClearConfirmed);
//  6. no permission request may be on the agent's screen (keepawake.RequestInFlight: from the hook's first call until the
//     agent is seen going on after it), and no menu is open.
//
// A check that fails after the text was typed leaves the text in the prompt: MoltenTerm never empties it then, since the
// key that empties a prompt (Ctrl+C) would cancel a dialog that appeared meanwhile, or interrupt a turn. The next try
// empties it first, when every check is met.

const (
	// must match frontend/moltenterm-shell/conversation/composer/composer-wire.ts
	ConversationSendCommand = "moltenconvsend"

	// MaxConversationText is the longest message written in the view, in characters; above it, nothing is typed.
	MaxConversationText = MaxOwnSessionText

	// InputReasonRequestPending: a permission request of the agent may be on its screen (check 6). Nothing was pressed.
	InputReasonRequestPending = "requestpending"
	// InputReasonMenuOpen: a menu of the agent is open in its terminal (check 6). Nothing was pressed.
	InputReasonMenuOpen = "menuopen"
	// InputReasonTooLong: the text is longer than MaxConversationText.
	InputReasonTooLong = "toolong"
	// InputReasonLeftover: a text MoltenTerm typed earlier is still in the prompt while the agent works, where it must
	// not be emptied.
	InputReasonLeftover = "leftover"
	// InputReasonSlashStart: the text starts with a slash but is not a command written alone on one line, so the agent
	// would read a command where the writer meant a message.
	InputReasonSlashStart = "slashstart"
	// InputReasonNotYet: the agent is one the conversation view cannot write to yet.
	InputReasonNotYet = "notyet"

	// OfferClear: the writer may choose to empty the terminal's prompt, which nothing of MoltenTerm's knows the content of.
	OfferClear = "clear"

	// What the text was taken for.
	KindMessage = ""
	KindSlash   = "slash"
	KindMenu    = "menu"
)

// ConversationRequest is a message written in a conversation view. Agent: the agent the view showed.
type ConversationRequest struct {
	BlockId string `json:"blockid"`
	Agent   string `json:"agent,omitempty"`
	Text    string `json:"text"`
	// ClearConfirmed: the writer chose "clear the terminal's prompt and send" for this message.
	ClearConfirmed bool `json:"clearconfirmed,omitempty"`
}

// ConversationResult is the answer to a ConversationRequest. Submitted: Enter was pressed; the message counts as sent
// only when the session's own record shows it (the window checks). Typed: the text was typed into the agent's prompt but
// Enter was not pressed (a refusal after the text), so it waits there. Kind: what the text was taken for; SentAt: when
// Enter was pressed, Unix milliseconds.
type ConversationResult struct {
	AgentInputResult
	Kind   string `json:"kind,omitempty"`
	SentAt int64  `json:"sentat,omitempty"`
	Typed  bool   `json:"typed,omitempty"`
}

// The screens a slash command opens in Claude Code, which the view never drives: the field gives way to the terminal. A
// command that takes arguments (/model opus, /mcp reconnect x) opens none. This list comes from the agent's documentation
// and was never run against a real session (experiment E5 of #3070 does it). The watch follows a menu through this list
// alone, so the menu of a command missing from it is not seen: that is the risk E5 closes.
var menuCommands = map[string][]string{
	molten.AgentIdClaude: {
		"/model", "/resume", "/config", "/permissions", "/mcp", "/agents", "/hooks", "/memory", "/status", "/theme",
		"/login", "/help", "/doctor", "/rewind", "/output-style", "/plugin",
	},
}

// An agent the conversation view writes to, and whether it queues the messages typed while it works (what Claude Code's
// documentation says, to be confirmed on a real session by experiment E4 of #3070; Codex waits for the same experiment).
var conversationAgents = map[string]bool{molten.AgentIdClaude: true}
var queuingAgents = map[string]bool{molten.AgentIdClaude: true}

var slashName = regexp.MustCompile(`^/[A-Za-z][A-Za-z0-9_:.-]*(\s|$)`)

// opensMenu tells whether line, as typed and submitted, is a command that opens one of the agent's menus.
func opensMenu(agent string, line string) bool {
	line = strings.ToLower(strings.TrimSpace(line))
	for _, command := range menuCommands[agent] {
		if line == command {
			return true
		}
	}
	return false
}

// TypeConversationMessage types a message written in a conversation view into the agent's terminal and presses Enter, or
// types nothing and says why (see above).
func TypeConversationMessage(ctx context.Context, req ConversationRequest) ConversationResult {
	u := getRunningUpdater()
	if u == nil {
		return ConversationResult{AgentInputResult: refusedCannotType()}
	}
	return u.typeConversation(ctx, req)
}

func convRefusal(r AgentInputResult, typed bool) ConversationResult {
	return ConversationResult{AgentInputResult: r, Typed: typed}
}

func (u *Updater) typeConversation(ctx context.Context, req ConversationRequest) ConversationResult {
	blockId := req.BlockId
	text := cleanMessage(req.Text)
	if text == "" {
		return convRefusal(refused(InputReasonUnknownAction, uimsg.Make("termupdate.line.none"), "There is no line to type: nothing was typed."), false)
	}
	if utf8.RuneCountInString(text) > MaxConversationText {
		return convRefusal(refused(InputReasonTooLong, uimsg.Make("termupdate.conversation.toolong", "max", fmt.Sprint(MaxConversationText)),
			fmt.Sprintf("This message is longer than %d characters: shorten it. Nothing was typed.", MaxConversationText)), false)
	}
	if u.env.RequestInFlight == nil {
		return convRefusal(refusedCannotType(), false)
	}
	if !u.begin(blockId) {
		return convRefusal(refusedBusy(), false)
	}
	defer u.end(blockId)
	st, out := u.inspect(ctx, blockId)
	if out != nil {
		return convRefusal(u.unreadable(blockId, out), false)
	}
	if st.adapter == nil {
		if st.busy != "" {
			return convRefusal(refusedNotForeground(st.busy, molten.AgentDisplayName(req.Agent)), false)
		}
		return convRefusal(refusedNoAgent(molten.AgentDisplayName(req.Agent)), false)
	}
	agent, name := st.agent.Agent, st.adapter.Name()
	base := func(r AgentInputResult) AgentInputResult {
		r.Agent, r.AgentName = agent, name
		return r
	}
	if req.Agent != "" && req.Agent != agent {
		return convRefusal(base(refusedNotForeground(name, molten.AgentDisplayName(req.Agent))), false)
	}
	if !conversationAgents[agent] {
		return convRefusal(base(refused(InputReasonNotYet, uimsg.Make("termupdate.conversation.notyet", "agent", name),
			fmt.Sprintf("Writing to %s from the conversation is not available yet: write in its terminal. Nothing was typed.", name))), false)
	}
	kind := KindMessage
	if strings.HasPrefix(text, "/") {
		if strings.Contains(text, "\n") || !slashName.MatchString(text) {
			return convRefusal(base(refused(InputReasonSlashStart, uimsg.Make("termupdate.conversation.slashstart", "agent", name),
				fmt.Sprintf("A message that starts with / is read by %s as a command: write the command alone on one line, or start the message with a word. Nothing was typed.", name))), false)
		}
		kind = KindSlash
		if opensMenu(agent, text) {
			kind = KindMenu
		}
	}
	// Only a message is queued by the agent while it works; a command typed then would run at once or be taken for text.
	queues := func() bool {
		return kind == KindMessage && queuingAgents[agent] && u.holdsApprovals(blockId, agent)
	}

	// gate reads checks 1 to 6 again; typed: the text is already in the prompt, which a refusal never empties.
	gate := func(typed bool) *ConversationResult {
		refuse := func(r AgentInputResult) *ConversationResult {
			res := convRefusal(base(r), typed)
			return &res
		}
		if blocker := u.foregroundBlocker(st.agent, st.shell.Pid); blocker != "" {
			return refuse(refusedBlocked(blocker, name))
		}
		in := u.inputState(blockId)
		if run, ok := u.env.AgentRun(blockId); ok && run.Running {
			switch run.State {
			case molten.AgentStateWaiting:
				return refuse(refusedWaiting(name))
			case molten.AgentStateWorking:
				if !in.Precise || !queues() {
					r := refused(InputReasonWorking, uimsg.Make("termupdate.conversation.working", "agent", name),
						fmt.Sprintf("%s is working and cannot take this now: send it when it has finished, or stop it. Nothing was typed.", name))
					r.Offer = OfferInterrupt
					return refuse(r)
				}
			}
		}
		if !in.Precise && (u.env.ConversationAtRest == nil || !u.env.ConversationAtRest(blockId)) {
			return refuse(refused(InputReasonUnsettled, uimsg.Make("termupdate.line.unsettled", "agent", name),
				fmt.Sprintf("%s's state is not known yet: nothing was typed.", name)))
		}
		if u.env.RequestInFlight(blockId) {
			r := refused(InputReasonRequestPending, uimsg.Make("termupdate.conversation.requestpending", "agent", name),
				fmt.Sprintf("%s may be asking for permission in its terminal: answer it there first. Enter was not pressed.", name))
			r.Offer = OfferGoto
			return refuse(r)
		}
		if in.Menu {
			r := refused(InputReasonMenuOpen, uimsg.Make("termupdate.conversation.menuopen", "agent", name),
				fmt.Sprintf("%s shows a menu in its terminal: close it there first. Enter was not pressed.", name))
			r.Offer = OfferGoto
			return refuse(r)
		}
		return nil
	}
	if r := gate(false); r != nil {
		return *r
	}
	working := u.agentWorking(blockId)
	in := u.inputState(blockId)
	clear := false
	switch {
	case req.ClearConfirmed:
		if working {
			r := refused(InputReasonWorking, uimsg.Make("termupdate.conversation.working", "agent", name),
				fmt.Sprintf("%s is working and cannot take this now: send it when it has finished, or stop it. Nothing was typed.", name))
			r.Offer = OfferInterrupt
			return convRefusal(base(r), false)
		}
		// A prompt the watch knows is empty has nothing to clear: Ctrl+C on an empty prompt would arm the agent's exit.
		clear = in.Draft || !in.Known
	case in.Foreign:
		r := refused(InputReasonHumanDraft, uimsg.Make("termupdate.conversation.humandraft", "agent", name),
			fmt.Sprintf("Text is waiting in %s's terminal prompt: send or clear it there. Nothing was typed.", name))
		r.Offer = OfferGoto
		return convRefusal(base(r), false)
	case !in.Known:
		r := refused(InputReasonUnknownPrompt, uimsg.Make("termupdate.line.unknownprompt", "agent", name),
			fmt.Sprintf("%s's prompt may hold text MoltenTerm did not see: nothing was typed.", name))
		if !working {
			r.Offer = OfferClear
		}
		return convRefusal(base(r), false)
	case in.Own:
		if working {
			r := refused(InputReasonLeftover, uimsg.Make("termupdate.conversation.leftover", "agent", name),
				fmt.Sprintf("An earlier message of MoltenTerm is still in %s's prompt: wait for %s to finish, then send again. Nothing was typed.", name, name))
			r.Offer = OfferInterrupt
			return convRefusal(base(r), false)
		}
		clear = true
	}
	// key types one key, after every check is read once more, right before it (sendCheckedSteps). typed: the message is in
	// the prompt already. foreignOk: the key empties the prompt, so the text of a human the writer chose to lose is no
	// reason to stop; any other key must not land on it.
	key := func(typed bool, foreignOk bool, data string) *ConversationResult {
		var late *ConversationResult
		before := func() bool {
			if late = gate(typed); late != nil {
				return false
			}
			if !foreignOk && u.inputState(blockId).Foreign {
				r := refused(InputReasonHumanDraft, uimsg.Make("termupdate.conversation.humandraft", "agent", name),
					fmt.Sprintf("Text was typed in %s's terminal while the message was on its way: nothing more was pressed.", name))
				r.Offer = OfferGoto
				res := convRefusal(base(r), typed)
				late = &res
				return false
			}
			return true
		}
		sent, err := u.sendCheckedSteps(blockId, st.agent, st.shell.Pid, []string{data}, true, before)
		switch {
		case late != nil:
			return late
		case err != nil:
			res := convRefusal(base(refusedNotTaken(err)), typed)
			return &res
		case !sent:
			res := convRefusal(base(refusedGone(name)), typed)
			return &res
		}
		return nil
	}
	if clear {
		// The one way to empty a prompt (#3094, shellmode.go): the keys that empty it whole, then those that leave the shell
		// mode a "!" opened, which Claude Code's Ctrl+C keeps. The agent is at rest here: a clear is never made while it works.
		keys, ok := clearLineKeys(agent, in, !working)
		if !ok {
			return convRefusal(base(refusedShellMode(name)), false)
		}
		for i, k := range keys {
			// Only the first key empties the prompt: the ones after it must not land on a human's text typed meanwhile.
			if r := key(false, i == 0, k); r != nil {
				return *r
			}
		}
	}
	// Read again after the clear: the prompt is empty, and the shell mode is what the keys left of it. Text from the view is
	// never submitted into the shell mode (#3094): makePromptEntry gives the keys that leave it, or refuses. A clear sent
	// them already, so they go only on a prompt that was known empty.
	entry, r := makePromptEntry(agent, name, text, !clear, u.inputState(blockId))
	if r.Result != "" {
		return convRefusal(base(r), false)
	}
	if !entry.enter {
		// This path always presses Enter: a mode it cannot tell waits for the writer's clear, which leaves it.
		return convRefusal(base(refusedShellMode(name)), false)
	}
	for _, k := range entry.leave {
		if r := key(false, false, k); r != nil {
			return *r
		}
	}
	typedText := entry.paste
	if kind != KindMessage {
		// A command is typed as keys, not pasted, so the agent reads it as a command; it starts with "/", never with "!".
		typedText = text
	}
	if r := key(false, false, typedText); r != nil {
		return *r
	}
	// Taken before the key: the agent's record of the message is dated by the key, not by the pause after it.
	enterAt := u.env.Now().UnixMilli()
	if r := key(true, false, "\r"); r != nil {
		return *r
	}
	rtn := sentResult(uimsg.Make("termupdate.line.sent", "agent", name), fmt.Sprintf("Sent to %s.", name))
	rtn.Submitted = true
	return ConversationResult{AgentInputResult: base(rtn), Kind: kind, SentAt: enterAt}
}

// agentWorking tells whether the agent's hooks say it works.
func (u *Updater) agentWorking(blockId string) bool {
	run, ok := u.env.AgentRun(blockId)
	return ok && run.Running && run.State == molten.AgentStateWorking
}

// holdsApprovals tells whether the run's permission hook is active, so that a request it makes while a message is typed is
// seen (check 4). Without the report, the hook is not known to run.
func (u *Updater) holdsApprovals(blockId string, agent string) bool {
	if u.env.Integration == nil {
		return false
	}
	report, ok := u.env.Integration(blockId)
	return ok && report.Agent == agent && report.CanHoldApprovals()
}
