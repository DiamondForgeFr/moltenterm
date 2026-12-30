// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoice"
	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
	"github.com/wavetermdev/waveterm/pkg/molten/release"
	"github.com/wavetermdev/waveterm/pkg/molten/reviewsession"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// The agent queue's launches (#2985, FR-MC-054, pkg/molten/agentqueue): when this computer has room, the queue hands its
// head launch here, and the launch starts the way the security fix's agent does (securityfix.go): a worktree cut from
// origin/<working branch>, a hidden tab in the project's workspace, and the provider's CLI started there through the PATH
// shim with a prompt line that names the ticket, the route and the brief. It is the agent a session's own delegation
// would have started, in the background; it is not followed afterwards: its own workflow takes it to its draft pull
// request.
//
// It works only on the ticket's own branch (agentqueue.TicketBranch), never the trunk, the pull requests' target or the
// main branch, and only in a worktree it made for this very launch (its git folder holds the launch's id) where no
// terminal and no agent works; any other worktree or existing branch is refused, never taken over.

const (
	// AgentOriginQueue: the agent was started for a launch of the agent queue (#2985).
	AgentOriginQueue = "queue"

	queueTabPrefix = "queue:"
	// queueTrunkDefault is the branch a worktree is cut from when the project names no working branch and origin no HEAD.
	queueTrunkDefault = "main"
	// queueMarker is the file, in a worktree's own git folder (never in its files), that names the launch it was made for.
	queueMarker = "molten-queue-launch"
	// queueUndoTimeout bounds taking back a start that failed: it runs even when the start's own context ended.
	queueUndoTimeout = 30 * time.Second
	// queueNoticeSource is the source of the notification an automatic start publishes.
	queueNoticeSource = "agentqueue"
)

// QueueEnv is what the queue's launches reach besides the Restarter's own env; nil reads none.
type QueueEnv struct {
	// ProjectWorkspace is the workspace linked to the project, "" for none (attention.ProjectWorkspace).
	ProjectWorkspace func(ctx context.Context, dir string) string
	// BranchAgents lists the agents on the project's branches (mission.LiveBranchAgents); false when it cannot say.
	BranchAgents func(dir string) ([]mission.BranchAgent, bool)
}

// queueTrunk is the branch the launch's worktree is cut from: the project's working branch (its .saasfoundry.json), its
// pull requests' target, its main branch, origin's HEAD, else main.
func (r *Restarter) queueTrunk(ctx context.Context, dir string) string {
	if r.env.Conventions != nil {
		if conv := r.env.Conventions(dir); conv != nil {
			for _, branch := range []string{conv.WorkingBranch, conv.PrTargetBranch, conv.MainBranch} {
				if branch = strings.TrimSpace(branch); reviewsession.ValidRef(branch) {
					return branch
				}
			}
		}
	}
	if head, err := r.git(ctx, dir, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"); err == nil {
		if branch := strings.TrimPrefix(head, "origin/"); reviewsession.ValidRef(branch) {
			return branch
		}
	}
	return queueTrunkDefault
}

// queueProtected: the branches a launch never works on, whatever it names: the trunk, the pull requests' target, the
// main branch, main and master.
func (r *Restarter) queueProtected(dir string, trunk string, branch string) bool {
	protected := []string{trunk, "main", "master"}
	if r.env.Conventions != nil {
		if conv := r.env.Conventions(dir); conv != nil {
			protected = append(protected, conv.WorkingBranch, conv.PrTargetBranch, conv.MainBranch)
		}
	}
	for _, p := range protected {
		if p = strings.TrimSpace(p); p != "" && p == branch {
			return true
		}
	}
	return false
}

// queueMarkerPath is the marker file of a worktree, in its own git folder.
func (r *Restarter) queueMarkerPath(ctx context.Context, tree string) (string, error) {
	gitDir, err := r.git(ctx, tree, "rev-parse", "--absolute-git-dir")
	if err != nil || gitDir == "" {
		return "", fmt.Errorf("the worktree's git folder could not be read: %v", err)
	}
	return filepath.Join(gitDir, queueMarker), nil
}

// queueMadeFor: the worktree was made for this launch (its marker names it).
func (r *Restarter) queueMadeFor(ctx context.Context, tree string, id string) bool {
	marker, err := r.queueMarkerPath(ctx, tree)
	if err != nil {
		return false
	}
	data, err := os.ReadFile(marker)
	return err == nil && strings.TrimSpace(string(data)) == id
}

