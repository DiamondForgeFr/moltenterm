// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

func writeLaunchFile(t *testing.T, dir string, rel string, content string) {
	t.Helper()
	path := filepath.Join(dir, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
}

func TestDetectLaunchRecipeNpmWorkspaces(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeLaunchFile(t, dir, "package.json", `{"name": "df", "workspaces": ["apps/*", "packages/*"], "scripts": {"dev": "turbo dev"}}`)
	writeLaunchFile(t, dir, "package-lock.json", "{}")
	writeLaunchFile(t, dir, "apps/api/package.json", `{"name": "api", "scripts": {"db:migrate": "prisma migrate deploy", "db:update:dev": "prisma migrate dev", "dev": "nest start --watch"}}`)
	writeLaunchFile(t, dir, "apps/api/.env", "DATABASE_URL=postgres://x\nPORT=3500\n")
	writeLaunchFile(t, dir, "apps/web/package.json", `{"name": "web", "scripts": {"dev": "vite"}}`)
	writeLaunchFile(t, dir, "packages/ui/package.json", `{"name": "ui", "scripts": {"build": "tsc"}}`)
	recipe := detectLaunchRecipe(dir)
	if recipe == nil {
		t.Fatal("no recipe proposed")
	}
	want := []LaunchRecipeStep{{Id: "install", Run: "npm install"}, {Id: "migrate-api", Run: "npm run db:update:dev -w apps/api"}}
	if fmt.Sprint(recipe.Prepare) != fmt.Sprint(want) {
		t.Fatalf("prepare: %+v", recipe.Prepare)
	}
	servers := []LaunchRecipeServer{{Id: "api", Run: "npm run dev -w apps/api", Port: 3500}, {Id: "web", Run: "npm run dev -w apps/web", Port: 5173}}
	if fmt.Sprint(recipe.Servers) != fmt.Sprint(servers) {
		t.Fatalf("servers: %+v", recipe.Servers)
	}
	if recipe.Url != "http://localhost:5173" || recipe.Where != "main" {
		t.Fatalf("recipe: %+v", recipe)
	}
}

func TestDetectLaunchRecipeSinglePackage(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeLaunchFile(t, dir, "package.json", `{"scripts": {"dev": "next dev -p 4000", "migrate": "node migrate.js"}}`)
	writeLaunchFile(t, dir, "pnpm-lock.yaml", "")
	recipe := detectLaunchRecipe(dir)
	if recipe == nil || len(recipe.Servers) != 1 {
		t.Fatalf("recipe: %+v", recipe)
	}
	if recipe.Prepare[0].Run != "pnpm install" || recipe.Prepare[1].Run != "pnpm run migrate" || recipe.Servers[0].Run != "pnpm run dev" || recipe.Servers[0].Port != 4000 || recipe.Url != "http://localhost:4000" {
		t.Fatalf("recipe: %+v", recipe)
	}
	writeLaunchFile(t, dir, "package.json", `{"scripts": {"build": "tsc"}}`)
	if recipe := detectLaunchRecipe(dir); recipe != nil {
		t.Fatalf("a project without a dev script proposes nothing: %+v", recipe)
	}
	if recipe := detectLaunchRecipe(t.TempDir()); recipe != nil {
		t.Fatalf("a folder without package.json proposes nothing: %+v", recipe)
	}
}

func TestLaunchRecipeProposalAndSave(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeLaunchFile(t, dir, ".molten/project.json", `{"schema": 1, "name": "x", "launch": {
	  "prepare": [{"id": "migrate", "run": "./scripts/migrate.sh", "env": {"MODE": "dev x"}}],
	  "servers": [{"id": "web", "run": "npm run dev", "port": 5173}]
	}}`)
	writeLaunchFile(t, dir, "scripts/migrate.sh", "#!/bin/sh\n")
	writeLaunchFile(t, dir, "package.json", `{"scripts": {"dev": "vite"}}`)
	l := MakeLaunches(t.TempDir(), withoutGh, nil)
	answer, err := l.RecipeOf(LaunchRecipeRequest{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	if answer.Saved != nil || answer.ProposalFrom != LaunchRecipeFromProject || answer.Proposal.Prepare[0].Run != "MODE='dev x' ./scripts/migrate.sh" {
		t.Fatalf("answer: %+v", answer)
	}
	_, err = l.SaveRecipe(LaunchSaveRecipeRequest{Dir: dir, Recipe: LaunchRecipe{Kind: "web", Servers: []LaunchRecipeServer{{Run: "x", Cwd: "../elsewhere"}}}})
	if err == nil || !strings.Contains(err.Error(), "leaves the project") {
		t.Fatalf("a folder outside the project: %v", err)
	}
	_, err = l.SaveRecipe(LaunchSaveRecipeRequest{Dir: dir, Recipe: LaunchRecipe{Kind: "web", Servers: []LaunchRecipeServer{{Run: "  "}}}})
	if err == nil {
		t.Fatal("a recipe without a server must be refused")
	}
	_, err = l.SaveRecipe(LaunchSaveRecipeRequest{Dir: dir, Recipe: LaunchRecipe{Servers: []LaunchRecipeServer{{Run: "npm run dev", Port: 5173}}, Url: "http://localhost:5173"}})
	var uiErr *uimsg.Error
	if !errors.As(err, &uiErr) || uiErr.Text.Code != "mission.launch.noKind" {
		t.Fatalf("a recipe that does not say what the version is must be refused, its URL is no answer: %v", err)
	}
	answer, err = l.SaveRecipe(LaunchSaveRecipeRequest{Dir: dir, Recipe: LaunchRecipe{
		Kind:    "web",
		Prepare: []LaunchRecipeStep{{Id: "Install Deps", Run: " npm install "}, {Run: ""}},
		Servers: []LaunchRecipeServer{{Id: "web", Run: "npm run dev", Cwd: "./", Port: 5173}, {Id: "web", Run: "npm run api"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	saved := answer.Saved
	if saved == nil || saved.Where != "main" || len(saved.Prepare) != 1 || saved.Prepare[0].Id != "install-deps" || saved.Prepare[0].Run != "npm install" ||
		saved.Servers[0].Cwd != "" || saved.Servers[1].Id != "web-2" {
		t.Fatalf("saved: %+v", saved)
	}
	again := MakeLaunches(l.baseDir, withoutGh, nil)
	if answer, _ := again.RecipeOf(LaunchRecipeRequest{Dir: dir}); answer.Saved == nil || answer.Saved.Servers[0].Port != 5173 {
		t.Fatalf("the saved recipe is kept: %+v", answer)
	}
}

// identityRunner runs git with an identity: a stash is a commit.
func identityRunner(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return out, errors.New(name + " " + strings.Join(args, " ") + ": " + strings.TrimSpace(stderr.String()))
	}
	return out, nil
}

type launchFixture struct {
	l       *Launches
	dir     string
	origin  string
	logFile string
	port    int
	server  string
	prSha   string
	lock    sync.Mutex
	events  []LaunchState
}

var claimedPorts = struct {
	lock  sync.Mutex
	taken map[int]bool
}{taken: map[int]bool{}}

// claimPort says whether the port was not handed out yet by this test process: the tests run in parallel, and two of
// them could otherwise pick the same port before either one's server listens on it (#2019).
func claimPort(port int) bool {
	claimedPorts.lock.Lock()
	defer claimedPorts.lock.Unlock()
	if claimedPorts.taken[port] {
		return false
	}
	claimedPorts.taken[port] = true
	return true
}

// freePort picks a free port below the systems' ephemeral ranges (49152 and up, 32768 and up on Linux) (#1208): a
// port the system hands out for 127.0.0.1:0 is released before node listens on it, and on a loaded machine another
// connection was given it in between, so the launch's server failed with EADDRINUSE.
func freePort(t *testing.T) int {
	t.Helper()
	for range 1000 {
		port := 20000 + rand.IntN(10000)
		if !claimPort(port) {
			continue
		}
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			continue
		}
		ln.Close()
		return port
	}
	t.Fatal("no free port between 20000 and 30000")
	return 0
}

const launchServerJs = `const fs = require("fs");
require("http").createServer((req, res) => res.end(fs.readFileSync("version.txt"))).listen(Number(process.argv[2]));
`

// A project with an origin: develop, a PR branch on origin only, and a local Upcoming branch; its recipe migrates
// (appending to a log outside the checkout) and serves version.txt with node.
func makeLaunchFixture(t *testing.T) *launchFixture {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("launch steps use /bin/sh")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node is not installed")
	}
	tools := t.TempDir()
	f := &launchFixture{origin: t.TempDir(), dir: t.TempDir(), logFile: filepath.Join(tools, "migrations.log"), port: freePort(t), server: filepath.Join(tools, "server.js")}
	writeLaunchFile(t, tools, "server.js", launchServerJs)
	gitIn(t, f.origin, "init", "-q", "--bare", "-b", "develop")
	gitIn(t, f.dir, "init", "-q", "-b", "develop")
	gitIn(t, f.dir, "remote", "add", "origin", f.origin)
	commitFile(t, f.dir, "version.txt", "develop", "init")
	gitIn(t, f.dir, "push", "-q", "-u", "origin", "develop")
	gitIn(t, f.dir, "checkout", "-q", "-b", "feature/1-pr")
	commitFile(t, f.dir, "version.txt", "pr1", "pr")
	gitIn(t, f.dir, "push", "-q", "origin", "feature/1-pr")
	f.prSha = headOf(t, f.dir, "HEAD")
	gitIn(t, f.dir, "checkout", "-q", "develop")
	gitIn(t, f.dir, "branch", "-q", "-D", "feature/1-pr")
	gitIn(t, f.dir, "checkout", "-q", "-b", "feature/2-upcoming")
	commitFile(t, f.dir, "version.txt", "upcoming2", "upcoming")
	gitIn(t, f.dir, "checkout", "-q", "develop")
	f.l = MakeLaunches(t.TempDir(), identityRunner, func(state LaunchState) {
		f.lock.Lock()
		defer f.lock.Unlock()
		f.events = append(f.events, state)
	})
	f.l.holders = func(ctx context.Context, port int) ([]LaunchPortHolder, error) { return nil, nil }
	f.l.appBase = t.TempDir()
	f.saveRecipe(t, LaunchRecipe{
		Prepare: []LaunchRecipeStep{{Id: "migrate", Run: "cat version.txt >> " + f.logFile + " && echo >> " + f.logFile}},
		Servers: []LaunchRecipeServer{{Id: "web", Run: fmt.Sprintf("exec node %s %d", f.server, f.port), Port: f.port}},
	})
	t.Cleanup(func() { f.l.Stop(LaunchDirRequest{Dir: f.dir}) })
	return f
}

// A fixture's recipe is a web launch unless it says otherwise.
func (f *launchFixture) saveRecipe(t *testing.T, recipe LaunchRecipe) {
	t.Helper()
	if recipe.Kind == "" {
		recipe.Kind = "web"
	}
	if _, err := f.l.SaveRecipe(LaunchSaveRecipeRequest{Dir: f.dir, Recipe: recipe}); err != nil {
		t.Fatal(err)
	}
}

func waitLaunch(t *testing.T, l *Launches, dir string, want string) LaunchState {
	t.Helper()
	deadline := time.Now().Add(time.Minute)
	for {
		state, err := l.State(LaunchDirRequest{Dir: dir})
		if err != nil {
			t.Fatal(err)
		}
		if state.State == want {
			if want == LaunchStateFailed {
				waitLaunchRunEnded(t, l, dir)
			}
			return state
		}
		if time.Now().After(deadline) {
			t.Fatalf("launch is %s, waited for %s: %+v", state.State, want, state)
		}
		time.Sleep(testPoll)
	}
}

// A run records its failure before it forgets itself, and Retry refuses while the run is still known: a test that
// retries a failed launch waits for the end of the run first.
func waitLaunchRunEnded(t *testing.T, l *Launches, dir string) {
	t.Helper()
	deadline := time.Now().Add(time.Minute)
	for launchRunKnown(l, dir) {
		if time.Now().After(deadline) {
			t.Fatal("the failed launch's run did not end")
		}
		time.Sleep(testPoll)
	}
}

func launchRunKnown(l *Launches, dir string) bool {
	l.lock.Lock()
	defer l.lock.Unlock()
	return l.runs[filepath.Clean(dir)] != nil
}

func served(t *testing.T, port int) string {
	t.Helper()
	resp, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/", port))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return string(data)
}

func waitGone(t *testing.T, pid int) {
	t.Helper()
	deadline := time.Now().Add(time.Minute)
	for processAlive(pid) {
		if time.Now().After(deadline) {
			t.Fatalf("process %d still runs", pid)
		}
		time.Sleep(testPoll)
	}
}

func serverPid(state LaunchState) int {
	for _, step := range state.Steps {
		if step.Kind == LaunchStepServer {
			return step.Pid
		}
	}
	return 0
}

func TestLaunchReplacesAndGoesBackToTheTrunk(t *testing.T) {
	t.Parallel()
	f := makeLaunchFixture(t)
	pr := LaunchTarget{Kind: LaunchTargetPr, Number: 1, Branch: "feature/1-pr"}
	plan, err := f.l.Plan(LaunchPlanRequest{Dir: f.dir, Target: pr})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Running != nil || plan.Branch != "develop" || plan.DirtyCount != 0 || plan.ServeDir != f.dir || plan.Worktree {
		t.Fatalf("plan: %+v", plan)
	}
	if _, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: pr}); err != nil {
		t.Fatal(err)
	}
	first := waitLaunch(t, f.l, f.dir, LaunchStateRunning)
	if got := served(t, f.port); got != "pr1" {
		t.Fatalf("served %q", got)
	}
	if first.Commit != f.prSha || first.Previous != "develop" || first.Url != fmt.Sprintf("http://localhost:%d", f.port) {
		t.Fatalf("state: %+v", first)
	}
	if head := gitIn(t, f.dir, "rev-parse", "HEAD"); head != f.prSha || gitIn(t, f.dir, "status", "--porcelain", "--untracked-files=no") != "" {
		t.Fatalf("the checkout is not detached at the PR's head: %s", head)
	}
	plan, _ = f.l.Plan(LaunchPlanRequest{Dir: f.dir, Target: LaunchTarget{Kind: LaunchTargetBranch, Branch: "feature/2-upcoming"}})
	if plan.Running == nil || plan.Running.Id != first.Id || plan.Branch != "" {
		t.Fatalf("the plan names the running version: %+v", plan)
	}
	if _, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: LaunchTarget{Kind: LaunchTargetBranch, Branch: "feature/2-upcoming"}}); err != nil {
		t.Fatal(err)
	}
	waitGone(t, serverPid(first))
	second := waitLaunch(t, f.l, f.dir, LaunchStateRunning)
	if second.Id == first.Id || served(t, f.port) != "upcoming2" || second.Previous != "develop" {
		t.Fatalf("second: %+v", second)
	}
	f.lock.Lock()
	for _, event := range f.events {
		if event.Id == first.Id && event.State == LaunchStateRunning && second.StartedAt < event.ReadyAt {
			t.Errorf("the first version ran after the second started")
		}
	}
	f.lock.Unlock()
	if _, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: LaunchTarget{Kind: LaunchTargetTrunk}}); err != nil {
		t.Fatal(err)
	}
	waitGone(t, serverPid(second))
	back := waitLaunch(t, f.l, f.dir, LaunchStateRunning)
	if back.Target.Branch != "develop" || back.Previous != "" || served(t, f.port) != "develop" {
		t.Fatalf("back: %+v", back)
	}
	if branch := gitIn(t, f.dir, "symbolic-ref", "--short", "HEAD"); branch != "develop" {
		t.Fatalf("on %s after Back to the trunk", branch)
	}
	stopped, err := f.l.Stop(LaunchDirRequest{Dir: f.dir})
	if err != nil || stopped.State != LaunchStateStopped {
		t.Fatalf("stop: %+v, %v", stopped, err)
	}
	waitGone(t, serverPid(back))
	data, _ := os.ReadFile(f.logFile)
	if string(data) != "pr1\nupcoming2\ndevelop\n" {
		t.Fatalf("migrations ran %q", data)
	}
	log, err := f.l.ReadLog(LaunchLogRequest{Dir: f.dir, Step: "checkout"})
	if err != nil || !strings.Contains(log.Text, "git checkout develop") {
		t.Fatalf("checkout log: %q, %v", log.Text, err)
	}
}

