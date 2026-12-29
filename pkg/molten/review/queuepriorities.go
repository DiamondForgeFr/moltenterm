// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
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

// proposalNoticeKey is the one notice of the proposal before the developer: a new state of it replaces the last.
const proposalNoticeKey = queueNoticeSource + ":proposal"

// proposalNotice tells the developer, in the notification center, that an agent put a proposal for his priorities before him
// or that nobody answered it in time: he may not have Brokk's window open, and it must not vanish unseen. An info card, which
// opens nothing: the proposal is read and answered in Brokk's window.
func proposalNotice(n scheduler.ProposalNotice) molten.NotificationInput {
	input := molten.NotificationInput{Key: proposalNoticeKey, Source: queueNoticeSource, Kind: "info"}
	switch {
	case n.Kind == scheduler.ProposalExpired && n.By != "":
		input.Title = "A proposal for your priorities expired"
		input.TitleText = uimsg.Make("notif.queue.expiredTitle")
		input.Message = n.By + "'s proposal was not answered in time, so it was dropped and nothing changed. Ask again if you still want it."
		input.MessageText = uimsg.Make("notif.queue.expired", "name", n.By)
	case n.Kind == scheduler.ProposalExpired:
		input.Title = "A proposal for your priorities expired"
		input.TitleText = uimsg.Make("notif.queue.expiredTitle")
		input.Message = "An agent's proposal was not answered in time, so it was dropped and nothing changed. Ask again if you still want it."
		input.MessageText = uimsg.Make("notif.queue.expiredAnon")
	case n.By != "":
		input.Title = "A proposal for your priorities waits"
		input.TitleText = uimsg.Make("notif.queue.proposedTitle")
		input.Message = n.By + " proposes a new order for the queue. Open the Queue view of the Agents panel to confirm or cancel it: nothing changes until you confirm."
		input.MessageText = uimsg.Make("notif.queue.proposed", "name", n.By)
	default:
		input.Title = "A proposal for your priorities waits"
		input.TitleText = uimsg.Make("notif.queue.proposedTitle")
		input.Message = "An agent proposes a new order for the queue. Open the Queue view of the Agents panel to confirm or cancel it: nothing changes until you confirm."
		input.MessageText = uimsg.Make("notif.queue.proposedAnon")
	}
	return input
}

// noteProposal is what the scheduler tells of a proposal (scheduler.Env.NoteProposal): its notice goes up, is replaced when
// it expires, and is taken away once it was answered.
func (r *Restarter) noteProposal(ctx context.Context, n scheduler.ProposalNotice) {
	if n.Kind != scheduler.ProposalGone {
		r.notify(ctx, proposalNotice(n))
		return
	}
	if r.env.ResolveNotices == nil {
		return
	}
	if err := r.env.ResolveNotices(ctx, proposalNoticeKey); err != nil {
		log.Printf("%s the proposal's notification could not be resolved: %v\n", logPrefix, err)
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
		Repo:      repoOf,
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
		NoteProposal: restarter.noteProposal,
		Proposer: func(blockId string) string {
			run, ok := restarter.agentRunOf(blockId)
			if !ok {
				return ""
			}
			return molten.AgentCallName(run.FirstName, run.Agent)
		},
	})
	return sched
}

var _ agentqueue.Scheduler = (*scheduler.Scheduler)(nil)