// queueInUse says who works in the worktree or on its branch now, "" for nobody; unknown when MoltenTerm cannot say
// (Mission Control not started), which is never read as nobody.
func (r *Restarter) queueInUse(ctx context.Context, dir string, tree string, branch string) (who string, unknown bool) {
	if r.env.Terminals != nil {
		if terms := r.env.Terminals(ctx, tree); len(terms) > 0 {
			return "a terminal", false
		}
	}
	if r.env.Queue.BranchAgents == nil {
		return "", false
	}
	agents, ok := r.env.Queue.BranchAgents(dir)
	if !ok {
		return "", true
	}
	for _, a := range agents {
		if a.Branch == branch || (a.Worktree != "" && realPath(a.Worktree) == realPath(tree)) {
			return "an agent", false
		}
	}
	return "", false
}

func realPath(path string) string {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real
	}
	return filepath.Clean(path)
}

// queueTree is the launch's worktree: the one made for this launch already (a try after a start that stopped half-way)
// when nobody works there, else a new one on a new branch cut from origin/<trunk>. A branch held by any other worktree,
// or existing already, is refused: the queue never takes over work it did not start. created: it was made now, so a
// start that fails takes it away again.
func (r *Restarter) queueTree(ctx context.Context, l agentqueue.Launch, trunk string) (tree string, created bool, err error) {
	dir, branch := l.Dir, l.Branch
	entries, err := r.worktrees(ctx, dir)
	if err != nil {
		return "", false, agentqueue.Coded(agentqueue.ErrorWorktree, err)
	}
	ref := "refs/heads/" + branch
	for i, e := range entries {
		if e.branch != ref {
			continue
		}
		if i == 0 {
			return "", false, &mainCheckoutError{mainCheckoutText(branch, e.path)}
		}
		if info, serr := os.Stat(e.path); serr != nil || !info.IsDir() {
			break
		}
		if !r.queueMadeFor(ctx, e.path, l.Id) {
			return "", false, agentqueue.Coded(agentqueue.ErrorBranchLeft,
				fmt.Errorf("%s is checked out in %s, which MoltenTerm did not make for this launch: it starts no agent there", branch, e.path))
		}
		who, unknown := r.queueInUse(ctx, dir, e.path, branch)
		if unknown {
			return "", false, agentqueue.Environment(fmt.Errorf("MoltenTerm cannot tell yet who works in %s: it waits before starting an agent there", e.path))
		}
		if who != "" {
			return "", false, fmt.Errorf("%s works in %s already: MoltenTerm starts no second agent there", who, e.path)
		}
		return e.path, false, nil
	}
	r.git(ctx, dir, "worktree", "prune")
	if _, lerr := r.git(ctx, dir, "rev-parse", "--verify", "--quiet", ref); lerr == nil {
		return "", false, agentqueue.Coded(agentqueue.ErrorBranchLeft,
			fmt.Errorf("the branch %s exists already in the project: the queue cuts a new branch for a launch and never takes over one", branch))
	}
	tree = r.newTreeDir(dir, entries, l.Ticket, branch)
	if err := os.MkdirAll(filepath.Dir(tree), 0700); err != nil {
		return "", false, agentqueue.Coded(agentqueue.ErrorWorktree, err)
	}
	r.git(ctx, dir, "fetch", "--quiet", "origin", "+refs/heads/"+trunk+":refs/remotes/origin/"+trunk)
	start := "origin/" + trunk
	if _, err := r.git(ctx, dir, "rev-parse", "--verify", "--quiet", "refs/remotes/"+start); err != nil {
		return "", false, agentqueue.Coded(agentqueue.ErrorWorktree,
			uimsg.Errorf(uimsg.Make("review.branchmissing", "branch", trunk), "the branch %s was found neither in the project nor on origin", trunk))
	}
	if _, err := r.git(ctx, dir, "worktree", "add", "--quiet", "--no-track", "-b", branch, tree, start); err != nil {
		return "", false, agentqueue.Coded(agentqueue.ErrorWorktree, uimsg.Errorf(uimsg.Make("review.worktreecreate", "branch", branch, "detail", uimsg.Detail(err)),
			"a worktree on %s could not be created: %w", branch, err))
	}
	marker, err := r.queueMarkerPath(ctx, tree)
	if err == nil {
		err = os.WriteFile(marker, []byte(l.Id+"\n"), 0600)
	}
	if err != nil {
		r.queueUndoTree(ctx, dir, tree, branch)
		return "", false, agentqueue.Coded(agentqueue.ErrorWorktree, fmt.Errorf("the worktree could not be marked for the launch: %v", err))
	}
	return tree, true, nil
}

