// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

// The local CI from a terminal (FR-MC-011): wavesrv runs it (pkg/molten/mission/ci.go); these commands ask it, so a
// pre-push hook can warn when the code is not green.

// must match pkg/molten/mission/collector.go
const (
	moltenMissionRoute       = "molten:mission"
	moltenCiRunCommand       = "moltenmissioncirun"
	moltenCiStatusCommand    = "moltenmissioncistatus"
	moltenCiStateCommand     = "moltenmissioncistate"
	moltenCiCancelCommand    = "moltenmissioncicancel"
	moltenCiRpcTimeoutMs     = 30000
	moltenCiPollInterval     = 2 * time.Second
	moltenCiStatusGreen      = "success"
	moltenCiStatusRed        = "failure"
	moltenCiStatusRunning    = "running"
	moltenCiStatusUntrusted  = "untrusted"
	moltenCiStatusStopped    = "interrupted"
	moltenCiStatusCancelled  = "cancelled"
	moltenCiExitNotRun       = 2
	moltenCiUntrustedMessage = "the commands declared in %s are not trusted yet, so nothing ran: the local CI is blocked until the developer approves them in MoltenTerm (the notification's or the Integration card's Approve the commands button), then run this command again"
)

type moltenCiJob struct {
	Name   string `json:"name"`
	Status string `json:"status"`
	// Why a queued job has not started: its lane waits for a heavy-work place (#2768). The words stay English: an agent reads
	// them.
	Wait string `json:"wait,omitempty"`
	// Where it runs, and why when it could have run elsewhere (#2980): a job may run on the project's remote CI while this
	// computer is loaded.
	Place string `json:"place,omitempty"`
	Why   string `json:"why,omitempty"`
	Where string `json:"where,omitempty"`
	// Runner is the label of the project's own machine that ran the job's remote jobs (#2982), when they ran there.
	Runner string `json:"runner,omitempty"`
	Url    string `json:"url,omitempty"`
	// The job did not run: its green verdict on the same tree was kept (#2988), made on ReusedFrom when known.
	Reused     bool   `json:"reused,omitempty"`
	ReusedFrom string `json:"reusedfrom,omitempty"`
}

// moltenCiJobVerdict is a job's verdict on a code, and where it was made (#2980).
type moltenCiJobVerdict struct {
	Status string `json:"status"`
	RunId  string `json:"runid,omitempty"`
	Place  string `json:"place,omitempty"`
	Where  string `json:"where,omitempty"`
	Runner string `json:"runner,omitempty"`
	Url    string `json:"url,omitempty"`
	Why    string `json:"why,omitempty"`
}

type moltenCiRun struct {
	Id       string        `json:"id"`
	Sha      string        `json:"sha"`
	Branch   string        `json:"branch,omitempty"`
	Detached bool          `json:"detached,omitempty"`
	Heads    []string      `json:"heads,omitempty"`
	Remote   string        `json:"remote,omitempty"`
	LocalSha string        `json:"localsha,omitempty"`
	Status   string        `json:"status"`
	Error    string        `json:"error,omitempty"`
	Jobs     []moltenCiJob `json:"jobs"`
	// Why a cancelled run was cancelled (#2989).
	Reason string `json:"reason,omitempty"`
	// The reused jobs whose status GitHub refused on Sha (#2988).
	Unposted      []string `json:"unposted,omitempty"`
	UnpostedError string   `json:"unpostederror,omitempty"`
}

// moltenCiRunGreen: the run ended green and every job of it did.
func moltenCiRunGreen(run moltenCiRun) bool {
	if run.Status != moltenCiStatusGreen {
		return false
	}
	for _, job := range run.Jobs {
		if job.Status != moltenCiStatusGreen {
			return false
		}
	}
	return true
}

