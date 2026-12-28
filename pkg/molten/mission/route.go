// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/pipelinesetup"
	"github.com/wavetermdev/waveterm/pkg/molten/spawns"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// The panels reach the collector through a leaf of wavesrv's router answering plain command names, so Mission Control
// declares nothing in pkg/wshrpc, the package upstream changes most (the molten command does the same towards tabs).

type routeLink struct {
	collector *Collector
	runs      *Runs
	ci        *Ci
	panes     *Panes
	worktrees *Worktrees
	groups    *Groups
	reviews   *Reviews
	branchCi  *BranchCi
	treePrs   *TreePrs
	testCtx   *TestContexts
	launches  *Launches
	asks      *TrustAsks
	setup     *pipelinesetup.Setup
	board     *SetupBoardRoute
	cicd      *Cicd
}

type ciLogRequest struct {
	Dir   string `json:"dir"`
	RunId string `json:"runid"`
	Job   string `json:"job"`
	From  int64  `json:"from,omitempty"`
}

type ciStatusRequest struct {
	Dir  string `json:"dir"`
	Rev  string `json:"rev,omitempty"`
	From string `json:"from,omitempty"`
}

func (l *routeLink) handleCi(command string, data any) (any, error) {
	switch command {
	case CiStateCommand:
		var req GetRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.ci.State(req.Dir)
	case CiRunCommand:
		var req CiRunRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.ci.Start(req)
	case CiLogCommand:
		var req ciLogRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if err := checkDir(req.Dir); err != nil {
			return nil, err
		}
		return l.ci.ReadLog(req.Dir, req.RunId, req.Job, req.From)
	case CiCancelCommand:
		var req runIdRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if err := checkDir(req.Dir); err != nil {
			return nil, err
		}
		return nil, l.ci.Cancel(req.Dir, req.RunId)
	case CiStatusCommand:
		var req ciStatusRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.ci.StatusFrom(req.Dir, req.Rev, req.From)
	case CiPlacementsCommand:
		var req CiPlacementsRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.ci.Placements(req)
	case CiPlacementCommand:
		var req CiPlacementRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.ci.SetPlacement(req)
	case CiRunnersCommand:
		var req CiRunnersRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.ci.Runners(req)
	case CiTuneCommand:
		var req CiTuneRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.ci.Tune(req)
	case CiTuneApplyCommand, CiTuneSettleCommand, CiTuneOpenCommand:
		var req CiTuneActRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		switch command {
		case CiTuneApplyCommand:
			return l.ci.TuneApply(req)
		case CiTuneSettleCommand:
			return l.ci.TuneSettle(req)
		}
		return nil, l.ci.TuneOpen(req)
	case CiTuneNudgeCommand, CiTuneNudgeAckCommand:
		var req CiTuneNudgeRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if command == CiTuneNudgeAckCommand {
			return l.ci.TuneNudgeAck(req)
		}
		return l.ci.TuneNudge(req)
	}
	return nil, fmt.Errorf("unknown mission control command %q", command)
}

// handleFrom is handle with who asked known: a run a window starts is the developer's own (#2768), which goes ahead of the
// agents' for a heavy-work place and may ask before it waits; a terminal's run is an agent's and queues. The same goes for
// the reviews: only a window's rail ask may start the reports query (FR-REV-039, #3140).
func (l *routeLink) handleFrom(command string, data any, caller localroute.Caller) (any, error) {
	switch command {
	case CiRunCommand:
		var req CiRunRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		req.Developer = caller.IsUi()
		return l.ci.Start(req)
	case RunCommand:
		var req RunRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		req.Developer = caller.IsUi()
		return l.runs.Start(req)
	case ReviewsCommand:
		var req ReviewsRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		// Only a window's passive ask may start a read (reviews_passive.go): the request cannot say it, a terminal's ask is
		// answered from what the collector knows.
		req.window = caller.IsWindow
		return l.reviews.Get(req)
	}
	return l.handle(command, data)
}