func TestLaunchDirtyCheckoutGuard(t *testing.T) {
	t.Parallel()
	f := makeLaunchFixture(t)
	writeLaunchFile(t, f.dir, "version.txt", "local work")
	pr := LaunchTarget{Kind: LaunchTargetPr, Number: 1, Branch: "feature/1-pr"}
	plan, err := f.l.Plan(LaunchPlanRequest{Dir: f.dir, Target: pr})
	if err != nil || plan.DirtyCount != 1 || !strings.Contains(plan.Dirty[0], "version.txt") {
		t.Fatalf("plan: %+v, %v", plan, err)
	}
	_, err = f.l.Start(LaunchStartRequest{Dir: f.dir, Target: pr})
	var uiErr *uimsg.Error
	if !errors.As(err, &uiErr) || uiErr.Text.Code != "mission.launch.dirty" {
		t.Fatalf("a dirty checkout must block the switch: %v", err)
	}
	if state, _ := f.l.State(LaunchDirRequest{Dir: f.dir}); state.Id != "" {
		t.Fatalf("nothing starts: %+v", state)
	}
	if _, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: pr, Stash: true}); err != nil {
		t.Fatal(err)
	}
	state := waitLaunch(t, f.l, f.dir, LaunchStateRunning)
	stashes := gitIn(t, f.dir, "stash", "list")
	if !strings.Contains(stashes, "moltenterm launch") || !strings.Contains(stashes, "before PR #1") || !strings.Contains(state.Stash, "before PR #1") {
		t.Fatalf("the changes are set aside: %q, %+v", stashes, state)
	}
	if gitIn(t, f.dir, "stash", "show", "-p", "stash@{0}") == "" {
		t.Fatal("the stash is empty")
	}
}

