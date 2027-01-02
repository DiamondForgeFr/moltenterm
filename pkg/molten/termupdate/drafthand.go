// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// How a terminal's draft goes from the agent's prompt to the message field, and back, when the display switches (#3197). The
// switch never waits: it only says where the draft goes, and a worker of the terminal brings it there, at once when the prompt
// can take it, otherwise as soon as it can. It never presses Enter.
//
// To the field: the prompt is read, and keeps its text. To the prompt: one rewrite puts the draft there, after the images only
// the conversation has were pasted by their paths; while the agent works they wait for its rest.

const (
	// layRounds bounds the keys of one hand-over: each round starts from what the prompt is known to hold.
	layRounds = 8
	// lateQuiet: a hand-over that had to wait changes the prompt only this long after a person last typed there.
	lateQuiet = 3 * time.Second
	// The waits between two tries: the agent's states wake the worker too, and start them again. handSeldom is the one after a key
	// that nothing answered.
	handWaitMin = 250 * time.Millisecond
	handWaitMax = 5 * time.Second
	handSeldom  = 10 * time.Second
	handTimeout = time.Minute
	// handTries: a hand-over that pressed keys this many times to no end presses no more until something changes (handSign).
	// handTriesInAll: and this many times whatever the agent's states, each turn of an agent that answers no key having its own.
	handTries      = 3
	handTriesInAll = 6
	// handTriesNoRun: after this many looks in a row (half a minute) at an agent whose run is not known, or that is behind another
	// program, the draft is said to stay behind.
	handTriesNoRun = 9

	// Why a hand-over waits, next to the reasons of a PromptAnswer.
	handReasonNoAgent = "noagent"
	handReasonImages  = "images"
	handReasonRounds  = "rounds"
	// handReasonOnlyThere: the prompt holds an image that is nowhere else, and that the rewrite would lose.
	handReasonOnlyThere = "onlythere"
)

// ConversationDraft makes the change of a window, follows a switch, and gives the draft.
func (u *Updater) ConversationDraft(req DraftRequest) (DraftView, error) {
	if !draftBlockPattern.MatchString(req.BlockId) {
		return DraftView{}, fmt.Errorf("no terminal given")
	}
	was := u.drafts.state(req.BlockId).Draft.Images
	var refused *AgentInputResult
	switch {
	case req.Send != nil && req.Edit == nil:
		return DraftView{}, fmt.Errorf("no message given")
	case req.Send != nil:
		var err error
		if refused, err = u.sendOut(req.BlockId, *req.Send, *req.Edit); err != nil {
			return DraftView{}, err
		}
	case req.Edit != nil:
		if _, ok := u.drafts.edit(req.BlockId, *req.Edit); !ok {
			return DraftView{}, fmt.Errorf("this is no draft")
		}
	}
	if req.Cancel != "" {
		u.cancelOut(req.BlockId, req.Cancel)
	}
	if req.Resend != "" {
		u.sendOutAgain(req.BlockId, req.Resend)
	}
	if req.Send != nil || req.Cancel != "" || req.Resend != "" {
		u.runsOutbox(req.BlockId)
	}
	if req.Retry != "" {
		u.refusesImages(req.BlockId, "", DraftImage{Id: req.Retry})
	}
	switch req.Shows {
	case "":
		now := u.drafts.state(req.BlockId).Draft
		if req.Retry != "" || len(was) != len(now.Images) || !now.holdsAll(was) {
			u.spawnHand(req.BlockId, u.drafts.laysImages(req.BlockId))
		}
	case DraftToPrompt, DraftToField:
		u.headDraft(req.BlockId, req.Shows)
	default:
		return DraftView{}, fmt.Errorf("unknown display %q", req.Shows)
	}
	view := u.drafts.view(req.BlockId)
	view.Refused = refused
	return view, nil
}

func (u *Updater) headDraft(blockId string, dir string) {
	u.drafts.with(blockId, func(p *draftPane) { p.shown = dir })
	u.spawnHand(blockId, u.drafts.heads(blockId, dir))
}

