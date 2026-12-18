// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoice"
	"github.com/wavetermdev/waveterm/pkg/molten/release"
	"github.com/wavetermdev/waveterm/pkg/molten/versions"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
	"golang.org/x/term"
)

const moltenCodingAgentTimeoutMs = 5000

// `molten release` (FR-REL-002, DS-REL-002): the generic commands a project's release.rc and release.public steps call
// (.molten/project.json), so that Mission Control, or a terminal, cuts a release of any standalone app. They need no
// MoltenTerm session: only git, and gh for a project on GitHub.

var moltenReleaseRc bool
var moltenReleasePublic bool
var moltenReleaseVersion string
var moltenReleaseWorkflows []string
var moltenReleaseDryRun bool
var moltenReleasePromoteTag string
var moltenReleaseNotesPlain bool
var moltenReleaseNotesCheck bool
var moltenReleaseNotesTranslate bool
var moltenReleaseNotesNoReview bool
var moltenReleaseRef string
var moltenReleaseRehearseWorkflow string
var moltenReleaseFields []string
var moltenReleaseDownload string
var moltenReleaseDispatchRef string
var moltenReleaseDispatchFields []string
var moltenReleasePr bool
var moltenReleaseMergeMethod string
var moltenReleaseRcBranch bool
var moltenReleaseSyncMerge bool
var moltenReleaseTicket int
var moltenReleaseFreezeAt string
var moltenReleaseFreezeNoMilestone bool
var moltenReleaseFreezeAllowOpen bool
var moltenReleaseCarryTo string

var moltenReleaseCmd = &cobra.Command{
	Use:   "release",
	Short: "cut a release of this project from its .molten/project.json",
}

var moltenReleasePlanCmd = &cobra.Command{
	Use:   "plan",
	Short: "the next release candidate and public release, with the milestone each ships and its open issues",
	Args:  cobra.NoArgs,
	RunE:  moltenWrap(moltenReleasePlanRun),
}

var moltenReleasePromoteCmd = &cobra.Command{
	Use:   "promote",
	Short: "bring the trunk onto the release branch once its CI is green (fast-forward or merge commit)",
	Args:  cobra.NoArgs,
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().Promote(context.Background(), release.PromoteOptions{Workflows: moltenReleaseWorkflows, DryRun: moltenReleaseDryRun, Tag: moltenReleasePromoteTag})
	}),
}

var moltenReleasePrepareCmd = &cobra.Command{
	Use:   "prepare <tag>",
	Short: "bump the version and draft the notes of a release in the release worktree, without committing",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		if moltenReleasePr {
			return moltenReleaseEnv().PreparePr(context.Background(), args[0])
		}
		return moltenReleaseEnv().Prepare(context.Background(), args[0])
	}),
}

var moltenReleaseReadyCmd = &cobra.Command{
	Use:   "ready <tag>",
	Short: "check, before anything is written, that the cut of a release can go through (the release ticket is created when the milestone holds none)",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().Ready(context.Background(), args[0], moltenReleasePr)
	}),
}

var moltenReleaseReconcileCmd = &cobra.Command{
	Use:   "reconcile <tag>",
	Short: "once, merge the release branch into the prepared RC branch with -s ours (refused if it holds a commit the trunk lacks)",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().Reconcile(context.Background(), args[0])
	}),
}

var moltenReleaseOpenPrCmd = &cobra.Command{
	Use:   "open-pr <tag>",
	Short: "commit the prepared release on its RC branch, push it and open its pull request to the release branch",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().OpenPr(context.Background(), args[0])
	}),
}

var moltenReleaseMergePrCmd = &cobra.Command{
	Use:   "merge-pr <tag>",
	Short: "merge the release's pull request once its required checks are green",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().MergePr(context.Background(), args[0], release.MergePrOptions{Method: moltenReleaseMergeMethod})
	}),
}

var moltenReleaseTagCmd = &cobra.Command{
	Use:   "tag <tag>",
	Short: "tag the commit the merged pull request left on the release branch and push the tag",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		if moltenReleaseRcBranch {
			return moltenReleaseEnv().TagRcBranch(context.Background(), args[0])
		}
		return moltenReleaseEnv().Tag(context.Background(), args[0])
	}),
}

