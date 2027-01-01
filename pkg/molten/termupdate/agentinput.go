// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Safe agent input (FR-SHELL-048, DS-SHELL-087): the command panel's Agent section types a command of the agent's table
// (agentcontinuity/commands.go) into the terminal, with StopAgent's guarantees: the agent process recorded for the
// terminal must still be the shell's foreground program at the moment of sending, it must be neither working nor
// waiting for an answer (only Interrupt goes through while it works), and a command that empties the input line waits
// for the user's consent when an unsent draft may be there. Free text is never typed (NFR-SHELL-030).

// must match frontend/moltenterm-shell/command-panel/agent-commands.ts
const (
	AgentInputCommand     = "moltenagentinput"
	AgentInputInfoCommand = "moltenagentinputinfo"

	InputSent    = "sent"
	InputRefused = "refused"

	InputReasonWorking       = "working"
	InputReasonWaiting       = "waiting"
	InputReasonNotForeground = "notforeground"
	InputReasonDraft         = "draft"
	InputReasonUnknownAction = "unknownaction"
	InputReasonNoAgent       = "noagent"
	InputReasonBusy          = "busy"
	InputReasonUnavailable   = "unavailable"
	// The terminal is closed or its shell ended (#1024): no agent works there any more, whatever its run record said.
	InputReasonTerminalGone = "terminalgone"
	// The agent's current effort level is not known, so its effort keys cannot be counted (Codex, #549).
	InputReasonEffortUnknown = "effortunknown"

	OfferInterrupt = "interrupt"
	OfferGoto      = "goto"

	// Claude Code's permission modes, by the ids its transcripts use.
	ModeDefault           = "default"
	ModeAcceptEdits       = "acceptEdits"
	ModePlan              = "plan"
	ModeBypassPermissions = "bypassPermissions"
	ModeAuto              = "auto"
)

const (
	// Shift+Tab goes round at most this many modes before the target must have shown.
	maxModePresses = 5
	// How long the agent has to draw its new mode after Shift+Tab.
	modeSettle = 1500 * time.Millisecond
	// Starting the controller of a terminal whose tab is not loaded reattaches its running job.
	attachTimeout = 10 * time.Second
)

// ErrNoController: the terminal has no running controller (its tab is not loaded, or it was closed); Shell.SendInput
// says so instead of an error naming the block. ErrTerminalGone: Attach found the terminal closed or its shell ended.
var (
	ErrNoController = errors.New("the terminal is not running")
	ErrTerminalGone = errors.New("the terminal is closed or its shell ended")
)

// InputUnsure marks an error of Shell.SendInput that came once the input was on its way: the program may get it all the same.
// With any other error, nothing left.
func InputUnsure(err error) error {
	return inputUnsureError{err}
}

type inputUnsureError struct {
	error
}

func (e inputUnsureError) Unwrap() error { return e.error }

func IsInputUnsure(err error) bool {
	var unsure inputUnsureError
	return errors.As(err, &unsure)
}

// agentLeftError: the agent left the foreground between two steps: the rest was not typed.
type agentLeftError struct {
	name string
}

func (e agentLeftError) Error() string {
	return fmt.Sprintf("%s left the foreground while MoltenTerm was typing: the rest was not typed.", e.name)
}

// Full-screen programs an agent starts in its own process group (its editor on Ctrl+G, a !vim or !less): the agent is
// still in the foreground group, but these read the keys. Nothing is typed while one runs under the agent.
var terminalPrograms = []string{
	"vi", "vim", "nvim", "view", "nano", "pico", "emacs", "micro", "hx", "helix", "kak", "joe", "mg",
	"less", "more", "most", "man", "top", "htop", "btop", "watch", "ssh", "mosh", "tmux", "screen", "fzf", "tig", "lazygit",
}

var knownModes = []string{ModeDefault, ModeAcceptEdits, ModePlan, ModeBypassPermissions, ModeAuto}

var modeLabels = map[string]string{
	ModeDefault:           "Default",
	ModeAcceptEdits:       "Accept edits",
	ModePlan:              "Plan",
	ModeBypassPermissions: "Bypass permissions",
	ModeAuto:              "Auto",
}

