// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2766: `molten resources` prints what wavesrv answers, one fact a line or as JSON, and it is a reading: exit 0 whatever
// the computer says.

func resourcesViewOf(cores int, memGiB int64, loaded bool, working int) resources.View {
	m := resources.Machine{System: "test", Known: true, Cores: cores, PerfCores: cores, MemTotal: memGiB << 30, Pressure: resources.PressureNormal, Loaded: loaded}
	return resources.Budget(resources.Inputs{At: 1764673200000, Machine: m, Agents: resources.AgentSample{Working: working}})
}

func TestMoltenResourcesPrintsOneFactALine(t *testing.T) {
	var out bytes.Buffer
	view := resourcesViewOf(10, 64, false, 4)
	err := runMoltenResources(func() (resources.View, error) { return view, nil }, false, &out)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimRight(out.String(), "\n"), "\n")
	if want := resources.Lines(view); strings.Join(lines, "\n") != strings.Join(want, "\n") {
		t.Errorf("the lines of the view:\n%s\nwant\n%s", out.String(), strings.Join(want, "\n"))
	}
	for _, want := range []string{"agents: 4 working, at most 6, 2 may start now", "advice: You can start 2 more agents (4 working of 6)."} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("lacks %q:\n%s", want, out.String())
		}
	}
}

func TestMoltenResourcesPrintsTheJsonOfTheView(t *testing.T) {
	var out bytes.Buffer
	view := resourcesViewOf(10, 64, false, 4)
	if err := runMoltenResources(func() (resources.View, error) { return view, nil }, true, &out); err != nil {
		t.Fatal(err)
	}
	var back resources.View
	if err := json.Unmarshal(out.Bytes(), &back); err != nil {
		t.Fatalf("%v:\n%s", err, out.String())
	}
	if back.Agents.Available != 2 || back.Agents.Max != 6 || back.Slots.Max != 2 || back.Slots.Threads != 3 || back.Reserve.Cores != 3 {
		t.Errorf("the budget of the developer's computer with 4 agents at work: %+v", back)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(out.Bytes(), &fields); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"at", "machine", "reserve", "slots", "agents", "advice"} {
		if _, ok := fields[name]; !ok {
			t.Errorf("the JSON lacks %q:\n%s", name, out.String())
		}
	}
	if strings.Contains(out.String(), `"holders": null`) {
		t.Errorf("a list is never null:\n%s", out.String())
	}
}

// It is a reading, not a verdict: a loaded computer, one at its limit and one that cannot be read all print and succeed.
func TestMoltenResourcesSucceedsOnAnyReading(t *testing.T) {
	readings := map[string]resources.View{
		"loaded":     resourcesViewOf(10, 64, true, 2),
		"at limit":   resourcesViewOf(10, 64, false, 6),
		"over limit": resourcesViewOf(10, 64, false, 12),
		"small":      resourcesViewOf(2, 4, false, 1),
		"unknown": resources.Budget(resources.Inputs{Machine: resources.Machine{
			System: "test", Cores: 4, PerfCores: 4, Pressure: resources.PressureUnknown,
		}}),
	}
	for name, view := range readings {
		for _, asJson := range []bool{false, true} {
			var out bytes.Buffer
			if err := runMoltenResources(func() (resources.View, error) { return view, nil }, asJson, &out); err != nil {
				t.Errorf("%s (json %v): %v", name, asJson, err)
			}
			if out.Len() == 0 {
				t.Errorf("%s (json %v): nothing printed", name, asJson)
			}
		}
	}
	if WshExitCode != 0 {
		t.Errorf("a reading changes no exit code: %d", WshExitCode)
	}
}

func TestMoltenResourcesPassesWhatWentWrongOn(t *testing.T) {
	var out bytes.Buffer
	asked := errors.New("MoltenTerm did not answer")
	err := runMoltenResources(func() (resources.View, error) { return resources.View{}, asked }, false, &out)
	if !errors.Is(err, asked) || out.Len() != 0 {
		t.Errorf("no answer is no reading: %v, printed %q", err, out.String())
	}
}

func TestMoltenResourcesIsInTheHelpAndTakesJson(t *testing.T) {
	if moltenResourcesCmd.Flags().Lookup("json") == nil || moltenResourcesCmd.Parent() != moltenCmd {
		t.Fatalf("molten resources takes --json and is a molten command: %q", moltenResourcesCmd.Use)
	}
	out := formatMoltenHelp(nil)
	if !strings.Contains(out, "resources [--json]") || !strings.Contains(out, "before you start a background agent") {
		t.Errorf("molten help must say to read the resources before starting an agent:\n%s", out)
	}
}