var moltenReleaseNotesCmd = &cobra.Command{
	Use:   "notes <tag>",
	Short: "rewrite the notes of a prepared release with the project's coding agent (or from the commit subjects), in every language the project declares, or audit them",
	Args:  cobra.ExactArgs(1),
	RunE:  moltenWrap(moltenReleaseNotesRun),
}

var moltenReleaseFinalizeCmd = &cobra.Command{
	Use:   "finalize <tag>",
	Short: "commit the prepared release, tag it and push both atomically",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().Finalize(context.Background(), args[0])
	}),
}

var moltenReleaseSyncBackCmd = &cobra.Command{
	Use:   "sync-back <tag>",
	Short: "carry the release commit back to the trunk by pull request",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		if moltenReleaseSyncMerge {
			return moltenReleaseEnv().SyncBackMerge(context.Background(), args[0])
		}
		return moltenReleaseEnv().SyncBack(context.Background(), args[0])
	}),
}

var moltenReleaseCloseMilestoneCmd = &cobra.Command{
	Use:   "close-milestone <tag>",
	Short: "close the milestone of a published public release (its open issues are listed, never blocking)",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().CloseMilestone(context.Background(), args[0])
	}),
}

var moltenReleaseRehearseCmd = &cobra.Command{
	Use:   "rehearse",
	Short: "build the release files from a branch without a tag, through the release workflow, and publish nothing",
	Args:  cobra.NoArgs,
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().Rehearse(context.Background(), release.RehearseOptions{
			Workflow: moltenReleaseRehearseWorkflow,
			Ref:      moltenReleaseRef,
			Fields:   moltenReleaseFields,
			Download: moltenReleaseDownload,
		})
	}),
}

var moltenReleaseDispatchCmd = &cobra.Command{
	Use:   "dispatch <workflow>",
	Short: "start a GitHub workflow by workflow_dispatch and follow its run to the end, environment approvals included",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().Dispatch(context.Background(), release.DispatchOptions{
			Workflow: args[0],
			Ref:      moltenReleaseDispatchRef,
			Fields:   moltenReleaseDispatchFields,
		})
	}),
}

var moltenReleaseFreezeCmd = &cobra.Command{
	Use:   "freeze <version>",
	Short: "cut the release line of a milestone (rc-X.Y.Z by the project's release branch naming) from one commit and push it to origin",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().Freeze(context.Background(), args[0], release.FreezeOptions{
			At:          moltenReleaseFreezeAt,
			NoMilestone: moltenReleaseFreezeNoMilestone,
			AllowOpen:   moltenReleaseFreezeAllowOpen,
		})
	}),
}

var moltenReleaseUnfreezeCmd = &cobra.Command{
	Use:   "unfreeze <version>",
	Short: "abandon the release line of a version: delete it on origin once every commit of it is on the trunk (the tags cut on it stay)",
	Args:  cobra.ExactArgs(1),
	RunE: moltenWrap(func(cmd *cobra.Command, args []string) error {
		return moltenReleaseEnv().Unfreeze(context.Background(), args[0])
	}),
}

var moltenReleaseLineCmd = &cobra.Command{
	Use:   "line",
	Short: "where a ticket is built from and where its pull request goes (--ticket N), or the open release line against the trunk",
	Long: "With --ticket N: the branch a worktree for the ticket is cut from and the branch its pull request targets. A ticket whose milestone is the frozen version\n" +
		"is built from the release line (rc-X.Y.Z) and its pull request targets the line; any other ticket is built from the trunk. Use it until the project's\n" +
		"workflow knows release lines, in place of the base and target the workflow names.\n" +
		"Without --ticket: the open release line, its changes the trunk has no equivalent of (not on develop yet) and the tickets of its milestone offered to it.",
	Args: cobra.NoArgs,
	RunE: moltenWrap(moltenReleaseLineRun),
}