// AgentInputRequest asks to type one command of the agent's table. Agent: the agent the panel showed; Mode: the
// permission mode to reach (permissionmode only, "" for one press); ConfirmedDraft: the user agreed that an unsent
// draft is cleared.
type AgentInputRequest struct {
	BlockId        string `json:"blockid"`
	Agent          string `json:"agent"`
	Action         string `json:"action"`
	Mode           string `json:"mode,omitempty"`
	ConfirmedDraft bool   `json:"confirmeddraft,omitempty"`
	// Effort: the effort level to set (effort only, #549).
	Effort string `json:"effort,omitempty"`
	// Model: the model alias to switch to (model only, #573), "" to open the agent's own picker.
	Model string `json:"model,omitempty"`
	// FromConversation: the conversation view sends it (its stop button). It types into the terminal only for an agent the
	// view writes to (ConversationWrites), whatever its window shows: the command panel's own commands carry no such mark.
	FromConversation bool `json:"fromconversation,omitempty"`
}

type AgentInputResult struct {
	Result string `json:"result"`
	Reason string `json:"reason,omitempty"`
	// Offer: what the panel offers instead of a refused command (interrupt, goto).
	Offer   string `json:"offer,omitempty"`
	Message string `json:"message"`
	// MessageText: Message's code, for the windows (#656).
	MessageText *uimsg.Text `json:"messagetext,omitempty"`
	Agent       string      `json:"agent,omitempty"`
	AgentName   string      `json:"agentname,omitempty"`
	// Program: what is in the foreground instead of the agent (notforeground).
	Program string `json:"program,omitempty"`
	// Mode: the permission mode the agent shows after the command, "" when not seen.
	Mode    string `json:"mode,omitempty"`
	Presses int    `json:"presses,omitempty"`
	// Effort: the effort level the command asked for, once sent.
	Effort string `json:"effort,omitempty"`
	// Submitted: a handoff's line was sent with Enter (TypeHandoffLine).
	Submitted bool `json:"submitted,omitempty"`
}

// AgentInputState is what the terminal's input and output tell about its agent (agentinputwatch.go).
type AgentInputState struct {
	// Mode: the permission mode the agent drew last, "" when not seen in this run; Modes: every mode seen.
	Mode  string
	Modes []string
	// Draft: the user may have typed a message not sent yet (always, for an agent without precise states).
	Draft bool
	// Foreign: text typed by someone other than MoltenTerm is in the prompt; Own: the prompt holds text, all of it typed
	// by MoltenTerm; Known: the watch followed the prompt since it was last empty, so neither can be from before it
	// started; Precise: the agent's hooks report its states (#2257).
	Foreign bool
	Own     bool
	Known   bool
	Precise bool
	// ImageDoubt: Known is false only for an image number the agent drew that nobody waited for, this one the highest (#3194);
	// 0: for none. The session's transcript may tell that it is an older message's (settleImages).
	ImageDoubt int
	// Shell: the watch saw the prompt's shell mode open ("!" first) and no key leave it; ShellKnown: it followed the mode
	// since a key that settles it, so a shell mode it did not see open is ruled out (#3094, shellmode.go).
	Shell      bool
	ShellKnown bool
	// Holds: the watch saw text go into the prompt and no key since that could have taken it all out (#3152).
	Holds bool
	// Pasting: a paste began and did not end, or a string of the terminal's just did (#3197): Alt+] starts like one, and ends
	// nowhere.
	Pasting bool
	// MayAsk: a Codex that just started and reported nothing yet may still ask to trust the folder or to update (#3152).
	MayAsk bool
	// Menu: a command that opens one of the agent's menus was submitted, and the prompt was not seen back since (a key that
	// closes it, and for a menu with levels the agent's footer drawn again or its hook reporting), or the last footer the
	// agent drew is a menu's: the next key may land on a menu entry, not on the prompt (conversation.go).
	Menu bool
	// MenuShown: the menu is only the screen's, a footer the agent drew (no command of a menu is open), seen at MenuShownAt
	// (Unix milliseconds); the transcript written after it may end it (conversation.go, menuEndedByTranscript).
	MenuShown   bool
	MenuShownAt int64
	// Fresh: the run began while the watch heard the terminals, with a start of its own, and nothing was typed in the terminal
	// since: its prompt is empty if the agent says its session started and rests (conversation.go, "the first message of a
	// fresh run").
	Fresh bool
	// Restored: the agent was stopped while it worked on the line submitted last, and the prompt has not been seen emptied
	// since: Claude Code puts a message it was stopped on before it wrote anything back in its prompt (#3097), which its
	// transcript tells (conversation.go). RestoredForeign: that line was typed, at least in part, by someone other than
	// MoltenTerm.
	Restored        bool
	RestoredForeign bool
}

