// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/mission"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// The queue's state machine (DS-REV-017): the first PR waiting, in the suggested order, goes queued → checking →
// (rebasing by the agent → waiting for its checks) → merging → merged; a failing check sets it aside (failed, watched on
// its head), another stop takes it out of the queue for the developer, a push the queue did not make voids it. Every
// step starts from a fresh read of the PR on GitHub, so the queue follows what really happened (a PR merged elsewhere, a
// push, a base that moved).

const (
	batchMerged = iota
	batchSkipped
	batchStopped
	batchCancelled
	// batchAgain: read the PR again (the head or the base moved under the merge).
	batchAgain
	// batchVoided: a push the queue did not make; the validation no longer holds.
	batchVoided
)

// batchStop is why a PR stops (or is skipped): a reason and its data.
type batchStop struct {
	reason string
	names  []string
	note   string
	detail string
	code   string
	status int
	// count: how many review threads hold the merge, with the code of the plan's check that says so.
	count int
	// mergeCommit: the branch GitHub cannot rebase holds one (BatchReasonCannotRebase).
	mergeCommit bool
}

// heldStop is the stop of a merge the plan holds back: the plan's own check is named by its code, and the open review
// threads counted, so the row says why in the plan's words (FR-REV-037) and not only "merge failed". code: the merge
// record's, when no review check is what held it.
func heldStop(blocking *MergeCheck, code string) batchStop {
	stop := batchStop{reason: BatchReasonMergeFailed, code: code}
	if blocking != nil && (blocking.Id == CheckIdReview || blocking.Id == CheckIdThreads) {
		stop.code, stop.count = blocking.Code, blocking.Count
	}
	return stop
}

// unavailableStop: a stop on a raw error that is only GitHub not answering says so (#1871), so the developer is told to
// try again later rather than to look into the PR.
func unavailableStop(stop batchStop) batchStop {
	if stop.reason != BatchReasonRead && stop.reason != BatchReasonMergeFailed {
		return stop
	}
	if stop.code == MergeCodeUnavailable {
		stop.reason = BatchReasonUnavailable
		return stop
	}
	if stop.detail == "" {
		return stop
	}
	if status, ok := ghTransient(stop.detail); ok {
		stop.reason, stop.status = BatchReasonUnavailable, status
	}
	return stop
}

func (b *BatchRunner) cancelAsked(ctl *batchCtl) bool {
	b.lock.Lock()
	defer b.lock.Unlock()
	return ctl.run.CancelAsked
}

// stopAsked: the queue is cancelled, or the developer withdrew PR i.
func (b *BatchRunner) stopAsked(ctl *batchCtl, i int) bool {
	b.lock.Lock()
	defer b.lock.Unlock()
	return ctl.run.CancelAsked || ctl.withdrawn[ctl.run.Items[i].Number]
}

func (b *BatchRunner) setItem(ctl *batchCtl, i int, fn func(item *BatchItem)) BatchRun {
	return b.change(ctl, func(run *BatchRun) { fn(&run.Items[i]) })
}

// sleep waits d, false when the wait was cancelled meanwhile.
func (b *BatchRunner) sleep(ctx context.Context, d time.Duration) bool {
	if ctx.Err() != nil {
		return false
	}
	return b.env.Sleep(ctx, d)
}

// next: the first PR waiting its turn whose stacked bases are not still in the queue (#2946), -1 when none; it becomes
// the current one.
func (b *BatchRunner) next(ctl *batchCtl) int {
	b.lock.Lock()
	defer b.lock.Unlock()
	for i, it := range ctl.run.Items {
		if it.State == BatchItemQueued && !waitsForBase(ctl.run.Items, it) {
			return i
		}
	}
	return -1
}

// waitsForBase: a PR built on another PR of the queue still waiting or in progress (#2946) waits for it, whatever the
// order sent: merged before it, it would merge its base's commits along.
func waitsForBase(items []BatchItem, it BatchItem) bool {
	for _, on := range it.On {
		idx := slices.IndexFunc(items, func(o BatchItem) bool { return o.Number == on })
		// Two PRs on the same commits name each other: neither waits, or the queue would never move.
		if idx >= 0 && itemOpen(items[idx].State) && !slices.Contains(items[idx].On, it.Number) {
			return true
		}
	}
	return false
}

