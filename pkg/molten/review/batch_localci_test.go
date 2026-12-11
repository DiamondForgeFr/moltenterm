// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/mission"
)

// queueLocalCi is the project's local CI as the queue sees it (#2949): asked about a rebased head, it carries the
// statuses over at once, or starts a run that posts them after busyLooks looks at whether it runs. failFirst: GitHub
// refuses the carried statuses that many times first; lost: the run ends without its statuses ever landing.
type queueLocalCi struct {
	hub       *fakeHub
	outcome   string
	busyLooks int
	failFirst int
	lost      bool

	lock    sync.Mutex
	asked   []string
	running string
	looks   int
}

func (l *queueLocalCi) follow(dir string, sha string) string {
	outcome := l.record(sha)
	if outcome == mission.CiFollowCarried {
		l.post(sha)
	}
	return outcome
}

func (l *queueLocalCi) record(sha string) string {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.asked = append(l.asked, sha)
	if len(l.asked) <= l.failFirst {
		return mission.CiFollowFailed
	}
	if l.outcome == mission.CiFollowStarted {
		l.running = sha
	}
	return l.outcome
}

func (l *queueLocalCi) busy(dir string) bool {
	l.lock.Lock()
	defer l.lock.Unlock()
	if l.running == "" {
		return false
	}
	l.looks++
	if l.looks < l.busyLooks {
		return true
	}
	if !l.lost {
		l.post(l.running)
	}
	l.running = ""
	return false
}

func (l *queueLocalCi) post(sha string) {
	l.hub.lock.Lock()
	defer l.hub.lock.Unlock()
	if l.hub.localPosted == nil {
		l.hub.localPosted = map[string]bool{}
	}
	l.hub.localPosted[sha] = true
}

func (l *queueLocalCi) askedHeads() []string {
	l.lock.Lock()
	defer l.lock.Unlock()
	return slices.Clone(l.asked)
}

func (h *fakeHub) localAt(number int) (bool, bool) {
	h.lock.Lock()
	defer h.lock.Unlock()
	had, ok := h.localAtMerge[number]
	return had, ok
}

// #2949 AC3: the queue rebases #3 onto the same code; it has the local CI carry its statuses over to the new head, so
// #3 is merged with local-check on the head it merged.
func TestQueueRebaseCarriesTheLocalStatusesOver(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, func(prs map[int]*hubPr) { prs[3].localGate = true })
	local := &queueLocalCi{hub: f.hub, outcome: mission.CiFollowCarried}
	f.runner.env.LocalCi, f.runner.env.LocalBusy = local.follow, local.busy
	f.start(2, 3)
	run := f.waitEnd()
	if run.State != BatchDone || !slices.Equal(f.hub.merged(), []int{2, 3}) || itemOf(run, 3).Rebases != 1 {
		t.Fatalf("state %s, merged %v: %+v", run.State, f.hub.merged(), run)
	}
	asked := local.askedHeads()
	if len(asked) != 1 || asked[0] != itemOf(run, 3).Head {
		t.Fatalf("the local CI is asked once, about the rebased head %s: %v", itemOf(run, 3).Head, asked)
	}
	if had, ok := f.hub.localAt(3); !ok || !had {
		t.Fatalf("#3 was merged without its local statuses on the rebased head")
	}
}

// #2949 AC3: new code after the rebase: the queue starts the local CI on the new head and waits for its statuses while it
// runs, though the settle time is long over.
func TestQueueRebaseWaitsForTheLocalRunItStarted(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, func(prs map[int]*hubPr) { prs[3].localGate = true })
	// The settle time also bounds how long statuses may take to land once the run ended: here they land as it ends.
	f.runner.env.ChecksSettle = time.Hour
	local := &queueLocalCi{hub: f.hub, outcome: mission.CiFollowStarted, busyLooks: 5}
	f.runner.env.LocalCi, f.runner.env.LocalBusy = local.follow, local.busy
	f.start(2, 3)
	run := f.waitEnd()
	if run.State != BatchDone || !slices.Equal(f.hub.merged(), []int{2, 3}) {
		t.Fatalf("state %s, merged %v: %+v", run.State, f.hub.merged(), run)
	}
	if had, ok := f.hub.localAt(3); !ok || !had {
		t.Fatalf("#3 was merged before the local CI posted its statuses on the rebased head")
	}
}

