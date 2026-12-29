// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoice"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/agenthandoff"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
	"github.com/wavetermdev/waveterm/pkg/molten/reviewsession"
	"github.com/wavetermdev/waveterm/pkg/molten/secfix"
	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wcore"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// liveFollowEvery: how often an agent MoltenTerm started is read on its way to its clean end (agentfollow.go); while
// it works only its in-memory state is.
const liveFollowEvery = 5 * time.Second

// Restart is the developer's click on Restart work; the store's change goes to every Review tab of the PR.
func (s *Service) Restart(ctx context.Context, req RestartRequest) (RestartResult, error) {
	if s.restarter == nil {
		return RestartResult{}, uimsg.Errorf(uimsg.Make("review.restartunavailable"), "Restart work is not available")
	}
	result, err := s.restarter.Restart(ctx, req)
	if result.State != nil {
		s.changed(*result.State, true, nil)
	}
	return result, err
}

// AskRebase is the developer's click on Ask for a rebase in the Reviews list (#683).
func (s *Service) AskRebase(ctx context.Context, req RebaseRequest) (RestartResult, error) {
	if s.restarter == nil {
		return RestartResult{}, rebaseUnavailableError()
	}
	res, err := s.restarter.AskRebase(ctx, req)
	// #3002: a merge queue stopped on the PR because its agent could not start is answered by the agent now on it.
	if err == nil && s.batch != nil && rebaseTookOver(res) {
		s.batch.TakeOver(req.Dir, req.BaseRef, req.Number)
	}
	return res, err
}

func (s *Service) AskInvestigate(ctx context.Context, req InvestigateRequest) (RestartResult, error) {
	if s.restarter == nil {
		return RestartResult{}, rebaseUnavailableError()
	}
	return s.restarter.AskInvestigate(ctx, req)
}

// AskFinish is Check the agents in the Reviews list (#954), for one PR.
func (s *Service) AskFinish(ctx context.Context, req FinishRequest) (RestartResult, error) {
	if s.restarter == nil {
		return RestartResult{}, rebaseUnavailableError()
	}
	return s.restarter.AskFinish(ctx, req)
}

// ResumeUpcoming is the developer's click on Resume on an Upcoming ticket whose sub-agent stopped (#2270).
func (s *Service) ResumeUpcoming(ctx context.Context, req UpcomingResumeRequest) (RestartResult, error) {
	if s.restarter == nil {
		return RestartResult{}, rebaseUnavailableError()
	}
	return s.restarter.ResumeUpcoming(ctx, req)
}

// AskReleaseResolve is the developer's click on Analyze and resolve or Investigate together on a failed release step
// (#945).
func (s *Service) AskReleaseResolve(ctx context.Context, req ReleaseResolveRequest) (RestartResult, error) {
	if s.restarter == nil {
		return RestartResult{}, rebaseUnavailableError()
	}
	return s.restarter.AskReleaseResolve(ctx, req)
}

// AskCarryResolve is the developer's click on Hand it to the agent on the notification of a carry that conflicts
// (FR-REL-008, #2912).
func (s *Service) AskCarryResolve(ctx context.Context, req CarryResolveRequest) (RestartResult, error) {
	if s.restarter == nil {
		return RestartResult{}, rebaseUnavailableError()
	}
	return s.restarter.AskCarryResolve(ctx, req)
}

// AskSecurityFix is the developer's click on Launch the fix of a shared security block (#2589).
func (s *Service) AskSecurityFix(ctx context.Context, req SecurityFixRequest) (SecurityFixResult, error) {
	if s.restarter == nil {
		return SecurityFixResult{}, securityFixUnavailableError()
	}
	return s.restarter.AskSecurityFix(ctx, req)
}

