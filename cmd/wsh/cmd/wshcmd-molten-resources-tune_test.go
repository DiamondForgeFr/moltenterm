// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/spf13/pflag"
	"github.com/wavetermdev/waveterm/pkg/molten/tune"
)

// #2983: `molten resources tune` prints what wavesrv proposes, as rows or as JSON, and applies nothing from a terminal.

func tuneResultOf() tune.Result {
	return tune.Result{
		Dir:  "/work/alpha",
		Read: tune.Read{Runs: 20, Days: 7, Visibility: "public", Runners: []tune.RunnerRead{}, RunnersKnown: true, Slots: 2, Agents: 6, KeptCores: 3, KeptMem: 6 << 30},
		Proposals: []tune.Proposal{{
			Id: "place:gotest", Band: tune.BandPlacement, Kind: tune.KindPlace, Job: "gotest", From: "local", To: "remote",
			Title: "Move gotest to GitHub", Why: "the repository is public", Gain: "about 20 min less per run on this computer.", Figures: "remote|10|10|10",
		}},
		Settled: []tune.Settled{},
	}
}

func TestMoltenResourcesTunePrintsTheProposalsAndNeverAsks(t *testing.T) {
	var out bytes.Buffer
	result := tuneResultOf()
	if err := runMoltenResourcesTune(func() (tune.Result, error) { return result, nil }, false, &out); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Read over the last 20 runs (7 days)", "1  placement  Move gotest to GitHub", "   why: the repository is public", "   gain: about 20 min less per run on this computer."} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("lacks %q:\n%s", want, out.String())
		}
	}
	for _, never := range []string{"[y/N]", "Apply 1?"} {
		if strings.Contains(out.String(), never) {
			t.Errorf("a terminal is never asked to apply, yet it says %q:\n%s", never, out.String())
		}
	}
}

func TestMoltenResourcesTunePrintsTheJsonOfTheResult(t *testing.T) {
	var out bytes.Buffer
	result := tuneResultOf()
	if err := runMoltenResourcesTune(func() (tune.Result, error) { return result, nil }, true, &out); err != nil {
		t.Fatal(err)
	}
	var back tune.Result
	if err := json.Unmarshal(out.Bytes(), &back); err != nil {
		t.Fatalf("%v:\n%s", err, out.String())
	}
	if len(back.Proposals) != 1 || back.Proposals[0].Id != "place:gotest" || back.Proposals[0].Figures != "remote|10|10|10" {
		t.Errorf("proposals = %+v", back.Proposals)
	}
}

func TestMoltenResourcesTuneSaysWhenThereIsNothingToTune(t *testing.T) {
	var out bytes.Buffer
	result := tuneResultOf()
	result.Proposals, result.Nothing = []tune.Proposal{}, true
	if err := runMoltenResourcesTune(func() (tune.Result, error) { return result, nil }, false, &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "Nothing to tune: the placements and the budget fit the last 20 runs.") {
		t.Errorf("output:\n%s", out.String())
	}
}

func TestMoltenResourcesTuneReturnsWhatTheAskFailsWith(t *testing.T) {
	asked := errors.New("MoltenTerm is not running")
	var out bytes.Buffer
	if err := runMoltenResourcesTune(func() (tune.Result, error) { return tune.Result{}, asked }, false, &out); !errors.Is(err, asked) {
		t.Fatalf("err = %v", err)
	}
	if out.Len() != 0 {
		t.Errorf("printed %q", out.String())
	}
}

func TestMoltenResourcesTuneHasNoApplyFlagOrSubcommand(t *testing.T) {
	if len(moltenResourcesTuneCmd.Commands()) != 0 {
		t.Fatalf("subcommands = %v", moltenResourcesTuneCmd.Commands())
	}
	moltenResourcesTuneCmd.Flags().VisitAll(func(f *pflag.Flag) {
		if f.Name != "json" {
			t.Errorf("flag --%s: the only flag is --json, nothing is applied from a terminal", f.Name)
		}
	})
}
