// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package linewatch

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/release"
)

// The watch (FR-REL-008) against a Carrier of its own: what the release commands do is the release package's tests'; here
// is when the watch asks, what it says and to whom. Time is the test's.

type fakePending struct {
	key      string
	pr       int
	ticket   int
	conflict []string
	failure  string
	carryPr  int
}

type fakeCarrier struct {
	lock      sync.Mutex
	heads     release.LineHeads
	headsErr  error
	pending   []fakePending
	pendErr   error
	asked     int
	skipped   []string
	commented []int
	panics    bool
}

func (c *fakeCarrier) LineHeads(ctx context.Context) (*release.LineHeads, error) {
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.panics {
		panic("a carrier that panics")
	}
	if c.headsErr != nil {
		return nil, c.headsErr
	}
	heads := c.heads
	return &heads, nil
}

func (c *fakeCarrier) CarryPending(ctx context.Context, opts release.PendingOptions) (*release.PendingRun, error) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.asked++
	if c.pendErr != nil {
		return nil, c.pendErr
	}
	run := &release.PendingRun{Line: c.heads.Line, Trunk: c.heads.Trunk, TrunkHead: c.heads.TrunkHead, Outcomes: []release.CarryOutcome{}}
	for _, p := range c.pending {
		if opts.Skip != nil && opts.Skip(p.key, c.heads.TrunkHead, c.heads.Line.Commit) {
			c.skipped = append(c.skipped, p.key)
			continue
		}
		o := release.CarryOutcome{Key: p.key, Pr: p.pr, Ticket: p.ticket, Title: fmt.Sprintf("fix #%d", p.pr), Branch: fmt.Sprintf("fix/%d-carry-to-%s", p.ticket, c.heads.Trunk)}
		switch {
		case len(p.conflict) > 0:
			o.Conflict = p.conflict
			o.ConflictOf = &release.CarryConflict{Ticket: p.ticket, SourcePr: p.pr, From: c.heads.Line.Name, To: c.heads.Trunk, Files: p.conflict}
		case p.failure != "":
			o.Error = p.failure
		default:
			o.State, o.CarryPr = release.CarryStateOpened, p.carryPr
		}
		run.Outcomes = append(run.Outcomes, o)
	}
	return run, nil
}

func (c *fakeCarrier) CommentConflict(ctx context.Context, conflict *release.CarryConflict) (bool, error) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.commented = append(c.commented, conflict.SourcePr)
	return true, nil
}

type fakeApp struct {
	lock     sync.Mutex
	now      time.Time
	gold     string
	notices  []molten.NotificationInput
	resolved []string
	except   []map[string]bool
	logs     []string
	carrier  *fakeCarrier
	handed   map[string]bool
}

func (a *fakeApp) hand(key string, handed bool) {
	a.lock.Lock()
	defer a.lock.Unlock()
	a.handed[key] = handed
}

func (a *fakeApp) logsWith(text string) int {
	a.lock.Lock()
	defer a.lock.Unlock()
	n := 0
	for _, line := range a.logs {
		if strings.Contains(line, text) {
			n++
		}
	}
	return n
}

func (a *fakeApp) env() Env {
	return Env{
		Handed: func(dir string, key string) bool {
			a.lock.Lock()
			defer a.lock.Unlock()
			return dir == "/work/app" && a.handed[key]
		},
		Projects: func(ctx context.Context) ([]Project, error) {
			return []Project{{Dir: "/work/app", WorkspaceId: "ws-1"}, {Dir: "/work/app", WorkspaceId: "ws-2"}}, nil
		},
		Carrier: func(dir string) Carrier { return a.carrier },
		Notify: func(ctx context.Context, input molten.NotificationInput) error {
			a.lock.Lock()
			defer a.lock.Unlock()
			a.notices = append(a.notices, input)
			return nil
		},
		ResolveExcept: func(ctx context.Context, prefix string, keep map[string]bool) error {
			a.lock.Lock()
			defer a.lock.Unlock()
			a.resolved = append(a.resolved, prefix)
			a.except = append(a.except, keep)
			return nil
		},
		Resolve: func(ctx context.Context, key string) error {
			a.lock.Lock()
			defer a.lock.Unlock()
			a.resolved = append(a.resolved, key)
			return nil
		},
		GoldCommit: func(dir string) string { return a.gold },
		Now:        func() time.Time { return a.now },
		Logf: func(format string, args ...any) {
			a.lock.Lock()
			defer a.lock.Unlock()
			a.logs = append(a.logs, fmt.Sprintf(format, args...))
		},
	}
}

