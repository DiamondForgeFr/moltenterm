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
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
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

func treeCount(f *restartFixture) int {
	return strings.Count(f.git(f.dir, "worktree", "list", "--porcelain"), "worktree ")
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
	if status := f.git(started.Worktree, "status", "--porcelain"); status != "" {
		t.Fatalf("the launch's mark is in the worktree's files: %q", status)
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

func TestATryAgainReusesTheWorktreeMadeForTheLaunch(t *testing.T) {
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

// #2985 review, finding 2 and decision 2: a worktree the queue did not make for this launch, or one where a terminal or an
// agent works, is never taken over; nor is a branch that exists already, nor the trunk.
func TestAQueuedLaunchNeverTakesOverAWorktreeOrABranch(t *testing.T) {
	t.Parallel()
	t.Run("a worktree made by someone else", func(t *testing.T) {
		t.Parallel()
		f, l := makeQueueLaunchFixture(t)
		theirs := filepath.Join(f.root, "theirs")
		f.git(f.dir, "worktree", "add", "--quiet", "-b", l.Branch, theirs, "origin/develop")
		_, err := f.r.StartQueued(context.Background(), l)
		if err == nil || !strings.Contains(err.Error(), "did not make for this launch") {
			t.Fatalf("err %v", err)
		}
		if len(f.opened) != 0 || len(f.tabs) != 0 {
			t.Fatalf("an agent was started there: %v", f.opened)
		}
	})
	t.Run("another launch's worktree", func(t *testing.T) {
		t.Parallel()
		f, l := makeQueueLaunchFixture(t)
		if _, err := f.r.StartQueued(context.Background(), l); err != nil {
			t.Fatal(err)
		}
		other := l
		other.Id = "q0123456700"
		if _, err := f.r.StartQueued(context.Background(), other); err == nil || !strings.Contains(err.Error(), "did not make for this launch") {
			t.Fatalf("err %v", err)
		}
	})
	t.Run("a worktree with a terminal", func(t *testing.T) {
		t.Parallel()
		f, l := makeQueueLaunchFixture(t)
		first, err := f.r.StartQueued(context.Background(), l)
		if err != nil {
			t.Fatal(err)
		}
		f.terms[realOf(first.Worktree)] = []mission.WorktreeTerminal{{BlockId: "someone"}}
		if _, err := f.r.StartQueued(context.Background(), l); err == nil || !strings.Contains(err.Error(), "a terminal works") {
			t.Fatalf("err %v", err)
		}
		if len(f.opened) != 1 {
			t.Fatalf("a second agent was started: %v", f.opened)
		}
	})
	t.Run("a worktree with an agent, or nobody can tell", func(t *testing.T) {
		t.Parallel()
		f, l := makeQueueLaunchFixture(t)
		first, err := f.r.StartQueued(context.Background(), l)
		if err != nil {
			t.Fatal(err)
		}
		f.r.env.Queue.BranchAgents = func(dir string) ([]mission.BranchAgent, bool) {
			return []mission.BranchAgent{{Branch: l.Branch, Worktree: first.Worktree, Kind: "agent"}}, true
		}
		if _, err := f.r.StartQueued(context.Background(), l); err == nil || !strings.Contains(err.Error(), "an agent works") {
			t.Fatalf("err %v", err)
		}
		f.r.env.Queue.BranchAgents = func(dir string) ([]mission.BranchAgent, bool) { return nil, false }
		_, err = f.r.StartQueued(context.Background(), l)
		var envErr *agentqueue.EnvironmentError
		if !errors.As(err, &envErr) {
			t.Fatalf("not knowing who works there: %v", err)
		}
		if len(f.opened) != 1 {
			t.Fatalf("a second agent was started: %v", f.opened)
		}
	})
	t.Run("a branch that exists already", func(t *testing.T) {
		t.Parallel()
		f, l := makeQueueLaunchFixture(t)
		f.git(f.dir, "branch", l.Branch, "origin/develop")
		if _, err := f.r.StartQueued(context.Background(), l); err == nil || !strings.Contains(err.Error(), "exists already") {
			t.Fatalf("err %v", err)
		}
		if treeCount(f) != 1 {
			t.Fatalf("a worktree was made")
		}
	})
	t.Run("the trunk or another ticket's branch", func(t *testing.T) {
		t.Parallel()
		f, l := makeQueueLaunchFixture(t)
		for _, branch := range []string{"develop", "main", "feature/7-other"} {
			bad := l
			bad.Branch = branch
			if _, err := f.r.StartQueued(context.Background(), bad); err == nil || !strings.Contains(err.Error(), "not the ticket's own branch") {
				t.Fatalf("%s: %v", branch, err)
			}
		}
		f.conv = &molten.ProjectConventions{WorkingBranch: "feature/42-trunk"}
		trunk := l
		trunk.Branch = "feature/42-trunk"
		if _, err := f.r.StartQueued(context.Background(), trunk); err == nil {
			t.Fatalf("a launch was started on a branch the project names its trunk")
		}
		if len(f.opened) != 0 || treeCount(f) != 1 {
			t.Fatalf("something was started: %v", f.opened)
		}
	})
}

func TestAQueuedLaunchThatCannotStartLeavesNothingBehind(t *testing.T) {
	t.Parallel()
	f, l := makeQueueLaunchFixture(t)
	var closed []string
	f.r.env.CloseTab = func(ctx context.Context, tabId string) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		closed = append(closed, tabId)
		return nil
	}
	// #2985 review, finding 3: the start's own context ends with the failure (a timeout): the undo runs anyway.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	f.r.env.OpenTerminal = func(ctx context.Context, tabId string, afterBlockId string, meta waveobj.MetaMapType, line string) (string, error) {
		cancel()
		return "", errors.New("no shell")
	}
	_, err := f.r.StartQueued(ctx, l)
	if err == nil || !strings.Contains(err.Error(), "no shell") {
		t.Fatalf("err %v", err)
	}
	if len(closed) != 1 || closed[0] != "agent-tab" {
		t.Fatalf("the tab stayed: %v", closed)
	}
	if treeCount(f) != 1 {
		t.Fatalf("a worktree stayed:\n%s", f.git(f.dir, "worktree", "list", "--porcelain"))
	}
	if branches := f.git(f.dir, "branch", "--list", l.Branch); branches != "" {
		t.Fatalf("the branch stayed: %q", branches)
	}
}

func TestAQueuedLaunchNeedsItsWorkspaceItsAgentAndItsBrief(t *testing.T) {
	t.Parallel()
	f, l := makeQueueLaunchFixture(t)
	var envErr *agentqueue.EnvironmentError
	f.installed[molten.AgentIdClaude] = false
	if _, err := f.r.StartQueued(context.Background(), l); err == nil || !strings.Contains(err.Error(), "not installed") || !errors.As(err, &envErr) {
		t.Fatalf("an agent that is not installed: %v", err)
	}
	f.installed[molten.AgentIdClaude] = true
	f.r.env.Queue.ProjectWorkspace = func(ctx context.Context, dir string) string { return "" }
	if _, err := f.r.StartQueued(context.Background(), l); err == nil || !strings.Contains(err.Error(), "no workspace") || !errors.As(err, &envErr) {
		t.Fatalf("no workspace: %v", err)
	}
	f.r.env.Queue.ProjectWorkspace = func(ctx context.Context, dir string) string { return "ws-project" }
	gone := l
	gone.BriefFile = filepath.Join(f.dataDir, "nowhere.md")
	if _, err := f.r.StartQueued(context.Background(), gone); err == nil || !strings.Contains(err.Error(), "brief") || errors.As(err, &envErr) {
		t.Fatalf("a brief that is gone: %v", err)
	}
	if len(f.opened) != 0 || len(f.tabs) != 0 {
		t.Fatalf("something was opened: %v %v", f.opened, f.tabs)
	}
	if treeCount(f) != 1 {
		t.Fatalf("a worktree was made")
	}
}

// fakeQueueGh answers gh as GitHub would for the project's repository, and records the calls.
type fakeQueueGh struct {
	calls []string
	issue string
}

func (g *fakeQueueGh) run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	g.calls = append(g.calls, strings.Join(args, " "))
	if args[0] == "pr" {
		return []byte(`[{"headRefName":"feature/123-other"},{"headRefName":"fix/12-the-fix"},{"headRefName":"feature/7"}]`), nil
	}
	return []byte(g.issue), nil
}

