// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package onboarding

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #2904: the sign-in sheet follows the procedure of the catalog, one per agent that has accounts, and the command it shows
// is the vendor's (never the fake of the tests).
func TestSignInProcedureForTheAgentsThatHaveAccounts(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		agent string
		want  agentaccounts.SignInProcedure
	}{
		{"claude", agentaccounts.SignInProcedure{Kind: SignInKindCommand, Opens: SignInOpensBrowser, Command: "claude auth login"}},
		{"codex", agentaccounts.SignInProcedure{Kind: SignInKindCommand, Opens: SignInOpensBrowser, Command: "codex login"}},
		{"kimi", agentaccounts.SignInProcedure{Kind: SignInKindSlash, Opens: SignInOpensDevice, Slash: "/login", Command: "kimi"}},
	} {
		agent, _ := accountOf(t, tt.agent, "pro", "/home/dev/.x")
		if got := SignInProcedureFor(agent); got != tt.want {
			t.Errorf("%s: got %+v, want %+v", tt.agent, got, tt.want)
		}
	}
	if got := SignInProcedureFor(agentaccounts.Agent{ProfileId: "nobody"}); got != (agentaccounts.SignInProcedure{}) {
		t.Errorf("an agent the catalog does not know: %+v", got)
	}
}

func accountOf(t *testing.T, agentId string, id string, folder string) (agentaccounts.Agent, agentaccounts.Account) {
	t.Helper()
	agent, ok := agentaccounts.FindAgent(agentId)
	if !ok {
		t.Fatalf("no agent %s", agentId)
	}
	return agent, agentaccounts.Account{Id: id, Agent: agentId, Name: id, Folder: folder}
}

// The sign-in terminal of an account: the vendor's command, from the catalog, with the account's folder in its
// environment, the default folder's account having the variable removed. It is not the agent card's terminal: the card's
// check must never take it for the default folder's (FR-ACCT-002: signing in a new folder never signs the default out).
func TestAccountSignInBlockMeta(t *testing.T) {
	t.Setenv(TestSignInDirEnv, "")
	for _, tt := range []struct {
		agent   string
		folder  string
		command string
		varName string
	}{
		{"claude", "/home/dev/.claude-pro", "claude auth login", "CLAUDE_CONFIG_DIR"},
		{"codex", "/home/dev/.codex-pro", "codex login", "CODEX_HOME"},
		{"kimi", "/home/dev/.kimi-pro", "kimi", "KIMI_CODE_HOME"},
	} {
		agent, account := accountOf(t, tt.agent, "pro", tt.folder)
		meta, err := SignInBlockMetaForAccount(agent, account, "Sign in as Pro'; rm -rf ~ #\n", "/opt/bin:/usr/bin")
		if err != nil {
			t.Fatalf("%s: %v", tt.agent, err)
		}
		cmd := meta.GetString(waveobj.MetaKey_Cmd, "")
		if runtime.GOOS != "windows" && !strings.HasSuffix(cmd, "; "+tt.command) {
			t.Errorf("%s: command %q, want the catalog's %q after the note", tt.agent, cmd, tt.command)
		}
		if strings.Contains(cmd, "rm -rf ~ #\n") || strings.Count(cmd, "rm -rf") != 1 || !strings.Contains(cmd, `'\''`) {
			t.Errorf("%s: the note is not quoted: %q", tt.agent, cmd)
		}
		env, _ := meta[waveobj.MetaKey_CmdEnv].(map[string]any)
		if env[tt.varName] != tt.folder || env["PATH"] != "/opt/bin:/usr/bin" {
			t.Errorf("%s: cmd:env %v", tt.agent, env)
		}
		if meta.GetString(waveobj.MetaKey_Controller, "") != "cmd" || meta.GetBool(waveobj.MetaKey_CmdCloseOnExit, true) || !meta.GetBool(waveobj.MetaKey_CmdRunOnce, false) {
			t.Errorf("%s: the terminal must be a one-shot command kept readable: %v", tt.agent, meta)
		}
		if _, has := meta[SignInBlockMetaKey]; has {
			t.Errorf("%s: the account's sign-in carries the agent card's marker", tt.agent)
		}
		if strings.Contains(cmd, tt.folder) {
			t.Errorf("%s: the folder is in the command line, not only its environment: %q", tt.agent, cmd)
		}
	}
	agent, perso := accountOf(t, "claude", "perso", "")
	meta, err := SignInBlockMetaForAccount(agent, perso, "", "")
	if err != nil {
		t.Fatal(err)
	}
	env, _ := meta[waveobj.MetaKey_CmdEnv].(map[string]any)
	if env["CLAUDE_CONFIG_DIR"] != waveobj.MetaMap_DeleteSentinel {
		t.Errorf("the default folder's account: cmd:env %v, want the variable removed", env)
	}
	if _, has := env["PATH"]; has {
		t.Errorf("no PATH given: %v", env)
	}
}

