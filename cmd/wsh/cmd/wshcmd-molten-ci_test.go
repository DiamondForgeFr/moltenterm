// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #1713: a code with no verdict says why, so an agent knows whether to wait, ask for the approval or run again.
func TestFormatMoltenCiVerdictSaysWhyNothingRan(t *testing.T) {
	untrusted := formatMoltenCiVerdict(moltenCiVerdict{Sha: "c20e0078", Status: moltenCiStatusUntrusted})
	if !strings.Contains(untrusted, "waiting for approval of the commands on c20e007") || !strings.Contains(untrusted, "Approve the commands") {
		t.Errorf("untrusted: %s", untrusted)
	}
	stopped := formatMoltenCiVerdict(moltenCiVerdict{Sha: "c20e0078", Status: moltenCiStatusStopped, RunId: "r1", StoppedAt: 1793552653092})
	if !strings.Contains(stopped, "interrupted on c20e007: run r1 on this computer stopped at 2026-") || !strings.Contains(stopped, "molten ci run") {
		t.Errorf("interrupted: %s", stopped)
	}
	notRun := formatMoltenCiVerdict(moltenCiVerdict{Sha: "c20e0078", Status: "missing", Missing: []string{"unit"}})
	if !strings.Contains(notRun, "not run yet on this computer on c20e007: unit") || strings.Contains(notRun, "interrupted") {
		t.Errorf("no run here is not an interruption: %s", notRun)
	}
	if unknown := formatMoltenCiVerdict(moltenCiVerdict{Sha: "c20e0078", Status: moltenCiStatusStopped}); !strings.Contains(unknown, "at an unknown time") {
		t.Errorf("interrupted, no time: %s", unknown)
	}
}

// #2949: green code on a new commit is a success that names what was carried over; only a status GitHub refused fails.
func TestMoltenCiCarriedIsASuccess(t *testing.T) {
	t.Cleanup(func() { WshExitCode = 0 })
	carried := moltenCiCarried{Sha: "bbbbbbbbbb", From: "aaaaaaaaaa", Jobs: []string{"check", "unit"}}
	line := formatMoltenCiCarried(carried)
	if !strings.Contains(line, "green on this code for check, unit: 2 status(es) carried over to bbbbbbb from aaaaaaa, no job ran") {
		t.Errorf("carried: %s", line)
	}
	WshExitCode = 0
	if err := moltenCiReportCarried(carried); err != nil || WshExitCode != 0 {
		t.Errorf("a carry-over exits 0: %v %d", err, WshExitCode)
	}
	refused := moltenCiCarried{Sha: "bbbbbbbbbb", Jobs: []string{"check"}, Unposted: []string{"unit"}, Error: "HTTP 422"}
	if line := formatMoltenCiCarried(refused); !strings.Contains(line, "for unit, but GitHub refused their statuses on bbbbbbb (HTTP 422)") {
		t.Errorf("refused: %s", line)
	}
	if err := moltenCiReportCarried(refused); err != nil || WshExitCode != 1 {
		t.Errorf("a status GitHub refused fails the command: %v %d", err, WshExitCode)
	}
}