var moltenReleaseCarryCmd = &cobra.Command{
	Use:   "carry [<pr|commit>]",
	Short: "carry a fix between the release line and the trunk by a pull request of its own (cherry-pick, never forced)",
	Long: "A merged pull request into the release line (123, #123 or its URL) or a commit pushed to the line is carried to the trunk; one of the trunk's is carried to\n" +
		"the line. The change is cherry-picked (-x) onto fix/{N}-carry-to-<target> cut from the target, in a worktree of its own, and its pull request is opened\n" +
		"into the target; run again, it updates the open one. A change the target holds already opens nothing. A conflict opens nothing and names the files.\n" +
		"With --ticket N and --to, carries every commit of that ticket the target lacks (the offer \"Carry to the line\").",
	Args: cobra.MaximumNArgs(1),
	RunE: moltenWrap(moltenReleaseCarryRun),
}

func moltenReleaseLineRun(cmd *cobra.Command, args []string) error {
	env := moltenReleaseEnv()
	ctx := context.Background()
	if moltenReleaseTicket > 0 {
		base, err := env.TicketBase(ctx, moltenReleaseTicket)
		if err != nil {
			return err
		}
		if moltenJson {
			return moltenWriteJson(base)
		}
		WriteStdout("base %s\ntarget %s\n%s\n", base.Base, base.Target, base.Reason)
		return nil
	}
	report, err := env.LineReport(ctx)
	if err != nil {
		return err
	}
	if moltenJson {
		return moltenWriteJson(report)
	}
	if report == nil {
		WriteStdout("No release line is open.\n")
		return nil
	}
	WriteStdout("%s", report.Format())
	return nil
}

func moltenReleaseCarryRun(cmd *cobra.Command, args []string) error {
	env := moltenReleaseEnv()
	if moltenJson {
		env.Out = nil
	}
	ref := ""
	if len(args) == 1 {
		ref = args[0]
	}
	result, err := env.Carry(context.Background(), ref, release.CarryOptions{To: moltenReleaseCarryTo})
	if err != nil {
		return err
	}
	if moltenJson {
		return moltenWriteJson(result)
	}
	return nil
}