type moltenCiVerdict struct {
	Sha     string   `json:"sha"`
	Status  string   `json:"status"`
	Failed  []string `json:"failed,omitempty"`
	Missing []string `json:"missing,omitempty"`
	// An interrupted or cancelled run on that code and when it stopped (ms), #1713; why it was cancelled, #2989.
	RunId     string `json:"runid,omitempty"`
	StoppedAt int64  `json:"stoppedat,omitempty"`
	Reason    string `json:"reason,omitempty"`
	// Each job's verdict, and where it ran (#2980).
	Jobs map[string]moltenCiJobVerdict `json:"jobs,omitempty"`
}

// The code is green already: its verdicts were published on the commit asked for (#2949).
type moltenCiCarried struct {
	Sha      string   `json:"sha"`
	From     string   `json:"from,omitempty"`
	Jobs     []string `json:"jobs"`
	Unposted []string `json:"unposted,omitempty"`
	Error    string   `json:"error,omitempty"`
	Remote   string   `json:"remote,omitempty"`
	LocalSha string   `json:"localsha,omitempty"`
}

var moltenCiForce bool
var moltenCiOnly string
var moltenCiHere bool

var moltenCiCmd = &cobra.Command{
	Use:   "ci",
	Short: "the project's local CI, run by MoltenTerm",
}

