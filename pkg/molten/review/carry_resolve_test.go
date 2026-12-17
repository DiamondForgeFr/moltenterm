// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/release"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// A carry that conflicts is handed to the project's coding agent on the developer's click (FR-REL-008 AC3, #2912).

const carrySha = "0123456789abcdef0123456789abcdef01234567"

func (f *restartFixture) carryRequest(mode string) CarryResolveRequest {
	return CarryResolveRequest{Dir: f.dir, Ticket: 2, Pr: 50, From: "rc-1.1.0", To: "develop", Branch: "fix/2-carry-to-develop",
		Title: "fix: the crash", PrTitle: "fix(#2): carry to develop: the crash", Source: "#50 fix: the crash (https://github.com/acme/app/pull/50)",
		Commits: []string{carrySha}, Mainline: 1, Files: []string{"app.txt", "lib/x.go"}, Mode: mode, WorkspaceId: "ws-1", TabName: "Carry #50"}
}

func TestAskCarryResolveStartsTheAgentInItsOwnCopyOfTheTarget(t *testing.T) {
	t.Parallel()
	f := makeRestartFixture(t)
	res, err := f.r.AskCarryResolve(context.Background(), f.carryRequest(AgentModeBackground))
	if err != nil || res.Status != RestartStarted || res.BlockId != "new-block" || !res.Hidden || res.Agent != molten.AgentIdClaude {
		t.Fatalf("result: %+v %v", res, err)
	}
	if len(f.tabs) != 1 || !f.tabs[0].hidden || f.tabs[0].name != "Carry #50" || f.tabs[0].workspaceId != "ws-1" {
		t.Errorf("one hidden tab in the workspace, got %+v", f.tabs)
	}
	want := filepath.Join(f.dataDir, "molten", "worktrees")
	if !strings.HasPrefix(res.Worktree, want) || !strings.HasPrefix(filepath.Base(res.Worktree), "carry-fix-2-carry-to-develop") {
		t.Errorf("worktree %s, want carry-fix-2-carry-to-develop under %s", res.Worktree, want)
	}
	if head := f.git(res.Worktree, "rev-parse", "--abbrev-ref", "HEAD"); head != "HEAD" {
		t.Errorf("the copy must be detached, it is on %s", head)
	}
	if main := f.git(f.dir, "rev-parse", "--abbrev-ref", "HEAD"); main != "develop" {
		t.Errorf("the main checkout moved to %s", main)
	}
	if got, want := f.git(res.Worktree, "rev-parse", "HEAD"), f.git(f.dir, "rev-parse", "origin/develop"); got != want {
		t.Errorf("the copy starts at the target: %s, want %s", got, want)
	}
	command := f.opened[0]
	for _, part := range []string{"claude -- ", "carrying the fix of #50 from rc-1.1.0 to develop conflicts (2 files)", "branch fix/2-carry-to-develop",
		"git cherry-pick -x", "a PR into develop", "Never push develop or rc-1.1.0, never merge, never force-push", res.BriefPath} {
		if !strings.Contains(command, part) {
			t.Errorf("the prompt misses %q: %s", part, command)
		}
	}
	origin, _ := f.openMeta[OriginMetaKey].(AgentOrigin)
	if origin.Kind != AgentOriginCarry || origin.Number != 50 || origin.Branch != "fix/2-carry-to-develop" || origin.Base != "develop" || origin.From != "rc-1.1.0" || origin.Ticket != 2 {
		t.Errorf("origin %+v", origin)
	}
	if f.openMeta[waveobj.MetaKey_CmdCwd] != res.Worktree {
		t.Errorf("the agent works in its copy: %v", f.openMeta)
	}
	brief := readText(t, res.BriefPath)
	bodyPath := strings.TrimSuffix(res.BriefPath, ".md") + "-body.md"
	outcome := strings.TrimSuffix(res.BriefPath, ".md") + ".outcome"
	for _, part := range []string{"# Carry the fix of #50 from rc-1.1.0 to develop", "- Ticket: #2", "- Branch to make: fix/2-carry-to-develop",
		"`app.txt`", "`lib/x.go`", "`" + carrySha + "`", "git cherry-pick -x -m 1", "git push -u origin fix/2-carry-to-develop",
		"gh pr create --base develop --head fix/2-carry-to-develop --title 'fix(#2): carry to develop: the crash' --body-file '" + bodyPath + "'",
		"Never push to develop, rc-1.1.0 or main, never force-push, never merge a pull request",
		"never touch the project's main checkout", "write one line in the developer's language to " + outcome, "`needs you:`"} {
		if !strings.Contains(strings.ToLower(brief), strings.ToLower(part)) {
			t.Errorf("the brief misses %q:\n%s", part, brief)
		}
	}
	body := readText(t, bodyPath)
	for _, part := range []string{"Carries the change of #2 from rc-1.1.0 to develop", "- #50 fix: the crash (https://github.com/acme/app/pull/50)",
		"<!-- molten-carry source=pr:50 ticket=2 from=rc-1.1.0 to=develop -->"} {
		if !strings.Contains(body, part) {
			t.Errorf("the body misses %q:\n%s", part, body)
		}
	}
}