// unmergedBase: the first PR it is built on that is not known merged (#2946), 0 when none. A base the queue let go
// unmerged, or one outside the queue (a PR tried again alone), is read again on GitHub: merged meanwhile, it no longer
// holds the PR back, and a base of the queue is marked merged away.
func (b *BatchRunner) unmergedBase(ctl *batchCtl, it BatchItem) (int, bool) {
	for _, on := range it.On {
		run := b.read(ctl)
		idx := slices.IndexFunc(run.Items, func(o BatchItem) bool { return o.Number == on })
		if idx >= 0 {
			o := run.Items[idx]
			if !batchItemEnded(o.State) || o.State == BatchItemMerged || o.Reason == BatchReasonMergedAway {
				continue
			}
		}
		pr, err := b.viewPr(run.Dir, PrKey{Repo: run.Repo, Number: on})
		if err != nil || !strings.EqualFold(pr.State, "MERGED") {
			// Closed without a merge (#2953): Try again can never clear it, the stop offers the ways out instead.
			return on, err == nil && strings.EqualFold(pr.State, "CLOSED")
		}
		if idx >= 0 {
			b.skipItem(ctl, idx, BatchReasonMergedAway)
		}
	}
	return 0, false
}

func (b *BatchRunner) hasFailed(ctl *batchCtl) bool {
	b.lock.Lock()
	defer b.lock.Unlock()
	for _, it := range ctl.run.Items {
		if it.State == BatchItemFailed {
			return true
		}
	}
	return false
}

// tryFinish ends the queue when nothing waits in it any more, atomically with Add: a PR joining after that starts a
// new queue.
func (b *BatchRunner) tryFinish(ctl *batchCtl) bool {
	b.lock.Lock()
	defer b.lock.Unlock()
	if !ctl.run.CancelAsked {
		for _, it := range ctl.run.Items {
			if itemOpen(it.State) {
				return false
			}
		}
	}
	ctl.run.State = BatchDone
	if ctl.run.CancelAsked {
		ctl.run.State = BatchCancelled
	}
	return true
}

// idle waits for a PR to join, or for the next look at the failed ones.
func (b *BatchRunner) idle(ctx context.Context, ctl *batchCtl) bool {
	wctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		select {
		case <-ctl.wake:
			cancel()
		case <-wctx.Done():
		}
	}()
	b.env.Sleep(wctx, b.env.Every)
	return ctx.Err() == nil
}

func (b *BatchRunner) loop(ctx context.Context, ctl *batchCtl) {
	for {
		if b.cancelAsked(ctl) {
			break
		}
		b.recheckFailed(ctl)
		i := b.next(ctl)
		if i < 0 {
			if !b.hasFailed(ctl) && b.tryFinish(ctl) {
				break
			}
			if !b.idle(ctx, ctl) {
				break
			}
			continue
		}
		b.runItem(ctx, ctl, i)
	}
	b.finish(ctl)
}

// runItem takes PR i through its turn.
func (b *BatchRunner) runItem(ctx context.Context, ctl *batchCtl, i int) {
	itemCtx, itemStop := context.WithCancel(ctx)
	defer itemStop()
	b.lock.Lock()
	ctl.itemStop = itemStop
	b.lock.Unlock()
	b.change(ctl, func(run *BatchRun) {
		run.Current = i
		run.Items[i].StartedAt = b.env.Now().UnixMilli()
		run.Items[i].State = BatchItemChecking
	})
	out := b.process(itemCtx, ctl, i)
	b.lock.Lock()
	ctl.itemStop = nil
	number := ctl.run.Items[i].Number
	withdrawn := ctl.withdrawn[number]
	delete(ctl.withdrawn, number)
	preempted := ctl.preempt && !withdrawn && !ctl.run.CancelAsked
	ctl.preempt = false
	order := ctl.order
	b.lock.Unlock()
	b.change(ctl, func(run *BatchRun) {
		run.Current = -1
		it := &run.Items[i]
		it.Waiting = false
		if out == batchCancelled && preempted && !batchItemEnded(it.State) {
			// A PR before it in the suggested order joined: it waits its turn again.
			it.State = BatchItemQueued
			reorder(run.Items, -1, order)
			return
		}
		if out == batchCancelled && !batchItemEnded(it.State) {
			it.State, it.Reason, it.EndedAt = BatchItemWithdrawn, BatchReasonCancelled, b.env.Now().UnixMilli()
			if withdrawn {
				it.Reason, it.ByYou = BatchReasonWithdrawn, true
			}
		}
	})
	run := b.read(ctl)
	switch out {
	case batchMerged:
		b.notifyMerged(run, i)
	case batchStopped:
		b.notifyStop(run, i)
	case batchVoided:
		b.notifyVoided(run, i)
	}
}