const (
	sha1 = "1111111111111111111111111111111111111111"
	sha2 = "2222222222222222222222222222222222222222"
	sha3 = "3333333333333333333333333333333333333333"
)

func makeApp() (*fakeApp, *Watcher) {
	a := &fakeApp{now: time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC), handed: map[string]bool{},
		carrier: &fakeCarrier{heads: release.LineHeads{Trunk: "develop", TrunkHead: sha1, Line: &release.ReleaseLine{Name: "rc-1.1.0", Version: "1.1.0", Commit: sha1}}}}
	return a, MakeWatcher(a.env())
}

func (a *fakeApp) noticesWith(prefix string) []molten.NotificationInput {
	a.lock.Lock()
	defer a.lock.Unlock()
	var rtn []molten.NotificationInput
	for _, n := range a.notices {
		if strings.Contains(n.Key, prefix) {
			rtn = append(rtn, n)
		}
	}
	return rtn
}

func (a *fakeApp) moveLine(commit string) {
	a.carrier.lock.Lock()
	defer a.carrier.lock.Unlock()
	a.carrier.heads.Line = &release.ReleaseLine{Name: "rc-1.1.0", Version: "1.1.0", Commit: commit}
}

func (a *fakeApp) moveTrunk(commit string) {
	a.carrier.lock.Lock()
	defer a.carrier.lock.Unlock()
	a.carrier.heads.TrunkHead = commit
}

func TestAProjectIsLookedAtOnceWhateverItsWorkspaces(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	w.Tick(context.Background())
	if a.carrier.asked != 1 {
		t.Fatalf("a project linked from two workspaces was looked at %d times", a.carrier.asked)
	}
}

func TestTheLineIsCarriedWhenItMovesAndOtherwiseLeftAlone(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	a.carrier.pending = []fakePending{{key: "pr:50", pr: 50, ticket: 2, carryPr: 101}}
	ctx := context.Background()

	w.Tick(ctx)
	if a.carrier.asked != 1 {
		t.Fatalf("the first sight of a line is a pass (what merged while MoltenTerm was closed): %d", a.carrier.asked)
	}
	carried := a.noticesWith("carried:")
	if len(carried) != 1 || !carried[0].Quiet || carried[0].Kind != "info" || !strings.Contains(carried[0].Message, "#101") || carried[0].WorkspaceId != "ws-1" {
		t.Fatalf("the carry opened is told quietly: %+v", carried)
	}
	w.Tick(ctx)
	w.Tick(ctx)
	if a.carrier.asked != 1 {
		t.Fatalf("nothing moved, yet the project was carried again: %d", a.carrier.asked)
	}

	a.moveLine(sha2)
	w.Tick(ctx)
	if a.carrier.asked != 2 {
		t.Fatalf("a merge into the line is a pass: %d", a.carrier.asked)
	}
	a.moveTrunk(sha3)
	w.Tick(ctx)
	if a.carrier.asked != 3 {
		t.Fatalf("a move of the trunk is a pass, a conflict may be gone: %d", a.carrier.asked)
	}
}

func TestAConflictIsToldWithAnActionToHandItToTheAgent(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	a.carrier.pending = []fakePending{{key: "pr:50", pr: 50, ticket: 2, conflict: []string{"app.txt", "lib/x.go"}}}
	w.Tick(context.Background())

	if len(a.carrier.commented) != 1 || a.carrier.commented[0] != 50 {
		t.Fatalf("the ticket is told once: %v", a.carrier.commented)
	}
	notes := a.noticesWith("conflict:pr:50")
	if len(notes) != 1 {
		t.Fatalf("the conflict notifications: %+v", a.notices)
	}
	n := notes[0]
	if n.Kind != "warning" || n.Quiet || !strings.Contains(n.Message, "app.txt, lib/x.go") || !strings.Contains(n.Message, "no pull request was opened") || n.TitleText.Code != "notif.carry.conflictTitle" {
		t.Fatalf("the notification: %+v", n)
	}
	if len(n.Actions) != 1 || n.Actions[0].Kind != "gesture" || n.Actions[0].Gesture != CarryGesture || !n.Actions[0].Lasting {
		t.Fatalf("the action must hand the carry to the agent: %+v", n.Actions)
	}
	args := n.Actions[0].Args
	if args["dir"] != "/work/app" || args["workspaceid"] != "ws-1" || args["pr"] != 50 || args["ticket"] != 2 || args["from"] != "rc-1.1.0" || args["to"] != "develop" || args["branch"] != "fix/2-carry-to-develop" {
		t.Fatalf("the action's arguments: %+v", args)
	}
	if files, _ := args["files"].([]string); len(files) != 2 {
		t.Fatalf("the files: %+v", args["files"])
	}
}