func TestLaunchFailedStepRetries(t *testing.T) {
	t.Parallel()
	f := makeLaunchFixture(t)
	flag := filepath.Join(t.TempDir(), "db-up")
	f.saveRecipe(t, LaunchRecipe{
		Prepare: []LaunchRecipeStep{{Id: "install", Run: "echo installed"}, {Id: "migrate", Run: "test -f " + flag + " || { echo 'database is down'; echo 'npm error code 4'; echo 'npm error command sh -c node migrate.js'; exit 4; }"}},
		Servers: []LaunchRecipeServer{{Id: "web", Run: fmt.Sprintf("exec node %s %d", f.server, f.port), Port: f.port}},
	})
	if _, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: LaunchTarget{Kind: LaunchTargetBranch, Branch: "feature/2-upcoming"}}); err != nil {
		t.Fatal(err)
	}
	failed := waitLaunch(t, f.l, f.dir, LaunchStateFailed)
	step := failed.Steps[2]
	if step.Id != "prepare-migrate" || step.State != LaunchStepFailed || step.ErrorText.Code != "mission.launch.stepFailed" ||
		step.ErrorText.Vars["code"] != "4" || step.ErrorText.Vars["line"] != "database is down" || failed.Steps[1].State != LaunchStepDone || failed.Steps[3].State != LaunchStepPending {
		t.Fatalf("failed: %+v", failed)
	}
	writeLaunchFile(t, filepath.Dir(flag), filepath.Base(flag), "")
	if _, err := f.l.Retry(LaunchDirRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	running := waitLaunch(t, f.l, f.dir, LaunchStateRunning)
	if running.Id != failed.Id || served(t, f.port) != "upcoming2" {
		t.Fatalf("running: %+v", running)
	}
	log, _ := f.l.ReadLog(LaunchLogRequest{Dir: f.dir, Step: "prepare-install"})
	if strings.Count(log.Text, "\ninstalled\n") != 1 {
		t.Fatalf("Retry ran the steps before the failed one again: %q", log.Text)
	}
	if _, err := f.l.Retry(LaunchDirRequest{Dir: f.dir}); err == nil {
		t.Fatal("a running launch cannot be retried")
	}
}

