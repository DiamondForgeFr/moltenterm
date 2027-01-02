// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

var errNoImageBase = errors.New("the session's highest image number is not known")

// ModeStartWithSpace is the change that would let a message start with !: it would be typed with a space in front, which the
// agent may read as plain text where the bare character runs a shell command. It is OFF, since nothing says the agent does:
// experiment E5 of #3070 decides it, with a real session (try " !ls" with a space in front: the line must come back as a
// message of the session, with the space and the character in it, and no shell command run). # and & start ordinary
// messages, as the real trials showed (#3097). Turning it on is this constant and nothing else; modeStartText holds the
// rule and is tested with both values.
const ModeStartWithSpace = false

// imageMark stands in a message's text for one of its images, at the place the writer gave it (#3159): one per image, in the
// order of ConversationRequest.Images. must match ImageSlot in
// frontend/moltenterm-shell/conversation/composer/composer-marks.ts
const imageMark = "\uFFFC"

// placeImages reads where the images of a message go in its text. Their paths are pasted before the text, so the marks that
// open it are where they belong once they are gone: lead is how many they were. The others stay in the text, for nameImages.
// A text whose marks are not one per image says nothing of the places: it loses them, and follows the images.
func placeImages(text string, images int) (rest string, lead int) {
	if images == 0 {
		return text, 0
	}
	if strings.Count(text, imageMark) != images {
		return strings.TrimSpace(strings.ReplaceAll(text, imageMark, "")), images
	}
	for strings.HasPrefix(text, imageMark) {
		text = strings.TrimSpace(strings.TrimPrefix(text, imageMark))
		lead++
	}
	return text, lead
}