func (b *BatchRunner) stopItem(ctl *batchCtl, i int, stop batchStop) int {
	stop = unavailableStop(stop)
	state := BatchItemStopped
	if stop.reason == BatchReasonFailing {
		state = BatchItemFailed
	}
	b.setItem(ctl, i, func(it *BatchItem) {
		it.State, it.Reason, it.Names, it.Note, it.Detail, it.Code = state, stop.reason, stop.names, stop.note, stop.detail, stop.code
		it.Status, it.Count, it.MergeCommit = stop.status, stop.count, stop.mergeCommit
		it.Waiting = false
		if state == BatchItemStopped {
			it.EndedAt = b.env.Now().UnixMilli()
		}
	})
	log.Printf("%s queue: #%d %s: %s %s%s\n", logPrefix, b.read(ctl).Items[i].Number, state, stop.reason, strings.Join(stop.names, ","), stop.detail)
	return batchStopped
}

func (b *BatchRunner) skipItem(ctl *batchCtl, i int, reason string) int {
	b.setItem(ctl, i, func(it *BatchItem) {
		it.State, it.Reason, it.EndedAt = BatchItemSkipped, reason, b.env.Now().UnixMilli()
	})
	return batchSkipped
}

func (b *BatchRunner) voidItem(ctl *batchCtl, i int, head string) int {
	b.setItem(ctl, i, func(it *BatchItem) {
		it.State, it.Reason, it.Head, it.EndedAt = BatchItemVoided, BatchReasonPushed, head, b.env.Now().UnixMilli()
	})
	log.Printf("%s queue: #%d voided, pushed %s after the validation\n", logPrefix, b.read(ctl).Items[i].Number, shortHead(head))
	return batchVoided
}

// ownHead tells whether head is the one the validation is bound to: the reviewed head, or one the queue pushed itself
// (the agent's conflict rebase, GitHub's update of the branch by Validate's merge, as the review store recorded it).
func (b *BatchRunner) ownHead(ctl *batchCtl, i int, k PrKey, head string) bool {
	item := b.read(ctl).Items[i]
	if item.Valid == "" || head == item.Valid {
		return true
	}
	m := b.env.Merger
	if m == nil || m.store == nil {
		return false
	}
	state, err := m.store.Get(k)
	if err != nil || state.Merge == nil {
		return false
	}
	rec := state.Merge
	if !rec.Updated || rec.PlanHead != item.Valid || rec.Head != head {
		return false
	}
	b.setItem(ctl, i, func(it *BatchItem) { it.Valid = head })
	return true
}

// recheckFailed looks again at the PRs set aside on a failing check: one whose checks were rerun on the same head (a
// flaky job rerun by the agent, #896) comes back without a new validation; a push voids it; merged or closed elsewhere,
// it leaves.
func (b *BatchRunner) recheckFailed(ctl *batchCtl) {
	run := b.read(ctl)
	for i, it := range run.Items {
		if it.State != BatchItemFailed || b.cancelAsked(ctl) {
			continue
		}
		k := PrKey{Repo: run.Repo, Number: it.Number}
		pr, err := b.viewPr(run.Dir, k)
		if err != nil {
			continue
		}
		switch strings.ToUpper(pr.State) {
		case "MERGED":
			b.skipItem(ctl, i, BatchReasonMergedAway)
			b.resolvePrNotice(run, it.Number)
			continue
		case "CLOSED":
			b.skipItem(ctl, i, BatchReasonClosed)
			b.resolvePrNotice(run, it.Number)
			continue
		}
		if !b.ownHead(ctl, i, k, pr.HeadRefOid) {
			b.voidItem(ctl, i, pr.HeadRefOid)
			b.resolvePrNotice(run, it.Number)
			b.notifyVoided(b.read(ctl), i)
			continue
		}
		ci, _ := mission.ParseReviewChecks(pr.StatusCheckRollup)
		if len(namesIn(ci.Checks, mission.ReviewCheckFailure)) > 0 {
			continue
		}
		b.setItem(ctl, i, func(it *BatchItem) {
			it.State, it.Reason, it.Names = BatchItemQueued, "", nil
		})
		b.resolvePrNotice(run, it.Number)
		log.Printf("%s queue: #%d back, its checks were rerun on the validated head\n", logPrefix, it.Number)
	}
}