func TestLaunchServerThatStopsFailsTheLaunch(t *testing.T) {
	t.Parallel()
	f := makeLaunchFixture(t)
	f.saveRecipe(t, LaunchRecipe{Servers: []LaunchRecipeServer{{Id: "api", Run: "echo 'EADDRINUSE'; exit 3", Port: f.port}}})
	if _, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: LaunchTarget{Kind: LaunchTargetTrunk}}); err != nil {
		t.Fatal(err)
	}
	failed := waitLaunch(t, f.l, f.dir, LaunchStateFailed)
	step := failed.Steps[1]
	if step.State != LaunchStepFailed || step.ErrorText.Code != "mission.launch.serverExited" || step.ErrorText.Vars["code"] != "3" || step.ErrorText.Vars["line"] != "EADDRINUSE" {
		t.Fatalf("failed: %+v", failed)
	}
}

func TestLaunchStopsPortHoldersOnlyWhenConfirmed(t *testing.T) {
	t.Parallel()
	f := makeLaunchFixture(t)
	holder := exec.Command("sleep", "600")
	if err := holder.Start(); err != nil {
		t.Fatal(err)
	}
	holderDone := make(chan struct{})
	go func() {
		holder.Wait()
		close(holderDone)
	}()
	t.Cleanup(func() {
		holder.Process.Kill()
		<-holderDone
	})
	f.l.holders = func(ctx context.Context, port int) ([]LaunchPortHolder, error) {
		select {
		case <-holderDone:
			return nil, nil
		default:
		}
		return []LaunchPortHolder{{Port: port, Pid: holder.Process.Pid, Name: "node"}}, nil
	}
	target := LaunchTarget{Kind: LaunchTargetTrunk}
	plan, _ := f.l.Plan(LaunchPlanRequest{Dir: f.dir, Target: target})
	if len(plan.Holders) != 1 || plan.Holders[0].Pid != holder.Process.Pid {
		t.Fatalf("plan: %+v", plan)
	}
	_, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: target})
	var uiErr *uimsg.Error
	if !errors.As(err, &uiErr) || uiErr.Text.Code != "mission.launch.portsBusy" {
		t.Fatalf("busy ports must block the launch: %v", err)
	}
	select {
	case <-holderDone:
		t.Fatal("the holder was stopped without a confirmation")
	default:
	}
	if _, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: target, StopPorts: true}); err != nil {
		t.Fatal(err)
	}
	waitLaunch(t, f.l, f.dir, LaunchStateRunning)
	<-holderDone
}

