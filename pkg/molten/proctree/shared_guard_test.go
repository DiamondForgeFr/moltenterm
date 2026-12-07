// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package proctree

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// A loop or a view that reads the process table takes the shared read (Cached); a caller that needs the table as it is
// reads it itself (Read), and says why here. A new reader of the table is a line of this list, so that no loop goes back
// to a read of its own without the reason being written (#2845).
type tableUse struct {
	// read: the file reads the table itself; shared: it takes the shared table.
	read, shared bool
	why          string
}

var tableUses = map[string]tableUse{
	"pkg/molten/attention/procwatch.go":             {read: true, why: "the first look after a command starts has to see the agent's process; its read is the one the others share"},
	"pkg/molten/attention/agentintegrationstore.go": {shared: true, why: "the reports kept before a restart, read once at the start"},
	"pkg/molten/keepawake/route.go":                 {read: true, why: "the process of an agent's hook has just started: it is in no older table"},
	"pkg/molten/keepawake/busy.go":                  {shared: true, why: "the keep-awake sampler looks again every 1.5 to 5 s"},
	"pkg/molten/companion/route.go":                 {read: true, shared: true, why: "the process links loop shares; the lead's evidence of a sub-agent's work (#2783) needs the table as it is"},
	"pkg/molten/sessions/sources.go":                {shared: true, why: "the sessions list looks again on an event, at least 1 s after its last look, and every 30 s"},
	"pkg/molten/resources/reading.go":               {shared: true, why: "the views of the computer, built on request"},
	"pkg/molten/resources/holders.go":               {read: true, shared: true, why: "the measure of the places is a view; the wrapper's own identity is read by the command, a process that has just started"},
	"pkg/molten/resources/hold.go":                  {read: true, why: "the process that takes a place has just started"},
	"pkg/molten/resources/resources_unix.go":        {read: true, why: "the sweep frees a place whose process is not in the table: a process that has just started must be"},
	"pkg/molten/mission/worktree_lock.go":           {read: true, shared: true, why: "a holder the shared table lacks may have started after it was read: only a table read now says it ended"},
	"pkg/molten/mission/leftover_owner.go":          {shared: true, why: "who owns a worktree, shown in the answer of Upcoming"},
	"pkg/molten/mission/branches_trees.go":          {read: true, why: "a worktree is cleaned up only when no process works in it, a process that has just started included"},
	"pkg/molten/mission/testcontext.go":             {read: true, why: "the served versions are stopped, and the stop waits for the processes to end"},
	"pkg/molten/termupdate/route.go":                {read: true, why: "the terminal's foreground decides whether an agent is asked to restart or is typed into"},
	"cmd/wsh/cmd/wshcmd-molten-agentidentity.go":    {read: true, why: "a command that lives for one call: there is nothing to share"},
}

var (
	ownReadPattern    = regexp.MustCompile(`proctree\.Read([^A-Za-z]|$)`)
	sharedReadPattern = regexp.MustCompile(`proctree\.Cached(Reader)?([^A-Za-z]|$)`)
)

func TestEveryReadOfTheTableIsSharedOrSaysWhy(t *testing.T) {
	root := filepath.Join("..", "..", "..")
	found := map[string]tableUse{}
	for _, dir := range []string{"pkg", "cmd"} {
		err := filepath.WalkDir(filepath.Join(root, dir), func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return nil
			}
			rel, err := filepath.Rel(root, path)
			if err != nil {
				return err
			}
			rel = filepath.ToSlash(rel)
			if strings.HasPrefix(rel, "pkg/molten/proctree/") {
				return nil
			}
			src, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			use := tableUse{read: ownReadPattern.Match(src), shared: sharedReadPattern.Match(src)}
			if use.read || use.shared {
				found[rel] = use
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	var files []string
	for file := range found {
		files = append(files, file)
	}
	for file := range tableUses {
		if _, ok := found[file]; !ok {
			files = append(files, file)
		}
	}
	slices.Sort(files)
	files = slices.Compact(files)
	for _, file := range files {
		want, listed := tableUses[file]
		got, reads := found[file]
		switch {
		case !listed:
			t.Errorf("%s reads the process table (read %v, shared %v) and is not in tableUses: take proctree.Cached(proctree.MaxAgeLoop), or add the line that says why it needs the table as it is", file, got.read, got.shared)
		case !reads:
			t.Errorf("%s no longer reads the process table: take its line out of tableUses", file)
		case got.read != want.read || got.shared != want.shared:
			t.Errorf("%s reads the table with read %v, shared %v; tableUses says read %v, shared %v (%s)", file, got.read, got.shared, want.read, want.shared, want.why)
		}
	}
}