func (b *BatchRunner) viewPr(dir string, k PrKey) (ghMergePr, error) {
	ctx, cancel := context.WithTimeout(context.Background(), batchStepTimeout)
	defer cancel()
	var pr ghMergePr
	if b.env.Gh == nil {
		return pr, noGhError()
	}
	out, err := b.env.Gh(ctx, dir, "pr", "view", strconv.Itoa(k.Number), "--json", prViewFields, "--repo", k.Repo)
	if err != nil {
		return pr, fmt.Errorf("%s", maskTokens(err.Error()))
	}
	if err := json.Unmarshal(out, &pr); err != nil {
		return pr, fmt.Errorf("gh pr view answered something unreadable: %v", err)
	}
	if pr.Number != k.Number || !isOid(pr.HeadRefOid) {
		return pr, fmt.Errorf("gh pr view did not answer pull request #%d", k.Number)
	}
	return pr, nil
}

// checkGroup: the workflow a check belongs to; a check outside GitHub Actions (a commit status, another app) is its own.
func checkGroup(c mission.ReviewCheck) string {
	if c.Workflow != "" {
		return "w\x00" + c.Workflow
	}
	return "c\x00" + c.Name
}

// missingChecks: the checks of the head before a rebase that the rebased head does not show yet. A push reruns only
// the workflows it triggers: one that ran through another event (sync-review, pull_request_target on opened only,
// #887) never comes back. So once settled (the push's workflows had time to start), a missing check is still waited
// for only when its workflow runs on the new head, as a job created after the others.
func missingChecks(expected []mission.ReviewCheck, checks []mission.ReviewCheck, settled bool) []string {
	present := map[string]bool{}
	running := map[string]bool{}
	for _, c := range checks {
		present[checkGroup(c)+"\x00"+c.Name] = true
		running[checkGroup(c)] = true
	}
	var rtn []string
	for _, c := range expected {
		if present[checkGroup(c)+"\x00"+c.Name] {
			continue
		}
		if settled && !running[checkGroup(c)] {
			continue
		}
		rtn = append(rtn, c.Name)
	}
	return rtn
}

// missingLocalStatuses: the local CI statuses of the head before a rebase (commit statuses, not a workflow's jobs) that the
// rebased head does not show.
func missingLocalStatuses(expected []mission.ReviewCheck, checks []mission.ReviewCheck) []string {
	present := map[string]bool{}
	for _, c := range checks {
		present[c.Name] = true
	}
	var rtn []string
	for _, c := range expected {
		if c.Workflow == "" && IsLocalCiCheck(c.Name) && !present[c.Name] && !slices.Contains(rtn, c.Name) {
			rtn = append(rtn, c.Name)
		}
	}
	return rtn
}

// withMissingLocal adds to missing the local CI statuses the rebased head does not show yet.
func withMissingLocal(missing []string, expected []mission.ReviewCheck, checks []mission.ReviewCheck) []string {
	for _, name := range missingLocalStatuses(expected, checks) {
		if !slices.Contains(missing, name) {
			missing = append(missing, name)
		}
	}
	return missing
}

// followLocalCi completes the queue's own rebase (#2949): nobody else will post the local CI's statuses on the head it
// pushed. It answers the outcome, and whether it is done: not while another local CI run holds the project, nor when
// GitHub refused a status; it is asked again at the next look.
func (b *BatchRunner) followLocalCi(dir string, head string) (string, bool) {
	outcome := b.env.LocalCi(dir, head)
	switch outcome {
	case mission.CiFollowBusy:
		return outcome, false
	case mission.CiFollowFailed:
		log.Printf("%s queue: the local CI statuses could not be posted on the rebased head %s, asked again at the next look\n", logPrefix, shortHead(head))
		return outcome, false
	case mission.CiFollowNone:
		return outcome, true
	}
	log.Printf("%s queue: local CI %s on the rebased head %s\n", logPrefix, outcome, shortHead(head))
	return outcome, true
}

// localFollow is where the local CI's statuses of a PR's rebased head stand (#2949). done: the head the local CI was
// asked about to the end; asking: the head being asked about; failed: its last ask was refused by GitHub; since: when
// nothing fed its statuses any more (the first ask about that head, a run in progress, another run holding the project).
type localFollow struct {
	done   string
	asking string
	failed bool
	since  time.Time
}

