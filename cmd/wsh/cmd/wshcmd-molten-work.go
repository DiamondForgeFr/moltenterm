// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten/workfolder"
)

// `molten work path` (FR-MAT-001 AC18, #2969): the project's work folder, <project>/.molten/work, is where an agent keeps
// what the developer may want to see again, whatever its provider. One folder per ticket (<N>-<short-title>), or
// misc/<date> when there is none; the folder is git-ignored by a .gitignore of its own, and Materials lists every file in
// it. The command only makes the folder and prints its path: the agent writes there with its own tools. The output is for
// agents: English, one line, or JSON.

var moltenWorkCmd = &cobra.Command{
	Use:   "work",
	Short: "the project's work folder (.molten/work): where an agent keeps what the developer may want to see again",
}

var moltenWorkPathCmd = &cobra.Command{
	Use:     "path [<ticket>]",
	Short:   "make the work folder of a ticket (misc/<date> without one) in the project's .molten/work and print its path",
	Args:    cobra.MaximumNArgs(1),
	RunE:    moltenWrap(moltenWorkPathRun),
	PreRunE: preRunSetupRpcClient,
}

func init() {
	moltenCmd.AddCommand(moltenWorkCmd)
	moltenWorkPathCmd.Flags().BoolVar(&moltenJson, "json", false, "print the folder as JSON: path, project, name, ticket, created, warning")
	moltenWorkCmd.AddCommand(moltenWorkPathCmd)
}

type moltenWorkResult struct {
	Path    string `json:"path"`
	Project string `json:"project"`
	// Name is the folder under .molten/work: "2969-work-folder", "2969" or "misc/2026-12-15".
	Name    string `json:"name"`
	Ticket  int    `json:"ticket,omitempty"`
	Created bool   `json:"created"`
	// Warning: the folder is made, but git may track what is put in it (its .gitignore does not ignore everything).
	Warning string `json:"warning,omitempty"`
}

// moltenWorkTicket reads the ticket an agent names: 2969 or #2969; none is 0.
func moltenWorkTicket(args []string) (int, error) {
	if len(args) == 0 {
		return 0, nil
	}
	text := strings.TrimPrefix(strings.TrimSpace(args[0]), "#")
	n, err := strconv.Atoi(text)
	if err != nil || n <= 0 || n > 999999999 || strconv.Itoa(n) != text {
		return 0, fmt.Errorf("%q is not a ticket number: give it like `molten work path 2969`, or leave it out for the misc folder of the day", args[0])
	}
	return n, nil
}

// moltenWorkFolder makes the folder in the project of dir: the main checkout of its git repository, so an agent in a
// worktree writes into the main checkout's work folder, where Materials reads it. A folder that is no project (not in a
// git repository) is refused: the home folder or a scratch folder never gets a .molten.
func moltenWorkFolder(dir string, ticket int, now time.Time) (workfolder.Folder, error) {
	project, err := workfolder.ProjectRoot(dir)
	if err != nil {
		return workfolder.Folder{}, err
	}
	return workfolder.Ensure(project, ticket, func(n int) string { return workfolder.TicketTitle(project, n) }, now)
}

func moltenWorkPathRun(cmd *cobra.Command, args []string) error {
	ticket, err := moltenWorkTicket(args)
	if err != nil {
		return err
	}
	cwd, err := os.Getwd()
	if err != nil {
		return err
	}
	folder, err := moltenWorkFolder(cwd, ticket, time.Now())
	if err != nil {
		return err
	}
	if moltenJson {
		return moltenWriteJson(moltenWorkResult{Path: folder.Path, Project: folder.Project, Name: folder.Name, Ticket: folder.Ticket, Created: folder.Created, Warning: folder.Warning})
	}
	if folder.Warning != "" {
		WriteStderr("warning: %s\n", folder.Warning)
	}
	WriteStdout("%s\n", folder.Path)
	return nil
}
