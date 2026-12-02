// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/spawns"
	"github.com/wavetermdev/waveterm/pkg/util/shellutil"
)

const loginPathMarker = "__MOLTEN_PATH__"
const loginPathTimeout = 8 * time.Second

// loginPathRecheckGap is how long a read stands before RecheckLoginPath starts the shell again: a program that is
// really missing must not start a login shell on every call that asks for it.
const loginPathRecheckGap = 30 * time.Second

// After a read that failed (a shell slower than loginPathTimeout on a loaded machine), the read is tried again after
// these delays, the last one repeating until a read succeeds (#2757).
var loginPathRetryDelays = []time.Duration{5 * time.Second, 30 * time.Second, 2 * time.Minute}

var loginPathOnce sync.Once
var loginPathLock sync.Mutex
var loginPath string

// loginPathKnown says loginPath came from the login shell; until then it is the process's own PATH, which may lack the
// user's tools, so nothing may be called missing from it.
var loginPathKnown bool
var loginPathReadAt time.Time
var loginPathFailures int
var loginPathReading chan struct{}
var loginPathRetryStop func()

// loginPathReader is readLoginPath; tests replace it. ok is false when the shell gave no PATH.
var loginPathReader = readLoginPath

// Tests replace the clock and the timer of the retries.
var loginPathNow = time.Now
var loginPathAfter = func(delay time.Duration, fn func()) func() {
	timer := time.AfterFunc(delay, fn)
	return func() { timer.Stop() }
}

// LoginPathEnv replaces the login shell's PATH: a test instance names its fake gh and agents there, since the login
// shell would put the real ones back in front of the PATH it was given.
const LoginPathEnv = "MOLTENTERM_LOGIN_PATH"

func readLoginPath() (string, bool) {
	if override := os.Getenv(LoginPathEnv); override != "" {
		return override, true
	}
	if runtime.GOOS == "windows" {
		return os.Getenv("PATH"), true
	}
	ctx, cancel := context.WithTimeout(context.Background(), loginPathTimeout)
	defer cancel()
	shell := shellutil.DetectLocalShellPath()
	cmd := spawns.Command(ctx, shell, "-l", "-i", "-c", "printf '\\n"+loginPathMarker+"%s\\n' \"$PATH\"")
	cmd.Stdin = nil
	out, err := cmd.Output()
	if err != nil && len(out) == 0 {
		return "", false
	}
	value := ""
	for _, line := range strings.Split(string(out), "\n") {
		if found, ok := strings.CutPrefix(line, loginPathMarker); ok && found != "" {
			value = found
		}
	}
	return value, value != ""
}

func getLoginPath() string {
	loginPathLock.Lock()
	defer loginPathLock.Unlock()
	return loginPath
}

func getLoginPathKnown() bool {
	loginPathLock.Lock()
	defer loginPathLock.Unlock()
	return loginPathKnown
}

func loginPathReadIsFresh() bool {
	loginPathLock.Lock()
	defer loginPathLock.Unlock()
	return !loginPathReadAt.IsZero() && loginPathNow().Sub(loginPathReadAt) < loginPathRecheckGap
}

// startLoginPathRead claims the read, or returns the read already in flight: callers that ask together share one shell.
func startLoginPathRead() (mine chan struct{}, inFlight chan struct{}) {
	loginPathLock.Lock()
	defer loginPathLock.Unlock()
	if loginPathReading != nil {
		return nil, loginPathReading
	}
	loginPathReading = make(chan struct{})
	return loginPathReading, nil
}

// readLoginPathNow reads the login shell's PATH, or waits for the read in flight. The shell runs outside the lock, so
// other callers keep the previous PATH meanwhile.
func readLoginPathNow() {
	mine, inFlight := startLoginPathRead()
	if inFlight != nil {
		<-inFlight
		return
	}
	value, ok := loginPathReader()
	finishLoginPathRead(mine, value, ok)
}

