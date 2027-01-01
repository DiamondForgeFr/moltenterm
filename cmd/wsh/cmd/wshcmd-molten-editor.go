// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
)

// The editor of a Claude Code run (#3197) where molten is a link to wsh instead of the small program: wsh started as
// molten-editor does the same (pkg/molten/agenteditor).

var moltenEditorCmd = &cobra.Command{
	Use:                "editor -- [args...]",
	Short:              "what molten-editor, the editor of a Claude Code run in a MoltenTerm terminal, runs",
	Hidden:             true,
	DisableFlagParsing: true,
	RunE: func(cmd *cobra.Command, args []string) error {
		if len(args) == 0 || args[0] != "--" {
			WriteStderr("usage: molten editor -- [args...]\n")
			WshExitCode = 2
			return nil
		}
		WshExitCode = agenteditor.Run(args[1:])
		return nil
	},
}

func init() {
	moltenCmd.AddCommand(moltenEditorCmd)
}

// moltenEditorArgs is the wsh command line the helper runs.
func moltenEditorArgs(args []string) []string {
	return append([]string{args[0], MoltenProgramName, "editor", "--"}, args[1:]...)
}