func init() {
	moltenReleaseLineCmd.Flags().BoolVar(&moltenJson, "json", false, "print the result as JSON")
	moltenReleaseCarryCmd.Flags().BoolVar(&moltenJson, "json", false, "print the result as JSON")
	moltenReleaseCarryCmd.Flags().StringVar(&moltenReleaseCarryTo, "to", "", "the side to carry to: the trunk or the release line (default: the other side of the pull request or the commit)")
	moltenReleaseFreezeCmd.Flags().StringVar(&moltenReleaseFreezeAt, "at", "", "cut the line at this commit of the trunk (default: the commit the installed gold was built from, else the trunk's head; a patch version: the last public release of its X.Y)")
	moltenReleaseFreezeCmd.Flags().BoolVar(&moltenReleaseFreezeNoMilestone, "no-milestone", false, "freeze a version that has no open milestone")
	moltenReleaseFreezeCmd.Flags().BoolVar(&moltenReleaseFreezeAllowOpen, "allow-open", false, "freeze the milestone although it still holds open issues, which block the freeze otherwise")
	moltenReleaseDispatchCmd.Flags().StringVar(&moltenReleaseDispatchRef, "ref", "", "the branch or tag to run it on (default: the trunk)")
	moltenReleaseDispatchCmd.Flags().StringArrayVarP(&moltenReleaseDispatchFields, "field", "f", nil, "an input of the workflow, key=value (repeatable)")
	moltenReleasePlanCmd.Flags().BoolVar(&moltenReleaseRc, "rc", false, "only the release candidate")
	moltenReleasePlanCmd.Flags().BoolVar(&moltenReleasePublic, "public", false, "only the public release")
	moltenReleasePlanCmd.Flags().StringVar(&moltenReleaseVersion, "version", "", "the public version to release instead of the computed one (X.Y.Z)")
	moltenReleasePlanCmd.Flags().BoolVar(&moltenJson, "json", false, "print the result as JSON")
	moltenReleasePromoteCmd.Flags().StringArrayVar(&moltenReleaseWorkflows, "workflow", nil, "a GitHub workflow that must be green on the trunk's commit (repeatable)")
	moltenReleasePromoteCmd.Flags().BoolVar(&moltenReleaseDryRun, "dry-run", false, "check everything, push nothing and start no workflow")
	moltenReleasePromoteCmd.Flags().StringVar(&moltenReleasePromoteTag, "tag", "", "the tag the promotion is for: a version frozen on its release line promotes the line, never the trunk (the pipeline passes --tag {tag})")
	moltenReleaseNotesCmd.Flags().BoolVar(&moltenReleaseNotesPlain, "plain", false, "write the public notes from the commit subjects, without the agent")
	moltenReleaseNotesCmd.Flags().BoolVar(&moltenReleaseNotesCheck, "check", false, "only audit the notes of every language as they are, as finalize does")
	moltenReleaseNotesCmd.Flags().BoolVar(&moltenReleaseNotesTranslate, "translate", false, "keep the English notes as they are and translate them again into the other languages (versions.notelanguages)")
	moltenReleaseNotesCmd.Flags().BoolVar(&moltenReleaseNotesNoReview, "no-review", false, "never ask to accept, edit or redo, even in a terminal")
	moltenReleaseRehearseCmd.Flags().StringVar(&moltenReleaseRehearseWorkflow, "workflow", "", "the GitHub workflow that rehearses the release on workflow_dispatch")
	moltenReleaseRehearseCmd.Flags().StringVar(&moltenReleaseRef, "ref", "", "the branch to build (default: the trunk)")
	moltenReleaseRehearseCmd.Flags().StringArrayVarP(&moltenReleaseFields, "field", "f", nil, "an input of the workflow, key=value (repeatable)")
	moltenReleaseRehearseCmd.Flags().StringVar(&moltenReleaseDownload, "download", "", "download the artifacts into <folder>/<short commit>")
	moltenReleasePrepareCmd.Flags().BoolVar(&moltenReleasePr, "pr", false, "prepare on the RC branch made from the trunk, for a release branch that takes pull requests only")
	moltenReleaseReadyCmd.Flags().BoolVar(&moltenReleasePr, "pr", false, "the release goes by pull request, from an RC branch made from the trunk (as prepare --pr)")
	moltenReleaseTagCmd.Flags().BoolVar(&moltenReleaseRcBranch, "rc-branch", false, "commit the prepared candidate on its RC branch and tag its head: nothing reaches the release branch")
	moltenReleaseSyncBackCmd.Flags().BoolVar(&moltenReleaseSyncMerge, "merge", false, "merge the tag into the trunk by pull request with a merge commit, once its checks are green")
	moltenReleaseCmd.PersistentFlags().IntVar(&moltenReleaseTicket, "ticket", 0, "the release's ticket, for a commit format that names one (default: "+release.TicketEnv+", else the milestone's \"Release vX.Y.Z\" issue)")
	moltenReleaseMergePrCmd.Flags().StringVar(&moltenReleaseMergeMethod, "method", release.MergeMethodMerge, "how GitHub merges the pull request: merge, squash or rebase")
	for _, cmd := range []*cobra.Command{moltenReleasePlanCmd, moltenReleasePromoteCmd, moltenReleasePrepareCmd,
		moltenReleaseNotesCmd, moltenReleaseFinalizeCmd, moltenReleaseSyncBackCmd, moltenReleaseCloseMilestoneCmd,
		moltenReleaseRehearseCmd, moltenReleaseDispatchCmd, moltenReleaseReconcileCmd, moltenReleaseOpenPrCmd,
		moltenReleaseMergePrCmd, moltenReleaseTagCmd, moltenReleaseReadyCmd, moltenReleaseFreezeCmd, moltenReleaseUnfreezeCmd,
		moltenReleaseLineCmd, moltenReleaseCarryCmd} {
		moltenReleaseCmd.AddCommand(cmd)
	}
	moltenCmd.AddCommand(moltenReleaseCmd)
}

