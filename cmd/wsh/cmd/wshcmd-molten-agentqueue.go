// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

// The agent queue (#2985, FR-MC-054): a session that would start more agents than `agents.available` queues the launch
// with `molten agent queue add` and goes on; MoltenTerm starts it as a background agent when this computer has room
// (pkg/molten/agentqueue). The output is English: agents read it, and read `--json` for the details.

const moltenAgentQueueTimeoutMs = 20000

// moltenAgentQueueStartTimeoutMs: start-now waits for the worktree and the terminal of the agent it starts.
const moltenAgentQueueStartTimeoutMs = 4 * 60 * 1000

var (
	moltenQueueTicket   int
	moltenQueueProvider string
	moltenQueueRoute    string
	moltenQueueBrief    string
	moltenQueueBranch   string
	moltenQueuePriority string
	moltenQueueAfter    int
	moltenQueueTitle    string
	moltenQueueTier     string
	moltenQueueProject  string
	moltenQueueYes      bool
)

var moltenAgentQueueCmd = &cobra.Command{
	Use:   "queue",
	Short: "the queue of agent launches MoltenTerm starts when this computer has room",
	Long: "The queue of agent launches MoltenTerm starts by itself when this computer has room.\n\n" +
		"When `molten resources --json` says agents.available is 0, queue the launch instead of waiting: MoltenTerm\n" +
		"opens its worktree from the project's working branch and starts the agent in the background with the brief,\n" +
		"in order of priority, then the ticket it follows (--after), then arrival, sharing the room between projects.\n" +
		"Never start a queued launch yourself: read the queue with `list --json`.",
	Args: cobra.NoArgs,
	RunE: func(cmd *cobra.Command, args []string) error { return cmd.Help() },
}

