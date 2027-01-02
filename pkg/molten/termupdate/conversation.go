// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// A message written in the conversation view (FR-CONV-003, #3070) is typed into the agent's terminal, which makes this the
// most sensitive path of the epic: it presses Enter in a real agent. It is built on the own-session path (ownmessage.go) and
// refuses, with the reason, whenever one of its checks cannot be sure; the window then gives the text back to the writer.
//
// Each check is read again right before each key (the clear, the text, Enter), since a minute of the agent's life is a long
// time next to the 300 ms between two of them:
//  1. the agent is the terminal's foreground program and no full-screen program runs under it, and it is the run the
//     message was written for;
//  2. the agent's state is known: its own hooks report it (this run's, and not an idle that a key made), or its transcript
//     shows it at rest; and a transcript that shows a call waiting for its result is a dialog that may be open, whatever
//     the hooks say, unless the agent works and queues;
//  3. it does not wait for an answer (a question, a permission, a menu owns the screen);
//  4. it does not work, unless it queues typed messages and its permission hook is active and followed, so that a request
//     it makes meanwhile is seen (the message is then queued by the agent, never sent later by MoltenTerm);
//  5. the prompt holds no text of a human: it is never sent, never cleared and never changed, but by the writer's explicit
//     "clear the terminal's prompt and send" (ClearConfirmed), and not even then once a human typed since; nor the message
//     the agent was stopped on and may have put back (restoredText), which only that gesture clears, and never a person's;
//  6. no permission request may be on the agent's screen (keepawake.RequestInFlight: from the hook's first call until a
//     person's answer in the terminal is confirmed by the agent's hook, or its turn ends), and no menu is open.
//
// A check that fails after the text was typed leaves the text in the prompt: MoltenTerm never empties it then, since the
// key that empties a prompt (Ctrl+C) would cancel a dialog that appeared meanwhile, or interrupt a turn. The next try
// empties it first, when every check is met.
//
// What the agent's own input reads differently from a message is refused before anything is typed: a text that starts with
// the character that changes the prompt's mode (!), a slash that is not an exact command of the agent, a text whose end Enter
// would not submit (a backslash, an @ mention being completed).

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
	// InputReasonSlashStart: the text starts with a slash but is not a command of the agent written alone on one line, so
	// the agent would read a command where the writer meant a message, or complete a prefix instead of submitting it.
	InputReasonSlashStart = "slashstart"
	// InputReasonModeStart: the text starts with a character that changes the agent's prompt (! runs a shell command), so the
	// agent would not read it as a message.
	InputReasonModeStart = "modestart"
	// InputReasonRestored: the agent was stopped on the message submitted last before it wrote anything, so it may have put
	// that message back in its prompt (#3097), where the next text would be added to it. Nothing was typed.
	InputReasonRestored = "restored"
	// InputReasonMentionEnd: the text ends with an @ mention, which the agent completes from its list of files when Enter
	// is pressed, instead of submitting the message.
	InputReasonMentionEnd = "mentionend"
	// InputReasonOtherRun: the agent in the terminal is not the run the message was written for.
	InputReasonOtherRun = "otherrun"
	// InputReasonNotYet: the agent is one the conversation view cannot write to yet.
	InputReasonNotYet = "notyet"

	// OfferClear: the writer may choose to empty the terminal's prompt, which nothing of MoltenTerm's knows the content of.
	OfferClear = "clear"

	// What the text was taken for.
	KindMessage = ""
	KindSlash   = "slash"
	KindMenu    = "menu"
)

// ConversationRequest is a message written in a conversation view. Agent: the agent the view showed. RunStarted: the start
// of the run the message was written for (AgentRunInfo.Started), 0 when the window knows none: a run that is not that one
// gets nothing.
type ConversationRequest struct {
	BlockId    string `json:"blockid"`
	Agent      string `json:"agent,omitempty"`
	Text       string `json:"text"`
	RunStarted int64  `json:"runstarted,omitempty"`
	// ClearConfirmed: the writer chose "clear the terminal's prompt and send" for this message.
	ClearConfirmed bool `json:"clearconfirmed,omitempty"`
	// Images: the ids wavesrv gave the images of the draft (convimage), in the order of their places in Text, each held by an
	// imageMark there; never a path, which wavesrv builds itself. "#N" is one that only the agent's prompt holds (#3197).
	Images []string `json:"images,omitempty"`
	// Draft: the message is the whole draft of the terminal, as the window changed it last (draftsend.go). nil: it is not one.
	Draft *DraftEdit `json:"draft,omitempty"`

	// box: the message is one of the outbox, which its own worker sends (outboxrun.go).
	box *boxed
}