// #2985 review, finding 7: --after is satisfied by a merged pull request or an issue closed as completed, never one
// closed as not planned, and gh is always told the project's own repository.
func TestTheTicketALaunchFollowsIsDoneWhenItsPullRequestMerged(t *testing.T) {
	t.Parallel()
	gh := &fakeQueueGh{issue: `{"state":"OPEN","stateReason":"","title":"The title","url":"https://github.com/acme/app/issues/1"}`}
	cases := map[int]bool{12: true, 7: true, 1: false, 23: false}
	for ticket, want := range cases {
		if got, err := QueueTicketMerged(context.Background(), gh.run, "/p", "acme/app", ticket); err != nil || got != want {
			t.Errorf("#%d: %v %v, want %v", ticket, got, err, want)
		}
	}
	gh.issue = `{"state":"CLOSED","stateReason":"NOT_PLANNED","title":"t","url":"https://github.com/acme/app/issues/1"}`
	if got, _ := QueueTicketMerged(context.Background(), gh.run, "/p", "acme/app", 1); got {
		t.Errorf("a ticket closed as not planned lets its followers start")
	}
	gh.issue = `{"state":"CLOSED","stateReason":"COMPLETED","title":"t","url":"https://github.com/acme/app/issues/1"}`
	if got, _ := QueueTicketMerged(context.Background(), gh.run, "/p", "acme/app", 1); !got {
		t.Errorf("a ticket closed as completed holds its followers")
	}
	for _, call := range gh.calls {
		if !strings.Contains(call, "--repo acme/app") {
			t.Errorf("gh was not told the repository: %q", call)
		}
	}
}