type runIdRequest struct {
	Dir   string `json:"dir"`
	RunId string `json:"runid"`
	From  int64  `json:"from,omitempty"`
}

type trustRequest struct {
	Dir  string `json:"dir"`
	Hash string `json:"hash"`
}

func (l *routeLink) handleRun(command string, data any) (any, error) {
	switch command {
	case RunCommand:
		var req RunRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.Start(req)
	case BuildsCommand:
		var req struct {
			Dir   string `json:"dir"`
			Fresh bool   `json:"fresh,omitempty"`
		}
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.BuildsFacts(req.Dir, req.Fresh)
	case BuildSourceCommand:
		var req struct {
			Dir    string `json:"dir"`
			Source string `json:"source"`
		}
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return nil, l.runs.SetBuildSource(req.Dir, req.Source)
	case FreezePreviewCommand:
		var req FreezePreviewRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.FreezePreviewOf(req)
	case LineShipsCommand:
		var req GetRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.LineShipsOf(req.Dir)
	case FreezeLineCommand:
		var req LineFreezeRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		result, err := l.runs.FreezeLine(req)
		l.collector.Invalidate(req.Dir)
		return result, err
	case UnfreezeLineCommand:
		var req LineUnfreezeRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		err := l.runs.UnfreezeLine(req)
		l.collector.Invalidate(req.Dir)
		return nil, err
	case CarryLineCommand:
		var req LineCarryRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		result, err := l.runs.CarryToLine(req)
		l.collector.ForgetLine(req.Dir)
		l.collector.Invalidate(req.Dir)
		return result, err
	case MoveTicketsCommand:
		var req TicketsMoveRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		result, err := l.runs.MoveOpenTickets(req)
		l.collector.Invalidate(req.Dir)
		return result, err
	case CancelTicketCommand:
		var req TicketCancelRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		err := l.runs.CancelOpenTicket(req)
		l.collector.Invalidate(req.Dir)
		return nil, err
	case ReleaseCommand, ReleaseEndCommand:
		var req ReleaseNotesRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if command == ReleaseEndCommand {
			return nil, l.runs.StopFollowing(req.Dir, req.Tag)
		}
		return l.runs.ReleaseSessionOf(req.Dir)
	case ReleaseFactsCommand:
		var req GetRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.ReleaseFactsOf(req.Dir)
	case ReleaseMilestoneCommand:
		var req ReleaseMilestoneRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return ReleaseMilestoneOf(ExecRunner, req)
	case ReleaseStepCommand:
		var req ReleaseStepRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.RunReleaseStep(req)
	case ReleaseDispatchCommand:
		var req ReleaseDispatchRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if err := checkDir(req.Dir); err != nil {
			return nil, err
		}
		return nil, l.runs.DispatchTagWorkflow(req)
	case ReleaseRerunCommand, ReleaseNotesCommand, ReleaseSaveCommand:
		var req ReleaseNotesRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if err := checkDir(req.Dir); err != nil {
			return nil, err
		}
		switch command {
		case ReleaseRerunCommand:
			return nil, l.runs.RerunFailedJobs(req.Dir, req.Tag)
		case ReleaseNotesCommand:
			return l.runs.ReadReleaseNotesIn(req.Dir, req.Tag, req.Language)
		}
		return nil, l.runs.SaveReleaseNotesIn(req.Dir, req.Tag, req.Text, req.Language)
	case WorkCommand:
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return WithWorkspaces(RunningWork(l.runs, l.ci), func(dir string) string {
			return attention.ProjectWorkspace(ctx, dir)
		}), nil
	case BranchesPlanCommand:
		var req GetRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.PlanBranches(req.Dir)
	case BranchesCleanCommand:
		var req BranchesCleanRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.CleanBranches(req)
	case BranchesAutoDeleteCmd:
		var req BranchesAutoDeleteRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return nil, l.runs.AnswerAutoDelete(req)
	case BranchesCloseCommand:
		var req BranchesCloseRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.CloseAndCleanBranch(req, registeredTerminalCloser())
	case BranchesTidyCommand:
		var req BranchesTidyRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.TidyResourceBranch(req)
	case BranchesDiscardCommand:
		var req BranchesDiscardRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.DiscardClosedBranch(req)
	case TreePrsCommand:
		var req TreePrsRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.treePrs.Read(req)
	case ReleaseStartCommand:
		var req ReleaseStartRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.StartRelease(req)
	case RunsCommand:
		var req GetRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if err := checkDir(req.Dir); err != nil {
			return nil, err
		}
		return l.runs.List(req.Dir), nil
	case LogCommand, CancelCommand, CloseCommand, VerifyHereCommand:
		var req runIdRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if err := checkDir(req.Dir); err != nil {
			return nil, err
		}
		if command == CancelCommand {
			return nil, l.runs.Cancel(req.Dir, req.RunId)
		}
		if command == VerifyHereCommand {
			return nil, l.runs.VerifyHere(req.Dir, req.RunId)
		}
		if command == CloseCommand {
			return nil, l.runs.Close(req.Dir, req.RunId)
		}
		return l.runs.ReadLog(req.Dir, req.RunId, req.From)
	case TrustCommand:
		var req trustRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return nil, l.runs.GrantTrust(req.Dir, req.Hash)
	case UntrustedCommand:
		var req GetRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.runs.Untrusted(req.Dir)
	}
	return nil, fmt.Errorf("unknown mission control command %q", command)
}