func moltenReleaseEnv() *release.Env {
	dir, err := os.Getwd()
	if err != nil {
		dir = "."
	}
	return &release.Env{Dir: dir, Out: WrappedStdout, CodingAgent: moltenCodingAgent, Ticket: moltenReleaseTicket, DataDir: moltenReleaseDataDir()}
}

// moltenReleaseDataDir is MoltenTerm's data folder, where the release tickets' locks are (#2492): wsh runs as
// <data>/bin/wsh, and MoltenTerm's terminals name <data>/bin. Empty elsewhere (CI, a copy of wsh outside it): the
// release then keeps its locks in the repository's git folder.
func moltenReleaseDataDir() string {
	bin := os.Getenv("WAVETERM_WSHBINDIR")
	if bin == "" || !filepath.IsAbs(bin) {
		exe, err := os.Executable()
		if err != nil {
			return ""
		}
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			exe = resolved
		}
		bin = filepath.Dir(exe)
	}
	data := filepath.Dir(filepath.Clean(bin))
	if filepath.Base(filepath.Clean(bin)) != "bin" {
		return ""
	}
	if info, err := os.Stat(filepath.Join(data, "molten")); err != nil || !info.IsDir() {
		return ""
	}
	return data
}

// moltenCodingAgent asks MoltenTerm for the project's coding agent (#845) when the command runs in one of its
// terminals; false elsewhere (CI, a plain shell), where the notes stay what the project declares.
func moltenCodingAgent(ctx context.Context, dir string) (agentchoice.Choice, bool) {
	jwtToken := os.Getenv(wshutil.WaveJwtTokenVarName)
	if jwtToken == "" {
		return agentchoice.Choice{}, false
	}
	if RpcClient == nil {
		if err := setupRpcClient(nil, jwtToken); err != nil {
			return agentchoice.Choice{}, false
		}
	}
	resp, err := RpcClient.SendRpcRequest(agentchoice.GetCommand, agentchoice.GetRequest{Dir: dir},
		&wshrpc.RpcOpts{Route: agentchoice.RouteId, Timeout: moltenCodingAgentTimeoutMs})
	if err != nil {
		return agentchoice.Choice{}, false
	}
	var choice agentchoice.Choice
	if err := utilfn.ReUnmarshal(&choice, resp); err != nil {
		return agentchoice.Choice{}, false
	}
	return choice, true
}

func moltenReleaseChannels() []string {
	if moltenReleaseRc == moltenReleasePublic {
		return []string{versions.ChannelRc, versions.ChannelPublic}
	}
	if moltenReleaseRc {
		return []string{versions.ChannelRc}
	}
	return []string{versions.ChannelPublic}
}

func moltenReleasePlanRun(cmd *cobra.Command, args []string) error {
	env := moltenReleaseEnv()
	if moltenJson {
		env.Out = nil
	}
	reports, err := env.Plan(context.Background(), moltenReleaseChannels(), moltenReleaseVersion)
	if err != nil {
		return err
	}
	if moltenJson {
		return moltenWriteJson(reports)
	}
	WriteStdout("%s", formatMoltenReleasePlan(reports))
	return nil
}