// #2985 review, decision 3: a launch's ticket is an open issue of the project's repository, not a pull request.
func TestALaunchsTicketIsAnOpenIssue(t *testing.T) {
	t.Parallel()
	cases := map[string]bool{
		`{"state":"OPEN","title":"T","url":"https://github.com/acme/app/issues/5"}`:   true,
		`{"state":"OPEN","title":"T","url":"https://github.com/acme/app/pull/5"}`:     false,
		`{"state":"CLOSED","title":"T","url":"https://github.com/acme/app/issues/5"}`: false,
	}
	for answer, want := range cases {
		gh := &fakeQueueGh{issue: answer}
		info, err := QueueTicket(context.Background(), gh.run, "/p", "acme/app", 5)
		if err != nil || info.Open != want || info.Title != "T" || !strings.Contains(gh.calls[0], "--repo acme/app") {
			t.Errorf("%s: %+v %v", answer, info, err)
		}
	}
}

func TestTheProjectsRepositoryIsOrigins(t *testing.T) {
	t.Parallel()
	f, _ := makeQueueLaunchFixture(t)
	if _, err := f.r.QueueRepo(context.Background(), f.dir); err == nil {
		t.Fatalf("a local origin was taken for a GitHub repository")
	}
	f.git(f.dir, "remote", "set-url", "origin", "git@github.com:acme/app.git")
	f.git(f.dir, "remote", "add", "upstream", "https://github.com/wave/term.git")
	if repo, err := f.r.QueueRepo(context.Background(), f.dir); err != nil || repo != "acme/app" {
		t.Fatalf("repo %q %v", repo, err)
	}
}

// #2985 review, decision 3: an automatic start tells the developer the ticket and the agent, with the way to its terminal.
func TestAnAutomaticStartNotifiesTheDeveloper(t *testing.T) {
	t.Parallel()
	f, l := makeQueueLaunchFixture(t)
	l.AgentName, l.WorkspaceId, l.TabId, l.BlockId = "Claude Code", "ws-project", "agent-tab", "new-block"
	f.r.NotifyQueued(context.Background(), l)
	if len(f.notes) != 1 {
		t.Fatalf("notes %+v", f.notes)
	}
	note := f.notes[0]
	if !strings.Contains(note.Title, "#42") || !strings.Contains(note.Title, "Claude Code") || note.TitleText == nil ||
		note.BlockId != "new-block" || len(note.Actions) != 1 || note.Actions[0].BlockId != "new-block" {
		t.Fatalf("note %+v", note)
	}
}