func (l *routeLink) handleGithubRun(command string, data any) (any, error) {
	var req GithubRunRequest
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return nil, err
	}
	if command == GithubRunLogCommand {
		return l.collector.ReadGithubRunLog(req)
	}
	return nil, l.collector.RerunGithubRun(req)
}

func isCicdCommand(command string) bool {
	return command == CicdLiveCommand || command == CicdDismissCommand || command == CicdPlanCommand
}

// handleCicd answers the CI/CD live answer's commands. Only a MoltenTerm window shows a project: what a terminal asks
// (an agent, a script) is read as a passive ask, whatever it says, so that it neither starts GitHub's reader nor keeps it
// going.
func (l *routeLink) handleCicd(command string, data any, caller localroute.Caller) (any, error) {
	if l.cicd == nil {
		return nil, fmt.Errorf("the CI/CD live answer is not available")
	}
	switch command {
	case CicdLiveCommand:
		var req CicdLiveRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		req.Passive = req.Passive || !caller.IsWindow
		return l.cicd.Get(req)
	case CicdDismissCommand:
		var req CicdDismissRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return nil, l.cicd.Dismiss(req)
	}
	var req CicdPlanRequest
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return nil, err
	}
	return l.cicd.Plan(req)
}

func handleJobs(command string, data any) (any, error) {
	if command == JobsCommand {
		var req JobsRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return ReadCiCatalogue(req.Dir)
	}
	var req JobDescribeRequest
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return DescribeJob(ctx, req)
}