// queueUndoTree takes back a worktree and its branch made for a start that failed, even when the start's context ended.
func (r *Restarter) queueUndoTree(ctx context.Context, dir string, tree string, branch string) {
	uctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), queueUndoTimeout)
	defer cancel()
	r.git(uctx, dir, "worktree", "remove", "--force", tree)
	r.git(uctx, dir, "branch", "-D", branch)
}

// queueAgentArgs are the provider's arguments before the prompt: Claude Code is started as the project's sf-<tier> agent
// when the launch names a tier and the worktree has that agent; every other provider reads the tier in its brief.
func queueAgentArgs(l agentqueue.Launch, tree string) []string {
	if l.Provider != molten.AgentIdClaude || l.Tier == "" {
		return nil
	}
	name := "sf-" + l.Tier
	if !pathExists(filepath.Join(tree, ".claude", "agents", name+".md")) {
		return nil
	}
	return []string{"--agent", name}
}

// queuePromptLine holds what must hold even if the brief is not read; it is the same line for every provider.
func queuePromptLine(l agentqueue.Launch, tree string) string {
	return fmt.Sprintf("MoltenTerm agent queue: ticket #%d, route=%s, branch %s. Work only in this worktree (%s); never merge. "+
		"Read your brief first and follow it: %s", l.Ticket, l.Route, l.Branch, tree, l.BriefFile)
}

func queueTabName(l agentqueue.Launch) string {
	name := fmt.Sprintf("#%d", l.Ticket)
	if l.Title != "" {
		name += " " + agentqueue.CleanLine(l.Title, 40)
	}
	return name
}

// StartQueued starts the agent of a queued launch: the provider, the workspace, the worktree, the tab and the terminal, in
// that order, each undone when the next fails. Its error is the launch's, which the queue keeps and shows; an
// agentqueue.EnvironmentError (no workspace, the agent not installed) is not counted against the launch.
func (r *Restarter) StartQueued(ctx context.Context, l agentqueue.Launch) (agentqueue.Started, error) {
	if !agentchoice.IsSupported(l.Provider) {
		return agentqueue.Started{}, fmt.Errorf("MoltenTerm cannot start %q", l.Provider)
	}
	if r.env.AgentInstalled != nil && !r.env.AgentInstalled(l.Provider) {
		return agentqueue.Started{}, agentqueue.Environment(agentqueue.Coded(agentqueue.ErrorNoAgent,
			fmt.Errorf("%s is not installed on this computer", molten.AgentDisplayName(l.Provider))))
	}
	if _, err := os.Stat(l.BriefFile); err != nil {
		return agentqueue.Started{}, fmt.Errorf("the launch's brief is gone")
	}
	workspaceId := ""
	if r.env.Queue.ProjectWorkspace != nil {
		workspaceId = r.env.Queue.ProjectWorkspace(ctx, l.Dir)
	}
	if workspaceId == "" {
		return agentqueue.Started{}, agentqueue.Environment(agentqueue.Coded(agentqueue.ErrorNoWorkspace,
			fmt.Errorf("no workspace is linked to the project %s", filepath.Base(l.Dir))))
	}
	if r.env.OpenTerminal == nil || r.env.AgentTab == nil {
		return agentqueue.Started{}, agentqueue.Environment(errors.New("MoltenTerm cannot open terminals yet"))
	}
	trunk := r.queueTrunk(ctx, l.Dir)
	if !agentqueue.TicketBranch(l.Branch, l.Ticket) || r.queueProtected(l.Dir, trunk, l.Branch) {
		return agentqueue.Started{}, fmt.Errorf("%s is not the ticket's own branch: a launch works on feature/%d-… or fix/%d-… only", l.Branch, l.Ticket, l.Ticket)
	}
	tree, created, err := r.queueTree(ctx, l, trunk)
	if err != nil {
		return agentqueue.Started{}, err
	}
	var tabId string
	undo := func() {
		if tabId != "" && r.env.CloseTab != nil {
			uctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), queueUndoTimeout)
			r.env.CloseTab(uctx, tabId)
			cancel()
		}
		if created {
			r.queueUndoTree(ctx, l.Dir, tree, l.Branch)
		}
	}
	origin := AgentOrigin{Kind: AgentOriginQueue, Branch: l.Branch, Base: trunk, Ticket: l.Ticket, Launch: l.Id, Auto: !l.ByHand,
		Title: agentqueue.CleanLine(l.Title, 200), Mode: AgentModeBackground, At: r.env.Now().UnixMilli()}
	tabId, err = r.env.AgentTab(ctx, workspaceId, queueTabName(l), waveobj.MetaMapType{AgentTabMetaKey: queueTabPrefix + l.Id}, true)
	if err != nil {
		tabId = ""
		undo()
		return agentqueue.Started{}, fmt.Errorf("the agent's tab could not be made: %v", err)
	}
	line := queuePromptLine(l, tree)
	command := reviewsession.CommandLine(l.Provider, append(queueAgentArgs(l, tree), "--", line))
	blockId, openErr := r.openAgent(describe(ctx, aboutQueued(l)), tabId, waveobj.MetaMapType{
		waveobj.MetaKey_View:       "term",
		waveobj.MetaKey_Controller: "shell",
		waveobj.MetaKey_CmdCwd:     tree,
		molten.WorktreeMetaKey:     tree,
		OriginMetaKey:              origin,
	}, l.Provider, line, command)
	if blockId == "" {
		undo()
		return agentqueue.Started{}, fmt.Errorf("the agent was not started (%v)", openErr)
	}
	return agentqueue.Started{WorkspaceId: workspaceId, TabId: tabId, BlockId: blockId, Worktree: tree,
		AgentName: molten.AgentDisplayName(l.Provider)}, nil
}

