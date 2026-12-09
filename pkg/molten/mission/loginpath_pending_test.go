// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package mission

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// fakeLoginPath stands for molten's login PATH: until the shell answers, the PATH is the process's bare one and is not
// known; a recheck reads the shell again.
type fakeLoginPath struct {
	lock     sync.Mutex
	bare     string
	login    string
	answers  bool
	known    bool
	rechecks int
}

func (f *fakeLoginPath) path() string {
	f.lock.Lock()
	defer f.lock.Unlock()
	if f.known {
		return f.login
	}
	return f.bare
}

func (f *fakeLoginPath) isKnown() bool {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.known
}

func (f *fakeLoginPath) recheck() string {
	f.lock.Lock()
	f.rechecks++
	if f.answers {
		f.known = true
	}
	f.lock.Unlock()
	return f.path()
}

func (f *fakeLoginPath) shellAnswers() {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.answers = true
}

func (f *fakeLoginPath) recheckCount() int {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.rechecks
}

func useFakeLoginPath(t *testing.T, f *fakeLoginPath) {
	t.Helper()
	savedRead, savedKnown, savedRecheck, savedBin := readLoginPath, loginPathKnown, recheckLoginPath, appBinDir
	readLoginPath, loginPathKnown, recheckLoginPath = f.path, f.isKnown, f.recheck
	appBinDir = func() string { return "" }
	t.Cleanup(func() {
		readLoginPath, loginPathKnown, recheckLoginPath, appBinDir = savedRead, savedKnown, savedRecheck, savedBin
	})
	// The process's own PATH is the bare one of an app opened from the Finder: no gh there, not even ghguard's.
	t.Setenv("PATH", f.bare)
}

func writeFakeGh(t *testing.T, dir string) {
	t.Helper()
	script := "#!/bin/sh\nif [ \"$1 $2\" = \"repo view\" ]; then echo '{\"nameWithOwner\":\"acme/app\",\"url\":\"https://github.com/acme/app\"}'; exit 0; fi\n" +
		"if [ \"$1 $2\" = \"api graphql\" ]; then echo '{\"data\":{\"repository\":{\"nameWithOwner\":\"acme/app\",\"url\":\"https://github.com/acme/app\",\"prs\":{\"nodes\":[]},\"releases\":{\"nodes\":[]}},\"merged\":{\"nodes\":[]}}}'; exit 0; fi\necho '[]'\n"
	if err := os.WriteFile(filepath.Join(dir, "gh"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
}

// #2757: under load the login shell took longer than its timeout, and the Integration panel said gh was not installed
// for the whole session. While the login PATH is not read, a missing gh is a retry, never "not installed"; once the
// shell answers, gh is found on the next read.
func TestGhIsNotMissingWhileTheLoginPathIsNotRead(t *testing.T) {
	serialTest(t)
	root := t.TempDir()
	bare := filepath.Join(root, "usr-bin")
	homebrew := filepath.Join(root, "opt-homebrew-bin")
	for _, dir := range []string{bare, homebrew} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
	}
	writeFakeGh(t, homebrew)
	login := &fakeLoginPath{bare: bare, login: homebrew + string(os.PathListSeparator) + bare}
	useFakeLoginPath(t, login)
	dir := t.TempDir()

	_, err := ExecRunner(context.Background(), dir, "gh", "repo", "view")
	var missing *MissingProgramError
	var pending *LoginPathPendingError
	if errors.As(err, &missing) || !errors.As(err, &pending) {
		t.Fatalf("gh before the login PATH is read: %v (%T), want a LoginPathPendingError", err, err)
	}
	if login.recheckCount() != 1 {
		t.Fatalf("rechecks = %d: a program not found reads the login PATH once more", login.recheckCount())
	}
	snap := CollectGithub(context.Background(), ExecRunner, dir)
	if snap.State == GithubStateNoGh {
		t.Fatalf("the Integration state is %q while the login PATH is not read: %s", snap.State, snap.Message)
	}
	if snap.State != GithubStateError || !strings.Contains(snap.Message, "trying again") {
		t.Fatalf("state = %q, message %q: want a retry", snap.State, snap.Message)
	}

	login.shellAnswers()
	out, err := ExecRunner(context.Background(), dir, "gh", "repo", "view")
	if err != nil || !strings.Contains(string(out), "acme/app") {
		t.Fatalf("gh once the shell answered: %q, %v", out, err)
	}
	if snap := CollectGithub(context.Background(), ExecRunner, dir); snap.State != GithubStateOk || snap.Repo != "acme/app" {
		t.Fatalf("CollectGithub once the shell answered: state %q, repo %q, %s", snap.State, snap.Repo, snap.Message)
	}
}

// Missing is said only from a login PATH that really came from the shell, and only after one more read.
func TestGhIsMissingFromAKnownLoginPath(t *testing.T) {
	serialTest(t)
	root := t.TempDir()
	login := &fakeLoginPath{bare: root, login: root, answers: true, known: true}
	useFakeLoginPath(t, login)
	_, err := ExecRunner(context.Background(), t.TempDir(), "gh", "repo", "view")
	var missing *MissingProgramError
	if !errors.As(err, &missing) {
		t.Fatalf("gh missing from a known login PATH: %v (%T)", err, err)
	}
	if login.recheckCount() != 1 {
		t.Fatalf("rechecks = %d, want one before saying missing", login.recheckCount())
	}
	if snap := CollectGithub(context.Background(), ExecRunner, t.TempDir()); snap.State != GithubStateNoGh {
		t.Fatalf("state = %q, want %q", snap.State, GithubStateNoGh)
	}
}

// #2757: ci.prepare's `npm install` failed with exit 127 on the bare PATH. A CI job, a build or a run reads the login
// PATH once more first while it is not known.
func TestStepEnvReadsTheLoginPathFirstWhileItIsNotKnown(t *testing.T) {
	serialTest(t)
	root := t.TempDir()
	homebrew := filepath.Join(root, "opt-homebrew-bin")
	login := &fakeLoginPath{bare: root, login: homebrew + string(os.PathListSeparator) + root, answers: true}
	useFakeLoginPath(t, login)

	if got := pathOf(ciJobEnv(nil)); got != login.login {
		t.Fatalf("a CI job's PATH = %q, want the login shell's %q", got, login.login)
	}
	if login.recheckCount() != 1 {
		t.Fatalf("rechecks = %d, want 1", login.recheckCount())
	}
	ciJobEnv(nil)
	if login.recheckCount() != 1 {
		t.Fatalf("a known login PATH was read again: %d rechecks", login.recheckCount())
	}
}

func pathOf(env []string) string {
	for _, kv := range env {
		if value, ok := strings.CutPrefix(kv, "PATH="); ok {
			return value
		}
	}
	return ""
}
