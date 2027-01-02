// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"maps"
	"slices"
	"strings"
	"time"
)

// An image of the message field is laid in the agent's prompt as soon as it is added (#3197), so that one the agent does not take
// says so where it stands, and not when the message leaves. The worker of the hand-overs does it (drafthand.go), behind the same
// checks: the images go alone, the words stay in the field. While the agent works nothing tells an image's number from another
// one's for sure, so the image waits for its rest. An image taken out of the field leaves the prompt the same way.
//
// A message whose images are there already is laid around them (sendLaid): they are not pasted again.

const (
	// draftToImages is where a draft goes whose images alone are laid.
	draftToImages = "images"
	// imageTries: an image that the agent did not take is pasted once more. A number too high to be told from an old one is known by
	// then.
	imageTries = 2
	// workerWait bounds how long a message waits for a worker that has the terminal's turn: an image takes up to a few seconds.
	workerWait = 15 * time.Second
)

// imagesToLay: an image of the draft was neither laid nor refused, or the prompt holds one that left the draft.
func (s draftState) imagesToLay() bool {
	fresh := func(i DraftImage) bool { return i.Id != "" && s.Refused[i.Id] == "" && !s.Prompt.holds(i) }
	left := func(i DraftImage) bool { return i.Id != "" && !s.claims(i) }
	return slices.ContainsFunc(s.Draft.Images, fresh) || slices.ContainsFunc(s.Prompt.Images, left)
}

// withImages is what the prompt holds, with the images of the draft and no other copy of MoltenTerm's.
func (s draftState) withImages() draftText {
	kept := s.Prompt.without(func(i DraftImage) bool { return i.Id != "" && !s.claims(i) })
	tokens := tokensOf(kept)
	for _, image := range eachOnce(s.Draft.Images) {
		if image.Id != "" && s.Refused[image.Id] == "" && !kept.holds(image) {
			tokens = append(tokens, draftToken{text: imageMark, image: &image})
		}
	}
	return textOf(tokens)
}

// refusals drops what is said of an image that is in the prompt after all, or in the draft no more.
func (s *draftState) refusals() {
	stale := func(id string) bool {
		image := DraftImage{Id: id}
		return s.Prompt.holds(image) || !s.claims(image)
	}
	for id := range s.Refused {
		if stale(id) {
			s.refuses(id, "")
		}
	}
}

// refuses keeps why the agent did not take an image (InputReasonImage*), "" for nothing. The maps of the copies stay as they are.
func (s *draftState) refuses(id string, reason string) {
	refused := maps.Clone(s.Refused)
	delete(refused, id)
	if reason != "" {
		if refused == nil {
			refused = map[string]string{}
		}
		refused[id] = reason
	}
	s.Refused = refused
}

func (u *Updater) refusesImages(blockId string, reason string, images ...DraftImage) {
	u.drafts.update(blockId, func(s *draftState) {
		for _, image := range images {
			if image.Id != "" {
				s.refuses(image.Id, reason)
			}
		}
	})
}

// laysImages: the images the field holds changed. start: no worker lays them yet.
func (d *draftDesk) laysImages(blockId string) (start bool) {
	d.change(blockId, func(p *draftPane) {
		if !p.state.imagesToLay() || (p.state.Dir != "" && p.state.Dir != draftToImages) {
			return
		}
		p.state.Dir = draftToImages
		p.turn++
		start, p.handing = !p.handing, true
		p.nudge()
	})
	return start
}

// agentChanged: the terminal's agent has another state, or is another one. Its worker looks again, and one starts for the images
// that the prompt lost: another agent's is empty, and so is the one a restart or an own key of MoltenTerm's emptied.
func (u *Updater) agentChanged(blockId string) {
	if !u.drafts.knows(blockId) {
		return
	}
	u.drafts.wakes(blockId)
	u.runsOutbox(blockId)
	run, known := u.agentRun(blockId)
	u.unreadGone(blockId, func(p *draftPane) bool {
		return !known || !run.Running || (run.Pid > 0 && run.Pid != p.state.Agent.Pid)
	})
	if run.Pid <= 0 || !u.takesImages(blockId) || u.drafts.isHanding(blockId) || len(u.drafts.state(blockId).Draft.Images) == 0 {
		return
	}
	u.drafts.update(blockId, func(s *draftState) { s.agentIs(draftAgent{Pid: run.Pid, StartMs: run.PidStartMs}) })
	u.laysAgain(blockId)
}

// isHanding: a worker is on its way. What it does not finish, it tries again by itself.
func (d *draftDesk) isHanding(blockId string) (yes bool) {
	d.with(blockId, func(p *draftPane) { yes = p.handing })
	return yes
}

// checkImages lays the images that were added. The caller has the terminal's turn.
func (u *Updater) checkImages(ctx context.Context, blockId string, st shellState) handed {
	if u.inputState(blockId).Shell {
		// A command that waits there takes no image. Nothing waits: lay leaves that mode.
		if answer := u.lookAtPrompt(ctx, blockId, st, false, 0); answer.Result != PromptText {
			return handOf(answer, "")
		}
		if strings.HasPrefix(u.drafts.state(blockId).Prompt.Text, shellPrefix) {
			return handLater(InputReasonShellMode)
		}
	}
	answer, left := u.lay(ctx, blockId, st, draftState.withImages, func() bool { return u.takesImages(blockId) }, false, 0)
	switch {
	case answer.Result != PromptWritten:
		return handOf(answer, "")
	case len(left) > 0:
		return handLater(handReasonImages)
	}
	return handed{arrived: true}
}

// beginMessage is begin for a message, a command or a line: it waits for a worker that has the turn, which gives it back as soon as
// it can.
func (u *Updater) beginMessage(ctx context.Context, blockId string) (began bool) {
	defer func() {
		if began {
			u.drafts.with(blockId, func(p *draftPane) { p.lines++ })
		}
	}()
	if u.begin(blockId) {
		return true
	}
	works := u.drafts.awaits(blockId, 1)
	defer u.drafts.awaits(blockId, -1)
	if !works {
		// The worker may have given the turn back just now.
		return u.begin(blockId)
	}
	for end := u.env.Now().Add(workerWait); ctx.Err() == nil && u.env.Now().Before(end); {
		u.env.Sleep(promptPoll)
		if u.begin(blockId) {
			return true
		}
	}
	return false
}

// lines: see draftPane.
func (d *draftDesk) lines(blockId string) (lines int) {
	d.with(blockId, func(p *draftPane) { lines = p.lines })
	return lines
}

// awaits counts the messages that wait for the worker; true: the worker has the terminal's turn.
func (d *draftDesk) awaits(blockId string, more int) (works bool) {
	d.with(blockId, func(p *draftPane) {
		p.awaited += more
		works = p.works
	})
	return works
}

// takesTurn: the worker has the terminal's turn, or gives it back.
func (d *draftDesk) takesTurn(blockId string, on bool) {
	d.with(blockId, func(p *draftPane) { p.works = on })
}

func (d *draftDesk) isAwaited(blockId string) (yes bool) {
	d.with(blockId, func(p *draftPane) { yes = p.works && p.awaited > 0 })
	return yes
}