// NotifyQueued tells the developer that the queue started a launch on its own: the ticket, the agent, and the way to its
// terminal (no surprise in the UI).
func (r *Restarter) NotifyQueued(ctx context.Context, l agentqueue.Launch) {
	name := l.AgentName
	if name == "" {
		name = molten.AgentDisplayName(l.Provider)
	}
	ticket := strconv.Itoa(l.Ticket)
	input := molten.NotificationInput{
		Key:         queueNoticeSource + ":" + l.Id,
		Source:      queueNoticeSource,
		Kind:        "info",
		Title:       name + " started on ticket #" + ticket + " from the agent queue",
		TitleText:   uimsg.Make("notif.agentqueue.startedTitle", "name", name, "ticket", ticket),
		Message:     "This computer had room, so MoltenTerm started the queued launch in the background, on " + l.Branch + ". It never merges.",
		MessageText: uimsg.Make("notif.agentqueue.started", "branch", l.Branch),
		WorkspaceId: l.WorkspaceId,
		TabId:       l.TabId,
		BlockId:     l.BlockId,
	}
	if l.BlockId != "" {
		input.Actions = []molten.NotificationAction{{Id: "terminal", Label: "Go to the terminal", LabelText: uimsg.Make("notif.review.batch.goTo"),
			Kind: "open", WorkspaceId: l.WorkspaceId, TabId: l.TabId, BlockId: l.BlockId}}
	}
	r.notify(ctx, input)
}

const queueRevealGesture = "path:reveal"

// queueAsideNotice is Brokk's card for a queue file that could not be read (FR-MC-057): how many launches were set aside
// and where, with the way to the folder. It is a card of the notification flow like any other, with no surface of its
// own; an error, since the launches it held do not start, but never a warning, which opens the panel unasked.
func queueAsideNotice(a agentqueue.Aside) molten.NotificationInput {
	count := strconv.Itoa(a.Count)
	var message string
	var messageText *uimsg.Text
	switch {
	case a.Count == 0:
		message = fmt.Sprintf("The launches it held could not be counted: they were set aside in `%s` and will not start. Queue them again if you still need them.", a.File)
		messageText = uimsg.Make("notif.agentqueue.aside.unknown", "path", a.File)
	case a.Partial:
		message = fmt.Sprintf("%s or more launches were set aside in `%s`: they will not start, and the file was cut short, so the rest could not be counted. Queue them again if you still need them.", count, a.File)
		messageText = uimsg.Make("notif.agentqueue.aside.atLeast", "count", count, "path", a.File)
	case a.Count == 1:
		message = fmt.Sprintf("1 launch was set aside in `%s`: it will not start. Queue it again if you still need it.", a.File)
		messageText = uimsg.Make("notif.agentqueue.aside.one", "path", a.File)
	default:
		message = fmt.Sprintf("%s launches were set aside in `%s`: they will not start. Queue them again if you still need them.", count, a.File)
		messageText = uimsg.Make("notif.agentqueue.aside.other", "count", count, "path", a.File)
	}
	return molten.NotificationInput{
		Key:         queueNoticeSource + ":aside:" + filepath.Base(a.File),
		Source:      queueNoticeSource,
		Kind:        "error",
		Title:       "The agent queue's file could not be read",
		TitleText:   uimsg.Make("notif.agentqueue.asideTitle"),
		Message:     message,
		MessageText: messageText,
		Actions: []molten.NotificationAction{{Id: "reveal", Label: "Show in folder", Kind: "gesture", Gesture: queueRevealGesture,
			Args: map[string]any{"path": filepath.Clean(a.File)}, Lasting: true, LabelText: uimsg.Make("notif.agentqueue.showInFolder")}},
	}
}