// finishLoginPathRead keeps a read's answer. A failed read never stands as the answer (#2757): a PATH already read
// stays; before the first good read the process's own PATH serves meanwhile, and the read is tried again later.
func finishLoginPathRead(mine chan struct{}, value string, ok bool) {
	loginPathLock.Lock()
	defer loginPathLock.Unlock()
	defer close(mine)
	loginPathReading = nil
	loginPathReadAt = loginPathNow()
	if ok {
		if loginPathFailures > 0 {
			log.Printf("[loginpath] login PATH: read from the login shell after %d failed tries\n", loginPathFailures)
		}
		loginPath, loginPathKnown, loginPathFailures = value, true, 0
		if loginPathRetryStop != nil {
			loginPathRetryStop()
			loginPathRetryStop = nil
		}
		return
	}
	if loginPathKnown {
		return
	}
	loginPath = os.Getenv("PATH")
	loginPathFailures++
	if loginPathRetryStop != nil {
		log.Printf("[loginpath] login PATH: try %d gave no PATH; the next try is already planned\n", loginPathFailures)
		return
	}
	delay := loginPathRetryDelays[min(loginPathFailures, len(loginPathRetryDelays))-1]
	log.Printf("[loginpath] login PATH: try %d gave no PATH (the login shell failed or took longer than %s); the app's own PATH serves meanwhile, next try in %s\n", loginPathFailures, loginPathTimeout, delay)
	loginPathRetryStop = loginPathAfter(delay, retryLoginPath)
}

func retryLoginPath() {
	clearLoginPathRetry()
	readLoginPathNow()
}

func clearLoginPathRetry() {
	loginPathLock.Lock()
	defer loginPathLock.Unlock()
	loginPathRetryStop = nil
}

// A Moltenterm opened from the Finder gets a bare PATH; git, gh, the project's tools and the coding agents are found
// through the user's login shell, read once and again on RefreshLoginPath. A read that failed is tried again on its own.
func LoginPath() string {
	loginPathOnce.Do(readLoginPathNow)
	return getLoginPath()
}

// LoginPathKnown says whether LoginPath came from the login shell. While it does not, a program missing from it may
// only be missing from the process's own PATH: nothing may be reported as not installed (#2757).
func LoginPathKnown() bool {
	loginPathOnce.Do(readLoginPathNow)
	return getLoginPathKnown()
}

// RefreshLoginPath reads the login shell's PATH again (FR-ONB-002, #1667): an installer that adds its folder to the
// shell's rc file (Kimi Code's ~/.kimi-code/bin) is seen without a restart. A failed read keeps the PATH already read.
func RefreshLoginPath() string {
	first := false
	loginPathOnce.Do(func() {
		first = true
		readLoginPathNow()
	})
	if !first {
		readLoginPathNow()
	}
	return getLoginPath()
}

// RecheckLoginPath is RefreshLoginPath for a program that was not found (#2757): the tool may have been installed
// meanwhile, or the PATH may not be read yet. A read younger than loginPathRecheckGap stands, so a program that is
// really missing does not start a login shell on every call.
func RecheckLoginPath() string {
	first := false
	loginPathOnce.Do(func() {
		first = true
		readLoginPathNow()
	})
	if !first && !loginPathReadIsFresh() {
		readLoginPathNow()
	}
	return getLoginPath()
}

// LookPathIn finds an executable in pathList, the way exec.LookPath does with $PATH.
func LookPathIn(name string, pathList string) string {
	for _, dir := range filepath.SplitList(pathList) {
		if dir == "" {
			continue
		}
		candidate := filepath.Join(dir, name)
		if runtime.GOOS == "windows" && filepath.Ext(candidate) == "" {
			candidate += ".exe"
		}
		info, err := os.Stat(candidate)
		if err != nil || info.IsDir() {
			continue
		}
		if runtime.GOOS != "windows" && info.Mode()&0111 == 0 {
			continue
		}
		return candidate
	}
	return ""
}