// #2988: a run that reuses green jobs of the same tree says so at its start and on each reused job, naming the commit.
func TestMoltenCiRunSaysWhichJobsWereReused(t *testing.T) {
	jobs := []moltenCiJob{{Name: "check", Status: "success", Reused: true, ReusedFrom: "aaaaaaaaaa"}, {Name: "unit", Status: "queued"}}
	if got := moltenCiJobCount(jobs); got != "1 job(s) to run, 1 reused from the same tree" {
		t.Errorf("count: %s", got)
	}
	if got := moltenCiJobCount(jobs[1:]); got != "1 job(s)" {
		t.Errorf("count, nothing reused: %s", got)
	}
	if line := moltenCiJobLine(jobs[0], "", "bbbbbbbbbb"); !strings.Contains(line, "check") || !strings.Contains(line, "success (reused from aaaaaaa, same tree, not run again)") {
		t.Errorf("reused job: %s", line)
	}
	if line := moltenCiJobLine(jobs[0], moltenCiJobTold(jobs[0]), "bbbbbbbbbb"); line != "" {
		t.Errorf("told once: %s", line)
	}
	// A rerun on the same commit, and an older verdict that kept no commit, name no other commit.
	if line := moltenCiJobLine(jobs[0], "", "aaaaaaaaaa"); !strings.Contains(line, "already green on this commit") || strings.Contains(line, "reused from") {
		t.Errorf("same commit: %s", line)
	}
	if line := moltenCiJobLine(moltenCiJob{Name: "check", Status: "success", Reused: true}, "", "bbbbbbbbbb"); !strings.Contains(line, "green on the same tree, not run again") {
		t.Errorf("no commit kept: %s", line)
	}
	run := moltenCiRun{Sha: "bbbbbbbbbb", Unposted: []string{"check"}, UnpostedError: "HTTP 422"}
	if line := moltenCiUnpostedLine(run); !strings.Contains(line, "GitHub refused the statuses of the reused jobs check on bbbbbbb (HTTP 422)") {
		t.Errorf("unposted: %s", line)
	}
	if moltenCiUnpostedLine(moltenCiRun{Sha: "b"}) != "" {
		t.Errorf("nothing refused, nothing said")
	}
}

// #2949: a run on a branch behind its remote one says it tests the remote head, and where the local branch is.
func TestFormatMoltenCiTargetBehindItsRemote(t *testing.T) {
	got := formatMoltenCiTarget(moltenCiRun{Branch: "fix/1-x", Remote: "origin/fix/1-x", LocalSha: "aaaaaaaaaa"})
	if got != "fix/1-x (origin/fix/1-x's head: the local branch fix/1-x is behind it, at aaaaaaa)" {
		t.Errorf("behind: %s", got)
	}
}

// An agent that discovers the CLI through `molten help` must find how to start the local CI (#383).
func TestMoltenHelpListsTheLocalCi(t *testing.T) {
	out := formatMoltenHelp(nil)
	for _, want := range []string{"ci run [branch] [--only <jobs>] [--force]", "ci status [rev]"} {
		if !strings.Contains(out, want) {
			t.Errorf("molten help lacks %q:\n%s", want, out)
		}
	}
	for _, flag := range []string{"only", "force"} {
		if moltenCiRunCmd.Flags().Lookup(flag) == nil {
			t.Errorf("molten ci run has no --%s: the help describes it", flag)
		}
	}
}

