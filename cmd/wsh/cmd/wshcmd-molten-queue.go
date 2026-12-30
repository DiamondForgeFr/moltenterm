// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten/scheduler"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

// The queue manager (#2986, FR-MC-055): `molten queue` reads the one order in which MoltenTerm starts what waits for this
// computer's room (agent launches and heavy runs), explains it and works a list of priorities out. Setting the priorities and
// placing a task are the developer's, from MoltenTerm's window: this command has no verb that writes them. The output is
// English: agents read it, and read `--json` for the details.

const (
	// moltenScheduleDraftTimeoutMs: draft asks GitHub for the open milestones (bounded at 20 s by wavesrv).
	moltenScheduleDraftTimeoutMs = 60000
	moltenScheduleTimeoutMs      = 20000
	// moltenSchedulePrioritiesMaxBytes bounds the file `propose` reads: twenty entries are a few kilobytes.
	moltenSchedulePrioritiesMaxBytes = 256 << 10
)

var (
	moltenScheduleProject string
	moltenScheduleFile    string
	moltenScheduleQuiet   bool
)

var moltenScheduleCmd = &cobra.Command{
	Use:   "queue",
	Short: "the order MoltenTerm starts what waits for this computer's room, from the developer's priorities",
	Long: "MoltenTerm orders everything that waits for this computer's room, the agent launches of `molten agent queue` and the\n" +
		"heavy runs of `molten slot run`, with one rule: the developer's own runs first, then the developer's priorities (a\n" +
		"ticket, a milestone or a project, in order, with an optional share of the starts), work that finishes before a new\n" +
		"agent, the projects taking turns, then arrival. Without priorities the order is what it was before them. What runs is\n" +
		"never stopped.\n\n" +
		"Read the queue with `list`, say why a task is where it is with `explain`, and work a list out with `propose` or `draft`\n" +
		"to show the developer: nothing here writes the priorities, the developer sets them in the Agents panel.",
	Args: cobra.NoArgs,
	RunE: func(cmd *cobra.Command, args []string) error { return cmd.Help() },
}