func TestAConflictIsNotTriedAgainBeforeSomethingMoves(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	a.carrier.pending = []fakePending{
		{key: "pr:50", pr: 50, ticket: 2, conflict: []string{"app.txt"}},
		{key: "pr:51", pr: 51, ticket: 3, failure: "network is down"},
	}
	ctx := context.Background()
	w.Tick(ctx)
	if got := w.SortedConflicts("/work/app"); len(got) != 1 || got[0] != "pr:50" {
		t.Fatalf("the conflicts kept: %v", got)
	}
	if len(a.carrier.commented) != 1 {
		t.Fatalf("the ticket was told %d times", len(a.carrier.commented))
	}

	// The failed one is tried again after a while, with the same heads: the conflict is not tried again.
	a.carrier.pending[1] = fakePending{key: "pr:51", pr: 51, ticket: 3, carryPr: 102}
	w.Tick(ctx)
	if a.carrier.asked != 1 {
		t.Fatalf("a failed pass was made again at once: %d", a.carrier.asked)
	}
	a.now = a.now.Add(retryAfter + time.Second)
	w.Tick(ctx)
	if a.carrier.asked != 2 || len(a.carrier.skipped) != 1 || a.carrier.skipped[0] != "pr:50" {
		t.Fatalf("a retry: asked %d, skipped %v", a.carrier.asked, a.carrier.skipped)
	}
	if len(a.carrier.commented) != 1 || len(a.noticesWith("conflict:pr:50")) != 1 {
		t.Fatalf("a skipped conflict was told again: %v, %d", a.carrier.commented, len(a.noticesWith("conflict:pr:50")))
	}
	// Its notification is kept open while the conflict stands.
	last := a.except[len(a.except)-1]
	if len(a.noticesWith("carried:pr:51")) != 1 || !last[noticeKey("/work/app", "conflict:pr:50")] {
		t.Fatalf("the conflict's notification must be kept: %v", last)
	}

	// Once the trunk moves, the source is tried again, and told again when it still conflicts.
	a.moveTrunk(sha2)
	w.Tick(ctx)
	if a.carrier.asked != 3 || len(a.carrier.commented) != 2 {
		t.Fatalf("after the trunk moved: asked %d, commented %v", a.carrier.asked, a.carrier.commented)
	}
}

// "Hand it to the agent" (#2912): while the agent works on a carry the watch tells its conflict no more and opens no carry
// pull request of its own, which would be a second one beside the agent's.
func TestACarryHandedToTheAgentIsLeftToIt(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	a.carrier.pending = []fakePending{{key: "pr:50", pr: 50, ticket: 2, conflict: []string{"app.txt"}}}
	ctx := context.Background()
	w.Tick(ctx)
	if len(a.noticesWith("conflict:pr:50")) != 1 || len(a.carrier.commented) != 1 {
		t.Fatalf("the conflict is told once: %d notices, %v", len(a.noticesWith("conflict:pr:50")), a.carrier.commented)
	}

	// The developer clicks; the trunk moves while the agent works, and the carry still conflicts.
	a.hand("pr:50", true)
	a.moveTrunk(sha2)
	w.Tick(ctx)
	if len(a.noticesWith("conflict:pr:50")) != 1 || len(a.carrier.commented) != 1 {
		t.Fatalf("the conflict was told again while the agent works: %d notices, %v", len(a.noticesWith("conflict:pr:50")), a.carrier.commented)
	}
	if last := a.except[len(a.except)-1]; !last[noticeKey("/work/app", "conflict:pr:50")] {
		t.Fatalf("the conflict's notification must stay while the agent works: %v", last)
	}

	// The trunk moves again and the carry would go through now: it is the agent's to open, not the watch's.
	a.carrier.pending = []fakePending{{key: "pr:50", pr: 50, ticket: 2, carryPr: 101}}
	a.moveTrunk(sha3)
	w.Tick(ctx)
	if len(a.noticesWith("carried:")) != 0 || !slices.Contains(a.carrier.skipped, "pr:50") {
		t.Fatalf("the watch carried a fix an agent works on: skipped %v, %+v", a.carrier.skipped, a.noticesWith("carried:"))
	}

	// The agent is gone: the carry is the watch's again.
	a.hand("pr:50", false)
	a.moveLine(sha2)
	w.Tick(ctx)
	if len(a.noticesWith("carried:pr:50:101")) != 1 {
		t.Fatalf("a carry nobody works on is not carried: %+v", a.notices)
	}
}

