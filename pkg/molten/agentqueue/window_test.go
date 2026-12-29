// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"
)

// #2995 (FR-MC-056): what the windows draw of the queue besides its order: the code of a failed start, which they word in
// the interface language, and the ticket's page, which they link.

func failWith(f *fixture, err error) {
	f.runner.env.Start = func(ctx context.Context, l Launch) (Started, error) {
		return Started{}, err
	}
}

func TestAFailedStartKeepsTheCodeOfWhatFailed(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		err  error
		code string
	}{
		"a branch left from an earlier try":  {Coded(ErrorBranchLeft, errors.New("the branch exists already")), ErrorBranchLeft},
		"a worktree that could not be made":  {Coded(ErrorWorktree, errors.New("git worktree add failed")), ErrorWorktree},
		"no workspace is linked":             {Environment(Coded(ErrorNoWorkspace, errors.New("no workspace"))), ErrorNoWorkspace},
		"the agent is not installed":         {Environment(Coded(ErrorNoAgent, errors.New("not installed"))), ErrorNoAgent},
		"an error the launcher gave no code": {fmt.Errorf("the agent was not started"), ErrorOther},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeFixture(t)
			a := f.add(f.project("alpha"), 1)
			failWith(f, tc.err)
			f.tick()
			failed := f.row(a.Id)
			if failed.ErrorCode != tc.code || failed.Error != tc.err.Error() {
				t.Fatalf("the failed start: code %q error %q, want %q and %q", failed.ErrorCode, failed.Error, tc.code, tc.err.Error())
			}
		})
	}
}

func TestTheCodeOfAFailureGoesWhenTheLaunchStarts(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 1)
	f.launcher.fails[a.Id] = 1
	f.tick()
	if got := f.get(a.Id); got.ErrorCode != ErrorOther || got.Error == "" {
		t.Fatalf("after a failed start: %+v", got)
	}
	f.clock.advance(retryFirst + time.Second)
	f.tick()
	if got := f.get(a.Id); got.State != StateStarted || got.ErrorCode != "" || got.Error != "" {
		t.Fatalf("after the start that worked: %+v", got)
	}
}

func TestAHeldLaunchKeepsTheCodeOfItsLastFailure(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 1)
	failWith(f, Coded(ErrorBranchLeft, errors.New("the branch exists already")))
	for i := 0; i < MaxTries; i++ {
		f.tick()
		f.clock.advance(time.Hour)
	}
	held := f.row(a.Id)
	if held.State != StateHeld || held.ErrorCode != ErrorBranchLeft {
		t.Fatalf("a held launch: %+v", held)
	}
}

func TestStartNowAnswersAFailedStartWithItsCode(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(1, "", "")
	a := f.add(f.project("alpha"), 1)
	failWith(f, Environment(Coded(ErrorNoAgent, errors.New("Codex is not installed on this computer"))))
	answer, err := f.runner.StartNow(context.Background(), StartNowRequest{Id: a.Id})
	if err != nil || answer.Status != StartNowFailed || answer.ErrorCode != ErrorNoAgent {
		t.Fatalf("a start-now that failed: %+v %v", answer, err)
	}
}

func TestStartNowOfATicketThatIsNotOpenSaysSo(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(1, "", "")
	proj := f.project("alpha")
	a := f.add(proj, 1)
	f.runner.tickets = map[string]look{}
	f.setClosed(proj, 1)
	answer, err := f.runner.StartNow(context.Background(), StartNowRequest{Id: a.Id})
	if err != nil || answer.Status != StartNowFailed || answer.ErrorCode != ErrorTicket {
		t.Fatalf("a start-now of a closed ticket: %+v %v", answer, err)
	}
}

func TestALaunchKeepsItsTicketsPage(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 7)
	if got := f.row(a.Id); got.TicketUrl != "https://example.test/issues/7" {
		t.Fatalf("the ticket's page: %q", got.TicketUrl)
	}
}

func TestOnlyAWebAddressIsKeptAsATicketsPage(t *testing.T) {
	t.Parallel()
	for url, want := range map[string]string{
		"https://github.com/o/r/issues/7":     "https://github.com/o/r/issues/7",
		"  https://github.com/o/r/issues/7\n": "https://github.com/o/r/issues/7",
		"http://github.com/o/r/issues/7":      "",
		"javascript:alert(1)":                 "",
		"https://x.test/a b":                  "",
		"":                                    "",
	} {
		if got := ticketUrl(url); got != want {
			t.Errorf("ticketUrl(%q) = %q, want %q", url, got, want)
		}
	}
}