func TestLaunchServesTheBranchWorktree(t *testing.T) {
	t.Parallel()
	f := makeLaunchFixture(t)
	f.saveRecipe(t, LaunchRecipe{Where: "worktree", Servers: []LaunchRecipeServer{{Id: "web", Run: fmt.Sprintf("exec node %s %d", f.server, f.port), Port: f.port}}})
	tree := filepath.Join(t.TempDir(), "wt")
	gitIn(t, f.dir, "worktree", "add", "-q", tree, "feature/2-upcoming")
	writeLaunchFile(t, tree, "version.txt", "agent work in progress")
	target := LaunchTarget{Kind: LaunchTargetBranch, Branch: "feature/2-upcoming"}
	plan, _ := f.l.Plan(LaunchPlanRequest{Dir: f.dir, Target: target})
	if !plan.Worktree || plan.DirtyCount != 0 {
		t.Fatalf("plan: %+v", plan)
	}
	if _, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: target}); err != nil {
		t.Fatal(err)
	}
	state := waitLaunch(t, f.l, f.dir, LaunchStateRunning)
	if !state.Worktree || served(t, f.port) != "agent work in progress" || state.Previous != "" {
		t.Fatalf("state: %+v", state)
	}
	if branch := gitIn(t, f.dir, "symbolic-ref", "--short", "HEAD"); branch != "develop" {
		t.Fatalf("the main checkout moved to %s", branch)
	}
}

