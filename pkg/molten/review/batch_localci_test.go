// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"slices"
	"sync"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/mission"
)

// queueLocalCi is the project's local CI as the queue sees it (#2949): asked about a rebased head, it carries the
// statuses over at once, or starts a run that posts them after busyLooks looks at whether it runs.
type queueLocalCi struct {
	hub       *fakeHub
	outcome   string
	busyLooks int

	lock    sync.Mutex
	asked   []string
	running string
	looks   int
}

func (l *queueLocalCi) follow(dir string, sha string) string {
	l.record(sha)
	if l.outcome == mission.CiFollowCarried {
		l.post(sha)
	}
	return l.outcome
}

func (l *queueLocalCi) record(sha string) {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.asked = append(l.asked, sha)
	if l.outcome == mission.CiFollowStarted {
		l.running = sha
	}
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
	l.post(l.running)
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
}