// With the test fakes, the sign-in line is the fake of the agent's profile: the tests never start a real agent.
func TestAccountSignInUsesTheFakeOfTheTests(t *testing.T) {
	fakes := t.TempDir()
	t.Setenv(TestSignInDirEnv, fakes)
	agent, account := accountOf(t, "claude", "pro", "/x")
	if _, err := SignInBlockMetaForAccount(agent, account, "", ""); err == nil {
		t.Error("a fake that is not there was ignored: the real CLI would have started")
	}
	writeScript(t, filepath.Join(fakes, "claude-code.sh"), "exit 0\n")
	meta, err := SignInBlockMetaForAccount(agent, account, "", "")
	if err != nil || !strings.HasPrefix(meta.GetString(waveobj.MetaKey_Cmd, ""), "sh ") {
		t.Errorf("got %v %v", meta, err)
	}
}

// The status command is asked about the account: its folder is in its environment, or its variable removed for the
// default folder, whatever wavesrv inherited. It runs only once the sign-in command ended with 0.
func TestAccountSignInCheckAsksTheStatusCommandAboutTheAccount(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake status scripts are sh")
	}
	fakes := t.TempDir()
	t.Setenv(TestSignInDirEnv, fakes)
	t.Setenv("CLAUDE_CONFIG_DIR", "/wavesrv/own")
	seen := filepath.Join(fakes, "seen.txt")
	writeScript(t, filepath.Join(fakes, "claude-code-status.sh"), `printf '%s' "${CLAUDE_CONFIG_DIR-UNSET}" > `+seen+"\necho 'Logged in as dev@example.com'\n")
	read := func() string {
		data, err := os.ReadFile(seen)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	ctx := context.Background()
	agent, pro := accountOf(t, "claude", "pro", "/home/dev/.claude-pro")
	useFakeSignInExit(t, SignInExit{Ended: true, ExitCode: 0}, true)
	check, err := CheckSignInDoneForAccount(ctx, agent, pro, "block", "")
	if err != nil || !check.Ended || !check.SignedIn || check.CheckedBy != agentaccounts.CheckedByStatus {
		t.Fatalf("got %+v %v", check, err)
	}
	if got := read(); got != "/home/dev/.claude-pro" {
		t.Errorf("the status command saw CLAUDE_CONFIG_DIR=%q, want the account's folder", got)
	}
	_, perso := accountOf(t, "claude", "perso", "")
	if check, err = CheckSignInDoneForAccount(ctx, agent, perso, "block", ""); err != nil || !check.SignedIn {
		t.Fatalf("got %+v %v", check, err)
	}
	if got := read(); got != "UNSET" {
		t.Errorf("the status command of the default account saw CLAUDE_CONFIG_DIR=%q, want it removed", got)
	}
	if os.Getenv("CLAUDE_CONFIG_DIR") != "/wavesrv/own" {
		t.Error("the check changed wavesrv's own environment")
	}
}