// nameImages puts in the place of each mark left in the text the placeholder the agent drew for its image (numbers, in the
// order of the marks): the agent reads "[Image #N]" there as the image it already holds.
func nameImages(text string, numbers []int) string {
	for _, n := range numbers {
		text = strings.Replace(text, imageMark, fmt.Sprintf("[Image #%d]", n), 1)
	}
	return strings.ReplaceAll(text, imageMark, "")
}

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
	sorted := slices.Clone(ids)
	slices.Sort(sorted)
	if len(slices.Compact(sorted)) != len(ids) {
		return nil, imageGone()
	}
	raw, ok := u.imagePaths(blockId, ids)
	if !ok {
		return nil, imageGone()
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

func imageGone() *AgentInputResult {
	r := refused(InputReasonImageGone, uimsg.Make("termupdate.conversation.image.gone"),
		"An image of this message is no longer available: add it again. Nothing was typed.")
	return &r
}

// placeholderBase is what the placeholder of a new image is told from (PlaceholderBase): the numbers the agent's process knows
// by its transcript, and those the watch saw (the transcript may not hold the message just sent yet). Only when the transcript
// cannot be read, the highest number the watch saw drawn stands in, if it heard the run from its start (a number it did not
// hear may be higher): then no placeholder can be told from an older one (errNoImageBase). A transcript the time ran out on is
// neither: companion.ErrImagesReading, and the next send goes on with it.
func (u *Updater) placeholderBase(ctx context.Context, blockId string, trace *sendTrace) (PlaceholderBase, error) {
	if u.env.Placeholders.Watch == nil || u.env.Placeholders.Base == nil {
		return PlaceholderBase{}, errNoImageBase
	}
	numbers, err := u.transcriptImages(ctx, blockId, trace)
	if errors.Is(err, companion.ErrImagesReading) {
		return PlaceholderBase{}, err
	}
	base, known := u.env.Placeholders.Base(blockId, numbers, err == nil)
	if run, _ := u.agentRun(blockId); known {
		if s := u.drafts.state(blockId); s.Numbered >= base.Above && s.Agent == (draftAgent{Pid: run.Pid, StartMs: run.PidStartMs}) && !slices.Contains(base.From, s.Numbered) {
			base.From = append(base.From, s.Numbered)
		}
	}
	trace.floor, trace.floored, trace.from = base.Above, true, base.From
	if !known {
		return PlaceholderBase{}, errNoImageBase
	}
	return base, nil
}

// transcriptImages is what the session's transcript tells of the numbers of the agent's process. The watch is told of the
// highest: a number drawn at or below it from now on is an older message's, since the process counts up from there.
func (u *Updater) transcriptImages(ctx context.Context, blockId string, trace *sendTrace) (companion.ImageNumbers, error) {
	if u.env.ImageNumbers == nil {
		return companion.ImageNumbers{}, errNoImageBase
	}
	// /resume in a running agent loads the session then, after a compaction that may be more recent than the process. A
	// compaction reports no start of a session.
	run, _ := u.agentRun(blockId)
	numbers, err := u.env.ImageNumbers(ctx, blockId, max(run.PidStartMs, run.SessionStartAt))
	trace.baseRead(numbers.Highest, err)
	if err == nil && u.env.Placeholders.Held != nil {
		u.env.Placeholders.Held(blockId, numbers.Highest)
	}
	return numbers, err
}

// settleImages asks the transcript about the image numbers the agent drew with no paste waiting for them (#3194): a resumed,
// resized or scrolled session shows its older messages again, and their numbers are no content of the prompt. Only a prompt
// known in every other way is asked about: nothing here makes one known. The error is why the doubt stays.
func (u *Updater) settleImages(ctx context.Context, blockId string, trace *sendTrace) error {
	if u.inputState(blockId).ImageDoubt == 0 {
		return nil
	}
	readCtx, cancel := baseContext(ctx)
	defer cancel()
	_, err := u.transcriptImages(readCtx, blockId, trace)
	return err
}

// baseContext bounds the read of the session's transcript: imageBaseBudget, and never the time that one image and what
// follows a refusal need before the route's deadline.
func baseContext(ctx context.Context) (context.Context, context.CancelFunc) {
	end := time.Now().Add(imageBaseBudget)
	if deadline, ok := ctx.Deadline(); ok {
		if last := deadline.Add(-imagesReserve - placeholderWaitMax); last.Before(end) {
			end = last
		}
	}
	return context.WithDeadline(ctx, end)
}

// baseRefusal is the refusal for a base that is not known. Only a transcript still being read is worth sending again for;
// anything else lasts, so its words give what works now.
func baseRefusal(name string, err error) AgentInputResult {
	if errors.Is(err, companion.ErrImagesReading) {
		return refused(InputReasonImageReading, uimsg.Make("termupdate.conversation.image.reading", "agent", name),
			fmt.Sprintf("This session of %s is long, and MoltenTerm has not finished reading which images it holds: send the message again, and the reading goes on from where it stopped. Nothing was typed.", name))
	}
	return refused(InputReasonImageBase, uimsg.Make("termupdate.conversation.image.base", "agent", name),
		fmt.Sprintf("MoltenTerm cannot read which images this session of %s already holds, so it cannot add one safely: paste the image in the terminal, or send the message without its images. Nothing was typed.", name))
}

// imagesEnd is when the images of a message must all be taken: imagesBudget from now, and imagesReserve before the route's
// deadline, so that what a refusal needs (the key that empties the prompt, or the words that say what stays in it) still has
// its time.
func (u *Updater) imagesEnd(ctx context.Context) time.Time {
	room := imagesBudget
	if deadline, ok := ctx.Deadline(); ok {
		room = min(room, time.Until(deadline)-imagesReserve)
	}
	return u.env.Now().Add(max(room, 0))
}

// awaitPlaceholders waits until want placeholders were counted, or wait passed: done tells which. Every look reads the checks
// again (recheck): one that fails ends the wait with what it says, and nothing more is pressed.
func (u *Updater) awaitPlaceholders(wait time.Duration, want int, seen func() int, recheck func() *ConversationResult) (done bool, late *ConversationResult) {
	deadline := u.env.Now().Add(wait)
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

// imageGap parts two images in the prompt.
const imageGap = " "

// imageTyping is what typing the images of a message needs of the message that holds them.
type imageTyping struct {
	ctx                  context.Context
	blockId, name, agent string
	paths                []string
	key                  func(typed bool, data string) *ConversationResult
	stillClear           func(typed bool) *ConversationResult
	wrap                 func(AgentInputResult) AgentInputResult
	trace                *sendTrace
}

// typeImages pastes each image's path into the prompt and waits for the agent to turn it into its placeholder, one after the
// other: the next is not pasted before the last one is seen. It returns no refusal when every placeholder is on the screen and
// Enter may be pressed, with the number of each image in the order of the paths; anything else is the refusal to give back, with
// the numbers of the images the agent took until then, and Enter is never pressed here.
//
// A way out after the first paste (a placeholder that does not come, the end of the images' time, a dialog, a human's key, a
// failure of any key) leaves something in the prompt that the watch cannot follow to the end: the agent may still draw a
// placeholder for a path it has not yet read. The prompt is then recorded as not known, and a later message needs the writer's
// "clear and send" before it types anything.
func (u *Updater) typeImages(t imageTyping) (numbers []int, rtn *ConversationResult) {
	t.trace.step = stepBase
	baseCtx, cancel := baseContext(t.ctx)
	base, err := u.placeholderBase(baseCtx, t.blockId, t.trace)
	cancel()
	if err != nil {
		res := convRefusal(t.wrap(baseRefusal(t.name, err)), false)
		return nil, &res
	}
	watch := u.env.Placeholders.Watch(t.blockId, base)
	defer watch.Release()
	t.trace.watch = watch.Look
	pasted := false
	defer func() {
		if pasted && rtn != nil {
			u.promptUnknown(t.blockId)
		}
	}()
	// taken gives the numbers of the first n images: one drawn after them is not MoltenTerm's.
	taken := func(n int) []int {
		drawn := watch.Numbers()
		return drawn[:min(n, len(drawn))]
	}
	end := u.imagesEnd(t.ctx)
	for i, path := range t.paths {
		t.trace.step, t.trace.image = stepImage, i+1
		typed := i > 0
		if typed {
			if !u.env.Now().Before(end) {
				return taken(i), u.imageMissing(t, watch, true)
			}
			if r := t.key(true, imageGap); r != nil {
				return taken(i), r
			}
		}
		watch.Expect(imageName(path))
		pasted = true
		if r := t.key(typed, pasteStart+path+pasteEnd); r != nil {
			return taken(i), r
		}
		full := imageWait(path)
		wait := min(full, end.Sub(u.env.Now()))
		done, late := u.awaitPlaceholders(wait, i+1, watch.Seen, func() *ConversationResult { return t.stillClear(true) })
		if late != nil {
			// Somebody typed after the paste, which the agent reads first: its number tells this image from one they paste.
			u.awaitPlaceholders(min(imageLateWait, end.Sub(u.env.Now())), i+1, watch.Seen, func() *ConversationResult { return nil })
			return taken(i + 1), late
		}
		if !done {
			return taken(i + 1), u.imageMissing(t, watch, wait < full)
		}
	}
	return watch.Numbers(), nil
}

// imagesLeft says what a refusal inside typeImages left in the prompt: the paste of the images, never the text, which is typed
// after all of them. typeImages' refusals call that Typed (something of MoltenTerm's is there), and the window would take it
// for the text.
func imagesLeft(res ConversationResult) ConversationResult {
	res.Pasted, res.Typed = res.Typed, false
	return res
}

// promptUnknown tells the watch that the prompt holds what it cannot follow.
func (u *Updater) promptUnknown(blockId string) {
	if u.env.Placeholders.Unknown != nil {
		u.env.Placeholders.Unknown(blockId)
	}
}

// imageMissing is the refusal for a placeholder that did not come (slow: because the time for all the images ran out). What
// MoltenTerm pasted is emptied again when that is safe: every check holds, no human's text is there, the watch still sees the
// paste as the prompt's content, and the agent's output shows that it landed (its name echoed, a placeholder). Ctrl+C on a
// prompt that may be empty already arms the agent's exit, so when the state after the paste cannot be told, nothing is
// pressed, and the refusal says so and offers the terminal. The words of the two refusals that leave the paste in the prompt
// say what is there and what the next send does, so the result is neither Typed nor Pasted: a line of the window's own about
// the prompt would repeat them, and once said that it cannot tell what is there, contradict them.
func (u *Updater) imageMissing(t imageTyping, watch PasteWatch, slow bool) *ConversationResult {
	why := "did not take the image"
	if slow {
		why = "did not take all the images in time"
	}
	left := func(words *uimsg.Text, text string) *ConversationResult {
		r := refused(InputReasonImageMissing, words, text)
		r.Offer = OfferGoto
		res := convRefusal(t.wrap(r), false)
		return &res
	}
	in := u.inputState(t.blockId)
	keys, clearable := []string{clearInputKey(t.agent)}, true
	if t.agent == molten.AgentIdCodex {
		// Its Ctrl+C alone could close it, and its Ctrl+U empties one line (#3152).
		keys, clearable = clearLineKeys(t.agent, in, false, true)
	}
	if !in.Own || !clearable || !watch.Landed() || u.agentWorking(t.blockId) {
		words := uimsg.Make("termupdate.conversation.image.missingleft", "agent", t.name)
		if slow {
			words = uimsg.Make("termupdate.conversation.image.slowleft", "agent", t.name)
		}
		return left(words, fmt.Sprintf("%s %s, and MoltenTerm cannot tell what its paste left in the prompt, so it pressed nothing: look at the terminal. Enter was not pressed.", t.name, why))
	}
	for _, k := range keys {
		if r := t.key(true, k); r == nil {
			continue
		}
		words := uimsg.Make("termupdate.conversation.image.missingkept", "agent", t.name)
		if slow {
			words = uimsg.Make("termupdate.conversation.image.slowkept", "agent", t.name)
		}
		return left(words, fmt.Sprintf("%s %s, and what MoltenTerm pasted stays in its prompt: clear it there. Enter was not pressed.", t.name, why))
	}
	words := uimsg.Make("termupdate.conversation.image.missing", "agent", t.name)
	if slow {
		words = uimsg.Make("termupdate.conversation.image.slow", "agent", t.name)
	}
	r := refused(InputReasonImageMissing, words,
		fmt.Sprintf("%s %s: nothing was sent, and the prompt was emptied again. Your message and its images are still here.", t.name, why))
	res := convRefusal(t.wrap(r), false)
	return &res
}