func (u *Updater) spawnHand(blockId string, start bool) {
	switch {
	case !start:
	case u.spawn != nil:
		u.spawn(func() { u.handDraft(blockId) })
	default:
		go u.handDraft(blockId)
	}
}

// ResumeDrafts goes on with the hand-overs that waited when MoltenTerm stopped, and forgets the drafts of the terminals that
// are gone.
func (u *Updater) ResumeDrafts(gone func(blockId string) bool) {
	for _, blockId := range u.drafts.kept() {
		if gone(blockId) {
			u.drafts.forget(blockId)
			continue
		}
		u.followsDoubt(blockId)
		u.runsOutbox(blockId)
		if dir := u.drafts.state(blockId).Dir; dir != "" {
			u.headDraft(blockId, dir)
		}
	}
}

func (u *Updater) handDraft(blockId string) {
	defer func() {
		if panicked := recover(); panicked != nil {
			panichandler.PanicHandler("molten:termupdate:handDraft", panicked)
			u.drafts.dropped(blockId)
		}
	}()
	for try := 0; ; try++ {
		done, again, wait := u.handStep(blockId, try)
		if done {
			return
		}
		switch {
		case again:
			try = -1
		case u.rests(blockId, wait):
			try = 0
		}
	}
}

// rests waits for wait to pass, however long it takes when it is 0, or for something to change, which it tells.
func (u *Updater) rests(blockId string, wait time.Duration) (poked bool) {
	var over <-chan time.Time
	if wait > 0 {
		timer := time.NewTimer(wait)
		defer timer.Stop()
		over = timer.C
	}
	select {
	case <-u.drafts.poked(blockId):
		return true
	case <-over:
		return false
	}
}

// handSign is what may change the fate of a hand-over that came to nothing: a switch, a change made in a window, a key typed in
// the terminal, another agent or another state of it.
type handSign struct {
	handCause
	state string
	since int64
}

// handCause is the part of it that is no state of the agent.
type handCause struct {
	turn, edits int
	typed       int64
	agent       draftAgent
}

func (u *Updater) handSign(blockId string, dir string) handSign {
	run, _ := u.agentRun(blockId)
	cause := handCause{typed: u.promptKeys(blockId).Typed, agent: draftAgent{Pid: run.Pid, StartMs: run.PidStartMs}}
	sign := handSign{handCause: cause, state: run.State, since: run.StateSince}
	sign.turn, sign.edits = u.drafts.counts(blockId)
	if dir == draftToImages {
		// The words typed in the field change nothing for its images, whose own changes are turns.
		sign.edits = 0
	}
	return sign
}

// handStep is one try. done: the draft goes nowhere any more; again: a switch came meanwhile, which is not to wait.
func (u *Updater) handStep(blockId string, try int) (done bool, again bool, wait time.Duration) {
	dir, turn := u.drafts.goal(blockId)
	sign, pressed := u.handSign(blockId, dir), u.prompts.pressed(blockId)
	if dir != "" && u.drafts.triedInVain(blockId, sign, 0) >= handTries {
		return false, u.drafts.turned(blockId, turn), handSeldom
	}
	ctx, cancel := context.WithTimeout(context.Background(), handTimeout)
	defer cancel()
	r := handed{arrived: true}
	if dir != "" {
		r = u.hand(ctx, blockId, dir, try > 0)
	}
	if r.arrived {
		done = u.drafts.arrived(blockId, turn, r.behind)
		return done, !done, 0
	}
	stops := u.prompts.pressed(blockId) > pressed && u.drafts.triedInVain(blockId, sign, 1) >= handTries
	lost := try >= handTriesNoRun && (r.reason == InputReasonUnsettled || r.reason == InputReasonNotForeground)
	switch {
	case dir == draftToImages && lost:
		// The send says what becomes of them.
		done = u.drafts.arrived(blockId, turn, "")
		return done, !done, 0
	case dir == draftToImages:
	case stops || lost:
		u.drafts.setBehind(blockId, u.behindUnread(blockId, dir))
	case r.reason == handReasonImages:
		// The text is in the prompt without them: an Enter pressed there now sends it alone.
		u.drafts.setBehind(blockId, DraftBehindUnsent)
	case dir == DraftToField && r.reason != PromptReasonTyping && r.reason != InputReasonBusy && !u.promptKnownEmpty(blockId):
		u.drafts.setBehind(blockId, DraftBehindWaiting)
	}
	wait = min(handWaitMin<<min(try, 8), handWaitMax)
	switch {
	case r.reason == PromptReasonNoAnswer, r.reason == PromptReasonWriteFailed:
		wait = handSeldom
	case r.reason == handReasonNoAgent, lost && r.reason == InputReasonUnsettled:
		// An agent that starts tells its state, and so does a run that becomes known.
		wait = 0
	case lost:
		// Nothing tells that the other program ended.
		wait = handSeldom
	}
	return false, u.drafts.turned(blockId, turn), wait
}