// #2949 (review M1): the local run on the rebased head ends without its statuses ever landing. With no branch rule to
// hold it, the queue does not merge #3 regardless: past the settle time it stops it and says which statuses never came.
func TestQueueRebaseStopsWhenTheLocalStatusesNeverCome(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, func(prs map[int]*hubPr) { prs[3].localGate = true })
	local := &queueLocalCi{hub: f.hub, outcome: mission.CiFollowStarted, busyLooks: 3, lost: true}
	f.runner.env.LocalCi, f.runner.env.LocalBusy = local.follow, local.busy
	f.start(2, 3)
	run := f.waitFor("#3 stopped or merged", func(run BatchRun) bool {
		return itemOf(run, 3).Reason != "" || itemOf(run, 3).State == BatchItemMerged
	})
	three := itemOf(run, 3)
	if three.Reason != BatchReasonLocalCi || !slices.Equal(three.Names, []string{"local-check"}) {
		t.Fatalf("#3 stops saying local-check never came: %+v", three)
	}
	if slices.Contains(f.hub.merged(), 3) {
		t.Fatalf("#3 was merged without its local statuses")
	}
	if _, text := batchReasonText(three, "develop"); text.Code != "notif.review.batch.why.localci" || text.Vars["names"] != "local-check" {
		t.Fatalf("the notification words it: %+v", text)
	}
}

// #2949 (review M2): GitHub refuses the carried statuses twice; the queue asks again at its next looks instead of
// taking them as posted, and merges #3 once they are there.
func TestQueueRebaseAsksAgainWhenACarryOverFailed(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, func(prs map[int]*hubPr) { prs[3].localGate = true })
	f.runner.env.ChecksSettle = time.Hour
	local := &queueLocalCi{hub: f.hub, outcome: mission.CiFollowCarried, failFirst: 2}
	f.runner.env.LocalCi, f.runner.env.LocalBusy = local.follow, local.busy
	f.start(2, 3)
	run := f.waitEnd()
	if run.State != BatchDone || !slices.Equal(f.hub.merged(), []int{2, 3}) {
		t.Fatalf("state %s, merged %v: %+v", run.State, f.hub.merged(), run)
	}
	if asked := local.askedHeads(); len(asked) != 3 {
		t.Fatalf("asked twice in vain, then once more: %v", asked)
	}
	if had, ok := f.hub.localAt(3); !ok || !had {
		t.Fatalf("#3 was merged without its local statuses")
	}
}

// #2949 (re-review): a second rebase long after the first gets its own settle time: one refused post on the new head
// is asked again, not taken as the end of the wait the first head started.
func TestLocalFollowGivesEachHeadItsOwnSettleTime(t *testing.T) {
	t.Parallel()
	settle := 3 * time.Minute
	start := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	answer := func(outcome string, done bool) func() (string, bool) {
		return func() (string, bool) { return outcome, done }
	}
	l := &localFollow{}
	l.asked(start, "head1", answer(mission.CiFollowCarried, true))
	if !l.followed("head1") || l.givenUp(start.Add(time.Minute), "head1", settle) || !l.givenUp(start.Add(settle), "head1", settle) {
		t.Fatalf("the first head waits for its settle time: %+v", l)
	}
	later := start.Add(time.Hour)
	l.asked(later, "head2", answer(mission.CiFollowFailed, false))
	if l.followed("head2") || l.givenUp(later, "head2", settle) {
		t.Fatalf("a refused post on a new head is asked again, its wait just started: %+v", l)
	}
	l.asked(later.Add(time.Minute), "head2", answer(mission.CiFollowFailed, false))
	if l.givenUp(later.Add(time.Minute), "head2", settle) || !l.givenUp(later.Add(settle), "head2", settle) {
		t.Fatalf("its wait counts from its first ask: %+v", l)
	}
	l.asked(later.Add(settle), "head3", answer(mission.CiFollowBusy, false))
	l.fed(later.Add(2 * settle))
	if l.givenUp(later.Add(2*settle+time.Minute), "head3", settle) {
		t.Fatalf("a run in progress feeds the wait: %+v", l)
	}
}

// #2949: the wait names the checks the head does not show yet, so the line says what it waits for.
func TestWithMissingLocal(t *testing.T) {
	t.Parallel()
	ci := mission.ReviewCheck{Name: "ci", Workflow: "CI", State: mission.ReviewCheckSuccess}
	local := mission.ReviewCheck{Name: "local-check", State: mission.ReviewCheckSuccess}
	unit := mission.ReviewCheck{Name: "local-unit", State: mission.ReviewCheckSuccess}
	expected := []mission.ReviewCheck{ci, local, unit}
	if got := withMissingLocal(nil, expected, []mission.ReviewCheck{ci, unit}); !slices.Equal(got, []string{"local-check"}) {
		t.Fatalf("only the local checks the head lacks: %v", got)
	}
	if got := withMissingLocal([]string{"local-check"}, expected, []mission.ReviewCheck{ci}); !slices.Equal(got, []string{"local-check", "local-unit"}) {
		t.Fatalf("no name twice: %v", got)
	}
	gate := mission.ReviewCheck{Name: "local-ci-gate", Workflow: "Gate", State: mission.ReviewCheckSuccess}
	if got := missingLocalStatuses([]mission.ReviewCheck{gate, local}, nil); !slices.Equal(got, []string{"local-check"}) {
		t.Fatalf("a workflow's job named local is GitHub's to run, not the local CI's: %v", got)
	}
}