// SecurityFixMerged is the cleanup after a merge asking whether the merged PR is a security fix's, and bringing back the
// PRs its block held when it is (#2590).
func (s *Service) SecurityFixMerged(ctx context.Context, dir string, number int) (secfix.Fix, bool) {
	if s.restarter == nil {
		return secfix.Fix{}, false
	}
	return s.restarter.SecurityMergedPr(ctx, dir, number)
}

// StopSecurityFix is the developer's Stop on a security fix (#2589).
func (s *Service) StopSecurityFix(ctx context.Context, req SecurityFixStopRequest) (SecurityFixResult, error) {
	if s.restarter == nil {
		return SecurityFixResult{}, securityFixUnavailableError()
	}
	return s.restarter.StopSecurityFix(ctx, req)
}

// liveRestartEnv: Mission Control's worktree terminals, the agent states, the guarded typing path of the handoffs and
// the review sessions' way of opening a terminal.
func liveRestartEnv(git reviewsession.GitRunner) RestartEnv {
	env := baseLiveRestartEnv(git)
	liveLeadEnv(&env)
	env.BranchAgents = func(ctx context.Context, dir string) ([]mission.BranchAgent, bool) {
		return mission.LiveBranchAgents(dir)
	}
	env.SecurityFix = liveSecurityFixEnv()
	env.Queue = liveQueueEnv()
	return env
}

func baseLiveRestartEnv(git reviewsession.GitRunner) RestartEnv {
	return RestartEnv{
		Git:       git,
		DataDir:   wavebase.GetWaveDataDir(),
		Terminals: mission.WorktreeTerminalsOf,
		IsReviewTerminal: func(ctx context.Context, blockId string) bool {
			block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
			return err == nil && block != nil && reviewsession.IsReviewBlock(block.Meta)
		},
		AgentRun: attention.AgentRun,
		TypePrompt: func(ctx context.Context, blockId string, line string) RestartTypeOutcome {
			out := termupdate.TypeHandoffLine(ctx, blockId, line)
			if out.Result == termupdate.InputSent {
				return RestartTypeOutcome{Sent: true, Submitted: out.Submitted, Message: out.Message, MessageText: out.MessageText}
			}
			switch out.Reason {
			case termupdate.InputReasonWorking, termupdate.InputReasonWaiting, termupdate.InputReasonBusy, termupdate.InputReasonNotForeground:
				return RestartTypeOutcome{Retry: true, Message: out.Message, MessageText: out.MessageText}
			case termupdate.InputReasonTerminalGone:
				return RestartTypeOutcome{Gone: true, Message: out.Message, MessageText: out.MessageText}
			}
			return RestartTypeOutcome{Message: out.Message, MessageText: out.MessageText}
		},
		OpenTerminal:   reviewsession.OpenTerminal,
		AgentInstalled: agentchoice.Installed,
		AgentOrder:     agentcontinuity.Default().Ids(),
		SessionAgent:   reviewsession.SessionAgent,
		GlobalAgent:    agentchoice.Live().Global,
		ProjectAgent:   agentchoice.Live().Project,
		Conventions: func(dir string) *molten.ProjectConventions {
			return molten.ReadProject(dir).Conventions
		},
		AgentTab:    wcore.CreateAgentTab,
		CloseTab:    wcore.CloseAgentTab,
		FollowEvery: liveFollowEvery,
		BlockExists: func(ctx context.Context, blockId string) bool {
			block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
			return err == nil && block != nil
		},
		CloseTerminal: wcore.CloseAgentTerminal,
		Notify:        attention.PublishNotification,
		ResolveNotices: func(ctx context.Context, keyPrefix string) error {
			return attention.ResolveNotificationsExcept(ctx, keyPrefix, nil)
		},
		Gh:            ExecGh,
		HoldState:     attention.HoldAgentState,
		ReleaseState:  attention.ReleaseAgentState,
		StopSettled:   attention.AgentStopSettled,
		PushSeen:      mission.LiveHeadPushed,
		HandoffQueued: agenthandoff.HasQueued,
	}
}
