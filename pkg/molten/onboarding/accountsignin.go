// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package onboarding

import (
	"context"
	"fmt"
	"os"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/util/shellutil"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// Sign in on an agent account (FR-ACCT-002, #2687): the terminal of the agent card's sign-in, run on the account's
// folder. The command is the catalog's, found by the agent's id; the window sends the account's id only. Claude Code and
// Codex end their command, then their documented status command, run with the account's folder in its environment,
// confirms it. Kimi Code has no login command: its terminal runs the agent, the developer types /login in it, and
// MoltenTerm checks that its credentials file exists, without opening it, as the agent card does.

// AccountSignInPath is the PATH of an account's sign-in terminal: the login shell's, the opener shims first.
func AccountSignInPath() string {
	return withOpenerShims(molten.LoginPath(), shellutil.OpenerBinDir(), os.Getenv("PATH"))
}

// SignInBlockMetaForAccount is the sign-in terminal of an account: a command block kept open when the command ends, its
// environment holding the account's folder (the default folder's account has the variable removed). It is not the agent
// card's sign-in terminal: it carries no molten:agentsignin, so the card's check never takes it for the default folder's.
// The caller adds the marker of the account.
func SignInBlockMetaForAccount(agent agentaccounts.Agent, account agentaccounts.Account, note string, pathList string) (waveobj.MetaMapType, error) {
	var env map[string]any
	if account.Folder != "" {
		env = map[string]any{agent.Var: account.Folder}
	} else {
		env = map[string]any{agent.Var: waveobj.MetaMap_DeleteSentinel}
	}
	return signInTerminalMeta(agent.ProfileId, note, pathList, env)
}

// SignInProcedureFor is how the agent signs in, from the catalog, for the sign-in sheet (#2904): the sheet shows the page,
// the device code or the terminal's prompt that the procedure leads to. Nothing of it comes from the window.
func SignInProcedureFor(agent agentaccounts.Agent) agentaccounts.SignInProcedure {
	profile, err := molten.FindAgent(agent.ProfileId)
	if err != nil {
		return agentaccounts.SignInProcedure{}
	}
	entry := signInEntry(profile)
	if entry == nil {
		return agentaccounts.SignInProcedure{}
	}
	return agentaccounts.SignInProcedure{Kind: entry.Kind, Opens: entry.Opens, Slash: entry.Slash, Command: entry.Command}
}

// accountEnvChange is the account's folder variable for a command that asks about it.
func accountEnvChange(agent agentaccounts.Agent, account agentaccounts.Account) agentaccounts.EnvChange {
	if account.Folder == "" {
		return agentaccounts.EnvChange{Unset: []string{agent.Var}}
	}
	return agentaccounts.EnvChange{Set: map[string]string{agent.Var: account.Folder}}
}

// CheckSignInDoneForAccount reads the end of an account's sign-in terminal and says whether the account is signed in.
func CheckSignInDoneForAccount(ctx context.Context, agent agentaccounts.Agent, account agentaccounts.Account, blockId string, pathList string) (agentaccounts.SignInCheck, error) {
	var rtn agentaccounts.SignInCheck
	profile, err := molten.FindAgent(agent.ProfileId)
	if err != nil {
		return rtn, err
	}
	if signInEntry(profile) == nil {
		return rtn, fmt.Errorf("%s has no sign-in in MoltenTerm's catalog", profile.Name)
	}
	install := agentInstallCatalog[profile.Id]
	if fn := getSignInExitFn(); fn != nil {
		if exit, ok := fn(blockId); ok && exit.Ended {
			rtn.Ended, rtn.ExitCode = true, exit.ExitCode
		}
	}
	if len(install.SignIn.StatusArgs) == 0 && install.Credentials != nil {
		return checkAccountCredentials(rtn, install, agent, account)
	}
	if !rtn.Ended || rtn.ExitCode != 0 {
		return rtn, nil
	}
	ran, signedIn, err := runSignInStatus(profile, pathList, accountEnvChange(agent, account))
	if err != nil {
		return rtn, err
	}
	if ran && !signedIn {
		return rtn, nil
	}
	rtn.SignedIn, rtn.CheckedBy = true, agentaccounts.CheckedByExit
	if ran {
		rtn.CheckedBy = agentaccounts.CheckedByStatus
	}
	return rtn, nil
}

// checkAccountCredentials is the check of an agent with no status command (Kimi Code): its credentials file, as its
// documentation names it, exists in the account's folder. The file is looked for and never opened, and the check does not
// wait for the terminal to end: the developer may leave the agent open once signed in.
func checkAccountCredentials(check agentaccounts.SignInCheck, install agentInstall, agent agentaccounts.Agent, account agentaccounts.Account) (agentaccounts.SignInCheck, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return check, err
	}
	env := molten.AgentEnv{Home: home, Getenv: func(name string) string {
		if name == agent.Var {
			return account.Folder
		}
		return ""
	}}
	if signedIn(env, install) {
		check.SignedIn, check.CheckedBy = true, agentaccounts.CheckedByCredentials
	}
	return check, nil
}
