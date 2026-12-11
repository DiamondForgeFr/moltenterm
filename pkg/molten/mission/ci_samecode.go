// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"log"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

var oidRe = regexp.MustCompile(`^[0-9a-f]{40}$`)

// What a merge waiting for a PR's checks asks of the local CI (#2141). A head rebased then pushed by an agent was
// often tested before its push: its local-* statuses went nowhere (the commit was not on GitHub yet) and a new run is
// refused as already green on that code, so GitHub never shows them and the wait never ends. The verdict on the head's
// tree answers instead, and its statuses are posted on the head once, so GitHub and the Integration list agree.

var sameCodePosted = struct {
	lock sync.Mutex
	shas map[string]bool
}{shas: map[string]bool{}}

// GreenOn tells whether every job of the project's pipeline passed on the code of commit sha (fetched once when the
// clone lacks it); when it did and the pipeline posts statuses, it posts them on sha (once per commit).
func (c *Ci) GreenOn(dir string, sha string) bool {
	if !oidRe.MatchString(sha) {
		return false
	}
	verdict, err := c.Status(dir, sha)
	if err != nil && firstTry(dir, "fetch@"+sha) {
		// A head GitHub rebased itself (update-branch) is not in the local clone yet.
		ctx, cancel := context.WithTimeout(context.Background(), ciCommandTimeout)
		_, ferr := c.git(ctx, filepath.Clean(dir), "fetch", "--quiet", "--no-tags", "origin", sha)
		cancel()
		if ferr == nil {
			verdict, err = c.Status(dir, sha)
		}
	}
	if err != nil || verdict.Status != CiStateSuccess {
		return false
	}
	pipeline, err := readCiPipeline(filepath.Clean(dir))
	if err != nil || pipeline.Ci.Statuses != molten.PipelineCiStatusesGithub || !firstTry(dir, "post@"+sha) {
		return true
	}
	description := carriedNote(c.verdictsSha(filepath.Clean(dir), verdict.Tree), sha)
	for _, job := range pipeline.Ci.Jobs {
		go c.publishStatus(filepath.Clean(dir), sha, job.Name, "success", description)
	}
	return true
}

// What FollowHead did for a head the merge queue rebased (#2949).
const (
	CiFollowNone    = "none"
	CiFollowCarried = "carried"
	CiFollowStarted = "started"
	CiFollowBusy    = "busy"
)

// FollowHead completes a rebase the merge queue made (#2949): when the project's local CI posts statuses, the head
// gets them, carried over from the same code when it passed, else from a run on it. Busy: another run holds the
// project, ask again later. None: no local CI gate, or nothing can run (commands not trusted, commit unknown).
func (c *Ci) FollowHead(dir string, sha string) string {
	if !oidRe.MatchString(sha) {
		return CiFollowNone
	}
	pipeline, err := readCiPipeline(filepath.Clean(dir))
	if err != nil || pipeline.Ci.Statuses != molten.PipelineCiStatusesGithub {
		return CiFollowNone
	}
	if c.GreenOn(dir, sha) {
		return CiFollowCarried
	}
	if c.Busy(dir) {
		return CiFollowBusy
	}
	res, err := c.Start(CiRunRequest{Dir: dir, Branch: sha})
	switch {
	case err != nil && strings.Contains(err.Error(), "in progress"):
		return CiFollowBusy
	case err != nil:
		log.Printf("molten: the local CI could not run on the rebased head %s: %v\n", shortSha(sha), err)
		return CiFollowNone
	case res.Run != nil:
		return CiFollowStarted
	case res.Carried != nil:
		return CiFollowCarried
	}
	return CiFollowNone
}

// firstTry: true the first time what is done once per commit (a fetch, the statuses' post) is asked for.
func firstTry(dir string, what string) bool {
	sameCodePosted.lock.Lock()
	defer sameCodePosted.lock.Unlock()
	key := projectKey(dir) + "\x00" + what
	if sameCodePosted.shas[key] {
		return false
	}
	sameCodePosted.shas[key] = true
	return true
}

// Busy tells whether a local CI run is in progress for the project: a run of a new head may be next.
func (c *Ci) Busy(dir string) bool {
	return c.activeRun(dir) != nil
}

// LocalCiGreenOn is GreenOn on wavesrv's local CI; false when Mission Control is not started.
func LocalCiGreenOn(dir string, sha string) bool {
	r := liveReviews()
	if r == nil || r.ci == nil {
		return false
	}
	return r.ci.GreenOn(dir, sha)
}

// LocalCiFollow is FollowHead on wavesrv's local CI; none when Mission Control is not started.
func LocalCiFollow(dir string, sha string) string {
	r := liveReviews()
	if r == nil || r.ci == nil {
		return CiFollowNone
	}
	return r.ci.FollowHead(dir, sha)
}

// LocalCiBusy is Busy on wavesrv's local CI; false when Mission Control is not started.
func LocalCiBusy(dir string) bool {
	r := liveReviews()
	if r == nil || r.ci == nil {
		return false
	}
	return r.ci.Busy(dir)
}
