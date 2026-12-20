// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"context"
	"log"
	"regexp"
	"strconv"
	"time"

	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// A heavy run asks the broker for a place with the ticket of its branch but no address: the agent queue learns the ticket's
// page of its launches from GitHub (agentqueue.TicketInfo.Url), and a run's page is built the same way, from the repository
// the project's origin names (Env.Repo). The repository is read once per project, outside every lock, and the queue is
// published again when it is known, so a row never waits for it.

const githubSite = "https://github.com/"

// repoName is a GitHub repository as "owner/name": nothing else is made into an address. An owner starts with a letter or a
// digit, and a name is never "." nor "..", which an address would read as a step up.
var repoName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]*/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*|\.[A-Za-z0-9_-][A-Za-z0-9_.-]*)$`)

type repoLook struct {
	repo     string
	at       time.Time
	inflight bool
}

// ticketUrl is the page of a ticket of a project, "" while the project's repository is not known.
func (s *Scheduler) ticketUrl(dir string, ticket int) string {
	if dir == "" || ticket <= 0 || s.env.Repo == nil {
		return ""
	}
	repo, ask := s.knownRepo(dir)
	if ask {
		go s.lookRepo(dir)
	}
	if !repoName.MatchString(repo) {
		return ""
	}
	return githubSite + repo + "/issues/" + strconv.Itoa(ticket)
}

// knownRepo is the cached repository of a project, and whether the cache wants it read again (it then marks the read as under
// way, so that one read runs at a time).
func (s *Scheduler) knownRepo(dir string) (string, bool) {
	now := s.env.Now()
	s.lock.Lock()
	defer s.lock.Unlock()
	look, seen := s.repos[dir]
	ask := !look.inflight && (!seen || now.Sub(look.at) >= milestoneRecheck)
	if ask {
		look.inflight = true
		if len(s.repos) >= milestoneBound {
			clear(s.repos)
		}
		s.repos[dir] = look
	}
	return look.repo, ask
}

func (s *Scheduler) lookRepo(dir string) {
	defer func() { panichandler.PanicHandler("molten:scheduler:repo", recover()) }()
	ctx, cancel := context.WithTimeout(context.Background(), milestoneTimeout)
	defer cancel()
	repo, err := s.env.Repo(ctx, dir)
	if err != nil {
		log.Printf("%s the repository of %s could not be read: %v\n", logPrefix, dir, err)
	}
	if s.noteRepo(dir, repo, err == nil) {
		s.Changed()
	}
}

// noteRepo keeps a project's repository; it says whether the answer is one the queue did not know.
func (s *Scheduler) noteRepo(dir string, repo string, ok bool) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	before := s.repos[dir].repo
	look := repoLook{repo: before, at: s.env.Now()}
	if ok {
		look.repo = repo
	}
	s.repos[dir] = look
	return ok && repo != before
}
