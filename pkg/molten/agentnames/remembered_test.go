// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentnames

import "testing"

// #2626: a draw never gives a name another terminal remembers while another name is free; that terminal gets it back.
func TestADrawNeverTakesANameAnotherTerminalRemembers(t *testing.T) {
	t.Parallel()
	a := MakeAllocator([]string{"Alice", "Bruno"})
	a.intn = func(n int) int { return 0 }
	a.Prefer("b1", "Alice")
	if name, _ := a.Take("b2"); name != "Bruno" {
		t.Fatalf("b2 got %s, Alice is b1's", name)
	}
	if name, fresh := a.Take("b1"); name != "Alice" || fresh {
		t.Fatalf("b1 got %s (fresh %v), want its own Alice", name, fresh)
	}
}

// A project lock renames a new agent only: an agent that took its own remembered name keeps it when it settles.
func TestSettleKeepsTheOwnersRememberedName(t *testing.T) {
	t.Parallel()
	a := MakeAllocator([]string{"Alice", "Bruno", "Clara"})
	lockOf(a, "Clara", projectA)
	a.Prefer("b1", "Bruno")
	a.Take("b1")
	if name, changed := a.Settle("b1", projectA); changed || name != "Bruno" {
		t.Fatalf("an agent with its own name: %q changed %v", name, changed)
	}
	a.Take("b2")
	if name, changed := a.Settle("b2", projectA); !changed || name != "Clara" {
		t.Fatalf("a new agent of the project: %q changed %v", name, changed)
	}
}

// A locked name another owner remembers is not given to a new agent of the project.
func TestSettleSkipsALockedNameAnotherOwnerRemembers(t *testing.T) {
	t.Parallel()
	a := MakeAllocator([]string{"Alice", "Bruno", "Clara"})
	lockOf(a, "Clara", projectA)
	a.Prefer("owner", "Clara")
	ordinary, _ := a.Take("b1")
	if name, changed := a.Settle("b1", projectA); changed || name != ordinary {
		t.Fatalf("a new agent took the owner's Clara: %q changed %v", name, changed)
	}
	a.Take("owner")
	if name, _ := a.Settle("owner", projectA); name != "Clara" {
		t.Fatalf("the owner: %q", name)
	}
}
