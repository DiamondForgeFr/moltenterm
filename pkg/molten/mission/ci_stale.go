// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// A local CI run on a head nobody will merge stops (#2989). When the branch a run tests gets a new head (a push, a
// rebase), the run on the old one is cancelled: its processes stop, its heavy-work places go back, a lane still queued for
// one leaves the queue, and no local-<job> status is posted for the old head. A run on a head that is still its branch's
// is never cancelled this way, nor a run on a bare commit or a detached HEAD, which no branch moves, nor one whose branch
// moved to a head with the same code tree (#2988): its verdicts are that head's too.

// ciHeadEvery: how often a running run checks its branch; reading two refs costs next to nothing.
const ciHeadEvery = 5 * time.Second

// ciCancelReason is why a run was cancelled, in English for `molten` and coded for a window.
type ciCancelReason struct {
	line string
	text *uimsg.Text
}

func (r ciCancelReason) fill(rec *CiRunRecord) {
	rec.Reason, rec.ReasonText = r.line, r.text
}

func cancelledByDeveloper() ciCancelReason {
	return ciCancelReason{line: "cancelled by the developer", text: uimsg.Make("mission.ci.cancelledByDeveloper")}
}

func cancelledBranchMoved(head string) ciCancelReason {
	return ciCancelReason{
		line: "cancelled: the branch moved to " + shortSha(head),
		text: uimsg.Make("mission.ci.cancelledBranchMoved", "commit", shortSha(head)),
	}
}

// cancelReason is why the project's run was cancelled; a run cancelled with no reason told is the developer's.
func (c *Ci) cancelReason(dir string) ciCancelReason {
	c.lock.Lock()
	defer c.lock.Unlock()
	running := c.active[projectKey(dir)]
	if running == nil || running.reason.line == "" {
		return cancelledByDeveloper()
	}
	return running.reason
}

// headMoved tells whether the branch a run tests has a new head, and which. Its head is the local branch or its remote
// copy, as resolveBranch chose: the run is on its branch's head while either still points at its commit. A branch that
// is gone, cannot be read, or whose remote copy is gone while the run tested it is not known to have moved.
func (c *Ci) headMoved(ctx context.Context, rec CiRunRecord) (bool, string) {
	branch := rec.Branch
	if branch == "" || branch == "HEAD" || rec.Detached || strings.HasPrefix(branch, "-") || commitIdRegex.MatchString(branch) {
		return false, ""
	}
	project := rec.executionProject()
	local, err := c.git(ctx, project, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch+"^{commit}")
	if err != nil || local == "" {
		return false, ""
	}
	remoteRef := "refs/remotes/" + c.remoteOf(ctx, project, branch) + "/" + branch
	remote, err := c.git(ctx, project, "rev-parse", "--verify", "--quiet", remoteRef+"^{commit}")
	if err != nil {
		remote = ""
	}
	if local == rec.Sha || remote == rec.Sha {
		return false, ""
	}
	head := local
	if local == rec.LocalSha {
		head = remote
	}
	if head == "" || c.sameTree(ctx, project, head, rec.Tree) {
		return false, ""
	}
	return true, head
}

// sameTree: commit head has the code tree tree (#2988). A head that only rebased or re-pushed the tested code has the
// run's tree: the run carries on, since its verdicts are kept for that tree and serve the new head as well.
func (c *Ci) sameTree(ctx context.Context, project string, head string, tree string) bool {
	if tree == "" {
		return false
	}
	got, err := c.git(ctx, project, "rev-parse", "--verify", "--quiet", head+"^{tree}")
	return err == nil && got == tree
}

// watchHead cancels the run once its branch moved on. The returned func stops the watch and waits for it, so the run
// releases the project after its last check.
func (c *Ci) watchHead(rec CiRunRecord) func() {
	ctx := c.runContext(rec.Dir)
	done := make(chan struct{})
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		defer func() {
			panichandler.PanicHandler("molten:mission:ci:head", recover())
		}()
		ticker := time.NewTicker(c.headEvery)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
			checkCtx, cancel := context.WithTimeout(ctx, ciStatusesTimeout)
			moved, head := c.headMoved(checkCtx, rec)
			cancel()
			if moved {
				c.cancelWith(rec.Dir, rec.Id, cancelledBranchMoved(head))
				return
			}
		}
	}()
	var once sync.Once
	return func() {
		once.Do(func() { close(done) })
		<-stopped
	}
}

// cancelStale cancels the project's run when its branch moved on and waits until it released the project, with its
// places: the run of the new head is not refused as one in progress, and takes the place the old one held. False when
// the run is on its branch's head, or did not let go in time.
func (c *Ci) cancelStale(ctx context.Context, dir string) bool {
	active := c.activeRun(dir)
	if active == nil {
		return true
	}
	rec, err := c.readRecord(dir, active.runId)
	if err != nil {
		return false
	}
	moved, head := c.headMoved(ctx, rec)
	if !moved {
		return false
	}
	c.cancelWith(dir, rec.Id, cancelledBranchMoved(head))
	select {
	case <-active.done:
		return true
	case <-ctx.Done():
		return false
	}
}