func (l *routeLink) handle(command string, data any) (any, error) {
	if command == SpawnsCommand {
		return spawns.Snapshot(), nil
	}
	if command == PaneCommand {
		var req PaneRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.panes.Get(req)
	}
	if command == TestContextCommand {
		var req TestContextRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.testCtx.Get(req)
	}
	if command == ServedVersionsCommand || command == ServedStopCommand {
		return l.handleServed(command, data)
	}
	if command == ProjectTabCommand {
		var req ProjectTabRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return ensureProjectTab(req)
	}
	if command == PipelineTabCommand {
		var req PipelineTabRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return openPipelineTab(req)
	}
	if command == AnnotateCommand {
		var req AnnotateRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(context.Background(), annotateTimeout)
		defer cancel()
		return runAnnotate(ctx, defaultAnnotateEnv(), req)
	}
	if command == PipelineAskCommand {
		var req PipelineAskRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(context.Background(), pipelineAskWait+15*time.Second)
		defer cancel()
		answersDir := ""
		if l.setup != nil {
			answersDir = l.setup.AnswersDir
		}
		return askPipelineAgent(ctx, defaultPipelineAskEnv(pipelineBriefDir(answersDir)), req)
	}
	if command == ReviewsCommand {
		var req ReviewsRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.reviews.Get(req)
	}
	if command == BranchCiCommand {
		var req BranchCiRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.branchCi.Get(req)
	}
	if command == ReviewsRerunCommand {
		var req ReviewsRerunRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.reviews.RerunFailed(req)
	}
	if command == ReviewsSecurityCommand {
		var req ReviewsSecurityRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.reviews.AnswerSecurityScan(req)
	}
	if command == MergedHistoryCommand {
		var req MergedHistoryRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.reviews.MergedHistory(req)
	}
	if command == UpcomingCommand {
		var req UpcomingRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.reviews.Upcoming(req)
	}
	if command == GroupsCommand {
		var req GroupsRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.groups.Get(req)
	}
	if command == DepsCommand {
		var req GroupsRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.groups.Deps(req)
	}
	if command == DepSyncCommand {
		var req DepSyncRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.groups.Sync(req)
	}
	if command == WorktreePlanCommand || command == WorktreeRemoveCommand {
		return l.handleWorktree(command, data)
	}
	if command == GitInitCommand {
		var req GitInitRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.collector.InitGit(req)
	}
	if command == ReposCommand {
		var req ReposRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return FindRepos(req)
	}
	if command == GithubRunLogCommand || command == GithubRunRerunCommand {
		return l.handleGithubRun(command, data)
	}
	if command == JobsCommand || command == JobDescribeCommand {
		return handleJobs(command, data)
	}
	if strings.HasPrefix(command, "moltenmissionsetup") {
		return l.handleSetup(command, data)
	}
	if strings.HasPrefix(command, "moltenmissionlaunch") {
		if l.launches == nil {
			return nil, fmt.Errorf("launching versions is not available")
		}
		return l.handleLaunch(command, data)
	}
	if strings.HasPrefix(command, "moltenmissionci") {
		return l.handleCi(command, data)
	}
	if command != GetCommand && command != RefreshCommand {
		return l.handleRun(command, data)
	}
	var req GetRequest
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return nil, fmt.Errorf("reading the request: %w", err)
	}
	maxAge := time.Duration(req.MaxAgeSec) * time.Second
	if req.MaxAgeSec <= 0 {
		maxAge = DefaultMaxAgeSec * time.Second
	}
	switch command {
	case GetCommand:
		if req.Passive {
			return l.collector.Warm(req.Dir)
		}
		return l.collector.Get(req.Dir, maxAge, false)
	case RefreshCommand:
		return l.collector.Get(req.Dir, 0, true)
	}
	return nil, fmt.Errorf("unknown mission control command %q", command)
}

// handleServed: the versions served on this computer and the stop of one (#2326).
func (l *routeLink) handleServed(command string, data any) (any, error) {
	if command == ServedVersionsCommand {
		var req ServedVersionsRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.testCtx.Versions(req)
	}
	var req ServedStopRequest
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return nil, err
	}
	return l.testCtx.Stop(req)
}

func (l *routeLink) handleWorktree(command string, data any) (any, error) {
	if command == WorktreePlanCommand {
		var req WorktreeRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.worktrees.Plan(req)
	}
	var req WorktreeRemoveRequest
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return nil, err
	}
	return l.worktrees.Remove(req)
}