func (l *localFollow) followed(head string) bool {
	return l.done == head
}

// asked asks the local CI about head through follow. Each new head gets its own settle time: a later rebase starts
// the wait over.
func (l *localFollow) asked(now time.Time, head string, follow func() (string, bool)) {
	if l.asking != head {
		l.asking = head
		l.since = now
	}
	outcome, done := follow()
	l.failed = outcome == mission.CiFollowFailed
	if done {
		l.done = head
	} else if outcome == mission.CiFollowBusy {
		l.since = now
	}
}

func (l *localFollow) fed(now time.Time) {
	l.since = now
}

// givenUp: the statuses of head still missing will not come: nothing fed them for the settle time, once the local CI
// was asked to the end or GitHub refused them.
func (l *localFollow) givenUp(now time.Time, head string, settle time.Duration) bool {
	return now.Sub(l.since) >= settle && (l.done == head || l.failed)
}

// process takes PR i to its merge, a stop or a skip. A PR that merges cleanly with green checks is merged at once; one
// that conflicts goes to the agent, then waits for its checks on the rebased head; one whose checks fail is set aside.
// The checks the developer chose to wait for have no time limit.
func (b *BatchRunner) process(ctx context.Context, ctl *batchCtl, i int) int {
	run := b.read(ctl)
	item := run.Items[i]
	k := PrKey{Repo: run.Repo, Number: item.Number}
	var computingSince, rebasedAt time.Time
	var expected []mission.ReviewCheck
	local := &localFollow{}
	readErrors, blockedPolls, tries := 0, 0, 0
	if base, closed := b.unmergedBase(ctl, item); base != 0 {
		stop := batchStop{reason: BatchReasonStacked, names: []string{strconv.Itoa(base)}}
		if closed {
			stop.code = BatchStackedClosed
		}
		return b.stopItem(ctl, i, stop)
	}
	for {
		if b.stopAsked(ctl, i) {
			return batchCancelled
		}
		pr, err := b.viewPr(run.Dir, k)
		if err != nil {
			readErrors++
			if readErrors >= maxBatchReadErrors {
				return b.stopItem(ctl, i, batchStop{reason: BatchReasonRead, detail: err.Error()})
			}
			if !b.sleep(ctx, b.env.Every) {
				return batchCancelled
			}
			continue
		}
		readErrors = 0
		b.setItem(ctl, i, func(it *BatchItem) {
			it.Head = pr.HeadRefOid
			it.Fork = pr.IsCrossRepository
			if it.State != BatchItemWaitingChecks {
				it.State = BatchItemChecking
			}
		})
		switch strings.ToUpper(pr.State) {
		case "MERGED":
			return b.skipItem(ctl, i, BatchReasonMergedAway)
		case "CLOSED":
			return b.skipItem(ctl, i, BatchReasonClosed)
		}
		if pr.IsDraft {
			return b.stopItem(ctl, i, batchStop{reason: BatchReasonDraft})
		}
		if !b.ownHead(ctl, i, k, pr.HeadRefOid) {
			return b.voidItem(ctl, i, pr.HeadRefOid)
		}
		ci, _ := mission.ParseReviewChecks(pr.StatusCheckRollup)
		if b.read(ctl).Items[i].Linear {
			// Rebase with the agent (#2946): the branch GitHub could not rebase is made a straight line first, then
			// waits for its checks like any rebased PR.
			if len(ci.Checks) > 0 {
				expected = ci.Checks
			}
			stop, out := b.rebase(ctl, i, pr)
			if out == batchCancelled {
				return batchCancelled
			}
			if out == batchStopped {
				return b.stopItem(ctl, i, stop)
			}
			b.change(ctl, func(run *BatchRun) {
				run.Items[i].Linear = false
				run.Items[i].Rebases++
				run.Items[i].CiRuns++
				run.CiRuns++
			})
			rebasedAt = b.env.Now()
			continue
		}
		switch mission.ReviewConflictOf(pr.Mergeable, pr.MergeStateStatus) {
		case mission.ReviewConflictComputing:
			if computingSince.IsZero() {
				computingSince = b.env.Now()
			} else if b.env.Now().Sub(computingSince) > b.env.ComputeLimit {
				return b.stopItem(ctl, i, batchStop{reason: BatchReasonUnknown})
			}
			if !b.sleep(ctx, b.env.Every) {
				return batchCancelled
			}
			continue
		case mission.ReviewConflictConflicting:
			computingSince = time.Time{}
			if b.read(ctl).Items[i].Rebases >= maxBatchRebases {
				return b.stopItem(ctl, i, batchStop{reason: BatchReasonConflict})
			}
			if len(ci.Checks) > 0 {
				expected = ci.Checks
			}
			stop, out := b.rebase(ctl, i, pr)
			if out == batchCancelled {
				return batchCancelled
			}
			if out == batchStopped {
				return b.stopItem(ctl, i, stop)
			}
			b.change(ctl, func(run *BatchRun) {
				run.Items[i].Rebases++
				run.Items[i].CiRuns++
				run.CiRuns++
			})
			rebasedAt = b.env.Now()
			continue
		}
		computingSince = time.Time{}
		following := !rebasedAt.IsZero() && b.env.LocalCi != nil
		// The checks were read before the ask: a pass that asked cannot see what the ask posted, so it never gives up.
		justAsked := following && !local.followed(pr.HeadRefOid)
		if justAsked {
			head := pr.HeadRefOid
			local.asked(b.env.Now(), head, func() (string, bool) { return b.followLocalCi(run.Dir, head) })
		}
		if failing := namesIn(ci.Checks, mission.ReviewCheckFailure); len(failing) > 0 {
			return b.stopItem(ctl, i, batchStop{reason: BatchReasonFailing, names: failing})
		}
		settled := b.env.Now().Sub(rebasedAt) >= b.env.ChecksSettle
		missing := missingChecks(expected, ci.Checks, settled)
		if following {
			// #2949: the local CI's statuses on the pushed head are waited for until they come, whatever branch rules
			// GitHub has: while a run posts them, then for the settle time; past it, the PR stops and says which.
			if b.env.LocalBusy != nil && b.env.LocalBusy(run.Dir) {
				local.fed(b.env.Now())
			}
			if names := missingLocalStatuses(expected, ci.Checks); len(names) > 0 {
				if !justAsked && local.givenUp(b.env.Now(), pr.HeadRefOid, b.env.ChecksSettle) {
					return b.stopItem(ctl, i, batchStop{reason: BatchReasonLocalCi, names: names})
				}
				missing = withMissingLocal(missing, expected, ci.Checks)
			}
		}
		if ci.Pending > 0 || len(missing) > 0 {
			b.setItem(ctl, i, func(it *BatchItem) {
				it.State = BatchItemWaitingChecks
				it.Missing = missing
			})
			if !b.sleep(ctx, b.env.Every) {
				return batchCancelled
			}
			continue
		}
		if strings.EqualFold(pr.MergeStateStatus, "BLOCKED") {
			// GitHub may still say BLOCKED for a little while after the last check passed.
			blockedPolls++
			if blockedPolls >= maxBlockedPolls {
				return b.stopItem(ctl, i, batchStop{reason: BatchReasonBlocked})
			}
			if !b.sleep(ctx, b.env.Every) {
				return batchCancelled
			}
			continue
		}
		blockedPolls = 0
		out, stop := b.merge(ctx, ctl, i, k, pr)
		if out != batchAgain {
			if out == batchStopped {
				return b.stopItem(ctl, i, stop)
			}
			return out
		}
		tries++
		if tries >= maxBatchMergeTries {
			if stop.reason == "" {
				stop.reason = BatchReasonHeadMoved
			}
			return b.stopItem(ctl, i, stop)
		}
	}
}

