// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
)

// #3169: an agent the queue started is the sub-agent of the one that queued it, once it has its first name.
func TestTheQueueKeepsWhoStartedAnAgent(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(2, "", "")
	named := false
	var asked []string
	f.runner.env.Lead = func(token string) (string, string) {
		if token != "token-of-nadia" {
			return "", ""
		}
		return "lead-block", "Nadia"
	}
	f.runner.env.Link = func(leadBlockId string, leadName string, blockId string) bool {
		asked = append(asked, fmt.Sprintf("%s %s %s", leadBlockId, leadName, blockId))
		return named
	}
	proj := f.project("alpha")
	mine := f.add(proj, 1, func(r *AddRequest) { r.Token = "token-of-nadia" })
	other := f.add(proj, 2)
	f.tick()
	want := "lead-block Nadia " + f.get(mine.Id).BlockId
	if f.get(other.Id).State != StateStarted || !slices.Equal(asked, []string{want}) {
		t.Fatalf("asked %q, want %q once: a launch no agent queued has no lead", asked, want)
	}
	named = true
	f.tick()
	f.tick()
	if !slices.Equal(asked, []string{want, want}) {
		t.Fatalf("asked again until the agent has its name, then never: %q", asked)
	}
	data, err := os.ReadFile(f.file)
	if err != nil || strings.Contains(string(data), "token-of-nadia") {
		t.Fatalf("the terminal's token is never kept: %v", err)
	}
}