func TestLaunchAfterRestartFollowsItsServers(t *testing.T) {
	t.Parallel()
	f := makeLaunchFixture(t)
	if _, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: LaunchTarget{Kind: LaunchTargetTrunk}}); err != nil {
		t.Fatal(err)
	}
	running := waitLaunch(t, f.l, f.dir, LaunchStateRunning)
	again := MakeLaunches(f.l.baseDir, identityRunner, nil)
	if state, _ := again.State(LaunchDirRequest{Dir: f.dir}); state.State != LaunchStateRunning || state.Id != running.Id {
		t.Fatalf("after a restart: %+v", state)
	}
	if _, err := again.Stop(LaunchDirRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	waitGone(t, serverPid(running))
}

func TestLaunchRefusesBadTargets(t *testing.T) {
	t.Parallel()
	l := MakeLaunches(t.TempDir(), withoutGh, nil)
	dir := t.TempDir()
	for _, target := range []LaunchTarget{{Kind: "x"}, {Kind: LaunchTargetPr, Branch: "a"}, {Kind: LaunchTargetBranch, Branch: "--upload-pack=x"}, {Kind: LaunchTargetBranch}} {
		if _, err := l.Start(LaunchStartRequest{Dir: dir, Target: target}); err == nil {
			t.Errorf("%+v must be refused", target)
		}
	}
	_, err := l.Start(LaunchStartRequest{Dir: dir, Target: LaunchTarget{Kind: LaunchTargetBranch, Branch: "feature/1-x"}})
	var uiErr *uimsg.Error
	if !errors.As(err, &uiErr) || uiErr.Text.Code != "mission.launch.noRecipe" {
		t.Fatalf("no recipe: %v", err)
	}
	if _, err := l.ReadLog(LaunchLogRequest{Dir: dir, Step: "../state"}); err == nil {
		t.Fatal("a log outside the logs folder must be refused")
	}
}

// #2631: MoltenTerm's own repository (electron-vite, a Taskfile running Electron) is a desktop app, not its :5173 dev
// server.
func TestDetectLaunchRecipeElectronIsAnApp(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeLaunchFile(t, dir, "package.json", `{"main": "./dist/main/index.js", "scripts": {"dev": "electron-vite dev", "start": "electron-vite preview", "build:dev": "electron-vite build --mode development"}, "devDependencies": {"electron": "45.3.4", "electron-vite": "^5.0"}}`)
	recipe := detectLaunchRecipe(dir)
	if recipe == nil || recipe.Kind != "app" || recipe.Url != "" || len(recipe.Servers) != 1 {
		t.Fatalf("recipe: %+v", recipe)
	}
	server := recipe.Servers[0]
	if server.Port != 0 || server.Run != `npx electron . --user-data-dir="$MOLTEN_LAUNCH_APP_DIR"` {
		t.Fatalf("the app runs on its throw-away profile, with no port to wait for: %+v", server)
	}
	if fmt.Sprint(recipe.Prepare) != fmt.Sprint([]LaunchRecipeStep{{Id: "install", Run: "npm install"}, {Id: "build", Run: "npm run build:dev"}}) {
		t.Fatalf("prepare: %+v", recipe.Prepare)
	}
	taskfile := t.TempDir()
	writeLaunchFile(t, taskfile, "package.json", `{"scripts": {"dev": "vite"}}`)
	writeLaunchFile(t, taskfile, "Taskfile.yml", "tasks:\n    dev:\n        cmd: npm run dev\n    start:\n        cmd: electron .\n")
	if recipe := detectLaunchRecipe(taskfile); recipe == nil || recipe.Kind != "app" {
		t.Fatalf("a Taskfile that runs Electron makes an app: %+v", recipe)
	}
	web := t.TempDir()
	writeLaunchFile(t, web, "package.json", `{"scripts": {"dev": "vite"}}`)
	if recipe := detectLaunchRecipe(web); recipe == nil || recipe.Kind != "web" || recipe.Url != "http://localhost:5173" {
		t.Fatalf("a vite project is a web launch: %+v", recipe)
	}
	unknown := t.TempDir()
	writeLaunchFile(t, unknown, "package.json", `{"scripts": {"dev": "node watch.js"}}`)
	if recipe := detectLaunchRecipe(unknown); recipe == nil || recipe.Kind != "" {
		t.Fatalf("a dev script that tells nothing leaves the kind to ask: %+v", recipe)
	}
}