// handed is what one try came to. behind: what stays on its side (DraftBehind*); reason: why it is to be tried again.
type handed struct {
	arrived bool
	behind  string
	reason  string
}

func handLater(reason string) handed {
	return handed{reason: reason}
}

// handOf reads an answer that is not the one hoped for.
func handOf(answer PromptAnswer, behind string) handed {
	if answer.Result == PromptNotNow || answer.Result == PromptUnsure || answer.Reason == PromptReasonWriteFailed {
		return handLater(answer.Reason)
	}
	return handed{arrived: true, behind: behind}
}

func (u *Updater) hand(ctx context.Context, blockId string, dir string, late bool) handed {
	if dir == draftToImages {
		run, _ := u.agentRun(blockId)
		switch {
		case !u.drafts.state(blockId).imagesToLay():
			return handed{arrived: true}
		case run.Running && !u.takesImages(blockId):
			return handLater(handReasonImages)
		}
	}
	if (late || dir == draftToImages) && dir != DraftToField && u.env.Now().UnixMilli()-u.promptKeys(blockId).Typed < lateQuiet.Milliseconds() {
		return handLater(PromptReasonTyping)
	}
	if !u.begin(blockId) {
		return handLater(InputReasonBusy)
	}
	u.drafts.takesTurn(blockId, true)
	defer func() {
		u.drafts.takesTurn(blockId, false)
		u.end(blockId)
	}()
	st, out := u.inspect(ctx, blockId)
	if out != nil {
		return handed{arrived: true}
	}
	if st.adapter == nil {
		run, ok := u.agentRun(blockId)
		switch {
		case ok && run.Running:
			// Its process is starting, or is behind another program.
			return handLater(InputReasonNotForeground)
		case dir == DraftToPrompt && !u.drafts.state(blockId).Draft.empty():
			return handLater(handReasonNoAgent)
		}
		// Nothing is left to hand over: the prompt of the next agent is empty.
		return handed{arrived: true}
	}
	u.drafts.update(blockId, func(s *draftState) { s.agentIs(draftAgentOf(st.agent)) })
	u.awaitsProof(blockId, 0)
	if why := u.promptHelper(blockId, st); why != "" {
		if run, ok := u.agentRun(blockId); !ok || !run.Running {
			// Right after MoltenTerm's own start, the process is there before its run is known, and the run says whether it has the
			// helper.
			return handLater(InputReasonUnsettled)
		}
		if dir == DraftToField {
			return handed{arrived: true, behind: u.behindUnhelped(blockId, st, why)}
		}
		return handed{arrived: true, behind: u.behindUnread(blockId, dir)}
	}
	if dir == draftToImages {
		return u.checkImages(ctx, blockId, st)
	}
	if dir == DraftToField {
		if answer := u.lookAtPrompt(ctx, blockId, st, true, 0); answer.Result != PromptText {
			return handOf(answer, DraftBehindUnread)
		}
		return handed{arrived: true}
	}
	answer, left := u.lay(ctx, blockId, st, func(s draftState) draftText { return s.Draft }, func() bool { return u.takesImages(blockId) }, true, 0)
	switch {
	case answer.Result != PromptWritten:
		return handOf(answer, DraftBehindUnsent)
	case len(left) == 0:
		return handed{arrived: true}
	case !u.takesImages(blockId):
		return handLater(handReasonImages)
	}
	return handed{arrived: true, behind: DraftBehindUnsent}
}

