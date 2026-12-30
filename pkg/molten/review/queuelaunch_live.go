// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenthandoff"
	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

func liveQueueEnv() QueueEnv {
	return QueueEnv{ProjectWorkspace: attention.ProjectWorkspace, BranchAgents: mission.LiveBranchAgents}
}

// liveAgentRunning: the agent states know a running agent in this terminal, so the budget counts it.
func liveAgentRunning(blockId string) bool {
	run, ok := attention.AgentRun(blockId)
	return ok && run.Running
}

// liveQueueLead is the running agent of the terminal a queue's token was given to, with its first name.
func liveQueueLead(token string) (string, string) {
	rpcCtx, err := wshutil.ValidateAndExtractRpcContextFromToken(token)
	if err != nil || rpcCtx == nil || rpcCtx.BlockId == "" || rpcCtx.IsRouter {
		return "", ""
	}
	run, ok := attention.AgentRun(rpcCtx.BlockId)
	if !ok || !run.Running || run.FirstName == "" {
		return "", ""
	}
	return rpcCtx.BlockId, run.FirstName
}

// liveFindQueued looks for the terminal a launch's start opened before MoltenTerm stopped: its origin names the launch.
func liveFindQueued(ctx context.Context, l agentqueue.Launch) (agentqueue.Started, bool) {
	blocks, err := wstore.DBGetAllObjsByType[*waveobj.Block](ctx, waveobj.OType_Block)
	if err != nil {
		return agentqueue.Started{}, false
	}
	for _, block := range blocks {
		if block == nil || QueuedOrigin(block.Meta) != l.Id {
			continue
		}
		return agentqueue.Started{BlockId: block.OID, Worktree: block.Meta.GetString(molten.WorktreeMetaKey, ""),
			AgentName: molten.AgentDisplayName(l.Provider)}, true
	}
	return agentqueue.Started{}, false
}

func liveBranchPattern(dir string) string {
	conv := molten.ReadProject(dir).Conventions
	if conv == nil {
		return ""
	}
	return strings.TrimSpace(conv.BranchNaming["feature"])
}

func publishQueue(snap agentqueue.Snapshot) {
	seen := map[string]bool{}
	scopes := []string{}
	for _, row := range snap.Launches {
		if !seen[row.Dir] {
			seen[row.Dir] = true
			scopes = append(scopes, row.Dir)
		}
	}
	wps.Broker.Publish(wps.WaveEvent{Event: agentqueue.Event, Scopes: scopes, Data: snap})
}

// startAgentQueue starts the agent queue with this Restarter as its launcher (#2985).
func startAgentQueue(restarter *Restarter) *agentqueue.Runner {
	dir := filepath.Join(wavebase.GetWaveDataDir(), "molten", "agentqueue")
	briefs := filepath.Join(dir, "briefs")
	sched := startScheduler(restarter)
	runner := agentqueue.Start(agentqueue.Env{
		Scheduler: sched,
		Store:     agentqueue.MakeStore(filepath.Join(dir, "queue.json"), briefs),
		BriefDir:  briefs,
		Resources: attention.ResourcesView,
		Start:     restarter.StartQueued,
		Found:     liveFindQueued,
		Running:   liveAgentRunning,
		Merged: func(ctx context.Context, dir string, ticket int) (bool, error) {
			repo, err := restarter.QueueRepo(ctx, dir)
			if err != nil {
				return false, err
			}
			return QueueTicketMerged(ctx, ExecGh, dir, repo, ticket)
		},
		Ticket: func(ctx context.Context, dir string, ticket int) (agentqueue.TicketInfo, error) {
			repo, err := restarter.QueueRepo(ctx, dir)
			if err != nil {
				return agentqueue.TicketInfo{}, err
			}
			return QueueTicket(ctx, ExecGh, dir, repo, ticket)
		},
		ProjectRoot:   agentqueue.ProjectRootWith(mission.ExecRunner),
		BranchPattern: liveBranchPattern,
		Notify:        restarter.NotifyQueued,
		NotifyAside:   restarter.NotifyAside,
		Lead:          liveQueueLead,
		Link:          agenthandoff.RecordLaunch,
		Publish: func(snap agentqueue.Snapshot) {
			publishQueue(snap)
			sched.Changed()
		},
		Every: agentqueue.DefaultEvery,
	})
	sched.UseAgents(runner)
	sched.Register(wshutil.DefaultRouter)
	return runner
}
