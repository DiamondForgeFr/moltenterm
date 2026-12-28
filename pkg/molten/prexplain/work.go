// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"context"
	"log"
)

// work is one run: read the sources (for the key of the text), claim the cap, read the diff, ask the agent, check its
// answer and keep the text. Whatever goes wrong ends in a failure the window words; nothing waits for it.
func (s *Service) work(j *job) {
	repo, number := j.pk.repo, j.pk.number
	ctx, cancel := context.WithTimeout(context.Background(), s.readTimeout())
	defer cancel()
	src, err := readSources(ctx, s.env.Gh, j.dir, repo, number, j.tickets)
	if err != nil {
		reason, retry := classify(ctx, err)
		log.Printf("[prexplain] #%d could not be read: %s\n", number, reason)
		s.finish(j, nil, &failure{at: s.now(), reason: reason, retry: retry})
		return
	}
	key, step, end := s.adopt(j, src)
	if end != nil {
		s.tell(j, end)
		return
	}
	if !s.aheadHolds(j, src) {
		s.finish(j, nil, nil)
		return
	}
	if step != stepWrite {
		s.finish(j, nil, nil)
		return
	}
	// The developer may have turned the explanations off since the run was started: a run that nobody asked for by a click
	// stops here, before it takes a place in the cap, and again before the agent starts, which the diff's reading may have
	// taken a long time to reach.
	if s.stopsForOff(j) {
		s.stopCleanly(j)
		return
	}
	file, rev, ok := s.claim(j)
	if !ok {
		s.finish(j, nil, nil)
		return
	}
	s.persist(file, rev)
	if s.env.Publish != nil {
		s.env.Publish(Signal{Repo: repo, Number: number, Rev: rev})
	}
	d, parts, err := s.readDiff(ctx, j, src)
	if err != nil {
		reason, retry := classify(ctx, err)
		log.Printf("[prexplain] #%d: the diff could not be read: %s\n", number, reason)
		s.finish(j, nil, &failure{at: s.now(), reason: reason, retry: retry})
		return
	}
	if s.stopsForOff(j) {
		s.stopCleanly(j)
		return
	}
	nonce := newNonce()
	if s.env.Nonce != nil {
		nonce = s.env.Nonce()
	}
	prompt := buildPrompt(promptInput{lang: j.lang, nonce: nonce, src: src, diff: d, parts: parts})
	entry, fail := s.ask(j, prompt, src.delivery() == deliveryPart, src.standInTitle())
	if fail != nil {
		s.finish(j, nil, fail)
		return
	}
	entry.Repo, entry.Number, entry.Head, entry.Hash, entry.Lang = key.repo, key.number, key.head, key.hash, key.lang
	entry.At = s.now().UnixMilli()
	s.finish(j, &entry, nil)
}

func (s *Service) readDiff(ctx context.Context, j *job, src *sources) (diff, []partsOf, error) {
	files, err := readFiles(ctx, s.env.Gh, j.dir, j.pk.repo, j.pk.number, src.changedFiles)
	if err != nil {
		return diff{}, nil, err
	}
	return planDiff(files, src.changedFiles), readParts(ctx, s.env.Gh, j.dir, j.pk.repo, src.tickets), nil
}

// ask runs the agent's text-only form on the prompt, in no project's folder, and checks what it printed. What is left of
// a ticket is worked out in Go from what GitHub says the pull request closes: whatever the agent wrote under "left" is
// dropped when the pull request does not deliver a part of a ticket it read.
func (s *Service) ask(j *job, prompt string, deliversPart bool, standIn string) (Entry, *failure) {
	ctx, cancel := context.WithTimeout(context.Background(), s.runTimeout())
	defer cancel()
	started := s.now()
	out, err := s.env.RunPrint(ctx, j.agent, prompt)
	ended := s.now()
	if s.env.RecordUse != nil {
		s.env.RecordUse(j.agent, ended, ended.Sub(started))
	}
	if err != nil {
		reason := ReasonRun
		if ctx.Err() == context.DeadlineExceeded {
			reason = ReasonTimeout
		}
		log.Printf("[prexplain] #%d could not be written: %s\n", j.pk.number, reason)
		return Entry{}, &failure{at: ended, reason: reason, retry: true}
	}
	entry, ok := parseAnswer(out)
	if !ok {
		log.Printf("[prexplain] #%d: the agent's answer did not hold to the shape\n", j.pk.number)
		return Entry{}, &failure{at: ended, reason: ReasonInvalid, retry: true}
	}
	if !deliversPart {
		entry.Tech.Left = ""
	}
	if entry.Title == "" {
		if entry.Title = standIn; entry.Title == "" {
			log.Printf("[prexplain] #%d: the agent's title did not stand and the ticket has none to take its place\n", j.pk.number)
			return Entry{}, &failure{at: ended, reason: ReasonInvalid, retry: true}
		}
	}
	return entry, nil
}

// standInTitle is the title of the first ticket read, else the pull request's, as far as it is a title the text may carry:
// what the window shows for a title that the answer did not keep (one that held a web domain). "" when none is.
func (src *sources) standInTitle() string {
	candidates := []string{src.title}
	if len(src.tickets) > 0 {
		candidates = []string{src.tickets[0].title, src.title}
	}
	for _, title := range candidates {
		if clean, ok := cleanField(title, fieldTitle); ok && clean != "" {
			return clean
		}
	}
	return ""
}