// behindUnread is what stays on its side where the prompt cannot be read: nothing, when there is nothing.
func (u *Updater) behindUnread(blockId string, dir string) string {
	switch {
	case dir == DraftToField && !u.promptKnownEmpty(blockId):
		return DraftBehindUnread
	case dir == DraftToPrompt && !u.drafts.state(blockId).Draft.empty():
		return DraftBehindUnsent
	}
	return ""
}

// behindUnhelped is what stays in a prompt that is never read, for why (#3240): only a text that something shows there. The
// watch knows nothing for sure of such a prompt once the app restarted, or after a message typed there, and a line about a text
// that may not be there would come back at each switch.
func (u *Updater) behindUnhelped(blockId string, st shellState, why string) string {
	in, s := u.inputState(blockId), u.drafts.state(blockId)
	restored, _ := u.restoredText(blockId, in)
	switch {
	case !in.Foreign && !in.Own && !in.Pasting && !restored && s.Next == nil && s.Raw == "":
		return ""
	case why == PromptReasonNoHelper && u.restartGivesHelper(blockId, st):
		return DraftBehindOlder
	}
	return DraftBehindUnread
}

// restartGivesHelper: the agent started before an update of MoltenTerm, and Update terminal gives it the prompt's helper.
func (u *Updater) restartGivesHelper(blockId string, st shellState) bool {
	run, hasRun := u.env.AgentRun(blockId)
	outdated, ok := Assess(st.job, false, run, hasRun, u.env.Current, u.env.Integration)
	if !ok || outdated.Reason == ReasonPreviousLogin {
		return false
	}
	var report molten.AgentIntegrationReport
	if u.env.Integration != nil {
		report, _ = u.env.Integration(blockId)
	}
	return u.env.SettingsSetEditor == nil || !u.env.SettingsSetEditor(report, u.env.Cwd(st.agent.Pid))
}

// unreadGone: the prompt that could not be read is no more, with its agent, or shows empty on the screen.
func (u *Updater) unreadGone(blockId string, gone func(p *draftPane) bool) {
	stale := false
	is := func(p *draftPane) bool {
		return !p.handing && (p.behind == DraftBehindUnread || p.behind == DraftBehindOlder) && gone(p)
	}
	u.drafts.with(blockId, func(p *draftPane) { stale = is(p) })
	if !stale {
		return
	}
	u.drafts.change(blockId, func(p *draftPane) {
		if is(p) {
			p.behind = ""
		}
	})
}

// seenEmpty: a window read the agent's prompt on the screen, and it holds nothing.
func (u *Updater) seenEmpty(blockId string) {
	if u.drafts.knows(blockId) {
		u.unreadGone(blockId, func(*draftPane) bool { return true })
	}
}

// takesImages: the agent rests, so an image pasted now gets its number before anything else draws one.
func (u *Updater) takesImages(blockId string) bool {
	run, ok := u.agentRun(blockId)
	return ok && run.Running && run.State != molten.AgentStateWorking && run.State != molten.AgentStateWaiting && u.env.ImagePath != nil
}

// promptKnownEmpty tells whether the prompt holds nothing for sure, so that no key is pressed to read it. What a person typed
// there since the last reading is never told from their keys alone: an Enter may have chosen a file of a list.
func (u *Updater) promptKnownEmpty(blockId string) bool {
	in, s := u.inputState(blockId), u.drafts.state(blockId)
	// A run counts as fresh until a key is heard, and MoltenTerm may have put the draft in its prompt already.
	if in.Foreign || in.Own || in.Pasting || s.Next != nil || s.Raw != "" {
		return false
	}
	if u.freshRun(blockId, in) {
		return true
	}
	restored, _ := u.restoredText(blockId, in)
	return in.Known && !restored && u.promptKeys(blockId).Typed <= s.LookedAt
}

