// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
)

var (
	windowCaller   = localroute.Caller{Source: "tab:t1", IsWindow: true, TabId: "t1"}
	electronCaller = localroute.Caller{Source: "electron", IsElectron: true}
	terminalCaller = localroute.Caller{Source: "proc:b1", IsLocalTerminal: true, BlockId: "b1"}
)

// The commands' names start with the local CI's prefix: the route must answer them before it hands a "moltenmissionci…"
// command to the local CI.
func TestCicdCommandsReachTheLiveAnswerNotTheLocalCi(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	handler := (&routeLink{cicd: f.c}).route().Handler

	answer, err := handler(context.Background(), CicdLiveCommand, windowCaller, map[string]any{"dir": f.dir})
	if live, ok := answer.(CicdLive); err != nil || !ok || live.Dir != f.dir {
		t.Fatalf("the live answer: %#v, %v", answer, err)
	}
	answer, err = handler(context.Background(), CicdPlanCommand, terminalCaller, map[string]any{"dir": f.dir})
	if plan, ok := answer.(CicdPlan); err != nil || !ok || plan.Dir != f.dir || len(plan.Actions) != 1 {
		t.Fatalf("the plan: %#v, %v", answer, err)
	}
	if _, err = handler(context.Background(), CicdDismissCommand, windowCaller, map[string]any{"dir": f.dir, "id": "gh:1:1"}); err == nil || !strings.Contains(err.Error(), "not in the project's queue") {
		t.Fatalf("a dismissal the live answer refuses: %v", err)
	}
}

func TestCicdCommandsNeedTheLiveAnswer(t *testing.T) {
	t.Parallel()
	handler := (&routeLink{}).route().Handler
	for _, command := range []string{CicdLiveCommand, CicdDismissCommand, CicdPlanCommand} {
		if _, err := handler(context.Background(), command, windowCaller, map[string]any{"dir": "/p"}); err == nil || !strings.Contains(err.Error(), "not available") {
			t.Errorf("%s without the live answer: %v", command, err)
		}
	}
}

// A red run is dismissed by the developer's click in a window; reading the queue is open to the local terminals.
func TestCicdDismissIsAWindowCommand(t *testing.T) {
	t.Parallel()
	policy := (&routeLink{}).route().Policy
	if policy.Admits(CicdDismissCommand, terminalCaller) || policy.Admits(CicdDismissCommand, localroute.Caller{}) {
		t.Fatalf("a terminal, or a caller nobody vouches for, dismisses nothing")
	}
	if !policy.Admits(CicdDismissCommand, windowCaller) {
		t.Fatalf("a window dismisses")
	}
	if policy.Refusals[CicdDismissCommand] == "" {
		t.Fatalf("a refusal that says why")
	}
	for _, command := range []string{CicdLiveCommand, CicdPlanCommand} {
		for name, caller := range map[string]localroute.Caller{"window": windowCaller, "electron": electronCaller, "terminal": terminalCaller} {
			if !policy.Admits(command, caller) {
				t.Errorf("%s is read by a %s", command, name)
			}
		}
		if policy.Admits(command, localroute.Caller{}) {
			t.Errorf("%s is not read by a caller nobody vouches for", command)
		}
	}
}

// Only a window shows a project: a terminal that asks (an agent's script, `molten`) is read as passive whatever its
// request says, so it neither starts GitHub's reader nor keeps the project shown.
func TestCicdOnlyAWindowShowsAProject(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := ghRunAt(901, "CI", "push", "develop", "in_progress", "", cicdAt(-time.Minute), 0)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	handler := (&routeLink{cicd: f.c}).route().Handler
	shown := func() bool {
		watched := false
		f.withState(func(p *cicdProject) { watched = p.watched(f.c.now()) })
		return watched
	}

	for name, caller := range map[string]localroute.Caller{"terminal": terminalCaller, "electron": electronCaller} {
		answer, err := handler(context.Background(), CicdLiveCommand, caller, map[string]any{"dir": f.dir, "passive": false})
		if err != nil {
			t.Fatal(err)
		}
		waitCicdIdle(t, f.c)
		if shown() || f.gh.callCount() != 0 {
			t.Fatalf("a %s that asks without saying passive shows nothing and reads nothing: %d gh calls", name, f.gh.callCount())
		}
		if _, ok := runById(answer.(CicdLive).Runs, "gh:901:1"); !ok {
			t.Fatalf("it still reads what the collector knows: %#v", answer)
		}
	}

	if _, err := handler(context.Background(), CicdLiveCommand, windowCaller, map[string]any{"dir": f.dir}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the window's ask to start the reader", func() bool { return f.gh.listCount() == 1 })
	if !shown() {
		t.Fatalf("a window that asks shows the project")
	}
}