// AgentInputInfo is what the panel shows before a command: the mode and whether a draft may be cleared.
type AgentInputInfo struct {
	BlockId string   `json:"blockid"`
	Agent   string   `json:"agent,omitempty"`
	Mode    string   `json:"mode,omitempty"`
	Modes   []string `json:"modes,omitempty"`
	Draft   bool     `json:"draft,omitempty"`
	// Held: working or waiting when the agent is proved busy, whatever state its run shows (inputheld.go): a window that
	// types text for the developer types none then.
	Held string `json:"held,omitempty"`
	// Effort: the run's effort level as the agent reported it, "" when unknown; Efforts: the levels the panel offers,
	// none when MoltenTerm cannot set one (#549).
	Effort  string   `json:"effort,omitempty"`
	Efforts []string `json:"efforts,omitempty"`
	// Models: the models the panel offers to switch to without the agent's picker, none for a picker only (#573).
	Models []agentcontinuity.ModelChoice `json:"models,omitempty"`
}

func (u *Updater) inputState(blockId string) AgentInputState {
	if u.env.InputState == nil {
		return AgentInputState{Draft: true}
	}
	return u.env.InputState(blockId)
}

// AgentInputInfo reads the panel's facts without typing anything.
func (u *Updater) AgentInputInfo(blockId string) AgentInputInfo {
	rtn := AgentInputInfo{BlockId: blockId}
	run, ok := u.env.AgentRun(blockId)
	if !ok || !run.Running {
		return rtn
	}
	in := u.inputState(blockId)
	rtn.Agent, rtn.Mode, rtn.Modes, rtn.Draft = run.Agent, in.Mode, in.Modes, u.holdsTyped(blockId)
	rtn.Held = u.held(blockId, false)
	rtn.Effort = run.Settings.Effort
	rtn.Efforts = u.offeredEfforts(run)
	rtn.Models = agentcontinuity.ModelAliases(run.Agent)
	return rtn
}

// effortLevels: the levels an agent takes for a model, in its order.
func (u *Updater) effortLevels(agent string, model string) []string {
	if u.env.EffortLevels == nil {
		return nil
	}
	return u.env.EffortLevels(agent, model)
}

// offeredEfforts: Claude Code takes any level of its model; Codex's keys need its current level among its model's.
func (u *Updater) offeredEfforts(run molten.AgentRunInfo) []string {
	cmd, ok := agentcontinuity.FindAgentCommand(run.Agent, agentcontinuity.ActionEffort)
	if !ok {
		return nil
	}
	levels := u.effortLevels(run.Agent, run.Settings.Model)
	if cmd.Text != "" {
		return levels
	}
	if u.env.EffortKeysRemapped != nil && u.env.EffortKeysRemapped(run.Agent) {
		return nil
	}
	if !slices.Contains(levels, run.Settings.Effort) {
		return nil
	}
	return levels
}