// NotifyAside tells the developer, once, that the queue's file could not be read: wavesrv raises it when the queue sets the
// launches aside, never an agent.
func (r *Restarter) NotifyAside(ctx context.Context, a agentqueue.Aside) {
	r.notify(ctx, queueAsideNotice(a))
}

// QueueRepo is the project's own GitHub repository, read from origin: gh is always told it, since it would read a remote
// named upstream before origin.
func (r *Restarter) QueueRepo(ctx context.Context, dir string) (string, error) {
	url, err := r.git(ctx, dir, "remote", "get-url", "origin")
	if err != nil {
		return "", fmt.Errorf("the project has no origin remote: %v", err)
	}
	repo := release.GithubRepo(url)
	if repo == "" {
		return "", errors.New("the project's origin is not a GitHub repository")
	}
	return repo, nil
}

// queueMergedLimit bounds the merged pull requests read for a ticket a launch follows: it was merged lately, if at all.
const queueMergedLimit = 200

// QueueTicketMerged tells whether the ticket a launch follows (--after) is done in repo: a pull request of its branch (the
// workflow's ^(feature|fix)/<n>(-|$), the same match as the workflow's guards) is merged, or the issue was closed as
// completed (never one closed as not planned).
func QueueTicketMerged(ctx context.Context, gh GhRunner, dir string, repo string, ticket int) (bool, error) {
	out, err := gh(ctx, dir, "pr", "list", "--repo", repo, "--state", "merged", "--limit", fmt.Sprint(queueMergedLimit), "--json", "headRefName")
	if err != nil {
		return false, err
	}
	var prs []struct {
		HeadRefName string `json:"headRefName"`
	}
	if err := json.Unmarshal(out, &prs); err != nil {
		return false, err
	}
	pattern := regexp.MustCompile(fmt.Sprintf(`^(feature|fix)/%d(-|$)`, ticket))
	for _, pr := range prs {
		if pattern.MatchString(pr.HeadRefName) {
			return true, nil
		}
	}
	issue, err := queueIssue(ctx, gh, dir, repo, ticket)
	if err != nil {
		return false, err
	}
	return issue.State == "CLOSED" && issue.StateReason == "COMPLETED", nil
}

type queueIssueView struct {
	State       string `json:"state"`
	StateReason string `json:"stateReason"`
	Title       string `json:"title"`
	Url         string `json:"url"`
	Milestone   *struct {
		Title string `json:"title"`
	} `json:"milestone"`
}

func queueIssue(ctx context.Context, gh GhRunner, dir string, repo string, ticket int) (queueIssueView, error) {
	var issue queueIssueView
	out, err := gh(ctx, dir, "issue", "view", fmt.Sprint(ticket), "--repo", repo, "--json", "state,stateReason,title,url,milestone")
	if err != nil {
		return issue, err
	}
	err = json.Unmarshal(out, &issue)
	return issue, err
}

// QueueTicket reads a launch's ticket in repo: open only for an open issue (a pull request's number is not a ticket).
func QueueTicket(ctx context.Context, gh GhRunner, dir string, repo string, ticket int) (agentqueue.TicketInfo, error) {
	issue, err := queueIssue(ctx, gh, dir, repo, ticket)
	if err != nil {
		return agentqueue.TicketInfo{}, err
	}
	info := agentqueue.TicketInfo{Open: issue.State == "OPEN" && strings.Contains(issue.Url, "/issues/"), Title: issue.Title, Url: issue.Url}
	if issue.Milestone != nil {
		info.Milestone = issue.Milestone.Title
	}
	return info, nil
}

// QueuedOrigin reads the launch id a terminal's origin carries, "" when it is not a queued launch's agent.
func QueuedOrigin(meta waveobj.MetaMapType) string {
	raw, ok := meta[OriginMetaKey]
	if !ok || raw == nil {
		return ""
	}
	var origin AgentOrigin
	switch v := raw.(type) {
	case AgentOrigin:
		origin = v
	case map[string]any:
		kind, _ := v["kind"].(string)
		launch, _ := v["launch"].(string)
		origin = AgentOrigin{Kind: kind, Launch: launch}
	default:
		return ""
	}
	if origin.Kind != AgentOriginQueue {
		return ""
	}
	return origin.Launch
}