func TestAskCarryResolveChecksTheRequest(t *testing.T) {
	t.Parallel()
	f := makeRestartFixture(t)
	for name, change := range map[string]func(*CarryResolveRequest){
		"pr":        func(r *CarryResolveRequest) { r.Pr = 0 },
		"from":      func(r *CarryResolveRequest) { r.From = "" },
		"to":        func(r *CarryResolveRequest) { r.To = "-x" },
		"same":      func(r *CarryResolveRequest) { r.To = r.From },
		"branch":    func(r *CarryResolveRequest) { r.Branch = "a b" },
		"commits":   func(r *CarryResolveRequest) { r.Commits = nil },
		"commit":    func(r *CarryResolveRequest) { r.Commits = []string{"--upload-pack=x"} },
		"mainline":  func(r *CarryResolveRequest) { r.Mainline = 3 },
		"mode":      func(r *CarryResolveRequest) { r.Mode = "" },
		"workspace": func(r *CarryResolveRequest) { r.WorkspaceId = "" },
		"dir":       func(r *CarryResolveRequest) { r.Dir = "relative" },
	} {
		req := f.carryRequest(AgentModeBackground)
		change(&req)
		if _, err := f.r.AskCarryResolve(context.Background(), req); err == nil {
			t.Errorf("%s: a bad request was accepted", name)
		}
	}
	if len(f.opened) != 0 || len(f.tabs) != 0 {
		t.Errorf("nothing may start: %v %v", f.opened, f.tabs)
	}
	l := &routeLink{service: &Service{}}
	if _, err := callAs(l, "proc:block-1", CarryResolveCommand, map[string]any{}); err == nil {
		t.Errorf("a terminal must not start a carry agent")
	}
}

// What the client sent goes to one line before it reaches a brief or a prompt.
func TestAskCarryResolveKeepsTheTextToOneLine(t *testing.T) {
	t.Parallel()
	f := makeRestartFixture(t)
	req := f.carryRequest(AgentModeBackground)
	req.PrTitle = "fix(#2): carry\n```\nrm -rf /\n```"
	req.Files = []string{"a\nb.txt", ""}
	res, err := f.r.AskCarryResolve(context.Background(), req)
	if err != nil || res.Status != RestartStarted {
		t.Fatalf("result: %+v %v", res, err)
	}
	brief := readText(t, res.BriefPath)
	if strings.Contains(brief, "\nrm -rf /") || strings.Contains(brief, "\n```\nrm") || !strings.Contains(brief, "`a b.txt`") {
		t.Errorf("text must be kept on one line:\n%s", brief)
	}
	if strings.Count(f.opened[0], "\n") != 0 {
		t.Errorf("the prompt must be one line: %q", f.opened[0])
	}
}

func TestAskCarryResolveWithoutAnAgent(t *testing.T) {
	t.Parallel()
	f := makeRestartFixture(t)
	f.installed = map[string]bool{}
	res, err := f.r.AskCarryResolve(context.Background(), f.carryRequest(AgentModeBackground))
	if err != nil || res.Status != RestartNoAgent {
		t.Fatalf("result: %+v %v", res, err)
	}
	if len(f.opened) != 0 || len(f.tabs) != 0 || res.Worktree != "" {
		t.Errorf("nothing may start: %v %v %s", f.opened, f.tabs, res.Worktree)
	}
}

func TestAskCarryResolveWithoutTheTargetOnOrigin(t *testing.T) {
	t.Parallel()
	f := makeRestartFixture(t)
	req := f.carryRequest(AgentModeBackground)
	req.To = "nowhere"
	res, err := f.r.AskCarryResolve(context.Background(), req)
	if err != nil || res.Status != RestartFailed || res.Reason != RestartReasonWorktree {
		t.Fatalf("result: %+v %v", res, err)
	}
	if len(f.opened) != 0 || len(f.tabs) != 0 {
		t.Errorf("nothing may start: %v %v", f.opened, f.tabs)
	}
}

