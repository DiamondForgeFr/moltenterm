// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

func liveQueueEnv() QueueEnv {
	return QueueEnv{ProjectWorkspace: attention.ProjectWorkspace}
}

// liveAgentRunning: the agent states know a running agent in this terminal, so the budget counts it.
func liveAgentRunning(blockId string) bool {
	run, ok := attention.AgentRun(blockId)
	return ok && run.Running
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
	return agentqueue.Start(agentqueue.Env{
		Store:     agentqueue.MakeStore(filepath.Join(dir, "queue.json")),
		BriefDir:  filepath.Join(dir, "briefs"),
		Resources: attention.ResourcesView,
		Start:     restarter.StartQueued,
		Found:     liveFindQueued,
		Running:   liveAgentRunning,
		Merged: func(ctx context.Context, dir string, ticket int) (bool, error) {
			return QueueTicketMerged(ctx, ExecGh, dir, ticket)
		},
		Title: func(ctx context.Context, dir string, ticket int) (string, error) {
			return QueueTicketTitle(ctx, ExecGh, dir, ticket)
		},
		ProjectRoot:   agentqueue.ProjectRootWith(mission.ExecRunner),
		BranchPattern: liveBranchPattern,
		IsAgent:       liveAgentRunning,
		Publish:       publishQueue,
		Every:         agentqueue.DefaultEvery,
	})
}
