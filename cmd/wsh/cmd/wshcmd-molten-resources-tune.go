// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"fmt"
	"io"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten/tune"
)

// `molten resources tune` (#2983, FR-MC-052): what changed since the heavy-work budget and the placements of the local CI
// were set, and what MoltenTerm proposes about it. wavesrv works the proposals out (pkg/molten/tune); this prints them. It
// applies nothing and asks nothing: a proposal is applied by the developer, in a MoltenTerm window, one at a time, and the
// backend refuses an apply that does not come from a window. It exits 0 whatever it finds.

// must match pkg/molten/mission/collector.go
const moltenCiTuneCommand = "moltenmissioncitune"

var moltenResourcesTuneCmd = &cobra.Command{
	Use:   "tune",
	Short: "what to change in the heavy-work budget and the CI's placements, with the reason and the gain of each (prints only, exit 0 always)",
	Long: `Reads the last runs of the local CI (how long each job took and how long it waited for a heavy-work slot), the repository's
visibility, the project's own runners, what this computer was doing during the runs and the budget now, and proposes changes:
where a job runs, the number of heavy-work slots and kept cores, and two settings of the system. Each proposal says why, what it
gains and what it costs. A job or a setting with fewer than 5 runs behind it is not proposed anything.

This only prints. Nothing is applied from a terminal, and an agent never applies a proposal: the developer does, in the CI/CD
panel or the companion's Resources block, one proposal at a time.`,
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenResourcesTuneRun),
	PreRunE: preRunSetupRpcClient,
}

func init() {
	moltenResourcesTuneCmd.Flags().BoolVar(&moltenJson, "json", false, "print the proposals as JSON")
	moltenResourcesCmd.AddCommand(moltenResourcesTuneCmd)
}

func moltenResourcesTuneRun(cmd *cobra.Command, args []string) error {
	return runMoltenResourcesTune(moltenResourcesTuneAsk, moltenJson, WrappedStdout)
}

func moltenResourcesTuneAsk() (tune.Result, error) {
	var result tune.Result
	dir, _, err := moltenCiCwdCheckout()
	if err != nil {
		return result, err
	}
	if err := moltenCiRequest(moltenCiTuneCommand, map[string]any{"dir": dir}, &result); err != nil {
		return result, fmt.Errorf("asking MoltenTerm what to tune: %w", err)
	}
	return result, nil
}

// runMoltenResourcesTune prints what ask gives: the proposals one numbered row each, or the JSON of tune.Result.
func runMoltenResourcesTune(ask func() (tune.Result, error), asJson bool, out io.Writer) error {
	result, err := ask()
	if err != nil {
		return err
	}
	if asJson {
		return moltenWriteJsonTo(out, result)
	}
	for _, line := range tune.Lines(result) {
		fmt.Fprintf(out, "%s\n", line)
	}
	return nil
}