// windowCommands are the user's decisions, confirmed in a window: an agent in a terminal runs gh, git or a worktree
// removal itself, and never trusts a project's commands, publishes a release or types into another agent's prompt
// through MoltenTerm.
var windowCommands = map[string]string{
	TrustCommand:           "a project's commands can only be trusted from a MoltenTerm window",
	BranchesCleanCommand:   "branches can only be deleted from a MoltenTerm window",
	BranchesAutoDeleteCmd:  "the repository setting can only be changed from a MoltenTerm window",
	BranchesCloseCommand:   "sessions can only be closed for a branch cleanup from a MoltenTerm window",
	BranchesTidyCommand:    "resource branches can only be moved into pr-assets from a MoltenTerm window",
	BranchesDiscardCommand: "a closed pull request's branch can only be deleted from a MoltenTerm window",
	GitInitCommand:         "a repository can only be initialized here from a MoltenTerm window",
	GithubRunRerunCommand:  "a GitHub run can only be started again from a MoltenTerm window",
	ReviewsRerunCommand:    "a pull request's failed jobs can only be rerun from a MoltenTerm window",
	ReviewsSecurityCommand: "which check is the project's security scan is answered from a MoltenTerm window",
	JobDescribeCommand:     "an agent can only be asked to describe a job from a MoltenTerm window",
	WorktreeRemoveCommand:  "a worktree can only be removed from a MoltenTerm window",
	ProjectTabCommand:      "the Project tab can only be opened from a MoltenTerm window",
	PipelineTabCommand:     "the pipeline setup's tab can only be opened from a MoltenTerm window",
	PipelineAskCommand:     "the pipeline setup's agent is asked from a MoltenTerm window",
	ReleaseStartCommand:    "a release is started from a MoltenTerm window",
	ReleaseStepCommand:     "a release step is run from a MoltenTerm window",
	ReleaseRerunCommand:    "a release's jobs are run again from a MoltenTerm window",
	ReleaseDispatchCommand: "a release's workflow is started by hand from a MoltenTerm window",
	ReleaseSaveCommand:     "release notes are saved from a MoltenTerm window",
	VerifyHereCommand:      "a build is verified here instead of by GitHub's CI from a MoltenTerm window",
	BuildSourceCommand:     "what a gold is built from is chosen from a MoltenTerm window",
	FreezeLineCommand:      "a milestone is frozen from a MoltenTerm window, an agent runs molten release freeze",
	UnfreezeLineCommand:    "a release line is abandoned from a MoltenTerm window, an agent runs molten release unfreeze",
	CarryLineCommand:       "a fix is carried to the release line from a MoltenTerm window, an agent runs molten release carry",
	MoveTicketsCommand:     "an open ticket is moved to another milestone from a MoltenTerm window, an agent runs gh issue edit",
	CancelTicketCommand:    "an open ticket is cancelled from a MoltenTerm window, an agent runs gh issue close",
	CicdDismissCommand:     "a red run is dismissed from the CI/CD queue from a MoltenTerm window",
	// The tune (FR-MC-052) proposes to agents and applies nothing for them: a placement, a number of the budget and a pane of
	// the system's settings change only on the developer's confirmed click, one proposal at a time.
	CiTuneApplyCommand:    "a proposal of the tune is applied from a MoltenTerm window, an agent reads molten resources tune",
	CiTuneSettleCommand:   "a proposal of the tune is answered from a MoltenTerm window, an agent reads molten resources tune",
	CiTuneOpenCommand:     "the system's settings are opened from a MoltenTerm window, an agent reads molten resources tune",
	CiTuneNudgeAckCommand: "a nudge of the tune is answered from a MoltenTerm window",
	// The release setup writes in the project and starts a coding agent (FR-MC-036): the developer's click only.
	SetupRefineCommand: "a release setup is refined from a MoltenTerm window",
	SetupWriteCommand:  "a release setup is written from a MoltenTerm window",
	SetupUpdateCommand: "a release setup is updated from a MoltenTerm window",
	// The pull request the setup opens (#1098) is followed from the window that opened it.
	SetupPrStateCommand:  "a release setup's pull request is followed from a MoltenTerm window",
	SetupTicketsCommand:  "a release setup's ticket is picked from a MoltenTerm window",
	SetupPrStatusCommand: "a release setup's pull request is followed from a MoltenTerm window",
	SetupPrReadyCommand:  "a release setup's pull request is marked ready from a MoltenTerm window",
	// Launch (FR-REV-031) switches the checkout and runs the project's servers: the developer's click only.
	LaunchSaveRecipeCommand: "a launch recipe is confirmed from a MoltenTerm window",
	LaunchStartCommand:      "a version is launched from a MoltenTerm window",
	LaunchStopCommand:       "a launched version is stopped from a MoltenTerm window",
	LaunchRetryCommand:      "a launch is retried from a MoltenTerm window",
	// The version card's Stop this server (#2326): the developer's confirmed click only.
	ServedStopCommand: "a served version is stopped from a MoltenTerm window",
	// The version's annotated page (#2327) is kept as a material and handed to an agent on the developer's click only.
	AnnotateCommand: "an annotated page is previewed, copied or sent from a MoltenTerm window",
}