var moltenAgentQueueAddCmd = &cobra.Command{
	Use:   "add --ticket <n> --provider <agent> --route <id> --brief <file>",
	Short: "queue a launch and return at once with its id and position",
	Example: "  molten agent queue add --ticket 2985 --provider claude --route eeaef03a067f --brief brief.md --tier build\n" +
		"  molten agent queue add --ticket 2986 --provider codex --route 41c0de --brief brief.md --after 2985 --priority low",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenAgentQueueAddRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenAgentQueueListCmd = &cobra.Command{
	Use:     "list",
	Short:   "print the queue: the waiting launches in their start order, then those starting, held or just started",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenAgentQueueListRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenAgentQueueMoveCmd = &cobra.Command{
	Use:     "move <id> up|down|top|bottom",
	Short:   "move a waiting launch within its project's queue",
	Args:    cobra.ExactArgs(2),
	RunE:    moltenWrap(moltenAgentQueueMoveRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenAgentQueueRemoveCmd = &cobra.Command{
	Use:     "remove <id>",
	Short:   "remove a launch from the queue",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenWrap(moltenAgentQueueRemoveRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenAgentQueueStartNowCmd = &cobra.Command{
	Use:     "start-now <id>",
	Short:   "start a launch now, whatever its place; above the budget only with --yes-loaded (the developer's, never an agent's)",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenWrap(moltenAgentQueueStartNowRun),
	PreRunE: preRunSetupRpcClient,
}

func init() {
	add := moltenAgentQueueAddCmd.Flags()
	add.IntVar(&moltenQueueTicket, "ticket", 0, "the ticket the agent delivers")
	add.StringVar(&moltenQueueProvider, "provider", "", "the coding agent to start: claude, codex or kimi")
	add.StringVar(&moltenQueueRoute, "route", "", "the route id `sf agents route --record` printed")
	add.StringVar(&moltenQueueBrief, "brief", "", "the brief's file; MoltenTerm keeps a copy, so the file may go")
	add.StringVar(&moltenQueueBranch, "branch", "", "the branch of the agent's worktree (default: the project's feature naming with the ticket)")
	add.StringVar(&moltenQueuePriority, "priority", "", "high, normal (the default) or low")
	add.IntVar(&moltenQueueAfter, "after", 0, "a ticket whose pull request must be merged before this launch starts")
	add.StringVar(&moltenQueueTitle, "title", "", "the ticket's title (read from the ticket when not given)")
	add.StringVar(&moltenQueueTier, "tier", "", "the agent tier the route names (build, plan...): Claude Code starts as the project's sf-<tier> agent")
	add.StringVar(&moltenQueueProject, "project", "", "a folder of the project (default: this folder)")
	add.BoolVar(&moltenJson, "json", false, "print the queued launch as JSON")
	for _, name := range []string{"ticket", "provider", "route", "brief"} {
		moltenAgentQueueAddCmd.MarkFlagRequired(name)
	}
	moltenAgentQueueListCmd.Flags().BoolVar(&moltenJson, "json", false, "print the queue as JSON")
	moltenAgentQueueListCmd.Flags().StringVar(&moltenQueueProject, "project", "", "only the launches of the project of this folder")
	for _, c := range []*cobra.Command{moltenAgentQueueMoveCmd, moltenAgentQueueRemoveCmd, moltenAgentQueueStartNowCmd} {
		c.Flags().BoolVar(&moltenJson, "json", false, "print the answer as JSON")
	}
	moltenAgentQueueStartNowCmd.Flags().BoolVar(&moltenQueueYes, "yes-loaded", false, "start it even though this computer is loaded (above its budget)")
	for _, c := range []*cobra.Command{moltenAgentQueueAddCmd, moltenAgentQueueListCmd, moltenAgentQueueMoveCmd, moltenAgentQueueRemoveCmd, moltenAgentQueueStartNowCmd} {
		moltenAgentQueueCmd.AddCommand(c)
	}
	moltenAgentCmd.AddCommand(moltenAgentQueueCmd)
}

// moltenQueueAsker sends one command of the queue's route and reads its answer into out.
type moltenQueueAsker func(command string, data any, timeoutMs int, out any) error

func moltenQueueAsk(command string, data any, timeoutMs int, out any) error {
	resp, err := RpcClient.SendRpcRequest(command, data, &wshrpc.RpcOpts{Route: agentqueue.RouteId, Timeout: int64(timeoutMs)})
	if err != nil {
		return fmt.Errorf("asking MoltenTerm's agent queue: %w", err)
	}
	return utilfn.ReUnmarshal(out, resp)
}

// moltenQueueDir is the folder the project is read from: --project, else this one.
func moltenQueueDir(project string) (string, error) {
	if project == "" {
		return os.Getwd()
	}
	return filepath.Abs(project)
}

func moltenAgentQueueAddRun(cmd *cobra.Command, args []string) error {
	dir, err := moltenQueueDir(moltenQueueProject)
	if err != nil {
		return err
	}
	brief, err := readMoltenQueueBrief(moltenQueueBrief)
	if err != nil {
		return err
	}
	req := agentqueue.AddRequest{Dir: dir, Ticket: moltenQueueTicket, Title: moltenQueueTitle, Provider: moltenQueueProvider,
		Route: moltenQueueRoute, Tier: moltenQueueTier, Branch: moltenQueueBranch, Priority: moltenQueuePriority,
		After: moltenQueueAfter, Brief: brief}
	return runMoltenQueueAdd(moltenQueueAsk, req, moltenJson, WrappedStdout)
}

func readMoltenQueueBrief(path string) (string, error) {
	if path == "" {
		return "", errors.New("--brief must name the brief's file")
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("the brief %s was not found", path)
	}
	if info.Size() > agentqueue.MaxBriefBytes {
		return "", fmt.Errorf("the brief is %d bytes, more than %d", info.Size(), agentqueue.MaxBriefBytes)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func runMoltenQueueAdd(ask moltenQueueAsker, req agentqueue.AddRequest, asJson bool, out io.Writer) error {
	var answer agentqueue.AddAnswer
	if err := ask(agentqueue.AddCommand, req, moltenAgentQueueTimeoutMs, &answer); err != nil {
		return err
	}
	if asJson {
		return moltenWriteJsonTo(out, answer)
	}
	fmt.Fprintf(out, "Queued %s for #%d at position %d (%d in its project), on %s. MoltenTerm starts it when this computer has room; "+
		"read the queue with `molten agent queue list --json`, and never start it yourself.\n",
		answer.Id, answer.Launch.Ticket, answer.Position, answer.ProjectPosition, answer.Launch.Branch)
	return nil
}

func moltenAgentQueueListRun(cmd *cobra.Command, args []string) error {
	req := agentqueue.ListRequest{}
	if moltenQueueProject != "" {
		dir, err := moltenQueueDir(moltenQueueProject)
		if err != nil {
			return err
		}
		req.Dir = dir
	}
	return runMoltenQueueList(moltenQueueAsk, req, moltenJson, WrappedStdout)
}

func runMoltenQueueList(ask moltenQueueAsker, req agentqueue.ListRequest, asJson bool, out io.Writer) error {
	var snap agentqueue.Snapshot
	if err := ask(agentqueue.ListCommand, req, moltenAgentQueueTimeoutMs, &snap); err != nil {
		return err
	}
	if asJson {
		return moltenWriteJsonTo(out, snap)
	}
	for _, line := range formatMoltenQueue(snap) {
		fmt.Fprintf(out, "%s\n", line)
	}
	return nil
}

// moltenQueueWhy words why a launch waits, in English.
func moltenQueueWhy(row agentqueue.Row) string {
	switch row.Why {
	case agentqueue.WhyQueue:
		return "behind other launches"
	case agentqueue.WhyLoaded:
		return "this computer is loaded"
	case agentqueue.WhyMemory:
		return "this computer is short of memory"
	case agentqueue.WhyAgentLimit:
		return "the agents at work fill this computer's places"
	case agentqueue.WhyAfter:
		return fmt.Sprintf("waiting for #%d to be merged", row.WaitingFor)
	case agentqueue.WhyFailed:
		return fmt.Sprintf("failed to start %d times, waits for the developer: %s", row.Tries, row.Error)
	case agentqueue.WhyStarting:
		return "starting now"
	}
	if row.State == agentqueue.StateStarted {
		return "started in " + row.Worktree
	}
	return "starts at the next look"
}

// formatMoltenQueue is the queue one launch a line: the waiting ones numbered in their start order.
func formatMoltenQueue(snap agentqueue.Snapshot) []string {
	waiting := 0
	for _, row := range snap.Launches {
		if row.State == agentqueue.StateWaiting {
			waiting++
		}
	}
	head := fmt.Sprintf("Agent queue: %d waiting", waiting)
	if waiting > 0 {
		if snap.Reason != "" {
			head += ", none may start now (" + snap.Reason + ")"
		} else {
			head += fmt.Sprintf(", %d may start now", snap.Available)
		}
	}
	lines := []string{head + "."}
	for _, row := range snap.Launches {
		place := "-"
		if row.Position > 0 {
			place = fmt.Sprintf("%d.", row.Position)
		}
		ticket := fmt.Sprintf("#%d", row.Ticket)
		if row.Title != "" {
			ticket += " " + agentqueue.CleanLine(row.Title, 50)
		}
		lines = append(lines, fmt.Sprintf("%s %s %s [%s, %s, %s] %s: %s", place, row.Id, ticket, filepath.Base(row.Dir), row.Provider,
			row.Priority, row.State, moltenQueueWhy(row)))
	}
	return lines
}

func moltenAgentQueueMoveRun(cmd *cobra.Command, args []string) error {
	return runMoltenQueueMove(moltenQueueAsk, args[0], args[1], moltenJson, WrappedStdout)
}

func runMoltenQueueMove(ask moltenQueueAsker, id string, where string, asJson bool, out io.Writer) error {
	where = strings.ToLower(where)
	switch where {
	case agentqueue.MoveUp, agentqueue.MoveDown, agentqueue.MoveTop, agentqueue.MoveBottom:
	default:
		return fmt.Errorf("a launch moves up, down, top or bottom, not %q", where)
	}
	var row agentqueue.Row
	if err := ask(agentqueue.MoveCommand, agentqueue.MoveRequest{Id: id, Where: where}, moltenAgentQueueTimeoutMs, &row); err != nil {
		return err
	}
	if asJson {
		return moltenWriteJsonTo(out, row)
	}
	fmt.Fprintf(out, "%s (#%d) is at position %d (%d in its project), priority %s.\n", row.Id, row.Ticket, row.Position, row.ProjectPosition, row.Priority)
	return nil
}

func moltenAgentQueueRemoveRun(cmd *cobra.Command, args []string) error {
	return runMoltenQueueRemove(moltenQueueAsk, args[0], moltenJson, WrappedStdout)
}

func runMoltenQueueRemove(ask moltenQueueAsker, id string, asJson bool, out io.Writer) error {
	var row agentqueue.Row
	if err := ask(agentqueue.RemoveCommand, agentqueue.IdRequest{Id: id}, moltenAgentQueueTimeoutMs, &row); err != nil {
		return err
	}
	if asJson {
		return moltenWriteJsonTo(out, row)
	}
	fmt.Fprintf(out, "Removed %s (#%d) from the queue.\n", row.Id, row.Ticket)
	return nil
}

func moltenAgentQueueStartNowRun(cmd *cobra.Command, args []string) error {
	return runMoltenQueueStartNow(moltenQueueAsk, args[0], moltenQueueYes, moltenJson, WrappedStdout)
}

func runMoltenQueueStartNow(ask moltenQueueAsker, id string, confirmed bool, asJson bool, out io.Writer) error {
	var answer agentqueue.StartNowAnswer
	if err := ask(agentqueue.StartNowCommand, agentqueue.StartNowRequest{Id: id, Confirmed: confirmed}, moltenAgentQueueStartTimeoutMs, &answer); err != nil {
		return err
	}
	if asJson {
		if err := moltenWriteJsonTo(out, answer); err != nil {
			return err
		}
	}
	switch answer.Status {
	case agentqueue.StartNowStarted:
		if !asJson && answer.Launch != nil {
			fmt.Fprintf(out, "Started %s (#%d): %s works in %s.\n", answer.Launch.Id, answer.Launch.Ticket, answer.Launch.AgentName, answer.Launch.Worktree)
		}
		return nil
	case agentqueue.StartNowConfirm:
		return fmt.Errorf("not started: %s; run it again with --yes-loaded to start it anyway", answer.Message)
	}
	return fmt.Errorf("not started: %s", answer.Message)
}
