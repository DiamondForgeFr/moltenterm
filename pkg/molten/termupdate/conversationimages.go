// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// ModeStartWithSpace is the change that would let a message start with ! # or &, a ticket number such as "#3070 fix the
// title" among them: it would be typed with a space in front, which the agent may read as plain text where the bare character
// changes its mode. It is OFF, since nothing says the agent does: experiment E5 of #3070 decides it, with a real session
// (try " !ls", " #note", " &task" and " #3070 fix the title" with a space in front: the line must come back as a message of
// the session, with the space and the character in it, and no shell command, no note and no task started). Turning it on is
// this constant and nothing else; modeStartText holds the rule and is tested with both values.
const ModeStartWithSpace = false

// modeStartText gives the text to type for a text that starts with a character that changes the agent's mode, and whether
// it may be typed at all.
func modeStartText(text string, allowed bool) (string, bool) {
	if !allowed {
		return "", false
	}
	return " " + text, true
}

// commandStart tells whether a message that starts with a slash is a command the agent has and that fits on one line: one the
// view knows, or one the session's own folders hold. Any other is refused, whatever the window says.
func (u *Updater) commandStart(st shellState, agent string, text string) bool {
	if strings.Contains(text, "\n") || !slashName.MatchString(text) {
		return false
	}
	word := slashWord(text)
	if knownCommand(agent, word) {
		return true
	}
	cwd := u.env.Cwd(st.agent.Pid)
	if cwd == "" {
		cwd = u.env.Cwd(st.shell.Pid)
	}
	return u.sessionKnows(agent, logicalCwd(cwd, st.block), word)
}

// imageRefusal checks the images of a message before anything is read of the terminal, and gives the paths to type: built by
// wavesrv from the ids, in the form the agent takes. A refusal types nothing.
func (u *Updater) imageRefusal(blockId string, ids []string) ([]string, *AgentInputResult) {
	if len(ids) == 0 {
		return nil, nil
	}
	if len(ids) > MaxConversationImages {
		r := refused(InputReasonImageTooMany, uimsg.Make("termupdate.conversation.image.toomany", "max", fmt.Sprint(MaxConversationImages)),
			fmt.Sprintf("A message holds at most %d images. Nothing was typed.", MaxConversationImages))
		return nil, &r
	}
	gone := func() *AgentInputResult {
		r := refused(InputReasonImageGone, uimsg.Make("termupdate.conversation.image.gone"),
			"An image of this message is no longer available: add it again. Nothing was typed.")
		return &r
	}
	sorted := slices.Clone(ids)
	slices.Sort(sorted)
	if len(slices.Compact(sorted)) != len(ids) {
		return nil, gone()
	}
	raw, ok := u.imagePaths(blockId, ids)
	if !ok {
		return nil, gone()
	}
	typed := make([]string, 0, len(raw))
	for _, path := range raw {
		form, ok := typedImagePath(path)
		if !ok {
			r := refused(InputReasonImageUnsafe, uimsg.Make("termupdate.conversation.image.unsafe"),
				"The folder MoltenTerm keeps images in has a name that cannot be typed safely: the image cannot be added. Nothing was typed.")
			return nil, &r
		}
		typed = append(typed, form)
	}
	return typed, nil
}

// placeholderBase is the number every placeholder of a new image must be above: the highest the session has had, from what
// its transcript holds and from what the watch saw drawn. Not known when neither can say (the transcript cannot be read and the
// watch did not hear the run from its start): then no placeholder can be told from an older one.
func (u *Updater) placeholderBase(blockId string) (int, bool) {
	if u.env.Placeholders.Watch == nil {
		return 0, false
	}
	highest, heard := 0, false
	if u.env.Placeholders.Highest != nil {
		highest, heard = u.env.Placeholders.Highest(blockId)
	}
	if u.env.ImageMax != nil {
		if n, ok := u.env.ImageMax(blockId); ok {
			return max(highest, n), true
		}
	}
	return highest, heard
}

// awaitPlaceholders waits until want placeholders were seen, or placeholderWait passed: done tells which. Every look reads
// the checks again (recheck): one that fails ends the wait with what it says, and nothing more is pressed.
func (u *Updater) awaitPlaceholders(want int, seen func() int, recheck func() *ConversationResult) (done bool, late *ConversationResult) {
	deadline := u.env.Now().Add(placeholderWait)
	for {
		if seen() >= want {
			return true, nil
		}
		if late = recheck(); late != nil {
			return false, late
		}
		if !u.env.Now().Before(deadline) {
			return false, nil
		}
		u.env.Sleep(placeholderPoll)
	}
}

// imageTyping is what typing the images of a message needs of the message that holds them.
type imageTyping struct {
	blockId, name, agent string
	paths                []string
	key                  func(typed bool, data string) *ConversationResult
	stillClear           func(typed bool) *ConversationResult
	wrap                 func(AgentInputResult) AgentInputResult
}

// typeImages pastes each image's path into the prompt and waits for the agent to turn it into its placeholder, one after the
// other: the next is not pasted before the last one is seen. It returns nil when every placeholder is on the screen and Enter
// may be pressed; anything else is the refusal to give back, and Enter is never pressed here.
//
// When a placeholder does not come, what MoltenTerm pasted is emptied again (Ctrl+C) only if every check still holds and no
// text of a human is in the prompt, the way the key right before it is allowed; otherwise it stays, and the refusal says so.
func (u *Updater) typeImages(t imageTyping) *ConversationResult {
	floor, known := u.placeholderBase(t.blockId)
	if !known {
		r := refused(InputReasonImageBase, uimsg.Make("termupdate.conversation.image.base", "agent", t.name),
			fmt.Sprintf("MoltenTerm cannot tell yet which image %s will draw: send the message again in a moment. Nothing was typed.", t.name))
		res := convRefusal(t.wrap(r), false)
		return &res
	}
	seen, release := u.env.Placeholders.Watch(t.blockId, floor)
	defer release()
	for i, path := range t.paths {
		typed := i > 0
		if typed {
			if r := t.key(true, " "); r != nil {
				return r
			}
		}
		if r := t.key(typed, pasteStart+path+pasteEnd); r != nil {
			return r
		}
		done, late := u.awaitPlaceholders(i+1, seen, func() *ConversationResult { return t.stillClear(true) })
		if late != nil {
			return late
		}
		if !done {
			return u.imageMissing(t)
		}
	}
	return nil
}

// imageMissing is the refusal for a placeholder that did not come: the paths are emptied again when that is safe.
func (u *Updater) imageMissing(t imageTyping) *ConversationResult {
	if r := t.key(true, clearInputKey(t.agent)); r != nil {
		kept := refused(InputReasonImageMissing, uimsg.Make("termupdate.conversation.image.missingkept", "agent", t.name),
			fmt.Sprintf("%s did not take the image, and what MoltenTerm pasted stays in its prompt: clear it there. Enter was not pressed.", t.name))
		kept.Offer = OfferGoto
		res := convRefusal(t.wrap(kept), true)
		return &res
	}
	r := refused(InputReasonImageMissing, uimsg.Make("termupdate.conversation.image.missing", "agent", t.name),
		fmt.Sprintf("%s did not take the image: nothing was sent, and the prompt was emptied again. Your message and its images are still here.", t.name))
	res := convRefusal(t.wrap(r), false)
	return &res
}
