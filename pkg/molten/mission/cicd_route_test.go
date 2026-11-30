// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
)

// The commands' names start with the local CI's prefix: the route must answer them before it hands a "moltenmissionci…"
// command to the local CI.
func TestCicdCommandsReachTheLiveAnswerNotTheLocalCi(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	link := &routeLink{cicd: f.c}

	answer, err := link.handle(CicdLiveCommand, map[string]any{"dir": f.dir, "passive": true})
	if live, ok := answer.(CicdLive); err != nil || !ok || live.Dir != f.dir {
		t.Fatalf("the live answer: %#v, %v", answer, err)
	}
	answer, err = link.handle(CicdPlanCommand, map[string]any{"dir": f.dir})
	if plan, ok := answer.(CicdPlan); err != nil || !ok || plan.Dir != f.dir || len(plan.Actions) != 1 {
		t.Fatalf("the plan: %#v, %v", answer, err)
	}
	if _, err = link.handle(CicdDismissCommand, map[string]any{"dir": f.dir, "id": "gh:1:1"}); err == nil || !strings.Contains(err.Error(), "not in the project's queue") {
		t.Fatalf("a dismissal the live answer refuses: %v", err)
	}
}

func TestCicdCommandsNeedTheLiveAnswer(t *testing.T) {
	t.Parallel()
	link := &routeLink{}
	for _, command := range []string{CicdLiveCommand, CicdDismissCommand, CicdPlanCommand} {
		if _, err := link.handle(command, map[string]any{"dir": "/p"}); err == nil || !strings.Contains(err.Error(), "not available") {
			t.Errorf("%s without the live answer: %v", command, err)
		}
	}
}

// A red run is dismissed by the developer's click in a window; reading the queue is open to the local terminals.
func TestCicdDismissIsAWindowCommand(t *testing.T) {
	t.Parallel()
	policy := (&routeLink{}).route().Policy
	if policy.Commands[CicdDismissCommand] != localroute.AllowWindow || policy.Refusals[CicdDismissCommand] == "" {
		t.Fatalf("dismiss: %q %q", policy.Commands[CicdDismissCommand], policy.Refusals[CicdDismissCommand])
	}
	for _, command := range []string{CicdLiveCommand, CicdPlanCommand} {
		if policy.Commands[command] != "" {
			t.Errorf("%s reads only: %q", command, policy.Commands[command])
		}
	}
}
