// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"fmt"
	"io"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

// What this computer takes (#2766, FR-SHELL-161): wavesrv measures it when asked (pkg/molten/resources) and `molten
// resources` prints the budget, so a session that delegates reads it before it starts an agent. It is a reading, not a
// verdict: it exits 0 whatever the computer says.

const moltenResourcesTimeoutMs = 10000

var moltenResourcesCmd = &cobra.Command{
	Use:     "resources",
	Short:   "what this computer takes: the heavy-work places, how many agents may start now and what to tell them (exit 0 always)",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenResourcesRun),
	PreRunE: preRunSetupRpcClient,
}

func init() {
	moltenResourcesCmd.Flags().BoolVar(&moltenJson, "json", false, "print the budget as JSON")
	moltenCmd.AddCommand(moltenResourcesCmd)
}

func moltenResourcesRun(cmd *cobra.Command, args []string) error {
	return runMoltenResources(moltenResourcesAsk, moltenJson, WrappedStdout)
}

func moltenResourcesAsk() (resources.View, error) {
	var view resources.View
	resp, err := RpcClient.SendRpcRequest(molten.ResourcesCommand, nil, &wshrpc.RpcOpts{Route: molten.AgentStatesRoute, Timeout: moltenResourcesTimeoutMs})
	if err != nil {
		return view, fmt.Errorf("asking MoltenTerm what this computer takes: %w", err)
	}
	if err := utilfn.ReUnmarshal(&view, resp); err != nil {
		return view, fmt.Errorf("reading the budget MoltenTerm answered: %w", err)
	}
	return view, nil
}

// runMoltenResources prints the budget asked from ask: one fact a line, or the JSON of resources.View.
func runMoltenResources(ask func() (resources.View, error), asJson bool, out io.Writer) error {
	view, err := ask()
	if err != nil {
		return err
	}
	if asJson {
		return moltenWriteJsonTo(out, view)
	}
	for _, line := range resources.Lines(view) {
		fmt.Fprintf(out, "%s\n", line)
	}
	return nil
}