// #3021 (FR-MC-057): a queue file that could not be read is told as one card of Brokk's notification flow, by wavesrv.
func TestAnUnreadableQueueFileIsToldInTheNotificationFlow(t *testing.T) {
	t.Parallel()
	f, _ := makeQueueLaunchFixture(t)
	file := filepath.Join(f.dataDir, "agentqueue", "queue.json.corrupt-1766000000000")
	f.r.NotifyAside(context.Background(), agentqueue.Aside{File: file, Count: 3})
	if len(f.notes) != 1 {
		t.Fatalf("notes %+v", f.notes)
	}
	note := f.notes[0]
	if note.Source != "agentqueue" || note.Kind != "error" || note.Quiet || !strings.Contains(note.Key, filepath.Base(file)) {
		t.Fatalf("the card is its source's, an error and told aloud, keyed to its file: %+v", note)
	}
	if note.Title == "" || note.TitleText == nil || note.TitleText.Code != "notif.agentqueue.asideTitle" {
		t.Fatalf("the title is worded by a code: %+v", note)
	}
	if !strings.Contains(note.Message, "3 launches") || !strings.Contains(note.Message, file) ||
		note.MessageText == nil || note.MessageText.Code != "notif.agentqueue.aside.other" ||
		note.MessageText.Vars["count"] != "3" || note.MessageText.Vars["path"] != file {
		t.Fatalf("the message names the launches and where they went: %+v", note)
	}
	if len(note.Actions) != 1 {
		t.Fatalf("actions %+v", note.Actions)
	}
	reveal := note.Actions[0]
	if reveal.Label != "Show in folder" || reveal.Kind != "gesture" || reveal.Gesture != "path:reveal" || reveal.Args["path"] != file ||
		!reveal.Lasting || reveal.LabelText == nil || reveal.LabelText.Code != "notif.agentqueue.showInFolder" {
		t.Fatalf("the action shows the file's folder: %+v", reveal)
	}
}

func TestTheSetAsideNoticeSaysWhatIsKnownOfTheCount(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "queue.json.corrupt-1")
	cases := []struct {
		aside   agentqueue.Aside
		code    string
		message string
	}{
		{agentqueue.Aside{File: file, Count: 1}, "notif.agentqueue.aside.one", "1 launch was set aside"},
		{agentqueue.Aside{File: file, Count: 5}, "notif.agentqueue.aside.other", "5 launches were set aside"},
		{agentqueue.Aside{File: file, Count: 2, Partial: true}, "notif.agentqueue.aside.atLeast", "2 or more launches"},
		{agentqueue.Aside{File: file, Partial: true}, "notif.agentqueue.aside.unknown", "could not be counted"},
	}
	for _, c := range cases {
		note := queueAsideNotice(c.aside)
		if note.MessageText == nil || note.MessageText.Code != c.code || !strings.Contains(note.Message, c.message) || !strings.Contains(note.Message, file) {
			t.Errorf("%+v: %q %+v", c.aside, note.Message, note.MessageText)
		}
		if note.Kind == "warning" {
			t.Errorf("a warning opens the panel unasked: %+v", note)
		}
	}
}

// One unreadable file is one situation of the notification center: told again, it changes nothing.
func TestTheSetAsideNoticeIsKeptOnceInTheCenter(t *testing.T) {
	t.Parallel()
	note := queueAsideNotice(agentqueue.Aside{File: filepath.Join(t.TempDir(), "queue.json.corrupt-1"), Count: 3})
	meta := waveobj.MetaMapType{}
	update := molten.NotificationPublishUpdate(meta, note, time.UnixMilli(1000), "a")
	if len(update) != 1 {
		t.Fatalf("first publish: %+v", update)
	}
	for k, v := range update {
		meta[k] = v
	}
	if again := molten.NotificationPublishUpdate(meta, note, time.UnixMilli(2000), "b"); again != nil {
		t.Fatalf("the same file told twice: %+v", again)
	}
}
