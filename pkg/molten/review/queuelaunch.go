// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoice"
	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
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

const (
	// AgentOriginQueue: the agent was started for a launch of the agent queue (#2985).
	AgentOriginQueue = "queue"

	queueTabPrefix = "queue:"
	// queueTrunkDefault is the branch a worktree is cut from when the project names no working branch and origin no HEAD.
	queueTrunkDefault = "main"
)

// QueueEnv is what the queue's launches reach besides the Restarter's own env; nil reads none.
type QueueEnv struct {
	// ProjectWorkspace is the workspace linked to the project, "" for none (attention.ProjectWorkspace).
	ProjectWorkspace func(ctx context.Context, dir string) string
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

// queueTree is the launch's worktree: one that holds its branch already (a try after a start that stopped half-way), else
// a new one, on the branch when it exists, else on a new branch cut from origin/<trunk>. created: it was made now, so a
// start that fails takes it away again. The project's main checkout is never used.
func (r *Restarter) queueTree(ctx context.Context, dir string, trunk string, branch string, ticket int) (tree string, created bool, newBranch bool, err error) {
	entries, err := r.worktrees(ctx, dir)
	if err != nil {
		return "", false, false, err
	}
	ref := "refs/heads/" + branch
	for i, e := range entries {
		if e.branch != ref {
			continue
		}
		if i == 0 {
			return "", false, false, &mainCheckoutError{mainCheckoutText(branch, e.path)}
		}
		if info, serr := os.Stat(e.path); serr == nil && info.IsDir() {
			return e.path, false, false, nil
		}
	}
	r.git(ctx, dir, "worktree", "prune")
	tree = r.newTreeDir(dir, entries, ticket, branch)
	if err := os.MkdirAll(filepath.Dir(tree), 0700); err != nil {
		return "", false, false, err
	}
	if _, lerr := r.git(ctx, dir, "rev-parse", "--verify", "--quiet", ref); lerr == nil {
		if _, err := r.git(ctx, dir, "worktree", "add", "--quiet", tree, branch); err != nil {
			return "", false, false, uimsg.Errorf(uimsg.Make("review.worktreecreate", "branch", branch, "detail", uimsg.Detail(err)),
				"a worktree on %s could not be created: %w", branch, err)
		}
		return tree, true, false, nil
	}
	r.git(ctx, dir, "fetch", "--quiet", "origin", "+refs/heads/"+trunk+":refs/remotes/origin/"+trunk)
	start := "origin/" + trunk
	if _, err := r.git(ctx, dir, "rev-parse", "--verify", "--quiet", "refs/remotes/"+start); err != nil {
		return "", false, false, uimsg.Errorf(uimsg.Make("review.branchmissing", "branch", trunk), "the branch %s was found neither in the project nor on origin", trunk)
	}
	if _, err := r.git(ctx, dir, "worktree", "add", "--quiet", "--no-track", "-b", branch, tree, start); err != nil {
		return "", false, false, uimsg.Errorf(uimsg.Make("review.worktreecreate", "branch", branch, "detail", uimsg.Detail(err)),
			"a worktree on %s could not be created: %w", branch, err)
	}
	return tree, true, true, nil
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
// that order, each undone when the next fails. Its error is the launch's, which the queue keeps and shows.
func (r *Restarter) StartQueued(ctx context.Context, l agentqueue.Launch) (agentqueue.Started, error) {
	if !agentchoice.IsSupported(l.Provider) {
		return agentqueue.Started{}, fmt.Errorf("MoltenTerm cannot start %q", l.Provider)
	}
	if r.env.AgentInstalled != nil && !r.env.AgentInstalled(l.Provider) {
		return agentqueue.Started{}, fmt.Errorf("%s is not installed on this computer", molten.AgentDisplayName(l.Provider))
	}
	if _, err := os.Stat(l.BriefFile); err != nil {
		return agentqueue.Started{}, fmt.Errorf("the launch's brief is gone")
	}
	workspaceId := ""
	if r.env.Queue.ProjectWorkspace != nil {
		workspaceId = r.env.Queue.ProjectWorkspace(ctx, l.Dir)
	}
	if workspaceId == "" {
		return agentqueue.Started{}, fmt.Errorf("no workspace is linked to the project %s", filepath.Base(l.Dir))
	}
	if r.env.OpenTerminal == nil || r.env.AgentTab == nil {
		return agentqueue.Started{}, fmt.Errorf("MoltenTerm cannot open terminals yet")
	}
	trunk := r.queueTrunk(ctx, l.Dir)
	tree, created, newBranch, err := r.queueTree(ctx, l.Dir, trunk, l.Branch, l.Ticket)
	if err != nil {
		return agentqueue.Started{}, err
	}
	var tabId string
	undo := func() {
		if tabId != "" && r.env.CloseTab != nil {
			r.env.CloseTab(ctx, tabId)
		}
		if created {
			r.git(ctx, l.Dir, "worktree", "remove", "--force", tree)
		}
		if newBranch {
			r.git(ctx, l.Dir, "branch", "-D", l.Branch)
		}
	}
	origin := AgentOrigin{Kind: AgentOriginQueue, Branch: l.Branch, Base: trunk, Ticket: l.Ticket, Launch: l.Id, Auto: !l.ByHand,
		Mode: AgentModeBackground, At: r.env.Now().UnixMilli()}
	tabId, err = r.env.AgentTab(ctx, workspaceId, queueTabName(l), waveobj.MetaMapType{AgentTabMetaKey: queueTabPrefix + l.Id}, true)
	if err != nil {
		tabId = ""
		undo()
		return agentqueue.Started{}, fmt.Errorf("the agent's tab could not be made: %v", err)
	}
	args := append(queueAgentArgs(l, tree), "--", queuePromptLine(l, tree))
	command := reviewsession.CommandLine(l.Provider, args)
	blockId, openErr := r.env.OpenTerminal(ctx, tabId, "", waveobj.MetaMapType{
		waveobj.MetaKey_View:       "term",
		waveobj.MetaKey_Controller: "shell",
		waveobj.MetaKey_CmdCwd:     tree,
		molten.WorktreeMetaKey:     tree,
		OriginMetaKey:              origin,
	}, command)
	if blockId == "" {
		undo()
		return agentqueue.Started{}, fmt.Errorf("the agent was not started (%v)", openErr)
	}
	return agentqueue.Started{WorkspaceId: workspaceId, TabId: tabId, BlockId: blockId, Worktree: tree,
		AgentName: molten.AgentDisplayName(l.Provider)}, nil
}

// queueMergedLimit bounds the merged pull requests read for a ticket a launch follows: it was merged lately, if at all.
const queueMergedLimit = 200

// QueueTicketMerged tells whether the ticket a launch follows (--after) is done: a pull request of its branch (the
// workflow's ^(feature|fix)/<n>(-|$), the same match as the workflow's guards) is merged, or the ticket is closed.
func QueueTicketMerged(ctx context.Context, gh GhRunner, dir string, ticket int) (bool, error) {
	out, err := gh(ctx, dir, "pr", "list", "--state", "merged", "--limit", fmt.Sprint(queueMergedLimit), "--json", "headRefName")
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
	state, err := gh(ctx, dir, "issue", "view", fmt.Sprint(ticket), "--json", "state", "--jq", ".state")
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(string(state)) == "CLOSED", nil
}

// QueueTicketTitle is the ticket's title, for the window's row.
func QueueTicketTitle(ctx context.Context, gh GhRunner, dir string, ticket int) (string, error) {
	out, err := gh(ctx, dir, "issue", "view", fmt.Sprint(ticket), "--json", "title", "--jq", ".title")
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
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