func TestCarryFollowReportsTheOutcomeAndCleansUp(t *testing.T) {
	t.Parallel()
	f := makeRestartFixture(t)
	res, err := f.r.AskCarryResolve(context.Background(), f.carryRequest(AgentModeBackground))
	if err != nil || res.Status != RestartStarted {
		t.Fatalf("result: %+v %v", res, err)
	}
	follow := agentFollow{req: f.carryRequest(AgentModeBackground).restartRequest(), tree: res.Worktree, created: true,
		blockId: "new-block", tabId: "agent-tab", agent: molten.AgentIdClaude, outcomePath: investigateOutcomePath(res.BriefPath),
		origin: AgentOrigin{Kind: AgentOriginCarry, Number: 50, Branch: "fix/2-carry-to-develop", Base: "develop", From: "rc-1.1.0", Mode: AgentModeBackground}}
	st := &followState{}
	f.runs["new-block"] = molten.AgentRunInfo{Agent: molten.AgentIdClaude, Running: true, State: molten.AgentStateWorking}
	if !f.r.followStep(context.Background(), follow, st) || len(f.notes) != 0 {
		t.Fatalf("nothing is told while it works: %+v", f.notes)
	}
	f.runs["new-block"] = molten.AgentRunInfo{Agent: molten.AgentIdClaude, Running: true, State: molten.AgentStateIdle, StateSince: 2}
	f.r.followStep(context.Background(), follow, st)
	if len(f.notes) != 1 || f.notes[0].Kind != "warning" || f.notes[0].MessageText.Code != "notif.carry.agentSilent" ||
		f.notes[0].TitleText.Code != "notif.carry.agentNeedsTitle" || !strings.Contains(f.notes[0].Title, "carry of #50 to develop") {
		t.Fatalf("a stop without an outcome out of sight is told: %+v", f.notes)
	}
	if err := os.WriteFile(follow.outcomePath, []byte("carried #50 to develop: PR #77, merge it\n"), 0600); err != nil {
		t.Fatal(err)
	}
	f.r.followStep(context.Background(), follow, st)
	f.r.followStep(context.Background(), follow, st)
	if len(f.notes) != 2 || f.notes[1].Kind != "success" || f.notes[1].TitleText.Code != "notif.carry.agentDoneTitle" ||
		!strings.Contains(f.notes[1].Message, "PR #77") || f.notes[1].Key != f.notes[0].Key {
		t.Fatalf("the outcome is told once, under the same key: %+v", f.notes)
	}
	if err := os.WriteFile(follow.outcomePath, []byte("needs you: the trunk removed the function\n"), 0600); err != nil {
		t.Fatal(err)
	}
	f.r.followStep(context.Background(), follow, st)
	if len(f.notes) != 3 || f.notes[2].Kind != "warning" || f.notes[2].TitleText.Code != "notif.carry.agentNeedsTitle" {
		t.Fatalf("a decision is a warning: %+v", f.notes)
	}
	f.gone["new-block"] = true
	if f.r.followStep(context.Background(), follow, st) {
		t.Error("the follow ends with the terminal")
	}
	if pathExists(res.Worktree) {
		t.Errorf("the clean copy must go with the terminal: %s", res.Worktree)
	}
	if main := f.git(f.dir, "rev-parse", "--abbrev-ref", "HEAD"); main != "develop" {
		t.Errorf("the main checkout moved to %s", main)
	}
}

func TestCarryFollowKeepsACopyWithWork(t *testing.T) {
	t.Parallel()
	f := makeRestartFixture(t)
	res, err := f.r.AskCarryResolve(context.Background(), f.carryRequest(AgentModeBackground))
	if err != nil || res.Status != RestartStarted {
		t.Fatalf("result: %+v %v", res, err)
	}
	f.write(res.Worktree, "half.txt", "half done\n")
	follow := agentFollow{req: f.carryRequest(AgentModeBackground).restartRequest(), tree: res.Worktree, created: true,
		blockId: "new-block", origin: AgentOrigin{Kind: AgentOriginCarry, Number: 50, Branch: "fix/2-carry-to-develop", Base: "develop"}}
	f.gone["new-block"] = true
	f.r.followStep(context.Background(), follow, &followState{})
	if !pathExists(filepath.Join(res.Worktree, "half.txt")) {
		t.Error("a copy with work left in it must stay")
	}
}

