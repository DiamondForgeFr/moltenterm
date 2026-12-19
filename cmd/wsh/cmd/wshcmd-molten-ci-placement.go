// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"fmt"
	"slices"
	"strings"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten"
)

// `molten ci placement` (FR-MC-050): where each job of the local CI runs, and the change of a job's placement in the
// pipeline file. wavesrv holds the rules (pkg/molten/mission/ci_placement.go); this asks it.

// must match pkg/molten/mission/collector.go
const (
	moltenCiPlacementsCommand = "moltenmissionciplacements"
	moltenCiPlacementCommand  = "moltenmissionciplacement"

	// moltenCiPlacementDefault takes a job's own placement away, so the project's default applies.
	moltenCiPlacementDefault = "default"
)

type moltenCiPlacementCheckout struct {
	Placement     string `json:"placement,omitempty"`
	NeedsComputer bool   `json:"needscomputer,omitempty"`
	Note          string `json:"note"`
}

type moltenCiPlacementJob struct {
	Name          string                     `json:"name"`
	Title         string                     `json:"title,omitempty"`
	Placement     string                     `json:"placement,omitempty"`
	NeedsComputer bool                       `json:"needscomputer,omitempty"`
	RemoteJobs    []string                   `json:"remotejobs,omitempty"`
	Effective     string                     `json:"effective"`
	Source        string                     `json:"source"`
	Note          string                     `json:"note"`
	InCheckout    *moltenCiPlacementCheckout `json:"incheckout,omitempty"`
}

type moltenCiPlacements struct {
	Dir        string                 `json:"dir"`
	Checkout   string                 `json:"checkout,omitempty"`
	Default    string                 `json:"default"`
	Visibility string                 `json:"visibility,omitempty"`
	Overflow   bool                   `json:"overflow,omitempty"`
	Jobs       []moltenCiPlacementJob `json:"jobs"`
}

type moltenCiPlacementResult struct {
	Dir       string   `json:"dir"`
	Job       string   `json:"job"`
	Placement string   `json:"placement,omitempty"`
	Changed   bool     `json:"changed"`
	File      string   `json:"file"`
	Folder    string   `json:"folder"`
	InProject bool     `json:"inproject"`
	Warnings  []string `json:"warnings,omitempty"`
	Untrusted any      `json:"untrusted,omitempty"`
}

var moltenCiPlacementCmd = &cobra.Command{
	Use:   "placement [job [local|remote|loaded|default]]",
	Short: "say where each job of the local CI runs, or place one job (local: here only, remote: on its remote jobs, loaded: on them while this computer is loaded, default: the project's default)",
	Long: `With no argument, lists the jobs of the pipeline and where each one goes. With a job, says where that job goes. With a job
and a placement, writes it in the pipeline file (.molten/project.json of this checkout) and changes nothing else in it.

A job with no placement of its own takes the project's default: in a SaaSFoundryAI project, ci.overflow of the working branch
on origin (jobs with remote jobs go remote while this computer is loaded; none without it); in any other project, the
repository's visibility (a public repository's remote CI runs them, a private one's only while this computer is loaded;
this computer when gh cannot say). A job that needs this computer (needscomputer) stays here whatever it says.

A change of placement is a change of the pipeline file: the developer approves the commands again in MoltenTerm before the
next run.

The listing says what the next run does, and a run reads the pipeline file of the project folder. From a worktree, the
file written is the worktree's own, never the project folder's: what it says differently of a job is shown under that job,
and applies to runs once it has reached the project folder.`,
	Args:    cobra.RangeArgs(0, 2),
	RunE:    moltenWrap(moltenCiPlacementRun),
	PreRunE: preRunSetupRpcClient,
}

func init() {
	moltenCiPlacementCmd.Flags().BoolVar(&moltenJson, "json", false, "print the result as JSON")
	moltenCiCmd.AddCommand(moltenCiPlacementCmd)
}

func moltenCiPlacementWords() string {
	return strings.Join(append(slices.Clone(molten.PipelinePlacements), moltenCiPlacementDefault), ", ")
}