// ConversationResult is the answer to a ConversationRequest. Submitted: Enter was pressed; the message counts as sent
// only when the session's own record shows it (the window checks). Typed: the text was typed into the agent's prompt but
// Enter was not pressed (a refusal after the text), so it waits there. Pasted: the paths of the images were pasted into the
// prompt and are, or may be, still there, whether or not the text was typed: the window says so for a refusal whose own words
// do not (the four of an image that was not taken say it themselves, and are neither Typed nor Pasted). Kind: what the text
// was taken for; SentAt: when Enter was pressed, Unix milliseconds.
type ConversationResult struct {
	AgentInputResult
	Kind   string `json:"kind,omitempty"`
	SentAt int64  `json:"sentat,omitempty"`
	Typed  bool   `json:"typed,omitempty"`
	Pasted bool   `json:"pasted,omitempty"`
	// ImageNumbers: the "[Image #N]" numbers counted for the images of a message that was sent, in their order. The window
	// checks them against the session's record of the message (#3194).
	ImageNumbers []int `json:"imagenumbers,omitempty"`
	// Brought: the agent's prompt held a text that the message does not, which is in the draft now (#3197).
	Brought bool `json:"brought,omitempty"`
}

// The commands of Claude Code that the view knows, which come from the agent's documentation and were never run against a
// real session (experiment E5 of #3070 does it). A command that is not here is not typed (a prefix that Enter completes
// would open a menu the view does not follow), and one that is, alone on its line, is a menu until the prompt is seen back,
// unless it is listed as one that returns straight to the prompt. The watch follows the menus through these lists alone, so
// the menu of a command missing from them is not seen: that is the risk E5 closes.
var inlineCommands = map[string][]string{
	molten.AgentIdClaude: {
		"/clear", "/compact", "/cost", "/init", "/context", "/review", "/security-review", "/pr-comments", "/release-notes", "/vim",
	},
}

// noTurnCommands: the inline commands that answer at once and start no turn of the agent, so that a stop key after them puts
// nothing back in the prompt (point 1 of the third independent review of #3102). The others of inlineCommands (/init, /compact,
// /review...) make the agent work, and a line MoltenTerm does not know may be a prompt: both stay a turn's line.
var noTurnCommands = map[string][]string{
	molten.AgentIdClaude: {"/context", "/cost", "/vim", "/release-notes", "/clear"},
}

// startsNoTurn tells whether line, as typed and submitted, is a command alone on its line that starts no turn (noTurnCommands).
func startsNoTurn(agent string, line string) bool {
	line = strings.ToLower(strings.TrimSpace(line))
	return commandAlone.MatchString(line) && slices.Contains(noTurnCommands[agent], line)
}

var menuCommands = map[string][]string{
	molten.AgentIdClaude: {
		"/model", "/resume", "/config", "/permissions", "/mcp", "/agents", "/hooks", "/memory", "/status", "/theme",
		"/login", "/help", "/doctor", "/rewind", "/output-style", "/plugin",
		"/export", "/tasks", "/sandbox", "/privacy-settings", "/feedback", "/add-dir", "/ide", "/statusline", "/usage",
	},
}

// singleLevelMenus: the pickers that the key which closes them leaves; every other menu has levels (menuDeep).
var singleLevelMenus = map[string][]string{
	molten.AgentIdClaude: {"/theme", "/resume", "/output-style", "/help", "/doctor", "/model", "/usage"},
}

// ConversationWrites tells whether the conversation view writes to an agent, and queues whether the agent keeps the messages
// typed while it works (what Claude Code's documentation says, to be confirmed on a real session by experiment E4 of #3070).
// An agent is named here only when every check above has a real source of truth for its terminal (#3071): Codex has none for
// check 6's open menu (nothing of its screen is read for one, and no hook of its tells), none for a request on its screen
// unless the developer trusted MoltenTerm's PermissionRequest hook in /hooks (the report that the hook was added says
// nothing of it), and no documented list of its slash commands; what it does with a message typed while it works, and with an
// image pasted, was never tried on a real session. Its field stays read-only, with the way to its terminal, until someone
// proves each of these on a real Codex and adds it here. The matrix's conversationwrite cell says the same (agentcontinuity),
// and TestTheWritingTableAgreesWithTheMatrix keeps the two together.
func ConversationWrites(agent string) (writes bool, queues bool) {
	switch agent {
	case molten.AgentIdClaude:
		return true, true
	}
	return false, false
}

func (u *Updater) conversationWrites(agent string) (writes bool, queues bool) {
	if u.env.ConversationWrites != nil {
		return u.env.ConversationWrites(agent)
	}
	return ConversationWrites(agent)
}

var slashName = regexp.MustCompile(`^/[A-Za-z][A-Za-z0-9_:.-]*(\s|$)`)
var commandAlone = regexp.MustCompile(`^/[a-z][a-z0-9_:.-]*$`)

// modeStartChars: the characters that change what the agent's prompt reads when they begin the text. The real trials of
// #3070 sent "#3070 ..." as a message, and the developer settled # and & as ordinary starts for this version (#3097).
const modeStartChars = "!"

// knownCommand tells whether word is a command of the agent that the view knows.
func knownCommand(agent string, word string) bool {
	word = strings.ToLower(word)
	return slices.Contains(inlineCommands[agent], word) || slices.Contains(menuCommands[agent], word)
}