func TestAccountSignInCheckFailures(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake status scripts are sh")
	}
	fakes := t.TempDir()
	t.Setenv(TestSignInDirEnv, fakes)
	writeScript(t, filepath.Join(fakes, "codex-status.sh"), "echo 'Not logged in'\nexit 1\n")
	ctx := context.Background()
	agent, account := accountOf(t, "codex", "cpro", "/home/dev/.codex-pro")
	for _, tt := range []struct {
		name      string
		exit      SignInExit
		ok        bool
		wantEnded bool
		wantCode  int
	}{
		{"the command still runs", SignInExit{}, true, false, 0},
		{"its controller is gone", SignInExit{Ended: true}, false, false, 0},
		{"the command failed", SignInExit{Ended: true, ExitCode: 1}, true, true, 1},
		{"the command ended well and the status denies it", SignInExit{Ended: true, ExitCode: 0}, true, true, 0},
	} {
		useFakeSignInExit(t, tt.exit, tt.ok)
		check, err := CheckSignInDoneForAccount(ctx, agent, account, "block", "")
		if err != nil || check.SignedIn || check.Ended != tt.wantEnded || check.ExitCode != tt.wantCode {
			t.Errorf("%s: %+v %v", tt.name, check, err)
		}
	}
}

// Kimi Code has no status command: the check is that its credentials file exists in the account's folder, looked for and
// never opened, and it does not wait for the terminal to end (the developer may leave the agent open once signed in).
func TestKimiAccountSignInChecksTheCredentialsFileExists(t *testing.T) {
	t.Setenv(TestSignInDirEnv, "")
	useFakeSignInExit(t, SignInExit{}, true)
	folder := t.TempDir()
	agent, account := accountOf(t, "kimi", "kpro", folder)
	ctx := context.Background()
	check, err := CheckSignInDoneForAccount(ctx, agent, account, "block", "")
	if err != nil || check.SignedIn {
		t.Fatalf("no credentials yet: %+v %v", check, err)
	}
	dir := filepath.Join(folder, "credentials")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "kimi-code.json")
	if err := os.WriteFile(file, []byte("not read"), 0o000); err != nil {
		t.Fatal(err)
	}
	check, err = CheckSignInDoneForAccount(ctx, agent, account, "block", "")
	if err != nil || !check.SignedIn || check.CheckedBy != agentaccounts.CheckedByCredentials || check.Ended {
		t.Errorf("a credentials file the check cannot open: %+v %v, want it found by its existence alone", check, err)
	}
	if runtime.GOOS != "windows" && os.Getuid() != 0 {
		if _, err := os.ReadFile(file); err == nil {
			t.Error("the file is readable, so the test proves nothing")
		}
	}
	// Another folder's credentials are not this account's.
	_, other := accountOf(t, "kimi", "other", t.TempDir())
	if check, _ = CheckSignInDoneForAccount(ctx, agent, other, "block", ""); check.SignedIn {
		t.Error("an account took another folder's sign-in")
	}
}

// The records of the accounts and the agent cards share one folder and one way of naming a file.
func TestAccountRecordsShareTheCardsFolder(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if got := signInRecordPath(dir, "claude-code"); got != agentaccounts.SignInRecordPath(dir, "claude-code") {
		t.Errorf("%s", got)
	}
	if err := recordSignIn(dir, "claude-code", SignInCheckedByStatus); err != nil {
		t.Fatal(err)
	}
	if !agentaccounts.SignInRecorded(dir, "claude-code") || agentaccounts.SignInRecorded(dir, "claude-code@pro") {
		t.Error("the card's record reads as the default folder's, and as no account's")
	}
	if err := agentaccounts.RecordSignIn(dir, "claude-code@pro", agentaccounts.CheckedByStatus, time.Now()); err != nil {
		t.Fatal(err)
	}
	if signInRecorded(dir, "claude-code@pro") != true {
		t.Error("an account's record is in the cards' folder")
	}
}