// promptAsLeft: the prompt holds what it did at the last look, as far as the watch can tell.
func (u *Updater) promptAsLeft(blockId string) bool {
	if u.promptKnownEmpty(blockId) {
		return true
	}
	in, s := u.inputState(blockId), u.drafts.state(blockId)
	return in.Known && (in.Foreign || in.Own) && !in.Pasting && s.Raw != "" && u.promptKeys(blockId).Typed <= s.LookedAt
}

// lookAtPrompt brings what the prompt holds into the draft. The caller has the terminal's turn. wait: how long it waits for a
// person who types.
func (u *Updater) lookAtPrompt(ctx context.Context, blockId string, st shellState, promptFirst bool, wait time.Duration) PromptAnswer {
	at := u.env.Now().UnixMilli() - 1
	answer := PromptAnswer{Result: PromptText}
	if !u.promptKnownEmpty(blockId) {
		answer = u.askWhenQuiet(ctx, blockId, st, nil, wait)
	}
	if answer.Result == PromptText {
		u.promptSeen(blockId, answer, promptFirst, at)
	}
	return answer
}

func (u *Updater) askWhenQuiet(ctx context.Context, blockId string, st shellState, change *promptChange, wait time.Duration) PromptAnswer {
	deadline := u.env.Now().Add(wait)
	u.loadPrompt(blockId, st.job)
	for {
		run, _ := u.agentRun(blockId)
		if u.promptHeld(blockId, st) == "" && u.prompts.earlierWaits(blockId, st.agent, u.promptKeys(blockId), tookAt(run), u.env.Now().UnixMilli()) {
			return PromptAnswer{Result: PromptNotNow, Reason: PromptReasonNoAnswer}
		}
		answer := u.askInTurn(ctx, blockId, st, change)
		if answer.Reason != PromptReasonTyping {
			return answer
		}
		for u.typing(blockId) {
			if ctx.Err() != nil || !u.env.Now().Before(deadline) {
				return answer
			}
			u.env.Sleep(promptPoll)
		}
	}
}

// promptSeen: the prompt holds the text of answer, asked for at.
func (u *Updater) promptSeen(blockId string, answer PromptAnswer, promptFirst bool, at int64) {
	typed := u.promptKeys(blockId).Typed
	was := u.drafts.state(blockId)
	paths := litterOf(was.Folder, answer.Text)
	litter := len(paths) > 0
	// The path of an image that the agent did not take lies there: a number drawn since is another one's, pasted by a person.
	lies := func(i DraftImage) bool {
		return slices.ContainsFunc(paths, func(path string) bool { return i.Id != "" && strings.Contains(path, i.Id) })
	}
	u.drafts.change(blockId, func(p *draftPane) {
		s := &p.state
		s.notTaken(slices.DeleteFunc(slices.Clone(s.Pasted), func(i DraftImage) bool { return !lies(i) }))
		s.Pasted = slices.DeleteFunc(slices.Clone(s.Pasted), lies)
		quiet := typed <= s.LookedAt
		// Before a restart, a person may have pasted an image that nothing tells from MoltenTerm's own. Shown twice, it is not lost.
		ours := quiet && s.LookedAt >= u.drafts.since
		s.promptIs(s.read(answer.Text, answer.Shell, ours, paths), answer.Text, !quiet, promptFirst, at)
		s.Litter = litter
		s.numbered(s.Prompt.Images)
		if p.behind != DraftBehindUnsent {
			p.behind = ""
		}
	})
	// The watch follows keys, and may be wrong of what they did.
	in := u.inputState(blockId)
	empty := !in.Foreign && !in.Own && !in.Restored
	if u.env.PromptBecame != nil && (!in.Known || empty != (answer.Text == "")) {
		u.env.PromptBecame(blockId, answer.Text, at)
	}
}