var moltenCiStatusCmd = &cobra.Command{
	Use:     "status [revision]",
	Short:   "say whether the local CI is green on a revision (exit 0 green, 1 red, 2 not run yet)",
	Args:    cobra.MaximumNArgs(1),
	RunE:    moltenWrap(moltenCiStatusRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenCiRunCmd = &cobra.Command{
	Use:     "run [branch]",
	Short:   "run the local CI on a branch (default: the one checked out in this folder's worktree) and wait for its result",
	Args:    cobra.MaximumNArgs(1),
	RunE:    moltenWrap(moltenCiRunRun),
	PreRunE: preRunSetupRpcClient,
}

func init() {
	moltenCiRunCmd.Flags().BoolVar(&moltenCiForce, "force", false, "run every job, even those already green on this code")
	moltenCiRunCmd.Flags().StringVar(&moltenCiOnly, "only", "", "run only these jobs (comma-separated names), those not already green on this code unless --force")
	moltenCiRunCmd.Flags().BoolVar(&moltenCiHere, "here", false, "run every job on this computer, even when it is loaded and the project lets jobs go to the remote CI")
	moltenCmd.AddCommand(moltenCiCmd)
	for _, cmd := range []*cobra.Command{moltenCiStatusCmd, moltenCiRunCmd} {
		cmd.Flags().BoolVar(&moltenJson, "json", false, "print the result as JSON")
		moltenCiCmd.AddCommand(cmd)
	}
}

func moltenCiProjectDir() (string, error) {
	dir, _, err := moltenCiCwdCheckout()
	return dir, err
}

// moltenCiCheckout is the project folder (where trust, verdicts and runs are kept) and the git checkout containing
// cwd, whose HEAD a run or a status with no branch targets (#1072): from a linked worktree they differ.
func moltenCiCheckout(cwd string, linked func() string) (string, string, error) {
	root := molten.FindGitRoot(cwd)
	if root == "" {
		return "", "", fmt.Errorf("%s is not inside a git project", cwd)
	}
	if !molten.IsWorktreeCheckout(root) {
		return root, root, nil
	}
	return moltenCiResolveDir(root, linked()), root, nil
}

func moltenCiCwdCheckout() (string, string, error) {
	cwd, err := os.Getwd()
	if err != nil {
		return "", "", err
	}
	return moltenCiCheckout(cwd, moltenCiLinkedDir)
}

// The project's trust, verdicts and runs are kept per folder, and Mission Control shows the workspace's linked one:
// from a linked git worktree the CI must target the main checkout (a branch is a ref of the whole repository, whatever
// worktree has it checked out), unless the workspace is linked to the worktree itself. linked is that link, if known.
func moltenCiResolveDir(root string, linked string) string {
	if linked == root {
		return root
	}
	info, err := molten.ResolveWorktree(root)
	if err != nil {
		return root
	}
	if linked != "" && moltenSameFolder(linked, info.Main) {
		return linked
	}
	return info.Main
}

func moltenSameFolder(a string, b string) bool {
	realA, errA := filepath.EvalSymlinks(a)
	realB, errB := filepath.EvalSymlinks(b)
	return errA == nil && errB == nil && realA == realB
}

// The repository this terminal's workspace is linked to (its project's code repository, else its folder); empty when
// unknown (not in a MoltenTerm terminal, not linked).
func moltenCiLinkedDir() string {
	oref, err := moltenProjectWorkspace()
	if err != nil {
		return ""
	}
	meta, err := moltenProjectGetMeta(oref)
	if err != nil {
		return ""
	}
	return molten.WorkspaceRepoOfMap(meta)
}

func moltenCiRequest(command string, data any, out any) error {
	resp, err := RpcClient.SendRpcRequest(command, data, &wshrpc.RpcOpts{Route: moltenMissionRoute, Timeout: moltenCiRpcTimeoutMs})
	if err != nil {
		return err
	}
	return utilfn.ReUnmarshal(out, resp)
}

func moltenCiShort(sha string) string {
	if len(sha) > 7 {
		return sha[:7]
	}
	return sha
}

func formatMoltenCiVerdict(v moltenCiVerdict) string {
	switch v.Status {
	case moltenCiStatusGreen:
		return fmt.Sprintf("local CI green on %s", moltenCiShort(v.Sha))
	case moltenCiStatusRed:
		return fmt.Sprintf("local CI red on %s: %s", moltenCiShort(v.Sha), strings.Join(v.Failed, ", "))
	case moltenCiStatusRunning:
		return fmt.Sprintf("local CI running on %s", moltenCiShort(v.Sha))
	case moltenCiStatusUntrusted:
		return fmt.Sprintf("local CI waiting for approval of the commands on %s: nothing runs until the developer approves them in MoltenTerm (Approve the commands), then run `molten ci run`", moltenCiShort(v.Sha))
	case moltenCiStatusStopped:
		stopped := "at an unknown time"
		if v.StoppedAt > 0 {
			stopped = "at " + time.UnixMilli(v.StoppedAt).Format("2006-01-02 15:04")
		}
		return fmt.Sprintf("local CI interrupted on %s: run %s on this computer stopped %s and nothing runs it; run it again with `molten ci run`", moltenCiShort(v.Sha), v.RunId, stopped)
	case moltenCiStatusCancelled:
		reason := v.Reason
		if reason == "" {
			reason = "cancelled"
		}
		return fmt.Sprintf("local CI not run on %s: run %s was %s; run it again with `molten ci run`", moltenCiShort(v.Sha), v.RunId, reason)
	}
	// #1713: no run here says nothing of another computer or a teammate, so it is never called interrupted.
	return fmt.Sprintf("local CI not run yet on this computer on %s: %s (run it here with `molten ci run`)", moltenCiShort(v.Sha), strings.Join(v.Missing, ", "))
}

// With no branch or revision named, wavesrv tests the HEAD of from, the caller's checkout, not of the project folder.
func moltenCiRunRequest(dir string, from string, args []string) map[string]any {
	// #2988: a run of the same branch on the same code is waited for, then its green jobs are reused.
	req := map[string]any{"dir": dir, "force": moltenCiForce, "waitsametree": true}
	if len(args) == 1 {
		req["branch"] = args[0]
	} else {
		req["from"] = from
	}
	if moltenCiOnly != "" {
		req["only"] = strings.Split(moltenCiOnly, ",")
	}
	if moltenCiHere {
		req["here"] = true
	}
	// A run started inside a heavy-work place (`molten slot run -- molten ci run`) runs its first lane in that place and
	// takes no second one.
	if nested := os.Getenv(resources.SlotEnvVar); nested != "" {
		req["nested"] = nested
	}
	return req
}

func moltenCiStatusRequest(dir string, from string, args []string) map[string]any {
	if len(args) == 1 {
		return map[string]any{"dir": dir, "rev": args[0]}
	}
	return map[string]any{"dir": dir, "from": from}
}

// moltenCiBehindNote (#2949): the local branch lags behind its remote one, so the remote head is what runs.
func moltenCiBehindNote(branch string, remote string, local string) string {
	if remote == "" {
		return ""
	}
	name := "the local branch"
	if branch != "" {
		name += " " + branch
	}
	return fmt.Sprintf(" (%s's head: %s is behind it, at %s)", remote, name, moltenCiShort(local))
}

func formatMoltenCiTarget(run moltenCiRun) string {
	if run.Branch != "" {
		return run.Branch + moltenCiBehindNote(run.Branch, run.Remote, run.LocalSha)
	}
	if len(run.Heads) > 0 {
		return fmt.Sprintf("detached HEAD (%s)", strings.Join(run.Heads, ", "))
	}
	return "detached HEAD"
}

// moltenCiJobTold is what a job said last: its state, why it waits while it does, and where it runs.
func moltenCiJobTold(job moltenCiJob) string {
	return job.Status + "|" + job.Wait + "|" + job.Place + "|" + job.Why + "|" + job.Where
}

// moltenCiJobLine is the line to print for a job whose state or reason changed since it was last told, "" for none. A queued
// job says nothing until its lane waits for a heavy-work place (#2768), or it was given back to this computer (#2980):
// then it says why, once per change. A job that runs remote says so, and what it waits for. A job reused from the same
// tree says where its verdict comes from (#2988); sha is the run's commit.
func moltenCiJobLine(job moltenCiJob, told string, sha string) string {
	if told == moltenCiJobTold(job) {
		return ""
	}
	remote := job.Place == "remote"
	switch {
	case job.Status == "queued" && job.Wait != "":
		return fmt.Sprintf("  %-12s %s", job.Name, job.Wait)
	case job.Status == "queued" && job.Why != "" && strings.HasPrefix(told, "running|"):
		return fmt.Sprintf("  %-12s %s", job.Name, job.Why)
	case job.Status == "queued":
		return ""
	case job.Status == "running" && remote:
		line := fmt.Sprintf("  %-12s running %s", job.Name, job.Why)
		if job.Wait != "" {
			line += ", " + job.Wait
		}
		return line
	case remote && job.Where != "":
		line := fmt.Sprintf("  %-12s %s (ran on %s)", job.Name, job.Status, job.Where)
		if job.Status != "success" && job.Url != "" {
			line += " " + job.Url
		}
		if job.Status != "success" && job.Why != "" {
			line += ": " + job.Why
		}
		return line
	}
	if job.Reused {
		return fmt.Sprintf("  %-12s %s (%s, not run again)", job.Name, job.Status, moltenCiReusedNote(job.ReusedFrom, sha))
	}
	return fmt.Sprintf("  %-12s %s", job.Name, job.Status)
}

// formatMoltenCiWhere lists the jobs whose verdict was made remote (#2980), one line each, in name order.
func formatMoltenCiWhere(v moltenCiVerdict) []string {
	var names []string
	for name, job := range v.Jobs {
		if job.Place == "remote" {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	lines := make([]string, 0, len(names))
	for _, name := range names {
		job := v.Jobs[name]
		line := fmt.Sprintf("  %-12s %s, ran on %s", name, job.Status, job.Where)
		if job.Status != "success" && job.Url != "" {
			line += " " + job.Url
		}
		lines = append(lines, line)
	}
	return lines
}

// moltenCiReusedNote says where a reused verdict comes from (#2988): this commit, another one, or the tree alone when the
// verdict did not keep its commit.
func moltenCiReusedNote(from string, sha string) string {
	switch from {
	case "":
		return "green on the same tree"
	case sha:
		return "already green on this commit"
	}
	return fmt.Sprintf("reused from %s, same tree", moltenCiShort(from))
}

// moltenCiUnpostedLine: the reused jobs whose status GitHub refused, so the commit still lacks them (#2988).
func moltenCiUnpostedLine(run moltenCiRun) string {
	if len(run.Unposted) == 0 {
		return ""
	}
	return fmt.Sprintf("GitHub refused the statuses of the reused jobs %s on %s (%s): push the commit, then run this command again",
		strings.Join(run.Unposted, ", "), moltenCiShort(run.Sha), run.UnpostedError)
}

// moltenCiJobCount: how many jobs a run has, and how many of them are reused from the same tree rather than run (#2988).
func moltenCiJobCount(jobs []moltenCiJob) string {
	reused := 0
	for _, job := range jobs {
		if job.Reused {
			reused++
		}
	}
	if reused == 0 {
		return fmt.Sprintf("%d job(s)", len(jobs))
	}
	return fmt.Sprintf("%d job(s) to run, %d reused from the same tree", len(jobs)-reused, reused)
}

func formatMoltenCiCarried(carried moltenCiCarried) string {
	from := ""
	if carried.From != "" && carried.From != carried.Sha {
		from = fmt.Sprintf(" from %s", moltenCiShort(carried.From))
	}
	// #2949: only the jobs carried are named green: with --only, the others say nothing here.
	if len(carried.Unposted) > 0 {
		return fmt.Sprintf("local CI already green on this code for %s, but GitHub refused their statuses on %s (%s): push the commit, then run this command again",
			strings.Join(carried.Unposted, ", "), moltenCiShort(carried.Sha), carried.Error)
	}
	return fmt.Sprintf("local CI already green on this code for %s: %d status(es) carried over to %s%s, no job ran%s",
		strings.Join(carried.Jobs, ", "), len(carried.Jobs), moltenCiShort(carried.Sha), from,
		moltenCiBehindNote("", carried.Remote, carried.LocalSha))
}

// moltenCiReportCarried: a carry-over is a success, as a green run would be (#2949); it fails only when a status could not
// be published, since the commit then still lacks it.
func moltenCiReportCarried(carried moltenCiCarried) error {
	if len(carried.Unposted) > 0 {
		WshExitCode = 1
	}
	if moltenJson {
		return moltenWriteJson(carried)
	}
	WriteStdout("%s\n", formatMoltenCiCarried(carried))
	return nil
}

func moltenCiStatusRun(cmd *cobra.Command, args []string) error {
	dir, from, err := moltenCiCwdCheckout()
	if err != nil {
		return err
	}
	var verdict moltenCiVerdict
	if err := moltenCiRequest(moltenCiStatusCommand, moltenCiStatusRequest(dir, from, args), &verdict); err != nil {
		return err
	}
	switch verdict.Status {
	case moltenCiStatusGreen:
	case moltenCiStatusRed:
		WshExitCode = 1
	default:
		WshExitCode = moltenCiExitNotRun
	}
	if moltenJson {
		return moltenWriteJson(verdict)
	}
	WriteStdout("%s\n", formatMoltenCiVerdict(verdict))
	for _, line := range formatMoltenCiWhere(verdict) {
		WriteStdout("%s\n", line)
	}
	return nil
}

type moltenCiStarted struct {
	Run       *moltenCiRun     `json:"run"`
	Untrusted any              `json:"untrusted"`
	Carried   *moltenCiCarried `json:"carried"`
	// Wait: a run of the same branch on the same code is in progress (#2988).
	Wait *moltenCiWait `json:"wait"`
}

type moltenCiWait struct {
	RunId string `json:"runid"`
	Sha   string `json:"sha"`
	Line  string `json:"line"`
}

// moltenCiStartWaiting starts the run; while a run of the same branch on the same code is in progress, it says so once,
// waits for that run to end, then asks again, so the new head reuses its green jobs (#2988).
func moltenCiStartWaiting(dir string, req map[string]any) (moltenCiStarted, error) {
	told := ""
	for {
		var started moltenCiStarted
		if err := moltenCiRequest(moltenCiRunCommand, req, &started); err != nil {
			return started, err
		}
		if started.Wait == nil {
			return started, nil
		}
		if started.Wait.RunId == told {
			// The run is over but still gives back its places.
			time.Sleep(moltenCiPollInterval)
		} else if !moltenJson {
			WriteStdout("  %s\n", started.Wait.Line)
		}
		told = started.Wait.RunId
		if err := moltenCiWaitRunEnd(dir, started.Wait.RunId); err != nil {
			return started, err
		}
	}
}

// moltenCiWaitRunEnd polls the project's runs until runId is no longer running (or is gone).
func moltenCiWaitRunEnd(dir string, runId string) error {
	for {
		var state struct {
			Runs []moltenCiRun `json:"runs"`
		}
		if err := moltenCiRequest(moltenCiStateCommand, map[string]any{"dir": dir}, &state); err != nil {
			return err
		}
		running := false
		for _, run := range state.Runs {
			running = running || (run.Id == runId && run.Status == moltenCiStatusRunning)
		}
		if !running {
			return nil
		}
		time.Sleep(moltenCiPollInterval)
	}
}

func moltenCiRunRun(cmd *cobra.Command, args []string) error {
	dir, from, err := moltenCiCwdCheckout()
	if err != nil {
		return err
	}
	started, err := moltenCiStartWaiting(dir, moltenCiRunRequest(dir, from, args))
	if err != nil {
		return err
	}
	if started.Carried != nil && started.Untrusted == nil {
		return moltenCiReportCarried(*started.Carried)
	}
	if started.Untrusted != nil || started.Run == nil {
		return fmt.Errorf(moltenCiUntrustedMessage, dir)
	}
	if !moltenJson {
		WriteStdout("local CI %s on %s @ %s: %s\n", started.Run.Id, formatMoltenCiTarget(*started.Run), moltenCiShort(started.Run.Sha), moltenCiJobCount(started.Run.Jobs))
	}
	told := map[string]string{}
	for {
		var state struct {
			Runs []moltenCiRun `json:"runs"`
		}
		if err := moltenCiRequest(moltenCiStateCommand, map[string]any{"dir": dir}, &state); err != nil {
			return err
		}
		var run *moltenCiRun
		for i := range state.Runs {
			if state.Runs[i].Id == started.Run.Id {
				run = &state.Runs[i]
			}
		}
		if run == nil {
			return fmt.Errorf("the local CI run %s is gone", started.Run.Id)
		}
		for _, job := range run.Jobs {
			if !moltenJson {
				if line := moltenCiJobLine(job, told[job.Name], run.Sha); line != "" {
					WriteStdout("%s\n", line)
				}
			}
			told[job.Name] = moltenCiJobTold(job)
		}
		if run.Status != moltenCiStatusRunning {
			// #2980: green only when every job is. #2988: a reused status GitHub refused leaves the commit without it, as a
			// refused carry-over does.
			if !moltenCiRunGreen(*run) || len(run.Unposted) > 0 {
				WshExitCode = 1
			}
			if moltenJson {
				return moltenWriteJson(run)
			}
			if run.Error != "" {
				WriteStdout("%s\n", run.Error)
			}
			if line := moltenCiUnpostedLine(*run); line != "" {
				WriteStdout("%s\n", line)
			}
			WriteStdout("%s\n", formatMoltenCiEnd(*run))
			return nil
		}
		time.Sleep(moltenCiPollInterval)
	}
}