func (l *routeLink) handleLaunch(command string, data any) (any, error) {
	switch command {
	case LaunchRecipeCommand:
		var req LaunchRecipeRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.launches.RecipeOf(req)
	case LaunchSaveRecipeCommand:
		var req LaunchSaveRecipeRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.launches.SaveRecipe(req)
	case LaunchPlanCommand:
		var req LaunchPlanRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.launches.Plan(req)
	case LaunchStartCommand:
		var req LaunchStartRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.launches.Start(req)
	case LaunchLogCommand:
		var req LaunchLogRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.launches.ReadLog(req)
	}
	var req LaunchDirRequest
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return nil, err
	}
	switch command {
	case LaunchStopCommand:
		return l.launches.Stop(req)
	case LaunchRetryCommand:
		return l.launches.Retry(req)
	}
	return l.launches.State(req)
}

// route: everything else answers the windows and local terminals (`molten ci`, `molten project`, `molten review`),
// never a remote host: running a project's commands, its CI or a release step on this computer is not a remote host's
// call, nor is reading the reviews (FR-REV-014 AC4) (#662).
func (l *routeLink) route() localroute.Route {
	policy := localroute.Policy{Default: localroute.AllowLocal, Commands: map[string]string{}, Refusals: map[string]string{}}
	for command, refusal := range windowCommands {
		policy.Commands[command] = localroute.AllowWindow
		policy.Refusals[command] = refusal
	}
	// The setup's agent board (FR-MC-045): local terminals for the agent, windows for the panel.
	addSetupBoardPolicy(policy)
	return localroute.Route{
		Id:     RouteId,
		Policy: policy,
		Handler: func(ctx context.Context, command string, caller localroute.Caller, data any) (any, error) {
			if IsSetupBoardCommand(command) {
				if l.board == nil {
					return nil, fmt.Errorf("the pipeline setup's agent board is not available")
				}
				return l.board.Handle(ctx, command, caller, data)
			}
			// Before handle, which hands every command that starts with "moltenmissionci" to the local CI.
			if isCicdCommand(command) {
				return l.handleCicd(command, data, caller)
			}
			answer, err := l.handleFrom(command, data, caller)
			if err != nil {
				return answer, err
			}
			if command == TrustCommand {
				l.asks.Granted(requestDir(data))
				// A card waiting for this approval (#1713) leaves its state at once.
				rv, dir := l.reviews, requestDir(data)
				goRecovered("molten:mission:reviews:cichanged", func() { rv.CiChanged(dir) })
				return answer, nil
			}
			// A window shows its own trust sheet; a terminal (an agent, a script) can only be answered by a notification.
			if !caller.IsUi() {
				if dir := refusedDir(command, data, answer); dir != "" {
					l.asks.Refused(dir, caller.BlockId, command)
				}
			}
			return answer, nil
		},
	}
}

