// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package ticketref

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

type branchCase struct {
	Branch string `json:"branch"`
	Ticket int    `json:"ticket"`
}

type prCase struct {
	Closing []int  `json:"closing"`
	Branch  string `json:"branch"`
	Ticket  int    `json:"ticket"`
	From    string `json:"from"`
}

type branchCases struct {
	Default []branchCase `json:"default"`
	Naming  struct {
		Patterns map[string]string `json:"patterns"`
		Cases    []branchCase      `json:"cases"`
	} `json:"naming"`
	Pr []prCase `json:"pr"`
}

// The cases ticket-ref.test.ts reads too.
func readCases(t *testing.T) branchCases {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "branches.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases branchCases
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	return cases
}

func TestDefaultNaming(t *testing.T) {
	t.Parallel()
	for _, c := range readCases(t).Default {
		if got := Default().Branch(c.Branch); got != c.Ticket {
			t.Errorf("Default().Branch(%q) = %d, want %d", c.Branch, got, c.Ticket)
		}
		if got := MakeResolver(nil).Branch(c.Branch); got != c.Ticket {
			t.Errorf("MakeResolver(nil).Branch(%q) = %d, want %d", c.Branch, got, c.Ticket)
		}
		var none *Resolver
		if got := none.Branch(c.Branch); got != c.Ticket {
			t.Errorf("nil resolver Branch(%q) = %d, want %d", c.Branch, got, c.Ticket)
		}
	}
}

func TestDeclaredNamingThenDefault(t *testing.T) {
	t.Parallel()
	cases := readCases(t)
	r := MakeResolver(cases.Naming.Patterns)
	for _, c := range cases.Naming.Cases {
		if got := r.Branch(c.Branch); got != c.Ticket {
			t.Errorf("Branch(%q) = %d, want %d", c.Branch, got, c.Ticket)
		}
	}
}

func TestPrTicketClosingFirst(t *testing.T) {
	t.Parallel()
	for _, c := range readCases(t).Pr {
		n, from := Default().Ticket(c.Closing, c.Branch)
		if n != c.Ticket || from != c.From {
			t.Errorf("Ticket(%v, %q) = %d %q, want %d %q", c.Closing, c.Branch, n, from, c.Ticket, c.From)
		}
	}
}

func TestForReadsTheProjectNaming(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if got := OfBranch(dir, "feat/12-x"); got != 12 {
		t.Fatalf("no .saasfoundry.json: the default naming, got %d", got)
	}
	if got := OfBranch(dir, "story/44/x"); got != 0 {
		t.Fatalf("no .saasfoundry.json: story/44/x names nothing, got %d", got)
	}
	file := filepath.Join(dir, molten.ProjectSaaSFoundryFile)
	write := func(text string) {
		if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(`{"workflow":{"branchNaming":{"feature":"story/{N}/{description}"}}}`)
	if got := OfBranch(dir, "story/44/x"); got != 44 {
		t.Fatalf("declared naming: got %d", got)
	}
	if n, from := OfPr(dir, []int{7}, "story/44/x"); n != 7 || from != FromClosing {
		t.Fatalf("closing first: %d %q", n, from)
	}
	// A changed manifest is read again: another size, and a modification time set apart so a coarse clock tells too.
	write(`{"workflow":{"branchNaming":{"feature":"ticket-{N}"}}}`)
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(file, later, later); err != nil {
		t.Fatal(err)
	}
	if got := OfBranch(dir, "story/44/x"); got != 0 {
		t.Fatalf("the old naming stayed: got %d", got)
	}
	if got := OfBranch(dir, "ticket-45"); got != 45 {
		t.Fatalf("the new naming: got %d", got)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if got := OfBranch(dir, "ticket-45"); got != 0 {
		t.Fatalf("a removed manifest leaves the default naming: got %d", got)
	}
	if got := OfBranch("", "fix/3"); got != 3 {
		t.Fatalf("no folder: the default naming, got %d", got)
	}
}

func TestUnreadableManifestKeepsTheDefault(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, molten.ProjectSaaSFoundryFile), []byte(`{not json`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := OfBranch(dir, "fix/9-x"); got != 9 {
		t.Fatalf("got %d", got)
	}
	if ReadBranchNaming(dir) != nil {
		t.Fatal("an unreadable manifest declares nothing")
	}
}
