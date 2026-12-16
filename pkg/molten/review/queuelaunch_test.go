// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #2985 (FR-MC-054): the agent queue's launches start through the launcher the security fix uses. The terminal and the tab
// are fakes: no agent is ever started.

func makeQueueLaunchFixture(t *testing.T) (*restartFixture, agentqueue.Launch) {
	t.Helper()
	f := makeRestartFixture(t)
	f.conv = &molten.ProjectConventions{WorkingBranch: "develop"}
	f.r.env.Queue.ProjectWorkspace = func(ctx context.Context, dir string) string { return "ws-project" }
	brief := filepath.Join(f.dataDir, "agentqueue", "briefs", "q0123456789.md")
	os.MkdirAll(filepath.Dir(brief), 0700)
	os.WriteFile(brief, []byte("Build ticket #42."), 0600)
	return f, agentqueue.Launch{Id: "q0123456789", Dir: f.dir, Ticket: 42, Title: "Queue launches", Provider: molten.AgentIdClaude,
		Route: "r42", Branch: "feature/42-queue-launches", Priority: agentqueue.PriorityNormal, BriefFile: brief, State: agentqueue.StateStarting}
}

func TestAQueuedLaunchStartsInANewWorktreeFromTheWorkingBranch(t *testing.T) {
	t.Parallel()
	f, l := makeQueueLaunchFixture(t)
	started, err := f.r.StartQueued(context.Background(), l)
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	if started.BlockId != "new-block" || started.TabId != "agent-tab" || started.WorkspaceId != "ws-project" || started.AgentName == "" {
		t.Fatalf("started %+v", started)
	}
	if tip, trunk := f.git(started.Worktree, "rev-parse", "HEAD"), f.git(f.dir, "rev-parse", "origin/develop"); tip != trunk {
		t.Fatalf("the worktree starts at %s, not at origin/develop (%s)", tip, trunk)
	}
	if branch := f.git(started.Worktree, "rev-parse", "--abbrev-ref", "HEAD"); branch != l.Branch {
		t.Fatalf("the worktree is on %s", branch)
	}
	if realOf(started.Worktree) == realOf(f.dir) {
		t.Fatalf("the agent was started in the project's checkout")
	}
	if len(f.tabs) != 1 || !f.tabs[0].hidden || f.tabs[0].workspaceId != "ws-project" || f.tabs[0].meta[AgentTabMetaKey] != "queue:"+l.Id ||
		!strings.Contains(f.tabs[0].name, "#42") {
		t.Fatalf("tabs %+v", f.tabs)
	}
	line := f.opened[0]
	for _, want := range []string{"claude", "ticket #42", "route=r42", l.BriefFile, "never merge"} {
		if !strings.Contains(line, want) {
			t.Errorf("the command %q lacks %q", line, want)
		}
	}
	if strings.Contains(line, "--agent") {
		t.Errorf("an agent profile was named without a tier: %q", line)
	}
	origin, _ := f.openMeta[OriginMetaKey].(AgentOrigin)
	if origin.Kind != AgentOriginQueue || origin.Launch != l.Id || origin.Ticket != 42 || !origin.Auto || origin.Mode != AgentModeBackground || origin.Base != "develop" {
		t.Fatalf("origin %+v", origin)
	}
	if QueuedOrigin(f.openMeta) != l.Id {
		t.Fatalf("the terminal does not name its launch")
	}
	var stored waveobj.MetaMapType
	data, _ := json.Marshal(f.openMeta)
	json.Unmarshal(data, &stored)
	if QueuedOrigin(stored) != l.Id {
		t.Fatalf("the launch is not found again from the stored meta: %v", stored[OriginMetaKey])
	}
	if f.openMeta[waveobj.MetaKey_CmdCwd] != started.Worktree {
		t.Fatalf("the terminal starts in %v", f.openMeta[waveobj.MetaKey_CmdCwd])
	}
}

func TestAStartNowLaunchSaysTheDeveloperStartedIt(t *testing.T) {
	t.Parallel()
	f, l := makeQueueLaunchFixture(t)
	l.ByHand = true
	if _, err := f.r.StartQueued(context.Background(), l); err != nil {
		t.Fatal(err)
	}
	if origin, _ := f.openMeta[OriginMetaKey].(AgentOrigin); origin.Auto {
		t.Fatalf("origin %+v", origin)
	}
}

func TestATierStartsClaudeCodeAsTheProjectsAgent(t *testing.T) {
	t.Parallel()
	f, l := makeQueueLaunchFixture(t)
	f.write(f.dir, ".claude/agents/sf-build.md", "---\nname: sf-build\n---\n")
	f.git(f.dir, "add", "-A")
	f.git(f.dir, "commit", "--quiet", "-m", "agents")
	f.git(f.dir, "push", "--quiet", "origin", "develop")
	l.Tier = "build"
	if _, err := f.r.StartQueued(context.Background(), l); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(f.opened[0], "claude --agent sf-build --") {
		t.Fatalf("command %q", f.opened[0])
	}
	codex := l
	codex.Id, codex.Provider, codex.Branch, codex.Ticket = "q0123456780", molten.AgentIdCodex, "feature/43-codex", 43
	if _, err := f.r.StartQueued(context.Background(), codex); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(f.opened[1], "--agent") || !strings.HasPrefix(f.opened[1], "codex ") {
		t.Fatalf("codex command %q", f.opened[1])
	}
	missing := l
	missing.Id, missing.Tier, missing.Branch, missing.Ticket = "q0123456781", "plan", "feature/44-plan", 44
	if _, err := f.r.StartQueued(context.Background(), missing); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(f.opened[2], "--agent") {
		t.Fatalf("a tier the project has no agent for was named: %q", f.opened[2])
	}
}

