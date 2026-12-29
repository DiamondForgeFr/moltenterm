// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"sort"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/milestones"
)

const (
	// must match frontend/moltenterm-shell/review/explanation-client.ts
	AheadCommand = "moltenprexplainahead"

	// A pull request is written ahead at most this many times for one head and one language in a run of the app, whatever
	// ended the runs before: the one that wrote it, one that failed, one that found the pull request was not what was said.
	// A fork is never tried.
	maxAheadTries = 3
	// An ask names this many pull requests at most; the rest of a longer list is left out.
	maxAheadItems = 32
)

// AheadItem is a pull request MoltenTerm saw ready to merge, as the Integration panel's own rule reads it, with what
// Mission Control read of it (#3140, FR-REV-039).
type AheadItem struct {
	// Dir is the project's folder: gh runs there and the project's coding agent is the one it chose.
	Dir string `json:"dir"`
	// Repo is "owner/name".
	Repo   string `json:"repo"`
	Number int    `json:"number"`
	// HeadOid is the head Mission Control read: the text is written for it, and for no other.
	HeadOid string `json:"headoid"`
	// UpdatedAt is GitHub's own time of the pull request's last change; the most recently updated is written first.
	UpdatedAt string `json:"updatedat,omitempty"`
	// Tickets are the numbers of the tickets the pull request belongs to, as GetRequest.Tickets.
	Tickets []int `json:"tickets,omitempty"`
}

// AheadRequest is every pull request of the followed projects that is ready to merge, in the language the interface shows.
type AheadRequest struct {
	Lang  string      `json:"lang"`
	Items []AheadItem `json:"items"`
}

// AheadAnswer says what an ask did. Waiting counts the pull requests that have no text yet and that a later ask may write:
// the hour's or the day's cap is reached or two runs are going, a run is going or failed lately (its wait is not over), the
// project has no agent that can write, or the setting is off, which the developer may turn on. The window asks again with
// the next read of the projects, which is when they are picked up, and counts what it started as waiting too: a run it
// started may fail. A pull request that has its text, that was tried as often as it may be, whose failure is final or whose
// head was replaced is not waiting. Nothing here waits or loops by itself.
type AheadAnswer struct {
	Started int `json:"started"`
	Waiting int `json:"waiting"`
}

// Ahead writes the explanations of the pull requests that are ready to merge before any window opens on them, by the same
// runs, the same cap and the same checks as a window's own. It reads nothing of GitHub for what it is given: a pull request
// that has a text for its head, that is being written, that failed for good or not long ago, or that was tried
// maxAheadTries times is left alone without a call. It writes nothing with the setting turned off, nothing for a pull
// request from a fork (a stranger must not spend the developer's subscription), and the most recently updated come first.
func (s *Service) Ahead(req AheadRequest) AheadAnswer {
	lang := milestones.CleanLang(req.Lang)
	if lang == "" || len(req.Items) == 0 || s.env.Agent == nil || s.env.RunPrint == nil {
		return AheadAnswer{}
	}
	items := s.cleanAhead(req.Items)
	if len(items) == 0 {
		return AheadAnswer{}
	}
	if !s.explainOn() {
		return AheadAnswer{Waiting: len(items)}
	}
	agents := map[string]string{}
	for _, it := range items {
		if _, ok := agents[it.Dir]; !ok {
			agents[it.Dir] = s.env.Agent(it.Dir)
		}
	}
	started, waiting := s.planAhead(items, lang, agents)
	for _, j := range started {
		s.background.Add(1)
		go s.runJob(j)
	}
	return AheadAnswer{Started: len(started), Waiting: waiting}
}

// cleanAhead keeps the pull requests that are well formed, each once, most recently updated first (the order given holds
// between two with the same time), maxAheadItems at most.
func (s *Service) cleanAhead(in []AheadItem) []AheadItem {
	var items []AheadItem
	seen := map[prKey]bool{}
	for _, it := range in {
		dir, ok := s.cleanDir(it.Dir)
		it.Repo = strings.TrimSpace(it.Repo)
		it.HeadOid = cleanOid(it.HeadOid)
		pk := prKey{repo: it.Repo, number: it.Number}
		if !ok || !validRepo(it.Repo) || it.Number <= 0 || it.HeadOid == "" || seen[pk] {
			continue
		}
		seen[pk] = true
		it.Dir, it.Tickets = dir, cleanTickets(it.Tickets)
		items = append(items, it)
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].UpdatedAt > items[j].UpdatedAt })
	if len(items) > maxAheadItems {
		items = items[:maxAheadItems]
	}
	return items
}

