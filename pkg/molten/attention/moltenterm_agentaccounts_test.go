// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The folder the launcher reports is a pointer on purpose: "" is the default folder (the variable unset), nothing is a
// launcher that did not say, and the pane's header falls back to the account its shell started on (#2687).
func TestReportKeepsTheConfigDirAsTheLauncherSaidIt(t *testing.T) {
	t.Parallel()
	empty, pro, hostile := "", "/home/dev/.claude-pro", "/x/\x1b[31m"+strings.Repeat("y", 3000)
	tests := []struct {
		name string
		in   *string
		want *string
	}{
		{"a launcher on the default folder", &empty, &empty},
		{"a launcher on an account", &pro, &pro},
		{"a launcher that did not say", nil, nil},
	}
	for _, tt := range tests {
		got, err := cleanReport(molten.AgentIntegrationReport{BlockId: "b", Agent: "claude", ConfigDir: tt.in})
		if err != nil {
			t.Fatal(err)
		}
		if (got.ConfigDir == nil) != (tt.want == nil) || (got.ConfigDir != nil && *got.ConfigDir != *tt.want) {
			t.Errorf("%s: %v, want %v", tt.name, got.ConfigDir, tt.want)
		}
	}
	got, _ := cleanReport(molten.AgentIntegrationReport{BlockId: "b", Agent: "claude", ConfigDir: &hostile})
	if strings.ContainsRune(*got.ConfigDir, 0x1b) || len(*got.ConfigDir) > maxIntegrationText {
		t.Errorf("a folder with a control character, or too long, reached the windows: %q", *got.ConfigDir)
	}
	withDefault, _ := json.Marshal(molten.AgentIntegrationReport{BlockId: "b", Agent: "claude", ConfigDir: &empty})
	without, _ := json.Marshal(molten.AgentIntegrationReport{BlockId: "b", Agent: "claude"})
	if !strings.Contains(string(withDefault), `"configdir":""`) || strings.Contains(string(without), "configdir") {
		t.Errorf("wire: %s / %s", withDefault, without)
	}
}

func TestAReportedConfigDirReachesTheAccountsOfThePanes(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	reports := makeIntegrationReports(func() time.Time { return h.clock })
	h.out("b1", cmdMark("claude"))
	h.clock = h.clock.Add(20 * time.Millisecond)
	pro := "/home/dev/.claude-pro"
	added := []molten.IntegrationItem{{Kind: molten.IntegrationStateHooks, Name: "Agent state hooks"}}
	if err := reports.record(molten.AgentIntegrationReport{BlockId: "b1", Agent: "claude", RealPath: "/r/claude", Pid: 42, ConfigDir: &pro, Added: added}); err != nil {
		t.Fatal(err)
	}
	rec, ok := h.states.runRecord("b1")
	report, found := reports.current("b1", rec, ok)
	if !found || report.ConfigDir == nil || *report.ConfigDir != pro {
		t.Fatalf("the report of the run: %+v %v", report, found)
	}
}
