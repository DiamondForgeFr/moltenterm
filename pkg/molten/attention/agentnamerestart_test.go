// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentnames"
)

// #2626: after an update, the terminal that remembered "Lucie" took the project's locked "Clara" from the terminal
// that remembered it, which then drew a new name. Each terminal keeps its own name, whatever order the agents report in.
func TestARestartKeepsEveryTerminalsNameWhateverTheOrder(t *testing.T) {
	t.Parallel()
	orders := [][]string{{"kimi", "claude"}, {"claude", "kimi"}}
	for _, order := range orders {
		h := makeLockHarness("Clara", "Lucie", "Augustin", "Diane")
		h.states.names.SetLocks([]agentnames.Lock{{Name: "Clara", Project: lockProjectA}})
		var named []string
		h.states.onNamed = func(blockId string, name string) { named = append(named, blockId+":"+name) }
		h.states.names.Prefer("claude", "Clara")
		h.states.names.Prefer("kimi", "Lucie")
		for _, block := range order {
			h.start(block, lockProjectA)
		}
		if got := h.firstName("kimi"); got != "Lucie" {
			t.Errorf("order %v: the Kimi terminal is %q, want its own Lucie", order, got)
		}
		if got := h.firstName("claude"); got != "Clara" {
			t.Errorf("order %v: the Claude terminal is %q, want its own Clara", order, got)
		}
		for _, n := range named {
			if n != "claude:Clara" && n != "kimi:Lucie" {
				t.Errorf("order %v: a terminal's meta was given another name: %v", order, named)
			}
		}
	}
}

// A project lock names a new agent only: a terminal that remembers a name keeps it, and a new terminal of the project
// gets the locked one.
func TestAProjectLockNamesANewAgentOnly(t *testing.T) {
	t.Parallel()
	h := makeLockHarness("Flore", "Bruno", "Clara")
	h.states.names.SetLocks([]agentnames.Lock{{Name: "Flore", Project: lockProjectA}})
	h.states.names.Prefer("old", "Bruno")
	h.start("old", lockProjectA)
	if got := h.firstName("old"); got != "Bruno" {
		t.Fatalf("a terminal with a remembered name: %q, want Bruno", got)
	}
	h.start("new", lockProjectA)
	if got := h.firstName("new"); got != "Flore" {
		t.Fatalf("a new agent of the project: %q, want the locked Flore", got)
	}
}

// A locked name another terminal remembers is not given to a new agent of the project: it is that terminal's.
func TestALockedNameAnotherTerminalRemembersIsKeptForIt(t *testing.T) {
	t.Parallel()
	h := makeLockHarness("Flore", "Bruno", "Clara")
	h.states.names.SetLocks([]agentnames.Lock{{Name: "Flore", Project: lockProjectA}})
	h.states.names.Prefer("owner", "Flore")
	h.start("new", lockProjectA)
	if got := h.firstName("new"); got == "Flore" {
		t.Fatalf("a new agent took Flore, which another terminal remembers")
	}
	h.start("owner", lockProjectA)
	if got := h.firstName("owner"); got != "Flore" {
		t.Fatalf("the terminal that remembers Flore: %q", got)
	}
}

// An agent that reports before the names are loaded does not take another terminal's name: the first agent named
// loads them, once.
func TestAnAgentReportingBeforeTheNamesAreLoadedKeepsOffTheirNames(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	h.states.names = agentnames.MakeAllocator([]string{"Clara"})
	loads := 0
	h.states.loadNames = func() {
		loads++
		h.states.names.Prefer("b1", "Clara")
	}
	h.out("b2", cmdMark("claude"))
	if got := h.firstName("b2"); got == "Clara" || got == "" {
		t.Fatalf("an agent named before the load: %q, Clara is b1's", got)
	}
	if err := h.report("b1", molten.AgentStateWorking, molten.AgentIdClaude); err != nil {
		t.Fatal(err)
	}
	if got := h.firstName("b1"); got != "Clara" {
		t.Fatalf("b1: %q, want its own Clara", got)
	}
	h.states.ensureNames()
	if loads != 1 {
		t.Fatalf("the names were loaded %d times", loads)
	}
}

// Two terminals that remember the same name: the one that held it last keeps it, the other gets a new name, and the
// developer is told once.
func TestTheTerminalThatHeldANameLastKeepsIt(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	h.states.names = agentnames.MakeAllocator([]string{"Clara", "Lucie"})
	var told []string
	h.states.onRenamed = func(blockId string, old string, name string) { told = append(told, blockId+":"+old+">"+name) }
	h.states.names.PreferAt("recent", "Clara", 200)
	h.states.names.PreferAt("older", "Clara", 100)
	h.out("older", cmdMark("claude"))
	h.out("recent", cmdMark("claude"))
	if got := h.firstName("recent"); got != "Clara" {
		t.Fatalf("the terminal that held Clara last: %q", got)
	}
	if got := h.firstName("older"); got != "Lucie" {
		t.Fatalf("the other terminal: %q", got)
	}
	h.out("older", doneMark(0)+promptMark)
	h.out("older", cmdMark("claude --resume"))
	if got := h.firstName("older"); got != "Lucie" {
		t.Fatalf("the other terminal after a resume: %q", got)
	}
	if len(told) != 1 || told[0] != "older:Clara>Lucie" {
		t.Fatalf("the developer was told: %v", told)
	}
}

// With projects, the developer is told with the name the agent ends with, once its pane is located.
func TestTheRenameNoticeCarriesTheFinalName(t *testing.T) {
	t.Parallel()
	h := makeLockHarness("Clara", "Lucie", "Flore")
	h.states.names.SetLocks([]agentnames.Lock{{Name: "Flore", Project: lockProjectA}})
	var told []string
	h.states.onRenamed = func(blockId string, old string, name string) { told = append(told, blockId+":"+old+">"+name) }
	h.states.names.PreferAt("recent", "Clara", 200)
	h.states.names.PreferAt("older", "Clara", 100)
	h.start("recent", lockProjectB)
	h.start("older", lockProjectA)
	if got := h.firstName("older"); got != "Flore" {
		t.Fatalf("the terminal that lost Clara, in A: %q", got)
	}
	if len(told) != 1 || told[0] != "older:Clara>Flore" {
		t.Fatalf("the developer was told: %v", told)
	}
}