// remaining: the queue's other PRs not merged or out of it; the cleanup after each merge leaves them to the queue.
func (b *BatchRunner) remaining(ctl *batchCtl, i int) []int {
	run := b.read(ctl)
	var rtn []int
	for j, it := range run.Items {
		if j != i && itemOpen(it.State) {
			rtn = append(rtn, it.Number)
		}
	}
	return rtn
}

// beginMerging: from here the PR can no longer be withdrawn; false when it was withdrawn first.
func (b *BatchRunner) beginMerging(ctl *batchCtl, i int) bool {
	b.pubLock.Lock()
	defer b.pubLock.Unlock()
	b.lock.Lock()
	if ctl.run.CancelAsked || ctl.withdrawn[ctl.run.Items[i].Number] || ctl.preempt {
		b.lock.Unlock()
		return false
	}
	ctl.run.Items[i].State = BatchItemMerging
	run := copyRun(ctl.run)
	current := b.runs[ctl.key] == ctl
	b.lock.Unlock()
	if current {
		b.publish(run)
	}
	return true
}

// covers: the developer confirmed every warning of the plan when they validated it.
func covers(confirmed []string, warnings []string) bool {
	for _, w := range warnings {
		found := false
		for _, c := range confirmed {
			if c == w {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

// batchItemMethod is the method a queued PR merges with (#957): its own (the one shown when it joined), else the
// queue's, else the plan's default for a queue saved before #957. ok is false when GitHub no longer allows it: the PR
// stops rather than merge with a method the developer did not see.
func batchItemMethod(item BatchItem, run BatchRun, plan MergePlan) (string, bool) {
	method := item.Method
	if method == "" {
		method = run.Method
	}
	if method == "" {
		method = plan.Method
	}
	return method, hasMethod(plan.Methods, method)
}

// merge goes through Validate's path (FR-REV-012): a plan read fresh, then the merge bound to its head, with the
// method validated; its cleanup runs after it as after a manual merge.
func (b *BatchRunner) merge(ctx context.Context, ctl *batchCtl, i int, k PrKey, pr ghMergePr) (int, batchStop) {
	m := b.env.Merger
	if m == nil {
		return batchStopped, batchStop{reason: BatchReasonMergeFailed, detail: "Validate is not available"}
	}
	run := b.read(ctl)
	item := run.Items[i]
	planCtx, cancel := context.WithTimeout(context.Background(), batchStepTimeout)
	plan, err := m.Plan(planCtx, MergePlanRequest{PrKey: k, Dir: run.Dir, Ticket: item.Ticket})
	cancel()
	if err != nil {
		return batchStopped, batchStop{reason: BatchReasonRead, detail: err.Error()}
	}
	if plan.HeadOid != pr.HeadRefOid {
		return batchAgain, batchStop{reason: BatchReasonHeadMoved}
	}
	if !plan.CanMerge {
		blocking := blockingOf(plan.Checks)
		switch {
		case blocking == nil:
			return batchAgain, batchStop{}
		case blocking.Id == CheckIdCi && blocking.State == CheckFail:
			return batchStopped, batchStop{reason: BatchReasonFailing, names: blocking.Names}
		case blocking.Id == CheckIdBlocked && blocking.State == CheckFail:
			return batchStopped, batchStop{reason: BatchReasonBlocked}
		case blocking.Id == CheckIdOpen && blocking.Code == CheckCodeDraft:
			return batchStopped, batchStop{reason: BatchReasonDraft}
		case blocking.Id == CheckIdStacked:
			// Built on an open PR the queue did not merge first (#2953): asking again would be refused the same way.
			return batchStopped, batchStop{reason: BatchReasonStacked, names: blocking.Names}
		}
		return batchAgain, heldStop(blocking, blocking.Code)
	}
	method, ok := batchItemMethod(item, run, plan)
	if !ok {
		return batchStopped, batchStop{reason: BatchReasonMethod, names: []string{method}}
	}
	if method == MergeMethodRebase && plan.CannotRebase {
		// Checked before the merge (#2946): GitHub would refuse it, and Try again would be refused the same way.
		return batchStopped, batchStop{reason: BatchReasonCannotRebase, names: otherMethods(plan), mergeCommit: plan.MergeCommit}
	}
	// A release pull request merged without a merge commit is confirmed like a warning (#2562).
	plan.Method = method
	warnings := plan.confirmations()
	override := len(warnings) > 0 && covers(item.Overridden, warnings)
	if len(warnings) > 0 && !override {
		return batchStopped, batchStop{reason: BatchReasonWarnings, names: warnings}
	}
	if !b.beginMerging(ctl, i) {
		return batchCancelled, batchStop{}
	}
	if _, err := m.Merge(MergeRequest{PrKey: k, PlanId: plan.Id, Override: override, Method: method, Batch: b.remaining(ctl, i)}); err != nil {
		return batchStopped, batchStop{reason: BatchReasonMergeFailed, detail: err.Error()}
	}
	final := b.waitMerge(ctx, ctl, k)
	if final.Updated {
		b.change(ctl, func(run *BatchRun) {
			run.Items[i].CiRuns++
			run.CiRuns++
			// GitHub's update of the branch is the queue's own push.
			if final.Head != "" && final.PlanHead == run.Items[i].Valid {
				run.Items[i].Valid = final.Head
			}
		})
	}
	switch final.State {
	case MergeMerged:
		b.setItem(ctl, i, func(it *BatchItem) {
			it.State, it.EndedAt = BatchItemMerged, b.env.Now().UnixMilli()
			if final.Head != "" {
				it.Head = final.Head
			}
		})
		return batchMerged, batchStop{}
	case MergeCancelled:
		return batchCancelled, batchStop{}
	case MergeRefused:
		if final.Refused == RefusedCheck && final.Blocking != nil && final.Blocking.Id == CheckIdCi && final.Blocking.State == CheckFail {
			return batchStopped, batchStop{reason: BatchReasonFailing, names: final.Blocking.Names}
		}
		b.setItem(ctl, i, func(it *BatchItem) { it.State = BatchItemChecking })
		return batchAgain, heldStop(final.Blocking, final.Code)
	}
	switch final.Code {
	case MergeCodeCiFailed:
		return batchStopped, batchStop{reason: BatchReasonFailing, names: final.Names}
	case MergeCodeConflict:
		b.setItem(ctl, i, func(it *BatchItem) { it.State = BatchItemChecking })
		return batchAgain, batchStop{reason: BatchReasonConflict}
	case MergeCodeCiTimeout:
		return batchStopped, batchStop{reason: BatchReasonCiTimeout}
	case MergeCodeCannotRebase:
		return batchStopped, batchStop{reason: BatchReasonCannotRebase, detail: final.Error, names: otherMethods(plan), mergeCommit: final.MergeCommit}
	}
	return batchStopped, batchStop{reason: BatchReasonMergeFailed, code: final.Code, detail: final.Error, status: final.Status}
}

// otherMethods: the methods the repository allows besides rebase, which a cannotrebase stop names (#2946); rebase alone
// when it allows nothing else, and the row then offers no "Merge with another method".
func otherMethods(plan MergePlan) []string {
	var rtn []string
	for _, m := range plan.Methods {
		if m != MergeMethodRebase {
			rtn = append(rtn, m)
		}
	}
	if len(rtn) == 0 {
		return []string{MergeMethodRebase}
	}
	return rtn
}

// waitMerge waits for Validate's merge to end. A cancel stops it only while GitHub updates the branch or CI runs on
// it: a merge call already sent is not undone. The queue's cancel (ctx) is seen at once (#2141): a CI wait blocks every
// other merge, so Cancel must not wait for the next look.
func (b *BatchRunner) waitMerge(ctx context.Context, ctl *batchCtl, k PrKey) MergeRecord {
	m := b.env.Merger
	done := make(chan struct{})
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:review:batch:waitmerge", recover())
		}()
		defer close(done)
		m.wait(k)
	}()
	cancelled := false
	stopped := ctx.Done()
	for {
		select {
		case <-done:
			state, err := m.store.Get(k)
			if err != nil || state.Merge == nil {
				return MergeRecord{State: MergeFailed, Code: MergeCodeReread}
			}
			return *state.Merge
		case <-stopped:
			stopped = nil
		case <-time.After(b.env.AgentEvery):
		}
		if cancelled || !b.cancelAsked(ctl) {
			continue
		}
		state, err := m.store.Get(k)
		if err == nil && state.Merge != nil && (state.Merge.State == MergeUpdating || state.Merge.State == MergeWaitingCi) {
			cancelled = m.Cancel(k) == nil
		}
	}
}

// finish ends the queue: the PRs still in it are withdrawn (a cancel), the agent's terminal and worktree go when
// nothing would be lost, and a queue of several PRs sums up by notification.
func (b *BatchRunner) finish(ctl *batchCtl) {
	b.cleanAgent(ctl, ctl.agent)
	b.tryFinish(ctl)
	run := b.change(ctl, func(run *BatchRun) {
		for i := range run.Items {
			it := &run.Items[i]
			if batchItemEnded(it.State) {
				continue
			}
			it.State, it.Reason = BatchItemWithdrawn, BatchReasonCancelled
			it.Waiting = false
			if it.EndedAt == 0 {
				it.EndedAt = b.env.Now().UnixMilli()
			}
		}
		run.Current = -1
		run.EndedAt = b.env.Now().UnixMilli()
	})
	if len(run.Items) > 1 || run.State == BatchCancelled {
		b.notifyEnd(run)
	}
	log.Printf("%s queue %s: %s, %d CI runs redone\n", logPrefix, run.Id, run.State, run.CiRuns)
}
