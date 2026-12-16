// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten/gitwatch"
)

// `molten ci cancel` (#2989): stops a local CI run by hand and frees its heavy-work slot. wavesrv cancels a run whose
// branch moved on by itself; this is for the others.

// How long the command waits for the cancelled run to let go of its processes and its slot before it answers anyway.
const moltenCiCancelWait = time.Minute

var moltenCiCancelCmd = &cobra.Command{
	Use:     "cancel [branch|run-id]",
	Short:   "cancel the local CI run on a branch (default: the one checked out in this folder's worktree) or with this id, and free its heavy-work slot (exit 0 cancelled, 1 nothing to cancel)",
	Args:    cobra.MaximumNArgs(1),
	RunE:    moltenWrap(moltenCiCancelRun),
	PreRunE: preRunSetupRpcClient,
}

func init() {
	moltenCiCancelCmd.Flags().BoolVar(&moltenJson, "json", false, "print the cancelled run as JSON")
	moltenCiCmd.AddCommand(moltenCiCancelCmd)
}

type moltenCiStateAnswer struct {
	Runs    []moltenCiRun `json:"runs"`
	Running string        `json:"running,omitempty"`
}

// moltenCiCancelTarget is the project's running run when target names it, by its id, its branch or a branch at its commit;
// nil when it names none.
func moltenCiCancelTarget(state moltenCiStateAnswer, target string) *moltenCiRun {
	if state.Running == "" || target == "" {
		return nil
	}
	for i := range state.Runs {
		run := &state.Runs[i]
		if run.Id != state.Running || run.Status != moltenCiStatusRunning {
			continue
		}
		if run.Id == target || run.Branch == target || slices.Contains(run.Heads, target) {
			return run
		}
	}
	return nil
}

// formatMoltenCiCancelled says what a cancel stopped: the jobs that ran, those that waited their turn.
func formatMoltenCiCancelled(before moltenCiRun, after moltenCiRun) string {
	var stopped, dropped []string
	for _, job := range before.Jobs {
		switch job.Status {
		case moltenCiStatusRunning:
			stopped = append(stopped, job.Name)
		case "queued":
			dropped = append(dropped, job.Name)
		}
	}
	head := fmt.Sprintf("local CI %s on %s @ %s", before.Id, formatMoltenCiTarget(before), moltenCiShort(before.Sha))
	if after.Status == moltenCiStatusRunning {
		return head + ": cancel asked, its processes are still stopping"
	}
	var parts []string
	if len(stopped) > 0 {
		parts = append(parts, "stopped "+strings.Join(stopped, ", "))
	}
	if len(dropped) > 0 {
		parts = append(parts, "dropped the queued "+strings.Join(dropped, ", "))
	}
	if len(parts) == 0 {
		parts = append(parts, "no job had started")
	}
	reason := after.Reason
	if reason == "" {
		reason = after.Status
	}
	return fmt.Sprintf("%s %s: %s; its heavy-work slot is free", head, reason, strings.Join(parts, "; "))
}

// formatMoltenCiEnd is the last line of `molten ci run`: the run's state, and why a cancelled one was cancelled.
func formatMoltenCiEnd(run moltenCiRun) string {
	if run.Status == moltenCiStatusCancelled && run.Reason != "" {
		return "local CI " + run.Reason
	}
	return "local CI " + run.Status
}

func moltenCiReadState(dir string) (moltenCiStateAnswer, error) {
	var state moltenCiStateAnswer
	err := moltenCiRequest(moltenCiStateCommand, map[string]any{"dir": dir}, &state)
	return state, err
}

// moltenCiWaitOver waits until the run no longer runs, and returns it as it ended (as it last was, past the wait).
func moltenCiWaitOver(dir string, run moltenCiRun) moltenCiRun {
	deadline := time.Now().Add(moltenCiCancelWait)
	for {
		state, err := moltenCiReadState(dir)
		if err != nil {
			return run
		}
		for _, r := range state.Runs {
			if r.Id == run.Id {
				run = r
			}
		}
		if run.Status != moltenCiStatusRunning || time.Now().After(deadline) {
			return run
		}
		time.Sleep(moltenCiPollInterval / 4)
	}
}

func moltenCiCancelRun(cmd *cobra.Command, args []string) error {
	dir, from, err := moltenCiCwdCheckout()
	if err != nil {
		return err
	}
	target := ""
	if len(args) == 1 {
		target = args[0]
	} else if dirs, err := gitwatch.ReadDirs(from); err == nil {
		target = gitwatch.HeadBranch(dirs.GitDir)
	}
	if target == "" {
		return fmt.Errorf("this folder's worktree has no branch checked out: name the branch or the run id to cancel")
	}
	state, err := moltenCiReadState(dir)
	if err != nil {
		return err
	}
	run := moltenCiCancelTarget(state, target)
	if run == nil {
		WshExitCode = 1
		WriteStdout("no local CI run of %s to cancel\n", target)
		return nil
	}
	if err := moltenCiRequest(moltenCiCancelCommand, map[string]any{"dir": dir, "runid": run.Id}, &struct{}{}); err != nil {
		if strings.Contains(err.Error(), "not running") {
			WshExitCode = 1
			WriteStdout("no local CI run of %s to cancel: %s ended first\n", target, run.Id)
			return nil
		}
		return err
	}
	after := moltenCiWaitOver(dir, *run)
	if moltenJson {
		return moltenWriteJson(after)
	}
	WriteStdout("%s\n", formatMoltenCiCancelled(*run, after))
	return nil
}
