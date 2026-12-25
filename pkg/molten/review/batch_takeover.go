// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten/mission"
)

// A failed launch belongs to its attempt (#3002). The queue stops on a PR when its agent could not be started for the
// rebase (BatchReasonAgentStart), and that stop asks the developer to try again. Once an agent runs the PR's work (a
// later Ask for a rebase handed it over, or the index shows one at work on the branch), the stop asks nothing any more,
// and Try again would put a second agent on the same branch: the item is marked Superseded in the kept queue, so the
// row, its "Needs you" and its Try again stay gone after a restart too. Mirrors launchTakenOver in
// frontend/moltenterm-shell/reviews/reviews-card-model.ts, which hides the row as soon as the window sees the agent.

// batchLaunchFailed: the queue stopped on the item because its agent could not be started, and nothing took over since.
// Must match batchLaunchFailed in frontend/moltenterm-shell/reviews/reviews-batch-model.ts.
func batchLaunchFailed(it BatchItem) bool {
	return it.State == BatchItemStopped && it.Reason == BatchReasonAgentStart && !it.Superseded
}

// supersede marks the listed PRs' failed launches as taken over; true when one changed.
func supersede(run *BatchRun, numbers []int) bool {
	changed := false
	for i := range run.Items {
		if batchLaunchFailed(run.Items[i]) && slices.Contains(numbers, run.Items[i].Number) {
			run.Items[i].Superseded = true
			changed = true
		}
	}
	return changed
}

// takenOverOf: the PRs of the run whose failed launch an agent at work on them answers now, as the index reads it.
// Read outside the queue's lock: the index asks the agents' terminals.
func (b *BatchRunner) takenOverOf(run BatchRun) []int {
	if b.env.Agents == nil || !slices.ContainsFunc(run.Items, batchLaunchFailed) {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), batchStepTimeout)
	defer cancel()
	var rtn []int
	for _, it := range run.Items {
		if batchLaunchFailed(it) && b.env.Agents.workingOnPr(ctx, run, it) {
			rtn = append(rtn, it.Number)
		}
	}
	return rtn
}

// workingOnPr: a panel or a sub-agent works on the PR, or waits for the developer on it, on the index's evidence (the
// launchers' gate, owners.go). A background agent is only a guess from the worktree's activity, and the queue's own
// terminal is the attempt whose failure is being answered: neither counts, nor does a sub-agent that waits only on its
// own background commands (#3095).
func (r *Restarter) workingOnPr(ctx context.Context, run BatchRun, it BatchItem) bool {
	g, ok := r.gateKnown(ctx, RestartRequest{PrKey: PrKey{Repo: run.Repo, Number: it.Number}, Dir: run.Dir, HeadRef: it.HeadRef,
		Ticket: it.Ticket})
	if !ok {
		return false
	}
	return slices.ContainsFunc(g.rows, func(row ownerRow) bool {
		if row.state != OwnerWorking {
			return false
		}
		switch row.agent.Kind {
		case mission.UpcomingAgentPanel:
			return row.agent.BlockId != "" && row.agent.BlockId != run.BlockId
		case mission.UpcomingAgentSubagent:
			return !row.agent.Waiting
		}
		return false
	})
}

// TakeOver marks the PR's failed launch in the project's queue for the base as taken over: an Ask for a rebase handed the
// PR to an agent. Nothing changes when the queue holds no such stop for it.
func (b *BatchRunner) TakeOver(dir string, base string, number int) {
	numbers := []int{number}
	if ctl := b.ctlOf(dir, base); ctl != nil {
		if slices.ContainsFunc(b.read(ctl).Items, func(it BatchItem) bool { return it.Number == number && batchLaunchFailed(it) }) {
			b.change(ctl, func(run *BatchRun) { supersede(run, numbers) })
		}
		return
	}
	b.pubLock.Lock()
	defer b.pubLock.Unlock()
	run, ok := b.load(dir, base)
	if !ok || !supersede(&run, numbers) {
		return
	}
	b.publish(run)
}

// rebaseTookOver: the Ask for a rebase left an agent running the PR's work: started, sent to one, or one already at work.
// A prompt only typed waits for the developer to send it, so the failed launch still stands.
func rebaseTookOver(res RestartResult) bool {
	return res.Status == RestartStarted || res.Status == RestartSent || res.Status == RestartBusy
}