func formatMoltenReleasePlan(reports []release.PlanReport) string {
	var sb strings.Builder
	for i, r := range reports {
		if i > 0 {
			sb.WriteString("\n")
		}
		name := "Release candidate"
		if r.Channel == versions.ChannelPublic {
			name = "Public release"
		}
		if r.Tag == "" {
			fmt.Fprintf(&sb, "%s: none. %s\n", name, r.Reason)
			continue
		}
		fmt.Fprintf(&sb, "%s: %s. %s\n", name, r.Tag, r.Reason)
		if r.Mismatch != "" {
			fmt.Fprintf(&sb, "  Note: %s.\n", r.Mismatch)
		}
		switch {
		case r.MilestoneError != "":
			fmt.Fprintf(&sb, "  Milestone not read: %s\n", r.MilestoneError)
		case r.Milestone == nil:
			fmt.Fprintf(&sb, "  No open milestone for %s.\n", r.Base)
		default:
			fmt.Fprintf(&sb, "  Ships milestone %s (%s).\n", r.Milestone.Title, r.Milestone.Url)
			if len(r.Milestone.Issues) > 0 {
				fmt.Fprintf(&sb, "  Warning: %d open issue(s), reported, not blocking:\n", len(r.Milestone.Issues))
				for _, issue := range r.Milestone.Issues {
					fmt.Fprintf(&sb, "    #%d %s\n", issue.Number, issue.Title)
				}
			}
		}
	}
	for _, r := range reports {
		switch {
		case r.Line != nil:
			sb.WriteString("\n" + r.Line.Format())
		case r.LineError != "":
			fmt.Fprintf(&sb, "\nRelease line not read: %s\n", r.LineError)
		default:
			continue
		}
		break
	}
	return sb.String()
}

// moltenReleaseNotesRun rewrites (or audits) the notes; in a terminal, it then offers Notulia's review: accept, edit in
// $EDITOR, redo with the agent, redo from the commit subjects, quit. Mission Control runs it without a terminal: its
// notes editor and its cut are the review there.
func moltenReleaseNotesRun(cmd *cobra.Command, args []string) error {
	ctx := context.Background()
	env := moltenReleaseEnv()
	tag := args[0]
	if err := env.Notes(ctx, tag, release.NotesOptions{Plain: moltenReleaseNotesPlain, Check: moltenReleaseNotesCheck, Translate: moltenReleaseNotesTranslate}); err != nil {
		return err
	}
	if moltenReleaseNotesCheck || moltenReleaseNotesNoReview || !term.IsTerminal(int(os.Stdin.Fd())) || !term.IsTerminal(int(os.Stdout.Fd())) {
		return nil
	}
	paths, err := env.PreparedNotesPaths(ctx, tag)
	if err != nil {
		return err
	}
	path := paths[0]
	translations := ""
	if len(paths) > 1 {
		translations = ", [t]ranslate the English notes again"
	}
	reader := bufio.NewReader(os.Stdin)
	for {
		WriteStdout("\nPublic notes of %s: [a]ccept, [e]dit, [r]edo with the agent, [p]lain from the commit subjects%s, [q]uit? ", tag, translations)
		line, err := reader.ReadString('\n')
		if err != nil && line == "" {
			return fmt.Errorf("no answer: the notes stay in %s", path)
		}
		switch strings.ToLower(strings.TrimSpace(line)) {
		case "", "a":
			if err := env.Notes(ctx, tag, release.NotesOptions{Check: true}); err != nil {
				WriteStdout("%v\n", err)
				continue
			}
			WriteStdout("Accepted. Finalize %s when ready (molten release finalize %s).\n", tag, tag)
			return nil
		case "e":
			editor := os.Getenv("VISUAL")
			if editor == "" {
				editor = os.Getenv("EDITOR")
			}
			if editor == "" {
				editor = "vi"
			}
			fields := strings.Fields(editor)
			edit := exec.Command(fields[0], append(fields[1:], paths...)...)
			edit.Stdin, edit.Stdout, edit.Stderr = os.Stdin, os.Stdout, os.Stderr
			if err := edit.Run(); err != nil {
				WriteStdout("%s: %v\n", editor, err)
			}
			if err := env.Notes(ctx, tag, release.NotesOptions{Check: true}); err != nil {
				WriteStdout("%v\n", err)
			}
		case "r", "p":
			plain := strings.ToLower(strings.TrimSpace(line)) == "p"
			if err := env.Notes(ctx, tag, release.NotesOptions{Plain: plain}); err != nil {
				WriteStdout("%v\n", err)
			}
		case "t":
			if len(paths) < 2 {
				continue
			}
			if err := env.Notes(ctx, tag, release.NotesOptions{Translate: true}); err != nil {
				WriteStdout("%v\n", err)
			}
		case "q":
			return fmt.Errorf("stopped: nothing is cut, the notes stay in %s", path)
		}
	}
}