// planAhead decides, for each pull request in order, whether a run starts, under one hold of the lock: the checks of the
// runs a window asks for (one run per pull request, the cap, two runs at a time, a failure's wait) and the ones that are
// only the trigger's (a text for the head, the tries).
func (s *Service) planAhead(items []AheadItem, lang string, agents map[string]string) ([]*job, int) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.loadLocked()
	now := s.now()
	var started []*job
	waiting := 0
	for _, it := range items {
		agent := agents[it.Dir]
		pk := prKey{repo: it.Repo, number: it.Number}
		if agent == "" {
			waiting++
			continue
		}
		if left, waits := s.leftAloneLocked(pk, lang, it.HeadOid, now); left {
			if waits {
				waiting++
			}
			continue
		}
		if s.cappedLocked(now) || s.jobs >= maxJobs {
			waiting++
			continue
		}
		pr := s.prLocked(pk, now)
		pr.tryAhead(it.HeadOid, lang)
		j := &job{pk: pk, dir: it.Dir, lang: lang, agent: agent, tickets: it.Tickets, ahead: it.HeadOid}
		pr.run = j
		s.jobs++
		started = append(started, j)
	}
	return started, waiting
}

// leftAloneLocked: nothing is asked for this pull request ahead, for want of a reason to: it is being written, its head
// has a text (whatever the text read, which a window's own read tells), a try for it failed for good or too lately, or it
// was tried maxAheadTries times. A head that a later read replaced is left too: Mission Control's is the older one.
// waits says whether it is left for now (a run going, a failure whose wait is not over): the window is told to ask again.
// A text, a failure that is final, a head tried as often as it may be and a head that was replaced are left for good.
func (s *Service) leftAloneLocked(pk prKey, lang string, head string, now time.Time) (left bool, waits bool) {
	if pr := s.prs[pk]; pr != nil {
		switch {
		case pr.run != nil:
			return true, true
		case pr.aheadTried(head, lang) >= maxAheadTries, pr.snap != nil && pr.snap.head != head && pr.older[head]:
			return true, false
		}
		if f := pr.readFail; f != nil && (!f.retry || now.Sub(f.at) < retryFailed) {
			return true, f.retry
		}
	}
	exact, _, failed := s.findLocked(pk, lang, head, "")
	switch {
	case exact != nil:
		return true, false
	case failed != nil && (!failed.retry || now.Sub(failed.at) < retryFailed):
		return true, failed.retry
	}
	return false, false
}

func (p *prState) markOlder(head string) {
	if p.older == nil || len(p.older) >= maxOlderHeads {
		p.older = map[string]bool{}
	}
	p.older[head] = true
}

// aheadTried is how many times a head was tried in a language, or maxAheadTries when it was given up for every language.
func (p *prState) aheadTried(head string, lang string) int {
	return max(p.aheadTries[aheadKey{head: head, lang: lang}], p.aheadTries[aheadKey{head: head}])
}

// tryAhead counts a try for a head in a language. The counts of a pull request are bounded, and the overflow keeps the ones
// of the head being tried: a long-lived pull request never gets its bound back by pushing commits.
func (p *prState) tryAhead(head string, lang string) {
	if p.aheadTries == nil || len(p.aheadTries) >= maxOlderHeads {
		kept := map[aheadKey]int{}
		for key, n := range p.aheadTries {
			if key.head == head && len(kept) < maxOlderHeads/2 {
				kept[key] = n
			}
		}
		p.aheadTries = kept
	}
	p.aheadTries[aheadKey{head: head, lang: lang}]++
}

// refundAhead gives back the try of a run that ended before it asked the agent anything, for the cap or for the setting: it
// is not a try of that head, and the next ask may make it.
func (p *prState) refundAhead(head string, lang string) {
	key := aheadKey{head: head, lang: lang}
	if p.aheadTries[key] > 0 {
		p.aheadTries[key]--
	}
}

// giveUpAhead: this head is never tried again, in any language.
func (p *prState) giveUpAhead(head string) {
	if p.aheadTries == nil {
		p.aheadTries = map[aheadKey]int{}
	}
	p.aheadTries[aheadKey{head: head}] = maxAheadTries
}

// refundAheadLocked gives back the try of a run started ahead (see refundAhead).
func (s *Service) refundAheadLocked(j *job) {
	if j.ahead == "" {
		return
	}
	if pr := s.prs[j.pk]; pr != nil {
		pr.refundAhead(j.ahead, j.lang)
	}
}

// aheadHolds: whether a run started ahead goes on once it has read the pull request. It does not for a pull request that
// is in a fork or that gh did not say is not (that head is then never tried again), whose head is not the one Mission
// Control saw, or that is no longer an open pull request that is ready. A run a window or a click joined goes on whatever
// it read: the developer asked for that one.
func (s *Service) aheadHolds(j *job, src *sources) bool {
	if j.ahead == "" {
		return true
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	if j.explicit {
		return true
	}
	pr := s.prs[j.pk]
	switch {
	case src.fork:
		if pr != nil {
			pr.giveUpAhead(j.ahead)
		}
		return false
	case src.head != j.ahead:
		// GitHub's own head wins over the one Mission Control read, as it does over a window's: that one is not asked about
		// again, the next read of the projects brings the new one.
		if pr != nil {
			pr.markOlder(j.ahead)
		}
		return false
	}
	return src.state == "open" && !src.draft
}
