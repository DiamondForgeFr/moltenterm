// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/scheduler"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/wps"
)

// The scheduler of the developer's priorities (#2986, FR-MC-055) is wired here: the live parts that reach GitHub, the agent
// states and the notifications. The rule itself is pkg/molten/scheduler.

// queueMilestonesPerPage bounds the milestones read for a project: a project holds a handful of open ones.
const queueMilestonesPerPage = 50

// QueueMilestones lists the open milestones of repo with their due dates, for Brokk's draft of the priorities.
func QueueMilestones(ctx context.Context, gh GhRunner, dir string, repo string) ([]scheduler.MilestoneDue, error) {
	out, err := gh(ctx, dir, "api", fmt.Sprintf("repos/%s/milestones?state=open&per_page=%d", repo, queueMilestonesPerPage))
	if err != nil {
		return nil, err
	}
	var list []struct {
		Title string `json:"title"`
		DueOn string `json:"due_on"`
	}
	if err := json.Unmarshal(out, &list); err != nil {
		return nil, err
	}
	rtn := make([]scheduler.MilestoneDue, 0, len(list))
	for _, m := range list {
		due := scheduler.MilestoneDue{Dir: dir, Title: m.Title}
		if at, err := time.Parse(time.RFC3339, m.DueOn); err == nil {
			due.DueOn = at.UnixMilli()
		}
		rtn = append(rtn, due)
	}
	return rtn, nil
}

// prioritiesAsideNotice is Brokk's card for a priorities file that could not be read (FR-MC-057's pattern): the list was set
// aside and the order is the one MoltenTerm had before the priorities. An error that never opens the panel unasked.
func prioritiesAsideNotice(a scheduler.Aside) molten.NotificationInput {
	return molten.NotificationInput{
		Key:         queueNoticeSource + ":prioritiesaside:" + filepath.Base(a.File),
		Source:      queueNoticeSource,
		Kind:        "error",
		Title:       "The queue's priorities could not be read",
		TitleText:   uimsg.Make("notif.queue.prioritiesAsideTitle"),
		Message:     fmt.Sprintf("The file of the priorities was set aside in `%s` and there are no priorities now: the queue runs in the order it had before them. Set them again if you still need them.", a.File),
		MessageText: uimsg.Make("notif.queue.prioritiesAside", "path", a.File),
		Actions: []molten.NotificationAction{{Id: "reveal", Label: "Show in folder", Kind: "gesture", Gesture: queueRevealGesture,
			Args: map[string]any{"path": filepath.Clean(a.File)}, Lasting: true, LabelText: uimsg.Make("notif.agentqueue.showInFolder")}},
	}
}

func publishSchedule(snap scheduler.Snapshot) {
	wps.Broker.Publish(wps.WaveEvent{Event: scheduler.Event, Data: snap})
}

// liveAgentRuns are the agents at work as the states hold them, for the expected room of an agent.
func liveAgentRuns() []scheduler.AgentRun {
	runs := attention.AgentRuns()
	rtn := make([]scheduler.AgentRun, 0, len(runs))
	for _, run := range runs {
		rtn = append(rtn, scheduler.AgentRun{BlockId: run.BlockId, Started: run.Started, Running: run.Running})
	}
	return rtn
}

// liveRunMs is how long a heavy command of a kind takes on this computer, from what its learner kept.
func liveRunMs(kind string) int64 {
	learner := resources.Default.Learner()
	if learner == nil {
		return 0
	}
	return learner.RunMs(kind)
}

// startScheduler makes the scheduler of the priorities: it orders the places of the heavy work from now on, and the agent
// queue takes its order from it.
func startScheduler(restarter *Restarter) *scheduler.Scheduler {
	file := filepath.Join(wavebase.GetWaveDataDir(), "molten", scheduler.FileName)
	repoOf := func(ctx context.Context, dir string) (string, error) { return restarter.QueueRepo(ctx, dir) }
	sched := scheduler.MakeScheduler(scheduler.Env{
		Store:     scheduler.MakeStore(file),
		Broker:    resources.DefaultBroker,
		Resources: attention.ResourcesView,
		RunMs:     liveRunMs,
		AgentRuns: liveAgentRuns,
		Milestone: func(ctx context.Context, dir string, ticket int) (string, error) {
			repo, err := repoOf(ctx, dir)
			if err != nil {
				return "", err
			}
			info, err := QueueTicket(ctx, ExecGh, dir, repo, ticket)
			return info.Milestone, err
		},
		Milestones: func(ctx context.Context, dir string) ([]scheduler.MilestoneDue, error) {
			repo, err := repoOf(ctx, dir)
			if err != nil {
				return nil, err
			}
			return QueueMilestones(ctx, ExecGh, dir, repo)
		},
		Known:   attention.KnownProject,
		Publish: publishSchedule,
		NotifyAside: func(ctx context.Context, a scheduler.Aside) {
			restarter.notify(ctx, prioritiesAsideNotice(a))
		},
	})
	return sched
}

var _ agentqueue.Scheduler = (*scheduler.Scheduler)(nil)