func moltenCiPlacementRun(cmd *cobra.Command, args []string) error {
	if len(args) == 2 {
		return moltenCiPlacementSet(args[0], args[1])
	}
	dir, from, err := moltenCiCwdCheckout()
	if err != nil {
		return err
	}
	var placements moltenCiPlacements
	if err := moltenCiRequest(moltenCiPlacementsCommand, map[string]any{"dir": dir, "from": from}, &placements); err != nil {
		return err
	}
	if len(args) == 1 {
		index := slices.IndexFunc(placements.Jobs, func(job moltenCiPlacementJob) bool { return job.Name == args[0] })
		if index < 0 {
			return fmt.Errorf("the pipeline declares no CI job %q", args[0])
		}
		placements.Jobs = placements.Jobs[index : index+1]
	}
	if moltenJson {
		return moltenWriteJson(placements)
	}
	for _, line := range formatMoltenCiPlacements(placements) {
		WriteStdout("%s\n", line)
	}
	return nil
}

func moltenCiPlacementSet(job string, word string) error {
	placement := word
	if word == moltenCiPlacementDefault {
		placement = ""
	}
	if placement != "" && !slices.Contains(molten.PipelinePlacements, placement) {
		return fmt.Errorf("a placement is one of %s (got %q)", moltenCiPlacementWords(), word)
	}
	dir, from, err := moltenCiCwdCheckout()
	if err != nil {
		return err
	}
	var result moltenCiPlacementResult
	if err := moltenCiRequest(moltenCiPlacementCommand, map[string]any{"dir": dir, "from": from, "job": job, "placement": placement}, &result); err != nil {
		return err
	}
	if moltenJson {
		return moltenWriteJson(result)
	}
	for _, line := range formatMoltenCiPlacementResult(result) {
		WriteStdout("%s\n", line)
	}
	return nil
}

func formatMoltenCiPlacements(placements moltenCiPlacements) []string {
	lines := []string{formatMoltenCiPlacementDefault(placements)}
	width := 0
	for _, job := range placements.Jobs {
		width = max(width, len(job.Name))
	}
	for _, job := range placements.Jobs {
		lines = append(lines, fmt.Sprintf("  %-*s  %-6s  %s", width, job.Name, job.Effective, job.Note))
		if job.InCheckout != nil {
			lines = append(lines, fmt.Sprintf("  %-*s  %-6s  %s", width, "", "", job.InCheckout.Note))
		}
	}
	return lines
}

func formatMoltenCiPlacementDefault(placements moltenCiPlacements) string {
	if placements.Default == "saasfoundry" {
		if placements.Overflow {
			return "default: ci.overflow of the working branch on origin lets jobs with remote jobs go to the remote CI while this computer is loaded"
		}
		return "default: this computer (the working branch on origin declares no ci.overflow)"
	}
	switch placements.Visibility {
	case "public":
		return "default: by the repository's visibility, which is public: jobs with remote jobs go to the remote CI"
	case "":
		return "default: by the repository's visibility, which has not been read: this computer unless gh says otherwise"
	}
	return "default: by the repository's visibility, which is not public: jobs with remote jobs go to the remote CI while this computer is loaded"
}

func formatMoltenCiPlacementResult(result moltenCiPlacementResult) []string {
	var lines []string
	switch {
	case result.Placement == "" && result.Changed:
		lines = append(lines, fmt.Sprintf("%s has no placement of its own any more: the project's default applies (%s)", result.Job, result.File))
	case result.Placement == "":
		lines = append(lines, fmt.Sprintf("%s has no placement of its own already: the project's default applies", result.Job))
	case result.Changed:
		lines = append(lines, fmt.Sprintf("%s is placed %s (%s)", result.Job, result.Placement, result.File))
	default:
		lines = append(lines, fmt.Sprintf("%s is placed %s already", result.Job, result.Placement))
	}
	if !result.InProject && result.Folder != "" {
		lines = append(lines, fmt.Sprintf("this is a worktree's file: runs read %s, so they apply it once it is in that folder", result.Folder))
	}
	for _, warning := range result.Warnings {
		lines = append(lines, "warning: "+warning)
	}
	switch {
	case result.Untrusted != nil && !result.InProject && result.Folder != "":
		lines = append(lines, fmt.Sprintf("once it is in %s, the pipeline's commands are not trusted as the file says them: the developer approves them in MoltenTerm (Approve the commands) before `molten ci run` starts", result.Folder))
	case result.Untrusted != nil:
		lines = append(lines, "the pipeline's commands are not trusted as they are now: nothing runs until the developer approves them in MoltenTerm (Approve the commands), then run `molten ci run`")
	}
	return lines
}