var moltenScheduleListCmd = &cobra.Command{
	Use:     "list",
	Short:   "print what waits and what runs, in the order it starts, with why and when",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenScheduleListRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenSchedulePrioritiesCmd = &cobra.Command{
	Use:     "priorities",
	Short:   "print the developer's priorities",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenSchedulePrioritiesRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenScheduleExplainCmd = &cobra.Command{
	Use:   "explain <id|#ticket>",
	Short: "say why a task is where it is: its priority, its share, the gate, what it waits for, when it starts",
	Example: "  molten queue explain #2986\n" +
		"  molten queue explain 2986 --project /path/to/project",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenWrap(moltenScheduleExplainRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenScheduleProposeCmd = &cobra.Command{
	Use:   "propose --file <priorities.json>",
	Short: "work a list of priorities out against what waits now and print the tasks that would move; writes nothing",
	Long: "Work a list of priorities out and show its effect, written nowhere: the file holds a priorities' JSON as\n" +
		"`molten queue priorities --json` prints it (entries of kind project, milestone or ticket, each with a dir, and an\n" +
		"optional share in percent). The result is put before the developer, who sees what would move in the Agents panel and\n" +
		"confirms or cancels it in the window: nothing here writes the priorities. --quiet works it out and shows it to no one.",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenScheduleProposeRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenScheduleDraftCmd = &cobra.Command{
	Use:     "draft",
	Short:   "a first list of priorities from what waits and the milestones due, worked out like a proposal; writes nothing",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenScheduleDraftRun),
	PreRunE: preRunSetupRpcClient,
}

// set and pin are the developer's, from the window only (the route admits no terminal): the commands say so and exit 1,
// without asking wavesrv.
var moltenScheduleSetCmd = &cobra.Command{
	Use:   "set",
	Short: "not from a terminal: the developer sets the priorities in MoltenTerm's Agents panel",
	Args:  cobra.ArbitraryArgs,
	RunE:  moltenWrap(moltenScheduleSetRun),
}

var moltenSchedulePinCmd = &cobra.Command{
	Use:   "pin",
	Short: "not from a terminal: the developer places a task by hand in MoltenTerm's Agents panel",
	Args:  cobra.ArbitraryArgs,
	RunE:  moltenWrap(moltenSchedulePinRun),
}

func init() {
	for _, c := range []*cobra.Command{moltenScheduleListCmd, moltenSchedulePrioritiesCmd, moltenScheduleExplainCmd, moltenScheduleProposeCmd, moltenScheduleDraftCmd} {
		c.Flags().BoolVar(&moltenJson, "json", false, "print the answer as JSON")
	}
	moltenScheduleListCmd.Flags().StringVar(&moltenScheduleProject, "project", "", "only the tasks of the project of this folder")
	moltenScheduleExplainCmd.Flags().StringVar(&moltenScheduleProject, "project", "", "the project of this folder, when several have the ticket")
	moltenScheduleProposeCmd.Flags().StringVar(&moltenScheduleFile, "file", "", "the priorities' JSON file to work out")
	moltenScheduleProposeCmd.MarkFlagRequired("file")
	moltenScheduleProposeCmd.Flags().BoolVar(&moltenScheduleQuiet, "quiet", false, "work it out without putting it before the developer")
	moltenScheduleSetCmd.DisableFlagParsing = true
	moltenSchedulePinCmd.DisableFlagParsing = true
	for _, c := range []*cobra.Command{moltenScheduleListCmd, moltenSchedulePrioritiesCmd, moltenScheduleExplainCmd, moltenScheduleProposeCmd,
		moltenScheduleDraftCmd, moltenScheduleSetCmd, moltenSchedulePinCmd} {
		moltenScheduleCmd.AddCommand(c)
	}
	moltenCmd.AddCommand(moltenScheduleCmd)
}

// moltenScheduleAsker sends one command of the queue manager's route and reads its answer into out.
type moltenScheduleAsker func(command string, data any, timeoutMs int, out any) error

func moltenScheduleAsk(command string, data any, timeoutMs int, out any) error {
	resp, err := RpcClient.SendRpcRequest(command, data, &wshrpc.RpcOpts{Route: scheduler.RouteId, Timeout: int64(timeoutMs)})
	if err != nil {
		return fmt.Errorf("asking MoltenTerm's queue manager: %w", err)
	}
	return utilfn.ReUnmarshal(out, resp)
}

func moltenScheduleListRun(cmd *cobra.Command, args []string) error {
	req := scheduler.ListRequest{}
	if moltenScheduleProject != "" {
		dir, err := filepath.Abs(moltenScheduleProject)
		if err != nil {
			return err
		}
		req.Dir = dir
	}
	return runMoltenScheduleList(moltenScheduleAsk, req, moltenJson, WrappedStdout)
}

func runMoltenScheduleList(ask moltenScheduleAsker, req scheduler.ListRequest, asJson bool, out io.Writer) error {
	var snap scheduler.Snapshot
	if err := ask(scheduler.ListCommand, req, moltenScheduleTimeoutMs, &snap); err != nil {
		return err
	}
	if asJson {
		return moltenWriteJsonTo(out, snap)
	}
	for _, line := range formatMoltenSchedule(snap) {
		fmt.Fprintf(out, "%s\n", line)
	}
	return nil
}

func moltenSchedulePrioritiesRun(cmd *cobra.Command, args []string) error {
	return runMoltenSchedulePriorities(moltenScheduleAsk, moltenJson, WrappedStdout)
}

func runMoltenSchedulePriorities(ask moltenScheduleAsker, asJson bool, out io.Writer) error {
	var prio scheduler.Priorities
	if err := ask(scheduler.PrioritiesCommand, nil, moltenScheduleTimeoutMs, &prio); err != nil {
		return err
	}
	if asJson {
		return moltenWriteJsonTo(out, prio)
	}
	for _, line := range formatMoltenPriorities(prio) {
		fmt.Fprintf(out, "%s\n", line)
	}
	return nil
}

func moltenScheduleExplainRun(cmd *cobra.Command, args []string) error {
	req, err := moltenScheduleExplainRequest(args[0], moltenScheduleProject)
	if err != nil {
		return err
	}
	return runMoltenScheduleExplain(moltenScheduleAsk, req, moltenJson, WrappedStdout)
}

// moltenScheduleExplainRequest reads the argument as a ticket ("#2986" or "2986") or as a task's id.
func moltenScheduleExplainRequest(arg string, project string) (scheduler.ExplainRequest, error) {
	req := scheduler.ExplainRequest{}
	if project != "" {
		dir, err := filepath.Abs(project)
		if err != nil {
			return req, err
		}
		req.Dir = dir
	}
	number := strings.TrimPrefix(arg, "#")
	if n, err := strconv.Atoi(number); err == nil && n > 0 {
		req.Ticket = n
		return req, nil
	}
	if strings.TrimSpace(arg) == "" {
		return req, errors.New("name a task by its id or by its ticket number")
	}
	req.Id = arg
	return req, nil
}

func runMoltenScheduleExplain(ask moltenScheduleAsker, req scheduler.ExplainRequest, asJson bool, out io.Writer) error {
	var explanation scheduler.Explanation
	if err := ask(scheduler.ExplainCommand, req, moltenScheduleTimeoutMs, &explanation); err != nil {
		return err
	}
	if asJson {
		return moltenWriteJsonTo(out, explanation)
	}
	for _, line := range explanation.Words {
		fmt.Fprintf(out, "%s\n", line)
	}
	return nil
}

func moltenScheduleProposeRun(cmd *cobra.Command, args []string) error {
	prio, err := readMoltenSchedulePriorities(moltenScheduleFile)
	if err != nil {
		return err
	}
	return runMoltenSchedulePropose(moltenScheduleAsk, prio, !moltenScheduleQuiet, moltenJson, WrappedStdout)
}

func readMoltenSchedulePriorities(path string) (scheduler.Priorities, error) {
	var prio scheduler.Priorities
	if path == "" {
		return prio, errors.New("--file must name the priorities' JSON file")
	}
	info, err := os.Stat(path)
	if err != nil {
		return prio, fmt.Errorf("the file %s was not found", path)
	}
	if info.Size() > moltenSchedulePrioritiesMaxBytes {
		return prio, fmt.Errorf("the file is %d bytes, more than %d", info.Size(), moltenSchedulePrioritiesMaxBytes)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return prio, err
	}
	if err := json.Unmarshal(data, &prio); err != nil {
		return prio, fmt.Errorf("the file %s is not a priorities' JSON: %v", path, err)
	}
	return prio, nil
}

func runMoltenSchedulePropose(ask moltenScheduleAsker, prio scheduler.Priorities, show bool, asJson bool, out io.Writer) error {
	var proposal scheduler.Proposal
	if err := ask(scheduler.ProposeCommand, scheduler.ProposeRequest{Priorities: prio, Show: show}, moltenScheduleTimeoutMs, &proposal); err != nil {
		return err
	}
	if err := printMoltenScheduleProposal("Proposal", proposal, asJson, out); err != nil {
		return err
	}
	if show && !asJson {
		fmt.Fprintf(out, "It is before the developer now, with what would move: they confirm or cancel it in MoltenTerm's window.\n")
	}
	return nil
}

func moltenScheduleDraftRun(cmd *cobra.Command, args []string) error {
	return runMoltenScheduleDraft(moltenScheduleAsk, moltenJson, WrappedStdout)
}

func runMoltenScheduleDraft(ask moltenScheduleAsker, asJson bool, out io.Writer) error {
	var proposal scheduler.Proposal
	if err := ask(scheduler.DraftCommand, nil, moltenScheduleDraftTimeoutMs, &proposal); err != nil {
		return err
	}
	return printMoltenScheduleProposal("Draft", proposal, asJson, out)
}

func printMoltenScheduleProposal(title string, proposal scheduler.Proposal, asJson bool, out io.Writer) error {
	if asJson {
		return moltenWriteJsonTo(out, proposal)
	}
	for _, line := range formatMoltenProposal(title, proposal) {
		fmt.Fprintf(out, "%s\n", line)
	}
	return nil
}

func moltenScheduleSetRun(cmd *cobra.Command, args []string) error {
	return errors.New(scheduler.SetRefusal)
}

func moltenSchedulePinRun(cmd *cobra.Command, args []string) error {
	return errors.New(scheduler.PinRefusal)
}

func moltenScheduleTaskName(kind string, ticket int, dir string) string {
	name := kind
	if kind == scheduler.KindAgent {
		name = "agent launch"
	}
	if ticket > 0 {
		name += fmt.Sprintf(" #%d", ticket)
	}
	if dir != "" {
		name += " [" + filepath.Base(dir) + "]"
	}
	return name
}

// moltenScheduleWait words what a task waits for besides its turn.
func moltenScheduleWait(row scheduler.Row) string {
	switch row.Wait {
	case "":
		return ""
	case "loaded":
		return "this computer is loaded"
	case "memory":
		return "this computer is short of memory"
	case "agentlimit":
		return "the agents at work fill this computer's places"
	case "after":
		return fmt.Sprintf("waiting for #%d to be merged", row.WaitingFor)
	case "ticket":
		return "its ticket is not known yet to be an open issue of the project's repository"
	case "retry":
		return "its last start failed, tried again later"
	case "finishing":
		return "a heavy run that finishes work waits for a place first"
	}
	return row.Wait
}

func moltenSchedulePlural(n int, one string, other string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", one)
	}
	return fmt.Sprintf("%d %s", n, other)
}

func moltenScheduleEta(ms int64) string {
	switch {
	case ms < 0:
		return "start unknown"
	case ms == 0:
		return "starts at the next look"
	}
	minutes := max((ms+59999)/60000, 1)
	return fmt.Sprintf("expected in about %d min", minutes)
}

// formatMoltenSchedule is the queue as lines: the room, what runs, then what waits in the order it starts.
func formatMoltenSchedule(snap scheduler.Snapshot) []string {
	head := fmt.Sprintf("Queue: %d waiting, %d running.", len(snap.Waiting), len(snap.Running))
	if snap.Priorities.Empty() {
		head += " No priorities are set: the order is the one MoltenTerm had before them."
	} else if len(snap.Priorities.Entries) == 1 {
		head += " 1 priority is set."
	} else {
		head += fmt.Sprintf(" %d priorities are set.", len(snap.Priorities.Entries))
	}
	lines := []string{head}
	lines = append(lines, fmt.Sprintf("Heavy work: %d of %d places in use. Agents: %d of %d at work, %d may start now.",
		snap.Room.Slots.InUse, snap.Room.Slots.Max, snap.Room.Agents.Working, snap.Room.Agents.Max, snap.Room.Agents.Available))
	for _, row := range snap.Running {
		who := row.Agent
		if who == "" {
			who = "a terminal"
		}
		if row.Small {
			who += ", a small run beside the places"
		}
		lines = append(lines, fmt.Sprintf("running %s %s (%s)", row.Id, moltenScheduleTaskName(row.Kind, row.Ticket, row.Dir), who))
	}
	for _, row := range snap.Waiting {
		line := fmt.Sprintf("%d. %s %s: %s, %s", row.Position, row.Id, moltenScheduleTaskName(row.Kind, row.Ticket, row.Dir), moltenScheduleWhere(row),
			moltenScheduleEta(row.EtaMs))
		if wait := moltenScheduleWait(row); wait != "" {
			line += "; " + wait
		}
		lines = append(lines, line)
	}
	for _, row := range snap.Yours {
		lines = append(lines, fmt.Sprintf("waits for the developer: %s %s failed to start %d times: %s", row.Id, moltenScheduleTaskName(row.Kind, row.Ticket, row.Dir),
			row.Tries, row.Error))
	}
	return lines
}

func moltenScheduleWhere(row scheduler.Row) string {
	switch {
	case row.Developer:
		return "the developer's own run, ahead of everything"
	case row.By == scheduler.ByRest:
		return "in the rest"
	}
	return fmt.Sprintf("priority %d (%s)", row.Class+1, row.ClassLabel)
}

func formatMoltenPriorities(prio scheduler.Priorities) []string {
	if prio.Empty() {
		return []string{"No priorities are set: the order is the one MoltenTerm had before them."}
	}
	lines := []string{fmt.Sprintf("%s, in order; the rest (what none names) comes last:", moltenSchedulePlural(len(prio.Entries), "priority", "priorities"))}
	for i, e := range prio.Entries {
		line := fmt.Sprintf("%d. %s", i+1, e.Label())
		if e.Share > 0 {
			line += fmt.Sprintf(" (%d %% of the starts)", e.Share)
		}
		lines = append(lines, line)
	}
	return lines
}

func formatMoltenProposal(title string, p scheduler.Proposal) []string {
	lines := []string{fmt.Sprintf("%s: %s, %s would move. Nothing was written; the developer confirms it in the Agents panel.",
		title, moltenSchedulePlural(len(p.Priorities.Entries), "priority", "priorities"), moltenSchedulePlural(len(p.Moves), "task", "tasks"))}
	lines = append(lines, formatMoltenPriorities(p.Priorities)...)
	for _, m := range p.Moves {
		lines = append(lines, fmt.Sprintf("%s %s: place %d to %d (%s)", m.Id, moltenScheduleTaskName(m.Kind, m.Ticket, m.Dir), m.From, m.To, m.ClassLabel))
	}
	return lines
}