// AgentInput types one command of the agent's table, or says why it typed nothing.
func (u *Updater) AgentInput(ctx context.Context, req AgentInputRequest) AgentInputResult {
	if !u.beginMessage(ctx, req.BlockId) {
		return refusedBusy()
	}
	lifted := false
	defer func() {
		u.end(req.BlockId)
		if lifted {
			u.laysAgain(req.BlockId)
		}
	}()
	expected := molten.AgentDisplayName(req.Agent)
	st, out := u.inspect(ctx, req.BlockId)
	if out != nil {
		return u.unreadable(req.BlockId, out)
	}
	if st.adapter == nil {
		if st.busy != "" {
			return refusedNotForeground(st.busy, expected)
		}
		return refusedNoAgent(expected)
	}
	agent, name := st.agent.Agent, st.adapter.Name()
	if req.Agent != "" && req.Agent != agent {
		return refusedNotForeground(name, expected)
	}
	base := func(r AgentInputResult) AgentInputResult {
		r.Agent, r.AgentName = agent, name
		return r
	}
	if writes, _ := u.conversationWrites(agent); req.FromConversation && !writes {
		r := refused(InputReasonNotYet, uimsg.Make("termupdate.conversation.stopnotyet", "agent", name),
			fmt.Sprintf("Stopping %s from the conversation is not available yet: stop it in its terminal. Nothing was typed.", name))
		r.Offer = OfferGoto
		return base(r)
	}
	cmd, ok := agentcontinuity.FindAgentCommand(agent, req.Action)
	if !ok {
		return base(refused(InputReasonUnknownAction, uimsg.Make("termupdate.input.unknowncommand", "agent", name, "action", req.Action),
			fmt.Sprintf("%s has no command %q in MoltenTerm: nothing was typed.", name, req.Action)))
	}
	text := cmd.Text
	if req.Model != "" {
		if _, ok := agentcontinuity.ModelAlias(agent, req.Model); !ok || req.Action != agentcontinuity.ActionModel {
			return base(refused(InputReasonUnknownAction, uimsg.Make("termupdate.input.unknownmodel", "agent", name, "model", req.Model),
				fmt.Sprintf("%s has no model %q that MoltenTerm can switch to: choose it in %s's /model. Nothing was typed.", name, req.Model, name)))
		}
		text = cmd.Text + " " + req.Model
	}
	if blocker := u.foregroundBlocker(st.agent, st.shell.Pid); blocker != "" {
		return base(refusedBlocked(blocker, name))
	}
	if run, ok := u.agentRun(req.BlockId); ok && run.Running {
		switch {
		case run.State == molten.AgentStateWaiting:
			return base(refusedWaiting(name))
		case run.State == molten.AgentStateWorking && cmd.Kind != agentcontinuity.CommandInterrupt:
			r := refused(InputReasonWorking, uimsg.Make("termupdate.input.working", "agent", name),
				fmt.Sprintf("%s is working: wait for its turn to end, or interrupt it.", name))
			r.Offer = OfferInterrupt
			return base(r)
		}
	}
	if cmd.ClearsLine() {
		var r *AgentInputResult
		if lifted, r = u.liftLaid(ctx, req.BlockId, st, req.ConfirmedDraft); r != nil {
			return base(*r)
		}
	}
	in := u.inputState(req.BlockId)
	restored, _ := u.restoredText(req.BlockId, in)
	// A command typed into the shell mode, or after a line Ctrl+U left, would run as a shell command (#3094). Asked before
	// the confirmation: the user never agrees to a clear that cannot be done (#3152).
	clear, ok := clearLineKeys(agent, in, restored, in.Precise)
	if cmd.Kind == agentcontinuity.CommandSlash && !ok {
		// Its Escape could stop a turn where no hook says the agent is at rest.
		if cmd.Action == agentcontinuity.ActionQuit && in.Precise {
			return base(u.quitIfEmpty(req.BlockId, st, name))
		}
		return base(refusedClear(name, in, in.Precise))
	}
	if cmd.ClearsLine() && !req.ConfirmedDraft && (in.Draft || restored) {
		return base(refused(InputReasonDraft, uimsg.Make("termupdate.input.draft", "agent", name),
			fmt.Sprintf("An unsent message in %s will be cleared.", name)))
	}
	if cmd.Kind == agentcontinuity.CommandMode {
		return base(u.stepMode(req, st, cmd, in.Mode, name))
	}
	if cmd.Kind == agentcontinuity.CommandEffort {
		return base(u.setEffort(req, st, cmd, name))
	}
	steps := []string{text}
	shown := text
	interrupt := false
	switch {
	case cmd.Action == agentcontinuity.ActionQuit || cmd.Kind == agentcontinuity.CommandSlash:
		if cmd.Action == agentcontinuity.ActionQuit {
			text = st.adapter.Exit().Command
			shown = text
		}
		steps = append(clear, text, "\r")
	case cmd.Kind == agentcontinuity.CommandInterrupt:
		shown, interrupt = "the interrupt key", true
	}
	sent, err := u.sendCheckedSteps(context.Background(), req.BlockId, st.agent, st.shell.Pid, steps, sendOptions{interrupt: interrupt})
	if err != nil {
		return base(refusedNotTaken(err))
	}
	if !sent {
		return base(refusedGone(name))
	}
	if interrupt {
		return base(sentResult(uimsg.Make("termupdate.input.sentinterrupt", "agent", name), fmt.Sprintf("Sent %s to %s.", shown, name)))
	}
	return base(sentResult(uimsg.Make("termupdate.input.sent", "agent", name, "text", shown), fmt.Sprintf("Sent %s to %s.", shown, name)))
}

// quitIfEmpty is Quit where the prompt cannot be cleared safely: the way out of a restart (exitIfEmptySteps). It takes
// nothing out of the prompt, so it asks no confirmation.
func (u *Updater) quitIfEmpty(blockId string, st shellState, name string) AgentInputResult {
	sent, err := u.sendToForegroundAgent(blockId, st.agent, st.shell.Pid, exitIfEmptySteps())
	if err != nil {
		return refusedNotTaken(err)
	}
	if !sent {
		return refusedGone(name)
	}
	return sentResult(uimsg.Make("termupdate.input.askedquit", "agent", name),
		fmt.Sprintf("Asked %s to quit. If it stays open, its prompt holds text that was not sent: send or delete it first.", name))
}