func TestATryAgainReusesTheWorktreeOfItsBranch(t *testing.T) {
	t.Parallel()
	f, l := makeQueueLaunchFixture(t)
	first, err := f.r.StartQueued(context.Background(), l)
	if err != nil {
		t.Fatal(err)
	}
	second, err := f.r.StartQueued(context.Background(), l)
	if err != nil {
		t.Fatalf("a try after a half-done start: %v", err)
	}
	if realOf(first.Worktree) != realOf(second.Worktree) {
		t.Fatalf("a second worktree was made: %s then %s", first.Worktree, second.Worktree)
	}
}

func TestAQueuedLaunchThatCannotStartLeavesNothingBehind(t *testing.T) {
	t.Parallel()
	f, l := makeQueueLaunchFixture(t)
	var closed []string
	f.r.env.CloseTab = func(ctx context.Context, tabId string) error {
		closed = append(closed, tabId)
		return nil
	}
	f.r.env.OpenTerminal = func(ctx context.Context, tabId string, afterBlockId string, meta waveobj.MetaMapType, line string) (string, error) {
		return "", errors.New("no shell")
	}
	_, err := f.r.StartQueued(context.Background(), l)
	if err == nil || !strings.Contains(err.Error(), "no shell") {
		t.Fatalf("err %v", err)
	}
	if len(closed) != 1 || closed[0] != "agent-tab" {
		t.Fatalf("the tab stayed: %v", closed)
	}
	if trees := f.git(f.dir, "worktree", "list", "--porcelain"); strings.Count(trees, "worktree ") != 1 {
		t.Fatalf("a worktree stayed:\n%s", trees)
	}
	if branches := f.git(f.dir, "branch", "--list", l.Branch); branches != "" {
		t.Fatalf("the branch stayed: %q", branches)
	}
}

func TestAQueuedLaunchNeedsItsWorkspaceItsAgentAndItsBrief(t *testing.T) {
	t.Parallel()
	f, l := makeQueueLaunchFixture(t)
	f.installed[molten.AgentIdClaude] = false
	if _, err := f.r.StartQueued(context.Background(), l); err == nil || !strings.Contains(err.Error(), "not installed") {
		t.Fatalf("an agent that is not installed: %v", err)
	}
	f.installed[molten.AgentIdClaude] = true
	f.r.env.Queue.ProjectWorkspace = func(ctx context.Context, dir string) string { return "" }
	if _, err := f.r.StartQueued(context.Background(), l); err == nil || !strings.Contains(err.Error(), "no workspace") {
		t.Fatalf("no workspace: %v", err)
	}
	f.r.env.Queue.ProjectWorkspace = func(ctx context.Context, dir string) string { return "ws-project" }
	gone := l
	gone.BriefFile = filepath.Join(f.dataDir, "nowhere.md")
	if _, err := f.r.StartQueued(context.Background(), gone); err == nil || !strings.Contains(err.Error(), "brief") {
		t.Fatalf("a brief that is gone: %v", err)
	}
	if len(f.opened) != 0 || len(f.tabs) != 0 {
		t.Fatalf("something was opened: %v %v", f.opened, f.tabs)
	}
	if trees := f.git(f.dir, "worktree", "list", "--porcelain"); strings.Count(trees, "worktree ") != 1 {
		t.Fatalf("a worktree was made:\n%s", trees)
	}
}

func TestTheTicketALaunchFollowsIsDoneWhenItsPullRequestMerged(t *testing.T) {
	t.Parallel()
	state := "OPEN"
	gh := func(ctx context.Context, dir string, args ...string) ([]byte, error) {
		if args[0] == "pr" {
			return []byte(`[{"headRefName":"feature/123-other"},{"headRefName":"fix/12-the-fix"},{"headRefName":"feature/7"}]`), nil
		}
		if strings.Contains(strings.Join(args, " "), "title") {
			return []byte("The title\n"), nil
		}
		return []byte(state + "\n"), nil
	}
	cases := map[int]bool{12: true, 7: true, 1: false, 23: false}
	for ticket, want := range cases {
		if got, err := QueueTicketMerged(context.Background(), gh, "/p", ticket); err != nil || got != want {
			t.Errorf("#%d: %v %v, want %v", ticket, got, err, want)
		}
	}
	state = "CLOSED"
	if got, _ := QueueTicketMerged(context.Background(), gh, "/p", 1); !got {
		t.Errorf("a closed ticket holds its followers")
	}
	if title, err := QueueTicketTitle(context.Background(), gh, "/p", 1); err != nil || title != "The title" {
		t.Errorf("title %q %v", title, err)
	}
}