// The agent works on a carry from the click to its terminal's end: the watch must leave that carry alone meanwhile.
func TestAskCarryResolveMarksTheCarryWhileTheAgentWorks(t *testing.T) {
	t.Parallel()
	f := makeRestartFixture(t)
	key := release.CarrySourceKey(50)
	if release.CarryHanded(f.dir, key) {
		t.Fatalf("a carry nobody works on is marked")
	}
	f.installed = map[string]bool{}
	if res, err := f.r.AskCarryResolve(context.Background(), f.carryRequest(AgentModeBackground)); err != nil || res.Status != RestartNoAgent || release.CarryHanded(f.dir, key) {
		t.Fatalf("a carry no agent was started for is marked: %+v %v", res, err)
	}
	f.installed = map[string]bool{molten.AgentIdClaude: true, molten.AgentIdCodex: true}
	res, err := f.r.AskCarryResolve(context.Background(), f.carryRequest(AgentModeBackground))
	if err != nil || res.Status != RestartStarted {
		t.Fatalf("result: %+v %v", res, err)
	}
	t.Cleanup(func() { release.UnmarkCarryHanded(f.dir, key) })
	if !release.CarryHanded(f.dir, key) {
		t.Fatalf("the carry is handed to a working agent and the watch does not know")
	}
	opened := len(f.opened)
	if busy, err := f.r.AskCarryResolve(context.Background(), f.carryRequest(AgentModeBackground)); err != nil || busy.Status != RestartBusy || len(f.opened) != opened {
		t.Fatalf("a second click while the agent works starts another one: %+v %v", busy, err)
	}
	follow := agentFollow{req: f.carryRequest(AgentModeBackground).restartRequest(), tree: res.Worktree, created: true, blockId: "new-block", tabId: "agent-tab",
		agent: molten.AgentIdClaude, outcomePath: investigateOutcomePath(res.BriefPath),
		origin: AgentOrigin{Kind: AgentOriginCarry, Number: 50, Branch: "fix/2-carry-to-develop", Base: "develop", From: "rc-1.1.0", Mode: AgentModeBackground}}
	f.runs["new-block"] = molten.AgentRunInfo{Agent: molten.AgentIdClaude, Running: true, State: molten.AgentStateWorking}
	st := &followState{}
	f.r.followStep(context.Background(), follow, st)
	f.runs["new-block"] = molten.AgentRunInfo{Agent: molten.AgentIdClaude, Running: true, State: molten.AgentStateIdle, StateSince: 2}
	f.r.followStep(context.Background(), follow, st)
	if !release.CarryHanded(f.dir, key) {
		t.Fatalf("the carry is let go while the agent's terminal is open")
	}
	f.gone["new-block"] = true
	if f.r.followStep(context.Background(), follow, st) {
		t.Fatalf("the follow ends with the terminal")
	}
	if release.CarryHanded(f.dir, key) {
		t.Fatalf("the carry stays handed after its agent is gone: the watch never carries it again")
	}
}

// A pull request's title is what the carry's source says: it reaches a shell only through the agent pasting the brief's
// line, and the shell must read it as one word, whatever it holds.
func TestCarryBriefQuotesTheTitleForTheShell(t *testing.T) {
	t.Parallel()
	sh, err := exec.LookPath("sh")
	if err != nil {
		t.Skip("no sh to read the line with")
	}
	marker := filepath.Join(t.TempDir(), "ran")
	title := "fix(#2): carry to develop: $(touch " + marker + ") `touch " + marker + "` it's \"quoted\" $HOME \\ end"
	req := CarryResolveRequest{Dir: "/work/app", Ticket: 2, Pr: 50, From: "rc-1.1.0", To: "develop", Branch: "fix/2-carry-to-develop", PrTitle: title}
	bodyPath := filepath.Join(t.TempDir(), "a body's path.md")
	brief := renderCarryBrief(req, "/tree", bodyPath, "type(#N): description", "/outcome")

	const open, closing = "`gh pr create ", "`. Do not edit"
	start := strings.Index(brief, open)
	end := strings.Index(brief, closing)
	if start < 0 || end < start {
		t.Fatalf("the brief has no line to open the pull request:\n%s", brief)
	}
	command := brief[start+1 : end]
	script := "gh() { for a in \"$@\"; do printf '[%s]' \"$a\"; done; }\n" + command
	out, err := exec.Command(sh, "-c", script).CombinedOutput()
	if err != nil {
		t.Fatalf("the line does not run as one command: %v\n%s\n%s", err, out, command)
	}
	want := "[pr][create][--base][develop][--head][fix/2-carry-to-develop][--title][" + title + "][--body-file][" + bodyPath + "]"
	if string(out) != want {
		t.Fatalf("the shell read\n%s\nwant\n%s", out, want)
	}
	if pathExists(marker) {
		t.Fatalf("the title ran a command in the shell")
	}
}