// menuOpening tells what menu line, as typed and submitted, opens: "" for none (a message, a command with arguments, one
// that returns straight to the prompt, any command of an agent whose menus are not followed), else menuSingle, menuDeep, or
// menuUnknown for a command alone on its line that is not known (S5 of the review of #3088).
func menuOpening(agent string, line string) string {
	if len(menuCommands[agent]) == 0 {
		return ""
	}
	line = strings.ToLower(strings.TrimSpace(line))
	if !commandAlone.MatchString(line) || slices.Contains(inlineCommands[agent], line) {
		return ""
	}
	switch {
	case slices.Contains(singleLevelMenus[agent], line):
		return menuSingle
	case slices.Contains(menuCommands[agent], line):
		return menuDeep
	}
	return menuUnknown
}

// endsWithMention tells whether the last word of text begins with @: the agent shows its files for it, and Enter chooses one.
func endsWithMention(text string) bool {
	words := strings.Fields(text)
	return len(words) > 0 && strings.HasPrefix(words[len(words)-1], "@")
}

// closesMention tells whether the window closed the mention that ends its message with a space, which it does for an agent of
// MoltenTerm the writer chose (#842, "ask @Zoé"): the word is whole, so nothing is left for the agent to complete, and the
// space typed after it leaves its list of files closed when Enter comes (what its prompt does with an "@" and a space, to be
// seen once more in a real session). The window sends every other text without the spaces around it. must match endsOnAgent in frontend/moltenterm-shell/conversation/composer/composer-marks.ts
func closesMention(raw string) bool {
	return strings.HasSuffix(raw, " ") && endsWithMention(raw)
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

func refusedNotYet(name string) AgentInputResult {
	r := refused(InputReasonNotYet, uimsg.Make("termupdate.conversation.notyet", "agent", name),
		fmt.Sprintf("Writing to %s from the conversation is not available yet: write in its terminal. Nothing was typed.", name))
	r.Offer = OfferGoto
	return r
}

func refusedModeStart(name string) AgentInputResult {
	return refused(InputReasonModeStart, uimsg.Make("termupdate.conversation.modestart", "agent", name),
		fmt.Sprintf("A message that starts with ! is read by %s as a shell command: start it with a word. Nothing was typed.", name))
}

func refusedImageCommand(name string) AgentInputResult {
	return refused(InputReasonImageCommand, uimsg.Make("termupdate.conversation.image.command", "agent", name),
		fmt.Sprintf("An image goes with a message, not with a command of %s: send the command alone. Nothing was typed.", name))
}

func refusedCancelled() *ConversationResult {
	return &ConversationResult{AgentInputResult: AgentInputResult{Result: InputRefused, Reason: outCancelled}}
}

func (u *Updater) typeConversation(ctx context.Context, req ConversationRequest) ConversationResult {
	began := u.env.Now()
	trace := makeSendTrace(req)
	if req.Draft != nil {
		u.drafts.edit(req.BlockId, *req.Draft)
	}
	res := u.typeMessage(ctx, req, trace)
	res.Brought = trace.brought
	if trace.reads {
		// The next message reads the prompt, whatever was left in it: nothing of it waits for the writer's gesture.
		res.Pasted = false
	}
	if req.box != nil && res.Submitted {
		u.drafts.sentOut(req.BlockId, req.box.id, res, trace.line)
	}
	if res.Result != InputSent {
		if req.box != nil && !u.drafts.newRefusal(req.BlockId, res.Reason) {
			return res
		}
		u.logLine(u.refusedLine(req.BlockId, trace, res, u.env.Now().Sub(began)))
	} else if res.Submitted && res.Kind == KindMessage && u.env.SentMessages != nil {
		written := nameImages(cleanMessage(req.Text), numbersOf(req.Images, res.ImageNumbers))
		run, _ := u.agentRun(req.BlockId)
		rested := trace.byHook && trace.state != molten.AgentStateWorking && trace.state != molten.AgentStateWaiting
		sent := sentMessage{written: written, at: res.SentAt, started: run.Started, line: trace.line, alone: rested}
		u.background("comparesSent", func() { u.comparesSent(req.BlockId, sent) })
	}
	return res
}

func (u *Updater) typeMessage(ctx context.Context, req ConversationRequest, trace *sendTrace) (went ConversationResult) {
	blockId := req.BlockId
	text, lead := placeImages(cleanMessage(req.Text), len(req.Images))
	if text == "" && len(req.Images) == 0 {
		return convRefusal(refused(InputReasonUnknownAction, uimsg.Make("termupdate.line.none"), "There is no line to type: nothing was typed."), false)
	}
	// A long message of the outbox goes through the agent's editor, which takes it whole (sendLaid).
	long := utf8.RuneCountInString(text) > MaxConversationText
	if long && req.box == nil {
		return convRefusal(*refusedTooLong(MaxConversationText), false)
	}
	if u.env.RequestInFlight == nil {
		return convRefusal(refusedCannotType(), false)
	}
	message, drafted := messageOf(req)
	copies, held := splitImages(req.Images)
	paths, refusal := u.imageRefusal(blockId, copies)
	if refusal == nil && len(held) > 0 && (!drafted || len(message.Images) != len(req.Images)) {
		refusal = imageGone()
	}
	if refusal != nil {
		return convRefusal(*refusal, false)
	}
	if !u.beginMessage(ctx, blockId) {
		return convRefusal(refusedBusy(), false)
	}
	trace.line = u.drafts.lines(blockId)
	defer u.end(blockId)
	defer func() { u.draftWent(blockId, went, trace) }()
	if drafted {
		if r := u.messageLost(blockId, req.box, message, 0); r != nil {
			return *r
		}
	}
	trace.step = stepTerminal
	st, out := u.inspect(ctx, blockId)
	if out != nil {
		return convRefusal(u.unreadable(blockId, out), false)
	}
	trace.agent = st.agent.Agent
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
	if box := req.box; box != nil && (box.process != draftAgent{}) && box.process != draftAgentOf(st.agent) {
		return convRefusal(base(refused(InputReasonOtherRun, uimsg.Make("termupdate.conversation.otherrun", "agent", name),
			fmt.Sprintf("This is not the run of %s the message was written for: nothing was typed.", name))), false)
	}
	writes, queuing := u.conversationWrites(agent)
	if !writes {
		return convRefusal(base(refusedNotYet(name)), false)
	}
	if text != "" && strings.ContainsRune(modeStartChars, rune(text[0])) {
		spaced, allowed := modeStartText(text, ModeStartWithSpace)
		if !allowed {
			return convRefusal(base(refusedModeStart(name)), false)
		}
		text = spaced
	}
	kind := KindMessage
	if strings.HasPrefix(text, "/") {
		if !u.commandStart(st, agent, text) {
			return convRefusal(base(refused(InputReasonSlashStart, uimsg.Make("termupdate.conversation.slashstart", "agent", name),
				fmt.Sprintf("A message that starts with / is read by %s as a command: write one of its commands alone on one line, or start the message with a word. Nothing was typed.", name))), false)
		}
		if len(req.Images) > 0 {
			return convRefusal(base(refusedImageCommand(name)), false)
		}
		kind = KindSlash
		if menuOpening(agent, text) != "" {
			kind = KindMenu
		}
	}
	if text != "" && closesMention(req.Text) {
		text += " "
	} else if text != "" && endsWithMention(text) && req.box != nil {
		// The space closes the agent's list of files: the word stays the writer's own.
		text += " "
	} else if text != "" && endsWithMention(text) {
		return convRefusal(base(refused(InputReasonMentionEnd, uimsg.Make("termupdate.conversation.mentionend", "agent", name),
			fmt.Sprintf("A message that ends with an @ mention is completed by %s instead of sent: add a word after it. Nothing was typed.", name))), false)
	}
	// Enter after a backslash adds a line instead of submitting: a space after it makes it a character like any other.
	if strings.HasSuffix(text, `\`) {
		text += " "
	}
	// Only a message is queued by the agent while it works; a command typed then would run at once or be taken for text. An image goes
	// then only by sendLaid, which reads the prompt again before Enter: what the agent draws meanwhile is no proof of an image.
	laysImages := req.box != nil && !req.box.atRest && u.promptHelper(blockId, st) == ""
	queues := func() bool {
		return kind == KindMessage && (len(req.Images) == 0 || laysImages) && queuing && u.holdsApprovals(blockId, agent)
	}

	// gate reads checks 1 to 6 again; typed: the text is already in the prompt, which a refusal never empties.
	gate := func(typed bool) *ConversationResult {
		refuse := func(r AgentInputResult) *ConversationResult {
			res := convRefusal(base(r), typed)
			return &res
		}
		if req.box != nil && !u.drafts.stands(blockId, req.box.id) {
			return refusedCancelled()
		}
		requested := func() *ConversationResult {
			trace.request = true
			r := refused(InputReasonRequestPending, uimsg.Make("termupdate.conversation.requestpending", "agent", name),
				fmt.Sprintf("%s may be asking for permission in its terminal: answer it there first. Enter was not pressed.", name))
			r.Offer = OfferGoto
			return refuse(r)
		}
		if blocker := u.foregroundBlocker(st.agent, st.shell.Pid); blocker != "" {
			return refuse(refusedBlocked(blocker, name))
		}
		in := u.inputState(blockId)
		run, found := u.agentRun(blockId)
		running := found && run.Running
		trace.gated, trace.prompt, trace.state, trace.byHook = true, in, "", false
		trace.rest, trace.request, trace.queueing = "", false, queues()
		if running {
			trace.state, trace.byHook = run.State, run.StateByHook
		}
		if running && req.RunStarted != 0 && run.Started != req.RunStarted {
			return refuse(refused(InputReasonOtherRun, uimsg.Make("termupdate.conversation.otherrun", "agent", name),
				fmt.Sprintf("This is not the run of %s the message was written for: nothing was typed.", name)))
		}
		if running && u.otherSession(blockId, req.box, run) {
			return refuse(refused(InputReasonOtherSession, uimsg.Make("termupdate.conversation.othersession", "agent", name),
				fmt.Sprintf("%s shows another conversation than the one the message was written in: nothing was typed.", name)))
		}
		precise := hooksTellTheState(in, run, running)
		trace.precise = precise
		if running {
			switch run.State {
			case molten.AgentStateWaiting:
				return refuse(refusedWaiting(name))
			case molten.AgentStateWorking:
				if !precise || !queues() {
					if req.box != nil && u.env.RequestInFlight(blockId) {
						// What the developer can do about it comes before the turn they can only wait for.
						return requested()
					}
					if req.box != nil && req.box.atRest {
						return refuse(refusedUntilRest(name))
					}
					r := refused(InputReasonWorking, uimsg.Make("termupdate.conversation.working", "agent", name),
						fmt.Sprintf("%s is working and cannot take this now: send it when it has finished, or stop it. Nothing was typed.", name))
					r.Offer = OfferInterrupt
					return refuse(r)
				}
			}
		}
		// Outside the queue path the agent is said to rest, so no call may wait for its result in its transcript: that is a
		// dialog on its screen, whatever the hooks said (M1 of the review of #3088). Without hooks of this run's own, the
		// transcript is the only sign there is.
		if !(running && run.State == molten.AgentStateWorking) {
			rest := u.rest(blockId)
			trace.rest = rest
			if rest == companion.RestPending || (!precise && rest != companion.RestAtRest) {
				return refuse(refused(InputReasonUnsettled, uimsg.Make("termupdate.line.unsettled", "agent", name),
					fmt.Sprintf("%s's state is not known yet: nothing was typed.", name)))
			}
		}
		if u.env.RequestInFlight(blockId) {
			return requested()
		}
		if in.Menu && !u.menuEndedByTranscript(blockId, in) {
			if running && run.State == molten.AgentStateWorking {
				// While the turn goes on, only its end proves the dialog closed (menuEndedByTranscript): a dialog answered in
				// the view leaves nothing to close in the terminal, one still open does, and the screen cannot tell which.
				r := refused(InputReasonWorking, uimsg.Make("termupdate.conversation.menuworking", "agent", name),
					fmt.Sprintf("%s is working, and a dialog it showed may still be open in its terminal: answer it there if it is, or send your message once its turn has ended. Enter was not pressed.", name))
				r.Offer = OfferGoto
				return refuse(r)
			}
			r := refused(InputReasonMenuOpen, uimsg.Make("termupdate.conversation.menuopen", "agent", name),
				fmt.Sprintf("%s shows a menu in its terminal: close it there first. Enter was not pressed.", name))
			r.Offer = OfferGoto
			return refuse(r)
		}
		if u.promptKeys(blockId).inAgentList() {
			r := refused(InputReasonAgentList, uimsg.Make("termupdate.conversation.agentlist", "agent", name),
				fmt.Sprintf("The keyboard is in %s's list of agents, in its terminal: nothing was pressed.", name))
			r.Offer = OfferGoto
			return refuse(r)
		}
		return nil
	}
	trace.step = stepGate
	if r := gate(false); r != nil {
		return *r
	}
	trace.step = stepPrompt
	// Where the prompt can be read, what it holds never refuses a message (#3197). A text that comes there from now on is being
	// typed by a person.
	// agreed: the writer said to empty a prompt that cannot be read, for this process, and nobody typed there since.
	reads := u.promptHelper(blockId, st) == ""
	agreed := func() bool {
		box := req.box
		return !reads && box != nil && clearsPrompt(box.agreed) && box.process == draftAgentOf(st.agent) && u.promptKeys(blockId).Typed <= box.agreedAt
	}
	lays := false
	if reads {
		// The images that were laid when they were added stay: the message goes around them.
		s := u.drafts.state(blockId)
		there := func(i DraftImage) bool { return s.Prompt.holds(i) || (s.Next != nil && s.Next.holds(i)) }
		lays = long || len(held) > 0 || (drafted && slices.ContainsFunc(message.Images, there))
		lays = lays || (drafted && len(message.Images) > 0 && u.agentWorking(blockId))
		brought, r := u.takePrompt(ctx, blockId, st, message, lays)
		trace.brought = brought
		if r != nil {
			// What can be read is read, whatever was agreed to: only a prompt that says no is emptied unread.
			if reads = false; r.Reason != InputReasonHumanDraft || lays || !agreed() {
				trace.reads = true
				return convRefusal(base(*r), false)
			}
		}
	}
	laysImages = laysImages && lays && reads
	if trace.reads = reads; reads {
		if drafted {
			// The agent read its keys up to here: an Enter pressed before this send has sent what it had to.
			if r := u.messageLost(blockId, req.box, message, u.env.Now().UnixMilli()); r != nil {
				return *r
			}
		}
		if lays {
			return u.sendLaid(ctx, blockId, st, laidMessage{message: message, text: laidText(text, lead), kind: kind, gate: gate, wrap: base, trace: trace, box: req.box, inTurn: laysImages})
		}
	} else if len(held) > 0 {
		return convRefusal(base(*imageGone()), false)
	} else if long {
		return convRefusal(base(*refusedTooLong(MaxConversationText)), false)
	}
	unsettled := u.settleImages(ctx, blockId, trace)
	working := u.agentWorking(blockId)
	in := u.inputState(blockId)
	trace.prompt = in
	humanDraft := func(r AgentInputResult) ConversationResult {
		r.Offer = OfferGoto
		return convRefusal(base(r), false)
	}
	// The keys that empty the prompt, read once with the facts they rest on. Only Codex has a prompt that no key empties
	// safely: its Ctrl+C closes it when the prompt is empty (#3152).
	restored, restoredForeign := u.restoredText(blockId, in)
	trace.restored = restored
	clearKeys, clearable := clearLineKeys(agent, in, restored, !working)
	shellMaybe := agent == molten.AgentIdCodex && (in.Shell || !in.ShellKnown)
	clear := false
	shellRefusal := func(r AgentInputResult) ConversationResult {
		if shellMaybe && !working && !clear {
			r.Offer = OfferClear
		}
		return convRefusal(base(r), false)
	}
	switch {
	case reads && !u.promptKnownEmpty(blockId):
		return convRefusal(base(*promptRefusal(name, PromptAnswer{Reason: PromptReasonTyping})), false)
	case !clearable && !(working && in.Foreign):
		// Refused at once, and with no clear offered, as for every other caller: the clear could only be refused. It comes
		// before "clear it there", which would have a person press the Ctrl+C that closes Codex on an empty prompt (#3152).
		return convRefusal(base(refusedClear(name, in, !working)), false)
	case in.Foreign && !agreed():
		// Not even the writer's gesture clears a human's text: the offer was made for a prompt that held none, and what
		// is there now was typed after it.
		return humanDraft(refused(InputReasonHumanDraft, uimsg.Make("termupdate.conversation.humandraft", "agent", name),
			fmt.Sprintf("Text is waiting in %s's terminal prompt: send or clear it there. Nothing was typed.", name)))
	case restoredForeign && !agreed():
		// What the agent may have put back is a person's message: like any text of theirs, it is never cleared from here.
		return humanDraft(refused(InputReasonHumanDraft, uimsg.Make("termupdate.conversation.restoredhuman", "agent", name),
			fmt.Sprintf("%s may have put the message typed in its terminal back in its prompt: send or clear it there. Nothing was typed.", name)))
	case req.ClearConfirmed && (req.box == nil || agreed()):
		if working {
			r := refused(InputReasonWorking, uimsg.Make("termupdate.conversation.working", "agent", name),
				fmt.Sprintf("%s is working and cannot take this now: send it when it has finished, or stop it. Nothing was typed.", name))
			r.Offer = OfferInterrupt
			return convRefusal(base(r), false)
		}
		// A prompt the watch knows is empty has nothing to clear: Ctrl+C on an empty prompt would arm the agent's exit.
		// Codex's shell mode is left by its clear alone, which is safe on an empty prompt (codexClearKeys).
		clear = in.Draft || in.Foreign || restored || (!in.Known && !u.freshRun(blockId, in)) || shellMaybe
	case restored:
		// Typed after it, the next message would leave with the stopped one as one message: the writer chooses to clear it.
		r := refused(InputReasonRestored, uimsg.Make("termupdate.conversation.restored", "agent", name),
			fmt.Sprintf("%s may have put the message you stopped back in its prompt: send again to clear it and send this one, or look in its terminal. Nothing was typed.", name))
		r.Offer = OfferClear
		if working {
			r.Offer = OfferGoto
		}
		return convRefusal(base(r), false)
	case !in.Known:
		if u.freshRun(blockId, in) {
			break
		}
		if len(paths) > 0 && in.ImageDoubt > 0 && errors.Is(unsettled, companion.ErrImagesReading) {
			// The numbers drawn may all be older messages': sending again goes on with the read that tells.
			return convRefusal(base(baseRefusal(name, unsettled)), false)
		}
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
	// stillClear reads every check once more, and that no human's text came into the prompt: nil when a key may be pressed.
	// typed: the message, or its images, are in the prompt already.
	stillClear := func(typed bool) *ConversationResult {
		if late := gate(typed); late != nil {
			return late
		}
		if now := u.inputState(blockId); now.Foreign && (typed || !agreed()) {
			trace.prompt = now
			r := refused(InputReasonHumanDraft, uimsg.Make("termupdate.conversation.humandraft", "agent", name),
				fmt.Sprintf("Text was typed in %s's terminal while the message was on its way: nothing more was pressed.", name))
			r.Offer = OfferGoto
			res := convRefusal(base(r), typed)
			return &res
		}
		return nil
	}
	// key types one key, after every check is read once more, right before it (sendCheckedSteps). A human's text that comes
	// in meanwhile stops every key, the one that empties the prompt included.
	key := func(typed bool, data string) *ConversationResult {
		var late *ConversationResult
		before := func() bool {
			late = stillClear(typed)
			return late == nil
		}
		sent, err := u.sendCheckedSteps(ctx, blockId, st.agent, st.shell.Pid, []string{data}, sendOptions{own: true, before: before})
		trace.unsure = isPressUnsure(err)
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
		trace.step = stepClear
		// The one way to empty a prompt (#3094, shellmode.go): the keys that empty it whole, then those that leave the shell
		// mode a "!" opened, which Claude Code's Ctrl+C keeps. The agent is at rest here: a clear is never made while it works.
		for _, k := range clearKeys {
			if r := key(false, k); r != nil {
				return *r
			}
		}
	}
	// Read again after the clear: the prompt is empty, and the shell mode is what the keys left of it. Text from the view is
	// never submitted into the shell mode (#3094): makePromptEntry gives the keys that leave it, or refuses. A clear sent
	// them already, so they go only on a prompt that was known empty.
	trace.step = stepShell
	placed := laidText(text, lead)
	if len(paths) > 0 {
		// The text follows the images' placeholders, a space apart.
		text = " " + text
	}
	entry, r := makePromptEntry(agent, name, text, !clear, u.inputState(blockId))
	if r.Result != "" {
		return shellRefusal(r)
	}
	if !entry.enter {
		// This path always presses Enter: a mode it cannot tell waits for the writer's clear, which leaves it.
		return shellRefusal(refusedShellMode(name))
	}
	for _, k := range entry.leave {
		if r := key(false, k); r != nil {
			return *r
		}
	}
	if drafted {
		if r := u.typesMessage(blockId, req.box, message, paths, trace); r != nil {
			return *r
		}
	}
	// The images go after the keys that leave the shell mode, so none of them is pasted in it.
	inPrompt := false
	var numbers []int
	if len(paths) > 0 {
		drawn, r := u.typeImages(imageTyping{
			ctx: ctx, blockId: blockId, name: name, paths: paths, key: key, stillClear: stillClear,
			wrap: base, agent: agent, trace: trace,
		})
		if drafted {
			u.sawPasted(blockId, drawn)
		}
		if r != nil {
			if images := eachOnce(message.Images); drafted && r.Reason == InputReasonImageMissing && len(drawn) < len(images) {
				u.refusesImages(blockId, r.Reason, images[len(drawn)])
			}
			return imagesLeft(*r)
		}
		inPrompt, numbers = true, drawn
		if reads && drafted && lead < len(message.Images) {
			// An image among the words: typed after the images, the text would name it a second time. The prompt is rewritten as the
			// message reads, each image once at its place.
			return u.sendLaid(ctx, blockId, st, laidMessage{message: message, text: placed, kind: kind, gate: gate, wrap: base, trace: trace, box: req.box, inTurn: laysImages})
		}
	}
	// What the images left in the prompt, with a refusal of the text or of Enter after them, is not followed to its end by the
	// watch either: the next message needs the writer's gesture, as after a refusal inside typeImages. textTyped: the text is in
	// the prompt too, which only a refusal of Enter can say.
	leave := func(r *ConversationResult, textTyped bool) ConversationResult {
		if !inPrompt {
			return *r
		}
		u.promptUnknown(blockId)
		res := *r
		res.Typed, res.Pasted = textTyped, true
		return res
	}
	typedText := entry.paste
	if kind != KindMessage {
		// A command is typed as keys, not pasted, so the agent reads it as a command; it starts with "/", never with "!".
		typedText = text
	}
	if lead < len(numbers) {
		typedText = nameImages(typedText, numbers[lead:])
	}
	hasText := strings.TrimSpace(text) != ""
	if hasText {
		trace.step = stepText
		if r := key(inPrompt, typedText); r != nil {
			return leave(r, false)
		}
	}
	// Taken before the key: the agent's record of the message is dated by the key, not by the pause after it.
	trace.step = stepEnter
	enterAt := u.env.Now().UnixMilli()
	if r := u.entersBox(blockId, req.box, enterAt); r != nil {
		return leave(r, hasText)
	}
	if r := key(true, "\r"); r != nil {
		return leave(r, hasText)
	}
	rtn := sentResult(uimsg.Make("termupdate.line.sent", "agent", name), fmt.Sprintf("Sent to %s.", name))
	rtn.Submitted = true
	return ConversationResult{AgentInputResult: base(rtn), Kind: kind, SentAt: enterAt, ImageNumbers: numbers}
}

// hooksTellTheState tells whether the agent's own hooks tell its state in this run: the pane's hooks report, this run's own
// main session reported (a pane that an earlier run of the agent hooked says nothing of this one, S1 of the review of #3088),
// and the state is not the idle that a key made when someone answered a dialog (M1).
func hooksTellTheState(in AgentInputState, run molten.AgentRunInfo, running bool) bool {
	return in.Precise && running && run.HookedAt > 0 && !run.StateAnswered
}

// rest tells what the transcript of the terminal's agent shows (companion.ConversationRest).
func (u *Updater) rest(blockId string) string {
	if u.env.ConversationRest == nil {
		return companion.RestUnknown
	}
	return u.env.ConversationRest(blockId)
}

// menuEndedByTranscript tells whether the dialog whose footer the screen showed last has closed by what the transcript wrote
// after the footer was seen (C of the third round of #3097): a "No" or an Escape in the dialog, an interrupted turn, end it
// with no hook at all, and the transcript records the interruption or the call's result. The sign is a record of the
// conversation dated after the footer (its own timestamp, never the file's time: Claude Code writes book-keeping records at
// any time, and the call of a question still open is not in the file, the fourth round), with no call waiting: the turn's
// end, the interruption or a command's record; or the result of a call with no other call open, while the hooks of this run
// say the agent does not work, since a parallel call's result is written while the question is still open. A menu a
// submitted command opened is never ended this way, and whatever is not known proves nothing.
//
// While the agent works, a call's result ends no footer, not even after the gate answered a request: the screen cannot tie
// the footer it saw to that request (the fifth review of #3102). A dialog that runs no hook (an MCP server's question) may
// draw the same footer words, and a redraw cut to the cells that changed never sends a footer again when its words did not
// change. So the message waits for the end of the turn.
func (u *Updater) menuEndedByTranscript(blockId string, in AgentInputState) bool {
	if !in.MenuShown || in.MenuShownAt <= 0 || u.env.TranscriptLook == nil {
		return false
	}
	look := u.env.TranscriptLook(blockId)
	if look.Rest != companion.RestAtRest && look.Rest != companion.RestTurn {
		return false
	}
	// A date ahead of the clock does not say that the record came after the footer (#3250).
	now := u.env.Now().UnixMilli()
	if look.DialogEndAt > in.MenuShownAt && look.DialogEndAt <= now {
		return true
	}
	if look.ResultEndAt <= in.MenuShownAt || look.ResultEndAt > now {
		return false
	}
	// The agent rests by a hook's own word: a state the agent states inferred (an Escape, then quiet) is a doubt, and refuses.
	run, found := u.agentRun(blockId)
	return hooksTellTheState(in, run, found && run.Running) && run.StateByHook && run.State != molten.AgentStateWorking &&
		run.State != molten.AgentStateWaiting
}

// restoredText tells whether the agent's prompt may hold the message it was stopped on (#3097), and whether a person typed
// that message. Claude Code puts a message back in its prompt when it is stopped before it wrote anything for it, and leaves
// the prompt empty once it did (a call, a text): the transcript tells which, and only a transcript that shows a record of the
// agent after the message rules the text out. One that cannot be read, or shows the message alone, keeps the refusal.
func (u *Updater) restoredText(blockId string, in AgentInputState) (holds bool, foreign bool) {
	if !in.Restored {
		return false, false
	}
	switch u.rest(blockId) {
	case companion.RestAtRest, companion.RestTurn, companion.RestPending:
		return false, false
	}
	return true, in.RestoredForeign
}

// holdsDraft tells whether the prompt may hold a text not sent yet: a draft, or the message the agent was stopped on
// (restoredText). A line goes after such a text without Enter, and no key that could change it goes first.
func (u *Updater) holdsDraft(blockId string) bool {
	in := u.inputState(blockId)
	restored, _ := u.restoredText(blockId, in)
	return in.Draft || restored
}

// freshRun tells whether the prompt of a run that has just started may be taken as empty without the watch ever having seen
// it emptied: it is the first message of a fresh run (S1/fresh of the review of #3088). Every condition must hold; the first
// that does not keeps the writer's gesture:
//  1. the run began while this wavesrv heard the terminals' input, and its start is its own (the watch, in.Fresh);
//  2. its own main session's start was reported;
//  3. nothing was typed in the terminal since (the watch, in.Fresh);
//  4. its state is idle, and a hook of this run reported it;
//  5. the transcript shows no call waiting: at rest, or not written yet.
func (u *Updater) freshRun(blockId string, in AgentInputState) bool {
	run, found := u.env.AgentRun(blockId)
	if !found || !run.Running || !in.Fresh || !hooksTellTheState(in, run, true) {
		return false
	}
	if run.SessionStartAt <= 0 || run.SessionStartAt < run.Started {
		return false
	}
	if run.State != molten.AgentStateIdle || !run.StateByHook {
		return false
	}
	rest := u.rest(blockId)
	return rest == companion.RestAtRest || rest == companion.RestNone
}

// agentWorking tells whether the agent's hooks say it works.
func (u *Updater) agentWorking(blockId string) bool {
	run, ok := u.agentRun(blockId)
	return ok && run.Running && run.State == molten.AgentStateWorking
}

// holdsApprovals tells whether the run's permission hook is active and the requests it makes are followed, so that a request
// it makes while a message is typed is seen (check 4). Without the report, the hook is not known to run; without the gate,
// no request is seen at all. An agent that runs the hook only once the developer trusted it has it active in the report as
// soon as it was added, so it also needs the sign that it ran in this run: a request that reached wavesrv. Without it, a
// dialog the agent draws while the message waits is invisible.
func (u *Updater) holdsApprovals(blockId string, agent string) bool {
	if u.env.Integration == nil || u.env.RequestsFollowed == nil || !u.env.RequestsFollowed() {
		return false
	}
	report, ok := u.env.Integration(blockId)
	if !ok || report.Agent != agent || !report.CanHoldApprovals() {
		return false
	}
	if molten.AgentHookNeedsTrust(agent) {
		return u.env.PermissionHookRan != nil && u.env.PermissionHookRan(blockId)
	}
	return true
}