func gitForCiTest(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// Trust, verdicts and runs are kept per folder: from a linked worktree the CI must target the main checkout, which
// is the folder Mission Control shows.
func TestMoltenCiResolveDirFromALinkedWorktree(t *testing.T) {
	main := t.TempDir()
	gitForCiTest(t, main, "init", "-q", "-b", "develop")
	gitForCiTest(t, main, "commit", "-q", "--allow-empty", "-m", "init")
	worktree := filepath.Join(t.TempDir(), "wt")
	gitForCiTest(t, main, "worktree", "add", "-q", "-b", "feature/383-x", worktree)

	realMain, err := filepath.EvalSymlinks(main)
	if err != nil {
		t.Fatal(err)
	}
	if got := moltenCiResolveDir(worktree, ""); got != realMain {
		t.Errorf("no link known: want the main checkout %s, got %s", realMain, got)
	}
	if got := moltenCiResolveDir(worktree, main); got != main {
		t.Errorf("workspace linked to the main checkout: want the linked path %s, got %s", main, got)
	}
	if got := moltenCiResolveDir(worktree, worktree); got != worktree {
		t.Errorf("workspace linked to the worktree itself: want %s, got %s", worktree, got)
	}
	if got := moltenCiResolveDir(main, ""); got != main {
		t.Errorf("a main checkout stays itself: got %s", got)
	}
}

// #1072: with no branch, `molten ci run` and `molten ci status` send the checkout containing the terminal's folder,
// from any subfolder of a linked worktree, while the project folder stays the main checkout.
func TestMoltenCiSendsTheCallersCheckout(t *testing.T) {
	main := t.TempDir()
	gitForCiTest(t, main, "init", "-q", "-b", "develop")
	gitForCiTest(t, main, "commit", "-q", "--allow-empty", "-m", "init")
	worktree := filepath.Join(t.TempDir(), "wt")
	gitForCiTest(t, main, "worktree", "add", "-q", "-b", "feature/1072-b", worktree)
	sub := filepath.Join(worktree, "src", "deep")
	if err := os.MkdirAll(sub, 0755); err != nil {
		t.Fatal(err)
	}
	realMain, err := filepath.EvalSymlinks(main)
	if err != nil {
		t.Fatal(err)
	}
	noLink := func() string { return "" }
	for _, cwd := range []string{worktree, sub} {
		dir, from, err := moltenCiCheckout(cwd, noLink)
		if err != nil || dir != realMain || from != worktree {
			t.Fatalf("from %s: want project %s and checkout %s, got %s %s %v", cwd, realMain, worktree, dir, from, err)
		}
		if req := moltenCiRunRequest(dir, from, nil); req["from"] != worktree || req["branch"] != nil {
			t.Fatalf("run with no branch: %v", req)
		}
		if req := moltenCiStatusRequest(dir, from, nil); req["from"] != worktree || req["rev"] != nil {
			t.Fatalf("status with no revision: %v", req)
		}
	}
	if req := moltenCiRunRequest(realMain, worktree, []string{"develop"}); req["branch"] != "develop" || req["from"] != nil {
		t.Fatalf("a named branch is resolved in the repository: %v", req)
	}
	if req := moltenCiStatusRequest(realMain, worktree, []string{"develop"}); req["rev"] != "develop" || req["from"] != nil {
		t.Fatalf("a named revision is resolved in the repository: %v", req)
	}
	if dir, from, err := moltenCiCheckout(main, noLink); err != nil || dir != main || from != main {
		t.Fatalf("a main checkout is both: %s %s %v", dir, from, err)
	}
	if _, _, err := moltenCiCheckout(t.TempDir(), noLink); err == nil {
		t.Fatal("outside git: want an error")
	}
}

func TestFormatMoltenCiTarget(t *testing.T) {
	for _, tc := range []struct {
		run  moltenCiRun
		want string
	}{
		{moltenCiRun{Branch: "feature/1072-b"}, "feature/1072-b"},
		{moltenCiRun{Detached: true}, "detached HEAD"},
		{moltenCiRun{Detached: true, Heads: []string{"a", "b"}}, "detached HEAD (a, b)"},
	} {
		if got := formatMoltenCiTarget(tc.run); got != tc.want {
			t.Errorf("%+v: want %q, got %q", tc.run, tc.want, got)
		}
	}
}

// #2768: a queued job says why it has not started once its lane waits for a heavy-work place, and says it once.
func TestMoltenCiJobLineSaysWhyAQueuedJobWaits(t *testing.T) {
	queued := moltenCiJob{Name: "unit", Status: "queued"}
	if line := moltenCiJobLine(queued, "", ""); line != "" {
		t.Errorf("a queued job whose lane has not asked yet says nothing: %q", line)
	}
	waiting := moltenCiJob{Name: "unit", Status: "queued", Wait: "waiting for a heavy-work slot: 1 of 1 in use (Hilda #2758 vitest), you are next"}
	line := moltenCiJobLine(waiting, moltenCiJobTold(queued), "")
	if !strings.Contains(line, "unit") || !strings.Contains(line, "waiting for a heavy-work slot: 1 of 1 in use (Hilda #2758 vitest)") {
		t.Errorf("the reason is told: %q", line)
	}
	if again := moltenCiJobLine(waiting, moltenCiJobTold(waiting), ""); again != "" {
		t.Errorf("and told once: %q", again)
	}
	moved := moltenCiJob{Name: "unit", Status: "queued", Wait: "waiting for a heavy-work slot: 1 of 1 in use (Hilda #2758 vitest), 1 ahead of you"}
	if changed := moltenCiJobLine(moved, moltenCiJobTold(waiting), ""); changed == "" {
		t.Error("a change of place is told")
	}
	running := moltenCiJob{Name: "unit", Status: "running"}
	if line := moltenCiJobLine(running, moltenCiJobTold(waiting), ""); !strings.Contains(line, "running") {
		t.Errorf("then the job's own states as before: %q", line)
	}
}

// #2980: a job that runs on the remote CI says so and what it waits for, then where it ran; one given back to this
// computer says why.
func TestMoltenCiJobLineSaysWhereAJobRuns(t *testing.T) {
	queued := moltenCiJob{Name: "gotest", Status: "queued", Place: "remote", Why: "remote: computer loaded"}
	remote := moltenCiJob{Name: "gotest", Status: "running", Place: "remote", Why: "remote: computer loaded", Wait: "waiting for github-actions run 42"}
	if line := moltenCiJobLine(remote, moltenCiJobTold(queued), ""); line != "  gotest       running remote: computer loaded, waiting for github-actions run 42" {
		t.Errorf("running remote: %q", line)
	}
	green := moltenCiJob{Name: "gotest", Status: "success", Place: "remote", Why: "remote: computer loaded", Where: "github-actions run 42"}
	if line := moltenCiJobLine(green, moltenCiJobTold(remote), ""); line != "  gotest       success (ran on github-actions run 42)" {
		t.Errorf("green remote: %q", line)
	}
	red := moltenCiJob{Name: "gotest", Status: "failure", Place: "remote", Where: "github-actions run 42", Url: "https://github.example/o/r/actions/runs/42/job/7",
		Why: "the remote job Backend ended in failure in github-actions run 42"}
	if line := moltenCiJobLine(red, moltenCiJobTold(remote), ""); !strings.Contains(line, "failure (ran on github-actions run 42) https://github.example/o/r/actions/runs/42/job/7: the remote job Backend ended in failure") {
		t.Errorf("red remote, with the remote log: %q", line)
	}
	back := moltenCiJob{Name: "gotest", Status: "queued", Place: "local", Why: "local: no remote run ran Backend on abc1234"}
	if line := moltenCiJobLine(back, moltenCiJobTold(remote), ""); line != "  gotest       local: no remote run ran Backend on abc1234" {
		t.Errorf("given back here: %q", line)
	}
	verdict := moltenCiVerdict{Sha: "abc", Status: "success", Jobs: map[string]moltenCiJobVerdict{
		"lint":   {Status: "success", Place: "local"},
		"gotest": {Status: "success", Place: "remote", Where: "github-actions run 42"},
	}}
	if lines := formatMoltenCiWhere(verdict); len(lines) != 1 || lines[0] != "  gotest       success, ran on github-actions run 42" {
		t.Errorf("molten ci status names the jobs that ran remote: %q", lines)
	}
}

// #2768: `molten ci run` inside `molten slot run` asks wavesrv to run its first lane in the wrapper's place.
func TestMoltenCiRunRequestCarriesThePlaceItRunsIn(t *testing.T) {
	t.Setenv(resources.SlotEnvVar, "")
	if req := moltenCiRunRequest("/p", "/p", nil); req["nested"] != nil {
		t.Errorf("outside a place the request names none: %v", req)
	}
	t.Setenv(resources.SlotEnvVar, "s3-abc")
	if req := moltenCiRunRequest("/p", "/p", nil); req["nested"] != "s3-abc" {
		t.Errorf("inside a place the request names it: %v", req)
	}
	// #2988: the command waits for a run of the same branch on the same code, then reuses its verdicts.
	if req := moltenCiRunRequest("/p", "/p", nil); req["waitsametree"] != true {
		t.Errorf("the request asks to wait for a run on the same tree: %v", req)
	}
}
