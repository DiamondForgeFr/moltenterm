// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package ticketref

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// The repository root, from this package's folder.
const repoRoot = "../../.."

// The folders whose code reads branches.
var guardRoots = []string{"cmd", "pkg", "frontend", "emain"}

// The resolver itself, in Go and in the renderer.
var resolverFiles = map[string]bool{
	"pkg/molten/ticketref/ticketref.go":       true,
	"frontend/moltenterm-shell/ticket-ref.ts": true,
}

// Expressions that read a number out of a branch name but name no ticket, each with its reason.
var guardExceptions = map[string]string{
	// The images and mockups branches (screenshots/pr-12, assets/12-…) name a ticket or a pull request, which
	// "Move into pr-assets" (#2606) tells apart by the pr- prefix: not a ticket's work branch.
	"pkg/molten/mission/branches_resources.go": "resource branches name a ticket or a pull request",
}

// The mark of a branch-to-ticket expression: a captured number followed by the end of a segment, "(\d+)(?:-|$)",
// "(\d{1,9})(?:[-_]|$)", "([0-9]+)(?:[-/]|$)".
var branchTicketMark = regexp.MustCompile(`\((?:\\\\?d|\[0-9\])(?:\+|\{1,\d+\})\)\(\?:[^()]*\|\$\)`)

// Every file of the guarded folders, read while the test starts (scan once, assert after).
func scanBranchTicketExpressions(t *testing.T) []string {
	t.Helper()
	var found []string
	for _, root := range guardRoots {
		base := filepath.Join(repoRoot, root)
		err := filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				switch d.Name() {
				case "node_modules", "testdata", "dist":
					if path != base {
						return filepath.SkipDir
					}
				}
				return nil
			}
			name := d.Name()
			if !strings.HasSuffix(name, ".go") && !strings.HasSuffix(name, ".ts") && !strings.HasSuffix(name, ".tsx") {
				return nil
			}
			if strings.HasSuffix(name, "_test.go") || strings.Contains(name, ".test.") || strings.HasSuffix(name, ".d.ts") {
				return nil
			}
			rel, err := filepath.Rel(repoRoot, path)
			if err != nil {
				return err
			}
			rel = filepath.ToSlash(rel)
			if resolverFiles[rel] || guardExceptions[rel] != "" {
				return nil
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			for i, line := range strings.Split(string(data), "\n") {
				if branchTicketMark.MatchString(line) {
					found = append(found, rel+":"+strconv.Itoa(i+1)+": "+strings.TrimSpace(line))
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	sort.Strings(found)
	return found
}

// TestNoOtherBranchTicketExpression (#2700): a branch is read for its ticket by this package (Go) or ticket-ref.ts (the
// renderer), nowhere else. Five rules once disagreed: feat/12-x was ticket 12 in Reviews and none in the companion.
func TestNoOtherBranchTicketExpression(t *testing.T) {
	t.Parallel()
	found := scanBranchTicketExpressions(t)
	for _, f := range found {
		t.Errorf("a branch-to-ticket expression outside the resolver: %s\n\tuse ticketref (Go) or ticket-ref.ts (renderer)", f)
	}
}

// The guard sees the forms the audit found, so a new one cannot pass it by its spelling.
func TestGuardMarkSeesTheKnownForms(t *testing.T) {
	t.Parallel()
	for _, line := range []string{
		"var defaultTicketBranchRe = regexp.MustCompile(`^[A-Za-z]+/(\\d+)(?:[-_]|$)`)",
		"var branchTicketPattern = regexp.MustCompile(`^(?:feature|fix)/(\\d+)(?:-|$)`)",
		"branchTicketRegex = regexp.MustCompile(`^(?:feature|fix)/(\\d{1,9})(?:-|$)`)",
		"var defaultBranchTicketRe = regexp.MustCompile(`^[A-Za-z0-9_.-]+/(\\d+)(?:-|$)`)",
		"const BranchTicket = /(?:^|\\/)(\\d+)(?:[-_]|$)/;",
		"const BranchTicketRegex = /^(?:feature|fix)\\/(\\d{1,9})(?:-|$)/;",
		`var re = regexp.MustCompile("^fix/(\\d+)(?:-|$)")`,
		"const r = /^x\\/([0-9]+)(?:-|$)/;",
	} {
		if !branchTicketMark.MatchString(line) {
			t.Errorf("the guard misses %s", line)
		}
	}
	for _, line := range []string{
		"var textTicketRegex = regexp.MustCompile(`(?:^|[^\\w&#/])#(\\d{1,9})\\b`)",
		"const pull = /^Merge pull request #(\\d+) from [^/\\s]+\\/(\\S+)/;",
	} {
		if branchTicketMark.MatchString(line) {
			t.Errorf("the guard flags what names no branch: %s", line)
		}
	}
}