// A carry that fails the same way at each retry says so once, not every five minutes.
func TestACarryThatFailsTheSameWayIsLoggedOnce(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	a.carrier.pending = []fakePending{{key: "pr:51", pr: 51, ticket: 3, failure: "a pull request for branch already exists"}}
	ctx := context.Background()
	for range 3 {
		w.Tick(ctx)
		a.now = a.now.Add(retryAfter + time.Second)
	}
	if a.carrier.asked != 3 || a.logsWith("already exists") != 1 {
		t.Fatalf("the same failure was logged %d times in %d passes: %v", a.logsWith("already exists"), a.carrier.asked, a.logs)
	}

	a.carrier.pending[0].failure = "the network is down"
	w.Tick(ctx)
	a.now = a.now.Add(retryAfter + time.Second)
	if a.logsWith("the network is down") != 1 {
		t.Fatalf("a different failure must be said: %v", a.logs)
	}

	a.carrier.pending[0] = fakePending{key: "pr:51", pr: 51, ticket: 3, carryPr: 102}
	w.Tick(ctx)
	a.now = a.now.Add(retryAfter + time.Second)
	a.carrier.pending[0] = fakePending{key: "pr:51", pr: 51, ticket: 3, failure: "the network is down"}
	a.moveTrunk(sha2)
	w.Tick(ctx)
	if a.logsWith("the network is down") != 2 {
		t.Fatalf("a failure that comes back after a success must be said again: %v", a.logs)
	}
}

func TestAConflictThatIsNoMoreIsResolved(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	a.carrier.pending = []fakePending{{key: "pr:50", pr: 50, ticket: 2, conflict: []string{"app.txt"}}}
	ctx := context.Background()
	w.Tick(ctx)
	if got := w.SortedConflicts("/work/app"); len(got) != 1 {
		t.Fatalf("the conflicts: %v", got)
	}

	// The agent opened the carry pull request, or the developer did: the source is no longer pending.
	a.carrier.pending = nil
	a.moveTrunk(sha2)
	w.Tick(ctx)
	if got := w.SortedConflicts("/work/app"); len(got) != 0 {
		t.Fatalf("a conflict that is over is kept: %v", got)
	}
	last := a.except[len(a.except)-1]
	if len(last) != 0 {
		t.Fatalf("its notification must be resolved: kept %v", last)
	}
	if !strings.HasPrefix(a.resolved[len(a.resolved)-1], noticeKey("/work/app", "conflict:")) {
		t.Fatalf("resolved: %v", a.resolved)
	}
}

func TestTheLineMovingSaysTheGoldIsOutOfDateAndBuildsNothing(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	a.gold = sha1
	ctx := context.Background()
	w.Tick(ctx)
	if got := a.noticesWith(":moved"); len(got) != 0 {
		t.Fatalf("a gold built from the line's head is not out of date: %+v", got)
	}

	a.moveLine(sha2)
	w.Tick(ctx)
	moved := a.noticesWith(":moved")
	if len(moved) != 1 {
		t.Fatalf("the line moved: %+v", a.notices)
	}
	n := moved[0]
	if !strings.Contains(n.Title, "rc-1.1.0 moved") || !strings.Contains(n.Message, "2222222") || !strings.Contains(n.Message, "built from 1111111") || !strings.Contains(n.Message, "Nothing is built unless you ask") {
		t.Fatalf("the notification says: %q / %q", n.Title, n.Message)
	}
	if len(n.Actions) != 1 || n.Actions[0].Kind != "open" || n.Actions[0].View != ProjectViewName {
		t.Fatalf("it offers the Project panel, where a gold is built: %+v", n.Actions)
	}
	if n.MessageText.Code != "notif.carry.moved" || n.Quiet {
		t.Fatalf("the notification: %+v", n)
	}

	// The gold built from the new head ends it.
	a.gold = sha2
	a.moveLine(sha3)
	a.gold = sha3
	w.Tick(ctx)
	if len(a.noticesWith(":moved")) != 1 || len(a.resolved) == 0 || a.resolved[len(a.resolved)-1] != noticeKey("/work/app", "moved") {
		t.Fatalf("a gold built from the head resolves the notice: %v", a.resolved)
	}
}