func registerRoute(collector *Collector, runs *Runs, ci *Ci, cicd *Cicd, panes *Panes, worktrees *Worktrees, groups *Groups, reviews *Reviews, launches *Launches, asks *TrustAsks, setupTrees string, setupAnswers string, setupTemplates string) error {
	setup := pipelinesetup.MakeSetup(pipelinesetup.Runner(ExecRunner), refineAgent)
	setup.TreesDir = setupTrees
	setup.AnswersDir = setupAnswers
	setup.TemplatesDir = setupTemplates
	setup.ProjectDirs = linkedProjectDirs
	setup.OnDraftPr = MakeSetupPrWatch(setup.Run).Watch
	link := &routeLink{collector: collector, runs: runs, ci: ci, panes: panes, worktrees: worktrees, groups: groups, reviews: reviews,
		branchCi: MakeBranchCi(collector, runs, ExecRunner), treePrs: MakeTreePrs(ExecRunner),
		testCtx: MakeTestContexts(panes, collector), launches: launches, asks: asks, setup: setup, board: MakeSetupBoardRoute(), cicd: cicd}
	_, err := localroute.Register(wshutil.DefaultRouter, link.route())
	return err
}

// linkedProjectDirs: the folders of the projects linked to a workspace, in the rail's order.
func linkedProjectDirs(ctx context.Context) ([]string, error) {
	links, err := WorkspaceLinks(ctx)
	if err != nil {
		return nil, err
	}
	dirs := []string{}
	for _, link := range links {
		dirs = append(dirs, link.Dir)
	}
	return dirs, nil
}

// The release setup's calls (FR-MC-036): the draft and the agent's proposal write nothing; the write is the
// developer's click on the reviewed diff.
func (l *routeLink) handleSetup(command string, data any) (any, error) {
	if l.setup == nil {
		return nil, fmt.Errorf("the release setup is not available")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Minute)
	defer cancel()
	switch command {
	case SetupDraftCommand:
		var req pipelinesetup.DraftRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Draft(ctx, req)
	case SetupRefineCommand:
		var req pipelinesetup.RefineRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Refine(ctx, req)
	case SetupApplyCommand:
		var req pipelinesetup.ApplyRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Apply(req)
	case SetupPromptCommand:
		var req pipelinesetup.PromptRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Prompt(req)
	case SetupWriteCommand:
		var req pipelinesetup.WriteRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Write(req)
	case SetupCheckCommand:
		var req pipelinesetup.CheckRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Check(ctx, req)
	case SetupUpdateCommand:
		var req pipelinesetup.UpdateRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Update(ctx, req)
	case SetupPrStateCommand:
		var req pipelinesetup.PrStateRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.PrState(req)
	case SetupTicketsCommand:
		var req pipelinesetup.TicketsRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Tickets(ctx, req)
	case SetupPrStatusCommand:
		var req SetupPrStatusRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return ReadSetupPrStatus(ctx, l.setup.Run, req)
	case SetupPrReadyCommand:
		var req pipelinesetup.PrReadyRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.PrReady(ctx, req)
	case SetupSurveyCommand:
		var req pipelinesetup.SurveyRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Survey(ctx, req)
	case SetupAnswersCommand:
		var req pipelinesetup.AnswersRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.SaveAnswers(req)
	case SetupModelsCommand:
		var req pipelinesetup.ModelsRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Models(ctx, req)
	case SetupTechDocCommand:
		var req pipelinesetup.TechDocRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.TechDoc(ctx, req)
	case SetupTemplatesCommand:
		var req pipelinesetup.TemplatesRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.Templates(ctx, req)
	case SetupTemplateSaveCommand:
		var req pipelinesetup.TemplateSaveRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.SaveTemplate(ctx, req)
	case SetupTemplateDeleteCommand:
		var req pipelinesetup.TemplateDeleteRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return l.setup.DeleteTemplate(req)
	}
	return nil, fmt.Errorf("unknown mission control command %q", command)
}

const refineAgentTimeout = 10 * time.Minute

// refineAgent runs the coding agent the way the agent choice finds it: through the login shell's PATH, so the agent
// that runs is the one the choice said was installed, with the prompt on its standard input.
func refineAgent(ctx context.Context, dir string, argv []string, prompt string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, refineAgentTimeout)
	defer cancel()
	return ExecRunnerInput(ctx, dir, []byte(prompt), argv[0], argv[1:]...)
}
