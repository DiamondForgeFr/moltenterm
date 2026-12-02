// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"path/filepath"
	"sync"
	"testing"
	"time"
)

type fakeLoginShell struct {
	lock  sync.Mutex
	path  string
	ok    bool
	reads int
}

func (f *fakeLoginShell) read() (string, bool) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.reads++
	return f.path, f.ok
}

func (f *fakeLoginShell) answer(path string, ok bool) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.path, f.ok = path, ok
}

func (f *fakeLoginShell) readCount() int {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.reads
}

// fakeRetryTimer holds the retries the login PATH plans, for the test to fire; nothing waits on a real clock.
type fakeRetryTimer struct {
	delays []time.Duration
	fns    []func()
}

func (f *fakeRetryTimer) after(delay time.Duration, fn func()) func() {
	f.delays = append(f.delays, delay)
	f.fns = append(f.fns, fn)
	index := len(f.fns) - 1
	return func() { f.fns[index] = nil }
}

func (f *fakeRetryTimer) fireLast(t *testing.T) {
	t.Helper()
	if len(f.fns) == 0 || f.fns[len(f.fns)-1] == nil {
		t.Fatal("no retry is planned")
	}
	f.fns[len(f.fns)-1]()
}

// useFakeLoginShell starts the login PATH over with a fake shell, a clock and a retry timer of the test's own.
func useFakeLoginShell(t *testing.T, path string, ok bool) (*fakeLoginShell, *fakeRetryTimer, *time.Time) {
	t.Helper()
	shell := &fakeLoginShell{path: path, ok: ok}
	timer := &fakeRetryTimer{}
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	savedReader, savedNow, savedAfter := loginPathReader, loginPathNow, loginPathAfter
	reset := func() {
		loginPathOnce = sync.Once{}
		loginPath, loginPathKnown, loginPathReadAt, loginPathFailures = "", false, time.Time{}, 0
		loginPathReading, loginPathRetryStop = nil, nil
	}
	reset()
	loginPathReader, loginPathNow, loginPathAfter = shell.read, func() time.Time { return now }, timer.after
	t.Cleanup(func() {
		loginPathReader, loginPathNow, loginPathAfter = savedReader, savedNow, savedAfter
		reset()
	})
	return shell, timer, &now
}

// #1667: a CLI installed after launch in a folder the shell's rc file adds is found once the PATH is read again.
func TestRefreshLoginPathSeesAFolderAddedAfterLaunch(t *testing.T) {
	root := t.TempDir()
	before := filepath.Join(root, "usr-bin")
	added := filepath.Join(root, ".kimi-code", "bin")
	shell, _, _ := useFakeLoginShell(t, before, true)

	RefreshLoginPath()
	if got := LoginPath(); got != before {
		t.Fatalf("LoginPath = %q, want %q", got, before)
	}
	current := before + string(filepath.ListSeparator) + added
	shell.answer(current, true)
	if got := LoginPath(); got != before {
		t.Fatalf("LoginPath re-read the shell without a refresh: %q", got)
	}
	if got := RefreshLoginPath(); got != current {
		t.Fatalf("RefreshLoginPath = %q, want %q", got, current)
	}
	if got := LoginPath(); got != current {
		t.Fatalf("LoginPath after refresh = %q, want %q", got, current)
	}
	shell.answer("", false)
	if got := RefreshLoginPath(); got != current {
		t.Fatalf("a failed read replaced the PATH: %q", got)
	}
	if !LoginPathKnown() {
		t.Fatal("a failed refresh made the PATH already read unknown")
	}
}

// #2757: a login shell slower than the timeout under load gave no PATH, and that fallback was kept for the session.
// Now it serves only meanwhile: the read is tried again, and the next good one replaces it.
func TestAFailedLoginPathReadIsTriedAgainUntilOneSucceeds(t *testing.T) {
	root := t.TempDir()
	bare := filepath.Join(root, "usr-bin")
	login := filepath.Join(root, "opt-homebrew-bin") + string(filepath.ListSeparator) + bare
	t.Setenv("PATH", bare)
	shell, timer, _ := useFakeLoginShell(t, "", false)

	if got := LoginPath(); got != bare {
		t.Fatalf("LoginPath before any good read = %q, want the process's own %q", got, bare)
	}
	if LoginPathKnown() {
		t.Fatal("the process's own PATH is reported as the login shell's")
	}
	if len(timer.delays) != 1 || timer.delays[0] != loginPathRetryDelays[0] {
		t.Fatalf("planned retries = %v, want one after %v", timer.delays, loginPathRetryDelays[0])
	}

	timer.fireLast(t)
	if LoginPathKnown() || len(timer.delays) != 2 || timer.delays[1] != loginPathRetryDelays[1] {
		t.Fatalf("a second failure: known %v, retries %v", LoginPathKnown(), timer.delays)
	}
	timer.fireLast(t)
	timer.fireLast(t)
	last := loginPathRetryDelays[len(loginPathRetryDelays)-1]
	if len(timer.delays) != 4 || timer.delays[2] != last || timer.delays[3] != last {
		t.Fatalf("the retries do not keep going at the last delay: %v", timer.delays)
	}

	shell.answer(login, true)
	timer.fireLast(t)
	if got := LoginPath(); got != login || !LoginPathKnown() {
		t.Fatalf("after a good retry: LoginPath = %q, known %v", got, LoginPathKnown())
	}
	if len(timer.delays) != 4 {
		t.Fatalf("a retry was planned after a good read: %v", timer.delays)
	}
	if reads := shell.readCount(); reads != 5 {
		t.Fatalf("reads = %d, want 5", reads)
	}
}

// #2757: a good read made by a caller cancels the planned retry.
func TestAGoodRefreshStopsThePlannedRetry(t *testing.T) {
	shell, timer, _ := useFakeLoginShell(t, "", false)
	LoginPath()
	shell.answer("/opt/homebrew/bin:/usr/bin", true)
	RefreshLoginPath()
	if len(timer.fns) != 1 {
		t.Fatalf("planned retries = %v, want one", timer.delays)
	}
	if timer.fns[0] != nil {
		t.Fatal("the planned retry was not stopped")
	}
	if !LoginPathKnown() {
		t.Fatal("the good refresh did not make the PATH known")
	}
}

// #2757: a program not found re-reads the PATH once, but a really missing one does not start a shell on every call.
func TestRecheckLoginPathReadsAgainOnlyAfterTheGap(t *testing.T) {
	shell, _, now := useFakeLoginShell(t, "/usr/bin", true)
	LoginPath()
	shell.answer("/usr/bin:/opt/new/bin", true)
	if got := RecheckLoginPath(); got != "/usr/bin" || shell.readCount() != 1 {
		t.Fatalf("a recheck right after a read started the shell: %q, %d reads", got, shell.readCount())
	}
	*now = now.Add(loginPathRecheckGap)
	if got := RecheckLoginPath(); got != "/usr/bin:/opt/new/bin" || shell.readCount() != 2 {
		t.Fatalf("a recheck after the gap: %q, %d reads", got, shell.readCount())
	}
}