// litterOf finds the paths MoltenTerm pasted from folder that lie in a text: the agent did not take those images.
func litterOf(folder string, text string) []string {
	if folder == "" {
		return nil
	}
	return regexp.MustCompile(regexp.QuoteMeta(folder)+`[0-9a-f]{32}\.(png|jpe?g|gif|webp)`).FindAllString(text, -1)
}

// pastesFrom keeps the folder of the copies, as its path is typed.
func (s *draftState) pastesFrom(paths []string) {
	if len(paths) > 0 {
		s.Folder = paths[0][:strings.LastIndex(paths[0], "/")+1]
	}
}

// inPrompt is a text of the draft as the prompt's editor gives it: the numbers of its images, and no "!" in the shell mode.
func inPrompt(d draftText, held []DraftImage, shell bool) string {
	text := toPrompt(d, held)
	if shell {
		text = strings.TrimPrefix(text, shellPrefix)
	}
	return text
}

// rewritePrompt puts want in the place of what the prompt held last, and keeps what came of it. Every image of want is in the
// prompt.
func (u *Updater) rewritePrompt(ctx context.Context, blockId string, st shellState, want draftText, wait time.Duration) PromptAnswer {
	s := u.drafts.state(blockId)
	held, expected := s.Prompt, s.Raw
	// An image that leaves the prompt is gone for good. One that the draft or the message names leaves it in no rewrite that has not
	// heard of it: somebody pasted it a moment ago.
	if slices.ContainsFunc(held.Images, func(i DraftImage) bool { return i.inPromptOnly() && s.claims(i) && !want.holds(i) }) {
		return PromptAnswer{Result: PromptRefused, Reason: handReasonOnlyThere}
	}
	text := heldBack(inPrompt(want, held.Images, u.inputState(blockId).Shell))
	if reason := rewriteRefusal(expected, text); reason != "" {
		return PromptAnswer{Result: PromptRefused, Reason: reason}
	}
	want.Images = slices.Clone(want.Images)
	for i, image := range want.Images {
		at := slices.IndexFunc(held.Images, func(h DraftImage) bool { return sameImage(h, image) })
		if at < 0 {
			// The prompt was emptied just now.
			return PromptAnswer{Result: PromptNotNow, Reason: PromptReasonTyping}
		}
		want.Images[i].N = held.Images[at].N
	}
	at := u.env.Now().UnixMilli() - 1
	u.drafts.update(blockId, func(s *draftState) { s.Next = &want })
	if len(s.Outbox) > 0 && u.drafts.keeps(blockId) != nil {
		// After a stop, a message's words in the prompt would be taken for a person's, and join the draft.
		u.drafts.update(blockId, func(s *draftState) { s.Next = nil })
		return PromptAnswer{Result: PromptNotNow, Reason: InputReasonNotKept}
	}
	answer := u.askWhenQuiet(ctx, blockId, st, &promptChange{expected: expected, text: text}, wait)
	if answer.Result == PromptUnsure {
		return answer
	}
	u.drafts.update(blockId, func(s *draftState) {
		if answer.Result == PromptWritten {
			s.written(want, text, at)
		} else {
			s.Next, s.Emptied = nil, false
		}
	})
	if answer.Reason == PromptReasonChanged {
		u.promptSeen(blockId, answer, false, at)
	}
	return answer
}

