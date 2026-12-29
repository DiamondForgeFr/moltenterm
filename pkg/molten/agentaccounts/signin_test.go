// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

func TestSignInStartMakesTheSignInTerminalOfTheAccount(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	if err := os.RemoveAll(pro.Folder); err != nil {
		t.Fatal(err)
	}
	res, err := f.svc.SignInStart(context.Background(), SignInRequest{Id: "pro", Note: "Sign in as Pro"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Meta[SignInMetaKey] != "pro" || res.Meta["note"] != "Sign in as Pro" || res.Meta[waveobj.MetaKey_Cmd] != "claude-code login" {
		t.Errorf("got %v", res.Meta)
	}
	if runtime.GOOS != "windows" {
		if got := modeOf(t, pro.Folder); got != 0o700 {
			t.Errorf("a folder made for the sign-in is %04o, want 0700", got)
		}
	}
	if !f.svc.isSigningIn("pro") {
		t.Error("the account does not read as checking")
	}
	if _, err := f.svc.SignInStart(context.Background(), SignInRequest{Id: "nobody"}); err == nil || codeOf(t, err) != "accounts.notFound" {
		t.Errorf("an unknown account: %v", err)
	}
}

// The record of an account is its own: signing in a new folder never touches the default folder's state, and the other way.
func TestSignInDoneRecordsPerAccountAndNeverTouchesTheDefault(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addBlock("signin", waveobj.MetaMapType{SignInMetaKey: "pro"})
	f.addBlock("other", waveobj.MetaMapType{SignInMetaKey: "perso"})
	f.addBlock("plain", nil)
	f.addWorkspace("ws", nil)
	ctx := context.Background()
	f.checkReply = SignInCheck{Ended: true, ExitCode: 0, SignedIn: true, CheckedBy: CheckedByStatus}
	res, err := f.svc.SignInDone(ctx, SignInDoneRequest{Id: "pro", BlockId: "signin"})
	if err != nil || !res.SignedIn || res.CheckedBy != CheckedByStatus || res.Bound {
		t.Fatalf("got %+v %v", res, err)
	}
	if !SignInRecorded(f.dataDir, "claude-code@pro") {
		t.Error("no record for the account")
	}
	if SignInRecorded(f.dataDir, "claude-code") {
		t.Error("signing in Pro recorded the default folder as signed in")
	}
	if len(f.synced) != 1 || f.synced[0].Id != "pro" {
		t.Errorf("the guides were not synced after the sign-in: %+v", f.synced)
	}
	list, _ := f.svc.List(ctx)
	states := map[string]string{}
	for _, a := range list.Accounts {
		states[a.Id] = a.State
	}
	if states["pro"] != StateSignedIn || states["perso"] != StateUnknown {
		t.Errorf("states %v", states)
	}
	// The default folder's account records under the agent card's name.
	if _, err := f.svc.SignInDone(ctx, SignInDoneRequest{Id: "perso", BlockId: "other"}); err != nil {
		t.Fatal(err)
	}
	if !SignInRecorded(f.dataDir, "claude-code") {
		t.Error("the default folder's account does not share the agent card's record")
	}
	// Another account's block, or any other block, is not its sign-in terminal.
	for _, block := range []string{"other", "plain", "nobody"} {
		if _, err := f.svc.SignInDone(ctx, SignInDoneRequest{Id: "pro", BlockId: block}); err == nil || codeOf(t, err) != "accounts.notSignInBlock" {
			t.Errorf("block %s: %v", block, err)
		}
	}
	if len(f.checkCalls) != 2 {
		t.Errorf("the check ran for a block that is not the account's sign-in: %v", f.checkCalls)
	}
}

func TestSignInDoneFailedLeavesNotSignedInAndStopsChecking(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addBlock("signin", waveobj.MetaMapType{SignInMetaKey: "pro"})
	ctx := context.Background()
	if err := RecordSignIn(f.dataDir, "claude-code@pro", CheckedByStatus, f.svc.now()); err != nil {
		t.Fatal(err)
	}
	f.svc.startSigningIn("pro", "signin")
	f.checkReply = SignInCheck{}
	res, err := f.svc.SignInDone(ctx, SignInDoneRequest{Id: "pro", BlockId: "signin"})
	if err != nil || res.SignedIn || res.Ended {
		t.Fatalf("a command still running: %+v %v", res, err)
	}
	if !SignInRecorded(f.dataDir, "claude-code@pro") || !f.svc.isSigningIn("pro") {
		t.Error("a sign-in that has not ended changed the state")
	}
	f.checkReply = SignInCheck{Ended: true, ExitCode: 1}
	res, err = f.svc.SignInDone(ctx, SignInDoneRequest{Id: "pro", BlockId: "signin"})
	if err != nil || res.SignedIn || !res.Ended || res.ExitCode != 1 {
		t.Fatalf("got %+v %v", res, err)
	}
	if SignInRecorded(f.dataDir, "claude-code@pro") || f.svc.isSigningIn("pro") {
		t.Error("a failed sign-in left the account signed in or checking")
	}
	if len(f.synced) != 0 {
		t.Errorf("the guides were put in a folder that is not signed in: %+v", f.synced)
	}
}

// The sign-in can select the new account for a workspace (the add dialog's "Create and sign in").
func TestSignInDoneCanBindTheWorkspace(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addBlock("signin", waveobj.MetaMapType{SignInMetaKey: "pro"})
	f.addWorkspace("ws", nil)
	f.checkReply = SignInCheck{Ended: true, SignedIn: true, CheckedBy: CheckedByExit}
	res, err := f.svc.SignInDone(context.Background(), SignInDoneRequest{Id: "pro", BlockId: "signin", WorkspaceId: "ws"})
	if err != nil || !res.SignedIn || !res.Bound {
		t.Fatalf("got %+v %v", res, err)
	}
	if c := f.resolve("ws", nil)["claude"]; c.AccountId != "pro" || c.Source != SourceWorkspace {
		t.Errorf("the workspace did not take the account: %+v", c)
	}
	// A failed sign-in binds nothing.
	f.addWorkspace("ws2", nil)
	f.checkReply = SignInCheck{Ended: true, ExitCode: 1}
	res, err = f.svc.SignInDone(context.Background(), SignInDoneRequest{Id: "pro", BlockId: "signin", WorkspaceId: "ws2"})
	if err != nil || res.Bound {
		t.Fatalf("got %+v %v", res, err)
	}
	if _, has := f.workspaceMeta("ws2")[WorkspaceMetaKey]; has {
		t.Error("a failed sign-in bound the workspace")
	}
}

func TestSignInRecordsLiveInTheCardsFolder(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	claude, _ := FindAgent("claude")
	if got := SignInRecordPath(dir, RecordKey(claude, Account{Id: "pro", Folder: "/x"})); got != filepath.Join(dir, "molten", "agent-signin", "claude-code@pro.json") {
		t.Errorf("an account: %s", got)
	}
	if got := SignInRecordPath(dir, RecordKey(claude, Account{Id: "perso"})); got != filepath.Join(dir, "molten", "agent-signin", "claude-code.json") {
		t.Errorf("the default folder: %s", got)
	}
	if err := RecordSignIn(dir, "claude-code@pro", CheckedByStatus, testNow()); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		if got := modeOf(t, SignInRecordPath(dir, "claude-code@pro")); got != 0o600 {
			t.Errorf("the record is %04o, want 0600", got)
		}
		if got := modeOf(t, filepath.Dir(SignInRecordPath(dir, "x"))); got != 0o700 {
			t.Errorf("the records' folder is %04o, want 0700", got)
		}
	}
	if err := ClearSignIn(dir, "claude-code@pro"); err != nil || SignInRecorded(dir, "claude-code@pro") {
		t.Errorf("clear: %v", err)
	}
	if err := ClearSignIn(dir, "never-there"); err != nil {
		t.Errorf("no record is not an error: %v", err)
	}
}

// #2904: the sheet adapts to the procedure of the catalog, so the start answers it.
func TestSignInStartAnswersTheProcedureOfTheAgent(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	res, err := f.svc.SignInStart(context.Background(), SignInRequest{Id: "pro"})
	if err != nil {
		t.Fatal(err)
	}
	want := SignInProcedure{Kind: "command", Opens: "browser", Command: "claude-code login"}
	if res.Procedure != want {
		t.Errorf("procedure %+v, want %+v", res.Procedure, want)
	}
	f.svc.SignIn.Procedure = nil
	res, err = f.svc.SignInStart(context.Background(), SignInRequest{Id: "pro"})
	if err != nil || res.Procedure != (SignInProcedure{}) {
		t.Errorf("no catalog procedure: %+v %v", res.Procedure, err)
	}
}

// A stopped sign-in stops reading as signing in and records nothing; one confirmed before stays confirmed.
func TestSignInCancelStopsCheckingAndRecordsNothing(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	ctx := context.Background()
	if _, err := f.svc.SignInStart(ctx, SignInRequest{Id: "pro"}); err != nil {
		t.Fatal(err)
	}
	res, err := f.svc.SignInCancel(SignInCancelRequest{Id: "pro"})
	if err != nil || !res.Stopped {
		t.Fatalf("got %+v %v", res, err)
	}
	if f.svc.isSigningIn("pro") {
		t.Error("the account still reads as signing in")
	}
	if SignInRecorded(f.dataDir, "claude-code@pro") {
		t.Error("a stopped sign-in was recorded")
	}
	list, _ := f.svc.List(ctx)
	for _, a := range list.Accounts {
		if a.Id == "pro" && a.State != StateNotSignedIn {
			t.Errorf("state %q after the sign-in was stopped", a.State)
		}
	}
	if res, err = f.svc.SignInCancel(SignInCancelRequest{Id: "pro"}); err != nil || res.Stopped {
		t.Errorf("stopping twice: %+v %v", res, err)
	}
	if _, err := f.svc.SignInCancel(SignInCancelRequest{Id: "nobody"}); err == nil || codeOf(t, err) != "accounts.notFound" {
		t.Errorf("an unknown account: %v", err)
	}
	if err := RecordSignIn(f.dataDir, "claude-code@pro", CheckedByStatus, f.svc.now()); err != nil {
		t.Fatal(err)
	}
	f.svc.startSigningIn("pro", "")
	if _, err := f.svc.SignInCancel(SignInCancelRequest{Id: "pro"}); err != nil {
		t.Fatal(err)
	}
	if !SignInRecorded(f.dataDir, "claude-code@pro") {
		t.Error("stopping a second sign-in cleared the first one's record")
	}
}