// stepMode presses Shift+Tab until the agent shows the requested mode. Each press waits for the agent to draw its
// mode: a mode MoltenTerm cannot see stops the steps after one press (FR-SHELL-048-AC3).
func (u *Updater) stepMode(req AgentInputRequest, st shellState, cmd agentcontinuity.AgentCommand, current string, name string) AgentInputResult {
	target := req.Mode
	if target != "" && !slices.Contains(knownModes, target) {
		return refused(InputReasonUnknownAction, uimsg.Make("termupdate.input.unknownmode", "agent", name, "mode", target),
			fmt.Sprintf("%s has no permission mode %q: nothing was typed.", name, target))
	}
	if target != "" && target == current {
		rtn := sentResult(uimsg.Make("termupdate.input.alreadymode", "agent", name, "mode", current),
			fmt.Sprintf("%s is already in %s mode.", name, modeLabel(current)))
		rtn.Mode = current
		return rtn
	}
	steps := 1
	if target != "" && current != "" {
		steps = maxModePresses
	}
	prev := current
	presses := 0
	for presses < steps {
		if presses > 0 {
			if run, ok := u.agentRun(req.BlockId); ok && run.Running && run.State != molten.AgentStateIdle && run.State != molten.AgentStateDone {
				break
			}
		}
		sent, err := u.sendToForegroundAgent(req.BlockId, st.agent, st.shell.Pid, []string{cmd.Text})
		if err != nil || !sent {
			var held heldError
			if presses == 0 && errors.As(err, &held) {
				return held.refusal()
			}
			if presses == 0 {
				return refusedGone(name)
			}
			break
		}
		presses++
		mode := u.waitModeChange(req.BlockId, prev)
		if mode == "" || mode == prev {
			prev = mode
			break
		}
		prev = mode
		if mode == target {
			break
		}
	}
	rtn := AgentInputResult{Result: InputSent, Mode: prev, Presses: presses}
	switch {
	case target != "" && prev == target:
		rtn.Message = fmt.Sprintf("%s is now in %s mode.", name, modeLabel(target))
		rtn.MessageText = uimsg.Make("termupdate.input.modenow", "agent", name, "mode", target)
	case prev == "":
		rtn.Message = fmt.Sprintf("Sent Shift+Tab once. MoltenTerm cannot see %s's mode, so each click moves one mode on.", name)
		rtn.MessageText = uimsg.Make("termupdate.input.modeblind", "agent", name)
	case target != "":
		rtn.Message = fmt.Sprintf("%s shows %s mode: %s was not reached.", name, modeLabel(prev), modeLabel(target))
		rtn.MessageText = uimsg.Make("termupdate.input.modemissed", "agent", name, "mode", prev, "target", target)
	default:
		rtn.Message = fmt.Sprintf("%s is now in %s mode.", name, modeLabel(prev))
		rtn.MessageText = uimsg.Make("termupdate.input.modenow", "agent", name, "mode", prev)
	}
	return rtn
}

func (u *Updater) waitModeChange(blockId string, prev string) string {
	deadline := u.env.Now().Add(modeSettle)
	for {
		mode := u.inputState(blockId).Mode
		if mode != prev || !u.env.Now().Before(deadline) {
			return mode
		}
		u.env.Sleep(pollInterval)
	}
}

func modeLabel(mode string) string {
	if label, ok := modeLabels[mode]; ok {
		return label
	}
	return strings.TrimSpace(mode)
}

// foregroundBlocker names what keeps the agent from reading the keys now: a full-screen program it started, or, when
// its process ended or left the foreground, the agent's own name; "" when the agent reads them.
func (u *Updater) foregroundBlocker(agent molten.AgentProcess, shellPid int32) string {
	name := molten.AgentDisplayName(agent.Agent)
	if name == "" {
		name = "the agent"
	}
	table, err := u.env.ReadTable()
	if err != nil || table == nil || !table.Same(agent.Pid, agent.StartMs) || !inForeground(table, shellPid, agent.Pid) {
		return name
	}
	for _, p := range table.Descendants(agent.Pid) {
		if slices.Contains(terminalPrograms, filepath.Base(p.Name)) {
			return filepath.Base(p.Name)
		}
	}
	return ""
}