func TestAFirstSightSaysNothingUnlessTheGoldIsKnownToDiffer(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	ctx := context.Background()
	w.Tick(ctx)
	if got := a.noticesWith(":moved"); len(got) != 0 {
		t.Fatalf("a line seen for the first time with no gold known says nothing: %+v", got)
	}
	a.moveLine(sha2)
	w.Tick(ctx)
	moved := a.noticesWith(":moved")
	if len(moved) != 1 || moved[0].MessageText.Code != "notif.carry.movedNoGold" || strings.Contains(moved[0].Message, "built from") {
		t.Fatalf("a move with no gold known: %+v", moved)
	}

	b, w2 := makeApp()
	b.gold = sha3
	w2.Tick(ctx)
	if got := b.noticesWith(":moved"); len(got) != 1 || got[0].MessageText.Code != "notif.carry.moved" {
		t.Fatalf("a gold known to differ at the first sight: %+v", got)
	}
}

func TestAPassThatFailsIsSaidOnceAndMadeAgainLater(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	a.carrier.pendErr = errors.New("gh: bad credentials")
	ctx := context.Background()
	w.Tick(ctx)
	a.now = a.now.Add(retryAfter + time.Second)
	w.Tick(ctx)
	if a.carrier.asked != 2 {
		t.Fatalf("a failed pass is made again after a while: %d", a.carrier.asked)
	}
	said := 0
	for _, line := range a.logs {
		if strings.Contains(line, "bad credentials") {
			said++
		}
	}
	if said != 1 {
		t.Fatalf("the same failure said %d times: %v", said, a.logs)
	}
	a.carrier.pendErr = nil
	a.now = a.now.Add(retryAfter + time.Second)
	w.Tick(ctx)
	if a.carrier.asked != 3 {
		t.Fatalf("the pass is made again: %d", a.carrier.asked)
	}
	w.Tick(ctx)
	if a.carrier.asked != 3 {
		t.Fatalf("a pass that worked is not repeated: %d", a.carrier.asked)
	}
}

func TestALineThatClosesIsForgottenAndItsNoticesResolved(t *testing.T) {
	t.Parallel()
	a, w := makeApp()
	a.carrier.pending = []fakePending{{key: "pr:50", pr: 50, ticket: 2, conflict: []string{"app.txt"}}}
	ctx := context.Background()
	w.Tick(ctx)
	a.carrier.heads.Line = nil
	w.Tick(ctx)
	if got := w.SortedConflicts("/work/app"); len(got) != 0 {
		t.Fatalf("a closed line keeps conflicts: %v", got)
	}
	if last := a.resolved[len(a.resolved)-1]; last != noticeKey("/work/app", "") {
		t.Fatalf("its notices are resolved: %v", a.resolved)
	}
	a.carrier.heads.Line = &release.ReleaseLine{Name: "rc-1.2.0", Version: "1.2.0", Commit: sha2}
	a.carrier.pending = nil
	before := a.carrier.asked
	w.Tick(ctx)
	if a.carrier.asked != before+1 {
		t.Fatalf("a new line is a first sight: %d", a.carrier.asked)
	}
}

func TestAProjectThatPanicsDoesNotStopTheOthers(t *testing.T) {
	t.Parallel()
	good, _ := makeApp()
	bad := &fakeCarrier{panics: true}
	env := good.env()
	env.Projects = func(ctx context.Context) ([]Project, error) {
		return []Project{{Dir: "/work/bad", WorkspaceId: "ws-bad"}, {Dir: "/work/app", WorkspaceId: "ws-1"}}, nil
	}
	env.Carrier = func(dir string) Carrier {
		if dir == "/work/bad" {
			return bad
		}
		return good.carrier
	}
	w := MakeWatcher(env)
	w.Tick(context.Background())
	if good.carrier.asked != 1 {
		t.Fatalf("a project after one that panicked was not looked at")
	}
}