// lay brings the prompt to hold target, which is told from the draft as it is at each round: what the prompt holds and nobody
// knew of joins the draft first. PromptWritten: it does, but for the images of left. textFirst: somebody looks at the prompt, and
// its images may take long (the session to read, a number that is not the expected one), so the text does not wait for them.
// takes: whether an image may be pasted now.
func (u *Updater) lay(ctx context.Context, blockId string, st shellState, target func(s draftState) draftText, takes func() bool, textFirst bool, wait time.Duration) (answer PromptAnswer, left []DraftImage) {
	// pasted: the images that were missing when MoltenTerm last pasted some. It goes on as long as the agent takes them, and
	// tries once more when it takes none: a number too high to be told from an old one is known the next time (stray).
	looked, pasted, stuck := false, 0, 0
	failed := map[string]int{}
	for rounds := layRounds; rounds > 0; rounds-- {
		if u.drafts.isAwaited(blockId) {
			return PromptAnswer{Result: PromptNotNow, Reason: InputReasonBusy}, nil
		}
		u.provesSent(blockId)
		s, in := u.drafts.state(blockId), u.inputState(blockId)
		want, missing := s.wanted(target(s))
		if s.Next == nil {
			if pasted > 0 && len(missing) >= pasted {
				stuck++
				if u.agentWorking(blockId) {
					// The prompt was read, and has none of them: what the agent draws in its turn may hide the number, or be taken
					// for it. Another try would paste them a second time.
					return PromptAnswer{Result: PromptNotNow, Reason: handReasonImages}, nil
				}
			}
			pasted = 0
		}
		// A rewrite says by itself that the prompt holds something else. An image pasted after a text nobody knew of would lose its
		// place, and a shell command would be taken for a message.
		pastes := len(missing) > 0 && stuck < 2 && !s.Litter && takes()
		if s.Next != nil || (!looked && (pastes || in.Shell) && !u.promptAsLeft(blockId)) {
			if answer = u.lookAtPrompt(ctx, blockId, st, false, wait); answer.Result != PromptText {
				return answer, nil
			}
			looked = true
			continue
		}
		switch {
		case in.Shell && !strings.HasPrefix(want.Text, shellPrefix) && !(want.empty() && len(missing) == 0):
			answer = u.leaveShell(ctx, blockId, st, s, wait)
		case pastes && !(textFirst && pasted == 0 && stuck == 0 && !want.same(s.Prompt)):
			pasted = len(missing)
			if u.agentWorking(blockId) {
				// One at a time: only the prompt tells its number then, and two would be taken for each other if one is refused.
				missing = missing[:1]
				rounds += 2
			}
			if image := u.pasteForDraft(ctx, blockId, st, missing, takes); image.Id != "" && !u.agentWorking(blockId) {
				if failed[image.Id]++; failed[image.Id] >= imageTries {
					u.refusesImages(blockId, InputReasonImageMissing, image)
				}
			}
			continue
		case want.same(s.Prompt) && !s.Litter:
			return PromptAnswer{Result: PromptWritten}, missing
		default:
			answer = u.rewritePrompt(ctx, blockId, st, want, wait)
		}
		if answer.Result != PromptWritten && answer.Result != PromptUnsure && answer.Reason != PromptReasonChanged {
			return answer, nil
		}
	}
	return PromptAnswer{Result: PromptNotNow, Reason: handReasonRounds}, nil
}

// leaveShell takes the prompt out of the agent's shell mode, in which a message of the draft would run as a command: the text goes
// first, then the Backspace that leaves the mode (shellmode.go).
func (u *Updater) leaveShell(ctx context.Context, blockId string, st shellState, s draftState, wait time.Duration) PromptAnswer {
	if s.Raw != "" {
		answer := u.rewritePrompt(ctx, blockId, st, draftText{}, wait)
		if answer.Reason == handReasonOnlyThere {
			answer.Reason = InputReasonShellMode
		}
		return answer
	}
	if r := u.draftKey(ctx, blockId, st)(false, keyBackspace); r != nil || u.inputState(blockId).Shell {
		return PromptAnswer{Result: PromptNotNow, Reason: InputReasonShellMode}
	}
	return PromptAnswer{Result: PromptWritten}
}

// draftKey types one key of a hand-over, only while nothing holds the prompt.
func (u *Updater) draftKey(ctx context.Context, blockId string, st shellState) func(typed bool, data string) *ConversationResult {
	return func(typed bool, data string) *ConversationResult {
		// In a turn, the key that empties the prompt stops the agent.
		before := func() bool {
			return u.promptHeld(blockId, st) == "" && !(data == keyClearInput && u.agentWorking(blockId))
		}
		sent, err := u.sendCheckedSteps(ctx, blockId, st.agent, st.shell.Pid, []string{data}, sendOptions{own: true, before: before})
		if err == nil && sent {
			return nil
		}
		res := convRefusal(refusedBusy(), typed)
		return &res
	}
}