// attach is the one liveness check of every path that types into an agent (#1024): a terminal of a tab not loaded
// since a restart gets its controller first; a closed terminal, or one whose shell ended, ends the agent's run record
// so the Reviews list and the routing stop counting on it.
func (u *Updater) attach(blockId string) error {
	if u.env.Attach == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), attachTimeout)
	defer cancel()
	err := u.env.Attach(ctx, blockId)
	if err == nil {
		return nil
	}
	if errors.Is(err, ErrTerminalGone) {
		u.endRun(blockId)
	}
	return err
}

func (u *Updater) endRun(blockId string) {
	if u.env.EndRun != nil {
		u.env.EndRun(blockId)
	}
}

// unreadable is refusedUnreadable for the typing paths: a terminal found closed or with its shell ended also ends the
// agent's run record.
func (u *Updater) unreadable(blockId string, out *Outcome) AgentInputResult {
	r := refusedUnreadable(out)
	if r.Reason == InputReasonTerminalGone {
		u.endRun(blockId)
	}
	return r
}

// sendToForegroundAgent types steps into the terminal only while the agent process is still the shell's foreground
// program; false: it is not, and nothing was typed. Shared by StopAgent and moltenagentinput, so both keep the same
// guarantee. Claude Code takes text followed at once by Enter for a paste: each step goes on its own, and the
// foreground is read again before each: an agent may leave between two (#3152), and what follows would reach its
// shell. agentLeftError: it left after the first step.
func (u *Updater) sendToForegroundAgent(blockId string, agent molten.AgentProcess, shellPid int32, steps []string) (bool, error) {
	// A stop or a hand-off is never cut in the middle: the keys that were typed would stay in the prompt.
	return u.sendSteps(context.Background(), blockId, agent, shellPid, steps, false)
}

// sendSteps is sendToForegroundAgent; own: the bytes are MoltenTerm's own text in its own session (#2257), told to the
// input watch so that a leftover of them may be cleared. Only that path is own: anything else MoltenTerm types (a
// hand-off, a share line) is never cleared.
func (u *Updater) sendSteps(ctx context.Context, blockId string, agent molten.AgentProcess, shellPid int32, steps []string, own bool) (bool, error) {
	return u.sendCheckedSteps(ctx, blockId, agent, shellPid, steps, sendOptions{own: own})
}

// sendOptions: own and before, see sendSteps and sendCheckedSteps. interrupt: the keys stop the agent's turn, so a turn
// that runs does not hold them; a dialog does (inputheld.go). atOnce: no pause after the key, whose answer the caller awaits.
type sendOptions struct {
	own       bool
	interrupt bool
	atOnce    bool
	before    func() bool
}

// sendCheckedSteps is sendSteps with a last look: before is asked right before each key, once everything that can take
// time (the foreground look, the attach) is done, and a false stops the steps there, with nothing of that key sent. The
// conversation's checks run in it, so none is older than the key it guards by more than a call. A context that ended
// stops the steps between two keys: the caller is gone, and no one is left to read what a later key would have done.
// Every key MoltenTerm types into an agent goes through here, so this is where an agent proved busy takes none, whatever
// state its run shows (heldError).
func (u *Updater) sendCheckedSteps(ctx context.Context, blockId string, agent molten.AgentProcess, shellPid int32, steps []string, opts sendOptions) (bool, error) {
	if u.foregroundBlocker(agent, shellPid) != "" {
		return false, nil
	}
	if err := u.attach(blockId); err != nil {
		return true, err
	}
	// Starting a controller may take time, or reattach a shell where something else now runs: look again.
	if u.foregroundBlocker(agent, shellPid) != "" {
		return false, nil
	}
	for i, step := range steps {
		if err := ctx.Err(); err != nil {
			return true, err
		}
		if i > 0 && u.foregroundBlocker(agent, shellPid) != "" {
			return true, agentLeftError{name: molten.AgentDisplayName(agent.Agent)}
		}
		if opts.before != nil && !opts.before() {
			return false, nil
		}
		if state := u.held(blockId, opts.interrupt); state != "" {
			return true, heldError{name: molten.AgentDisplayName(agent.Agent), state: state, typed: i > 0}
		}
		data := []byte(step)
		takeBack := func() {}
		if opts.own && u.env.ExpectOwn != nil {
			takeBack = u.env.ExpectOwn(blockId, data)
		}
		if err := u.env.SendInput(blockId, data); err != nil {
			takeBack()
			return true, err
		}
		if !opts.atOnce {
			u.env.Sleep(exitEnterDelay)
		}
	}
	return true, nil
}