func TestLaunchRecipeDeclaredKindWins(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeLaunchFile(t, dir, ".molten/project.json", `{"schema": 1, "name": "x", "launch": {"kind": "app"}}`)
	writeLaunchFile(t, dir, "package.json", `{"scripts": {"dev": "vite"}}`)
	l := MakeLaunches(t.TempDir(), withoutGh, nil)
	answer, err := l.RecipeOf(LaunchRecipeRequest{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	if answer.Proposal == nil || answer.Proposal.Kind != "app" || answer.Proposal.Url != "" || answer.ProposalFrom != LaunchRecipeFromDetected {
		t.Fatalf("the declared kind applies to the detected servers: %+v", answer.Proposal)
	}
	empty := t.TempDir()
	writeLaunchFile(t, empty, ".molten/project.json", `{"schema": 1, "name": "x", "launch": {"kind": "web"}}`)
	answer, _ = l.RecipeOf(LaunchRecipeRequest{Dir: empty})
	if answer.Proposal == nil || answer.Proposal.Kind != "web" || answer.ProposalFrom != LaunchRecipeFromProject || len(answer.Proposal.Servers) != 0 {
		t.Fatalf("a kind alone is still proposed: %+v", answer.Proposal)
	}
}

func TestLaunchStartRefusesARecipeWithoutKind(t *testing.T) {
	t.Parallel()
	f := makeLaunchFixture(t)
	// A recipe confirmed before #2631 holds a URL and no kind.
	if err := f.l.recipes.save(f.dir, LaunchRecipe{Where: "main", Servers: []LaunchRecipeServer{{Id: "web", Run: "true", Port: f.port}}, Url: "http://localhost:5173"}); err != nil {
		t.Fatal(err)
	}
	_, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: LaunchTarget{Kind: LaunchTargetTrunk}})
	var uiErr *uimsg.Error
	if !errors.As(err, &uiErr) || uiErr.Text.Code != "mission.launch.noKind" {
		t.Fatalf("the kind is asked, never guessed from the URL: %v", err)
	}
}

func TestLaunchAppEnvKeepsMoltenTermsOwnVariablesOut(t *testing.T) {
	t.Parallel()
	env := launchAppEnv([]string{"PATH=/bin", "WAVETERM_DATA_HOME=/gold/data", "MOLTENTERM_DATA_HOME=/gold", "WAVETERM_JWT=x", "ELECTRON_RUN_AS_NODE=1", "ELECTRON_MIRROR=https://m", "HOME=/h", "MOLTEN_LAUNCH_APP_DIR=/old"}, "/tmp/mtl-1")
	if fmt.Sprint(env) != fmt.Sprint([]string{"PATH=/bin", "ELECTRON_MIRROR=https://m", "HOME=/h", "MOLTEN_LAUNCH_APP_DIR=/tmp/mtl-1"}) {
		t.Fatalf("env: %v", env)
	}
}

// The fake app: it starts a helper in a session of its own (out of the server's process group, as an app's helpers
// may be) that names the data folder in its arguments, writes what it was given, and runs until the quit file appears.
const launchFakeAppJs = `const fs = require("fs"), cp = require("child_process"), path = require("path");
const dir = process.env.MOLTEN_LAUNCH_APP_DIR;
const helper = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", dir], { detached: true, stdio: "ignore" });
helper.unref();
fs.writeFileSync(path.join(dir, "profile.txt"), "app data");
fs.writeFileSync(process.argv[2] + ".tmp", JSON.stringify({ dir, helper: helper.pid, args: process.argv.slice(4) }));
fs.renameSync(process.argv[2] + ".tmp", process.argv[2]);
setInterval(() => { if (fs.existsSync(process.argv[3])) { process.exit(0); } }, 50);
`

type fakeAppStart struct {
	Dir    string   `json:"dir"`
	Helper int      `json:"helper"`
	Args   []string `json:"args"`
}

func startFakeApp(t *testing.T, f *launchFixture) (LaunchState, fakeAppStart, string) {
	t.Helper()
	tools := t.TempDir()
	writeLaunchFile(t, tools, "app.js", launchFakeAppJs)
	out, quit := filepath.Join(tools, "started.json"), filepath.Join(tools, "quit")
	f.saveRecipe(t, LaunchRecipe{Kind: "app", Url: "http://localhost:5173", Servers: []LaunchRecipeServer{{Id: "app",
		Run: fmt.Sprintf(`exec node %s %s %s --user-data-dir="$MOLTEN_LAUNCH_APP_DIR"`, filepath.Join(tools, "app.js"), out, quit)}}})
	if _, err := f.l.Start(LaunchStartRequest{Dir: f.dir, Target: LaunchTarget{Kind: LaunchTargetPr, Number: 1, Branch: "feature/1-pr"}}); err != nil {
		t.Fatal(err)
	}
	state := waitLaunch(t, f.l, f.dir, LaunchStateRunning)
	deadline := time.Now().Add(time.Minute)
	var started fakeAppStart
	for {
		if data, err := os.ReadFile(out); err == nil && json.Unmarshal(data, &started) == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the fake app did not start")
		}
		time.Sleep(testPoll)
	}
	t.Cleanup(func() { killProcess(started.Helper) })
	return state, started, quit
}

