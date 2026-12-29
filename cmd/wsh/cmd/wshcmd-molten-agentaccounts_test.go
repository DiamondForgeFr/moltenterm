// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/spf13/pflag"
	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
)

func listing(t *testing.T, dir string) []string {
	t.Helper()
	var names []string
	err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		names = append(names, strings.TrimPrefix(path, dir))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return names
}

// FR-ACCT-008 AC1: a run on an account gets MoltenTerm's integration through the run's own options, and the launcher writes
// nothing in the account's folder; the report names the folder the run really uses (the pane's header reads it).
func TestLauncherRunsOnAnAccountAndWritesNothingInItsFolder(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("permissions")
	}
	env, data := launchEnv(t)
	home := filepath.Dir(data) + "/home"
	if err := os.WriteFile(filepath.Join(data, "bin", "wsh"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("wsh", filepath.Join(data, "bin", "molten")); err != nil {
		t.Fatal(err)
	}
	for _, agent := range []struct {
		id, variable, folder string
	}{
		{"claude", "CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude-pro")},
		{"codex", "CODEX_HOME", filepath.Join(home, ".codex-pro")},
	} {
		if err := os.MkdirAll(agent.folder, 0o700); err != nil {
			t.Fatal(err)
		}
		env[agent.variable] = agent.folder
		t.Setenv(agent.variable, agent.folder)
		before := listing(t, agent.folder)
		getenv := func(name string) string { return env[name] }
		report, args, _ := planMoltenAgentLaunch(agentlaunch.FindAdapter(agent.id), "/real/"+agent.id, []string{"fix it"}, getenv, time.Now())
		if report.StepAside != "" || len(report.Added) == 0 || len(args) < 2 {
			t.Fatalf("%s: the run got no integration: %+v", agent.id, report)
		}
		if report.ConfigDir == nil || *report.ConfigDir != agent.folder {
			t.Errorf("%s: the report says %v, want the account's folder %s", agent.id, report.ConfigDir, agent.folder)
		}
		if after := listing(t, agent.folder); !slices.Equal(before, after) {
			t.Errorf("%s: the launcher wrote in the account's folder: %v became %v", agent.id, before, after)
		}
	}
}

// A hand-typed folder, a startup file's and the default folder all read the same way: the folder the run has, "" for the
// default one. A report is never silent about it for an agent that has a folder variable.
func TestLauncherReportsTheDefaultFolderAsEmpty(t *testing.T) {
	env, _ := launchEnv(t)
	delete(env, "CLAUDE_CONFIG_DIR")
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	getenv := func(name string) string { return env[name] }
	report, _, _ := planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"hi"}, getenv, time.Now())
	if report.ConfigDir == nil || *report.ConfigDir != "" {
		t.Errorf("got %v, want the default folder reported as an empty string, not as nothing", report.ConfigDir)
	}
	env["CLAUDE_CONFIG_DIR"] = "/typed/by/hand"
	report, _, _ = planMoltenAgentLaunch(agentlaunch.FindAdapter("claude"), "/real/claude", []string{"hi"}, getenv, time.Now())
	if report.ConfigDir == nil || *report.ConfigDir != "/typed/by/hand" {
		t.Errorf("a typed variable: %v", report.ConfigDir)
	}
}

func TestMoltenAgentAccountsListsAndChangesNothing(t *testing.T) {
	found, _, err := rootCmd.Find([]string{"molten", "agent", "accounts"})
	if err != nil || found != moltenAgentAccountsCmd {
		t.Fatalf("routes to %v (%v)", found.Name(), err)
	}
	if len(moltenAgentAccountsCmd.Commands()) != 0 {
		t.Errorf("subcommands %v: accounts are added, bound and signed in from MoltenTerm's window only", moltenAgentAccountsCmd.Commands())
	}
	flags := 0
	moltenAgentAccountsCmd.Flags().VisitAll(func(*pflag.Flag) { flags++ })
	if flags != 1 || moltenAgentAccountsCmd.Flags().Lookup("json") == nil {
		t.Errorf("%d flags: only --json", flags)
	}
	data, err := os.ReadFile("wshcmd-molten-agentaccounts.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, write := range []string{"AddCommand", "RemoveCommand", "BindCommand", "RenameCommand", "IdentityCommand", "SignInCommand", "ReopenCommand"} {
		if strings.Contains(string(data), "agentaccounts."+write) {
			t.Errorf("the command sends %s", write)
		}
	}
}

func TestFormatMoltenAgentAccounts(t *testing.T) {
	list := agentaccounts.ListResult{
		Agents: []agentaccounts.AgentInfo{{Id: "claude", Name: "Claude Code", Accounts: 2, Active: true}, {Id: "codex", Name: "Codex", Accounts: 1}},
		Accounts: []agentaccounts.AccountInfo{
			{Id: "p8w1zd", Agent: "claude", Name: "Perso", DefaultFolder: true, State: agentaccounts.StateSignedIn},
			{Id: "k3f9q2", Agent: "claude", Name: "Pro\x1b[31m", Folder: "/home/dev/.claude-pro", State: agentaccounts.StateNotSignedIn,
				UsedBy: agentaccounts.UsedBy{Workspaces: []agentaccounts.Ref{{Id: "ws", Name: "Acme"}}, Contexts: []agentaccounts.Ref{{Id: "c", Name: "Client"}}}},
			{Id: "c7m2ra", Agent: "codex", Name: "Pro", Folder: "/home/dev/.codex-pro", State: agentaccounts.StateMissingFolder},
		},
		Ignored:        []agentaccounts.Ignored{{Index: 3, Code: agentaccounts.IgnoredBadId}},
		CredentialVars: []string{"ANTHROPIC_API_KEY"},
	}
	out := formatMoltenAgentAccounts(list)
	for _, want := range []string{
		"ID", "USED BY", "p8w1zd", "(default folder)", "k3f9q2", "/home/dev/.claude-pro", "workspace Acme, context Client",
		"missingfolder", "Codex has one account", "Ignored entry 4 of agent:accounts (badid)", "ANTHROPIC_API_KEY",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("no %q in:\n%s", want, out)
		}
	}
	if strings.ContainsRune(out, 0x1b) {
		t.Errorf("a control character reached the terminal: %q", out)
	}
	if got := formatMoltenAgentAccounts(agentaccounts.ListResult{}); !strings.Contains(got, "No account is set up") {
		t.Errorf("empty: %q", got)
	}
	if got := formatMoltenAgentAccounts(agentaccounts.ListResult{Unreadable: true}); !strings.Contains(got, "could not be read") {
		t.Errorf("unreadable: %q", got)
	}
}