// pasteForDraft pastes the images the prompt does not hold by their paths, at the end of it. Whatever came of it is read from
// the prompt after. failed: the image the agent did not take, if it was asked; an image that cannot be pasted at all is refused
// here.
func (u *Updater) pasteForDraft(ctx context.Context, blockId string, st shellState, images []DraftImage, takes func() bool) (failed DraftImage) {
	var paths []string
	var pasting []DraftImage
	for _, image := range images {
		forms, refusal := u.imageRefusal(blockId, []string{image.Id})
		if refusal != nil {
			u.refusesImages(blockId, refusal.Reason, image)
		} else if len(pasting) < MaxConversationImages {
			image.N = 0
			paths, pasting = append(paths, forms...), append(pasting, image)
		}
	}
	if len(paths) == 0 {
		return DraftImage{}
	}
	u.drafts.update(blockId, func(s *draftState) {
		next := tokensOf(s.Prompt)
		for i := range pasting {
			next = append(next, draftToken{text: imageMark, image: &pasting[i]})
		}
		text := textOf(next)
		s.Next, s.Pasted = &text, pasting
		s.pastesFrom(paths)
	})
	key := u.draftKey(ctx, blockId, st)
	working := u.agentWorking(blockId)
	numbers, refusal := u.typeImages(imageTyping{
		ctx: ctx, blockId: blockId, name: st.adapter.Name(), agent: st.agent.Agent, paths: paths,
		key: func(typed bool, data string) *ConversationResult {
			if data == imageGap && u.drafts.isAwaited(blockId) {
				// The image before has its number: what waits for the terminal goes first, and the other images after it.
				res := convRefusal(refusedBusy(), typed)
				return &res
			}
			return key(typed, data)
		},
		stillClear: func(typed bool) *ConversationResult {
			if u.promptHeld(blockId, st) == "" && takes() {
				return nil
			}
			res := convRefusal(refusedBusy(), typed)
			return &res
		},
		wrap:  func(r AgentInputResult) AgentInputResult { return r },
		trace: &sendTrace{},
	})
	if !working && !u.agentWorking(blockId) {
		// In a turn, the agent may write any image's number: the prompt tells, once it is read.
		u.sawPasted(blockId, numbers)
	}
	switch {
	case refusal == nil:
	case refusal.Reason == InputReasonImageBase:
		u.refusesImages(blockId, refusal.Reason, pasting...)
	case refusal.Reason == InputReasonImageMissing && len(numbers) < len(pasting):
		return pasting[len(numbers)]
	}
	return DraftImage{}
}

// sawPasted: the numbers the agent drew for the images just pasted, in their order.
func (u *Updater) sawPasted(blockId string, numbers []int) {
	u.drafts.update(blockId, func(s *draftState) {
		s.Pasted = slices.Clone(s.Pasted)
		for i := range min(len(s.Pasted), len(numbers)) {
			s.Pasted[i].N = numbers[i]
		}
		s.numbered(s.Pasted)
	})
}

// draftEmptied: the watch saw a key that empties the prompt (Enter, Ctrl+C). byHand: a person's. In an editor of theirs, it is no
// such key. MoltenTerm's own empties it for a command of its panel, or sends a message.
func (u *Updater) draftEmptied(blockId string, byHand bool, byEnter bool) {
	switch {
	case !byHand:
		u.drafts.emptied(blockId, (*draftState).promptCleared)
	case u.prompts.editor(blockId).process.pid == 0:
		at := u.env.Now().UnixMilli()
		u.drafts.emptied(blockId, func(s *draftState) { s.promptKeyed(byEnter, at) })
		if byEnter {
			u.followsDoubt(blockId)
		}
	}
}