func waitRemoved(t *testing.T, dir string) {
	t.Helper()
	deadline := time.Now().Add(time.Minute)
	for {
		if _, err := os.Stat(dir); os.IsNotExist(err) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s is still there", dir)
		}
		time.Sleep(testPoll)
	}
}

// #2631: a desktop project's Launch starts a temporary instance of the branch's app on a throw-away data folder, opens
// no page, and Stop ends it (`pkill -9 -f <dir>` included) and removes the folder.
func TestLaunchAppStartsATemporaryInstanceThatStopEnds(t *testing.T) {
	t.Parallel()
	f := makeLaunchFixture(t)
	state, started, _ := startFakeApp(t, f)
	if state.Kind != "app" || state.Url != "" {
		t.Fatalf("an app opens no page, whatever the recipe's URL: %+v", state)
	}
	if state.AppDir == "" || started.Dir != state.AppDir || filepath.Dir(state.AppDir) != f.l.appBase || !strings.HasPrefix(filepath.Base(state.AppDir), launchAppPrefix) {
		t.Fatalf("the app got %q, the launch made %q", started.Dir, state.AppDir)
	}
	if fmt.Sprint(started.Args) != fmt.Sprint([]string{"--user-data-dir=" + state.AppDir}) {
		t.Fatalf("args: %v", started.Args)
	}
	if served := gitIn(t, f.dir, "rev-parse", "HEAD"); served != f.prSha {
		t.Fatalf("the instance runs the branch's version: %s", served)
	}
	stopped, err := f.l.Stop(LaunchDirRequest{Dir: f.dir})
	if err != nil || stopped.State != LaunchStateStopped || stopped.AppDir != "" {
		t.Fatalf("stop: %+v, %v", stopped, err)
	}
	waitGone(t, serverPid(state))
	waitGone(t, started.Helper)
	waitRemoved(t, state.AppDir)
}

// Closing the app ends the version as Stop does.
func TestLaunchAppClosedByTheDeveloperStopsAndCleansUp(t *testing.T) {
	t.Parallel()
	f := makeLaunchFixture(t)
	state, started, quit := startFakeApp(t, f)
	writeLaunchFile(t, filepath.Dir(quit), filepath.Base(quit), "")
	stopped := waitLaunch(t, f.l, f.dir, LaunchStateStopped)
	if stopped.Id != state.Id || stopped.Steps[1].State != LaunchStepStopped || stopped.Error != "" {
		t.Fatalf("closing the app is no failure: %+v", stopped)
	}
	waitGone(t, started.Helper)
	waitRemoved(t, state.AppDir)
	if state, _ := f.l.State(LaunchDirRequest{Dir: f.dir}); state.AppDir != "" {
		t.Fatalf("the state still names the removed folder: %+v", state)
	}
}

// MoltenTerm's own launch builds the branch and starts it the way UPSTREAM.md's test instances run: its data, config and
// Chromium profile in the throw-away folder, never the developer's waveterm data nor the gold's sockets.
func TestMoltenTermsOwnLaunchIsAnIsolatedApp(t *testing.T) {
	t.Parallel()
	root, err := filepath.Abs(filepath.Join("..", "..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	recipe := projectLaunchRecipe(root)
	if recipe == nil || recipe.Kind != "app" || recipe.Url != "" || len(recipe.Servers) != 1 {
		t.Fatalf("recipe: %+v", recipe)
	}
	prepare := []string{}
	for _, step := range recipe.Prepare {
		prepare = append(prepare, step.Run)
	}
	if !strings.Contains(strings.Join(prepare, "\n"), "task build:backend") {
		t.Fatalf("the branch's wavesrv is built before the app starts: %v", prepare)
	}
	run := recipe.Servers[0].Run
	for _, want := range []string{`MOLTENTERM_DATA_HOME="$MOLTEN_LAUNCH_APP_DIR/data"`, `MOLTENTERM_CONFIG_HOME="$MOLTEN_LAUNCH_APP_DIR/config"`, `MOLTENTERM_HOME="$MOLTEN_LAUNCH_APP_DIR/`, `--user-data-dir="$MOLTEN_LAUNCH_APP_DIR/electron"`} {
		if !strings.Contains(run, want) {
			t.Errorf("the app's run line lacks %s: %s", want, run)
		}
	}
	if _, err := normalizeLaunchRecipe(root, *recipe); err != nil {
		t.Fatalf("the proposal can be confirmed as it is: %v", err)
	}
}

func TestLaunchRemovesOnlyTheFoldersItMade(t *testing.T) {
	t.Parallel()
	l := MakeLaunches(t.TempDir(), withoutGh, nil)
	killed := []string{}
	l.killByDir = func(dir string) { killed = append(killed, dir) }
	mine := t.TempDir()
	l.removeAppDir(mine)
	if _, err := os.Stat(mine); err != nil || len(killed) != 0 {
		t.Fatalf("an unmarked folder is left as it is: %v, %v", err, killed)
	}
}
