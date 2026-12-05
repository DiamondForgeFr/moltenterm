// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package mission

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// ExecRunner is the door of every gh call of wavesrv: three identical reads asked at once start one gh program.
func TestExecRunnerStartsOneGhForIdenticalReadsInFlight(t *testing.T) {
	serialTest(t)
	root := t.TempDir()
	bin := filepath.Join(root, "bin")
	if err := os.MkdirAll(bin, 0755); err != nil {
		t.Fatal(err)
	}
	log, release := filepath.Join(root, "calls.log"), filepath.Join(root, "release")
	script := "#!/bin/sh\necho \"$@\" >> '" + log + "'\nwhile [ ! -e '" + release + "' ]; do sleep 0.05; done\necho '[{\"number\":3}]'\n"
	if err := os.WriteFile(filepath.Join(bin, "gh"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	useFakeLoginPath(t, &fakeLoginPath{bare: root, login: bin + string(os.PathListSeparator) + root, answers: true, known: true})
	dir := t.TempDir()
	before := sharedGithubClient().Stats()

	const askers = 3
	var wg sync.WaitGroup
	answers := make([]string, askers)
	errs := make([]error, askers)
	for i := 0; i < askers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			out, err := ExecRunner(context.Background(), dir, "gh", "pr", "list", "--state", "open")
			answers[i], errs[i] = string(out), err
		}()
	}
	waitUntil(t, "the readers to wait on one gh", func() bool {
		return sharedGithubClient().Stats().Shared-before.Shared == askers-1
	})
	if err := os.WriteFile(release, nil, 0644); err != nil {
		t.Fatal(err)
	}
	wg.Wait()
	for i := range answers {
		if errs[i] != nil || strings.TrimSpace(answers[i]) != `[{"number":3}]` {
			t.Fatalf("reader %d: %q, %v", i, answers[i], errs[i])
		}
	}
	calls, err := os.ReadFile(log)
	if err != nil || strings.Count(string(calls), "\n") != 1 || strings.TrimSpace(string(calls)) != "pr list --state open" {
		t.Fatalf("gh started: %q, %v", calls, err)
	}
	if _, err := ExecRunner(context.Background(), dir, "gh", "pr", "list", "--state", "open"); err != nil {
		t.Fatal(err)
	}
	if calls, _ := os.ReadFile(log); strings.Count(string(calls), "\n") != 2 {
		t.Fatalf("a read once the first ended is a read: %q", calls)
	}
}
