// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"fmt"
	"strings"
	"text/tabwriter"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

// `molten agent accounts` lists the accounts of the coding agents (FR-ACCT-001, #2687): id, agent, name, folder, state
// and what uses it. It changes nothing: accounts are added, bound and signed in from MoltenTerm's window only, so neither
// an agent nor a script in a terminal can pick the account its own next terminal starts on. English output, read by agents.

const moltenAgentAccountsTimeoutMs = 5000

var moltenAgentAccountsCmd = &cobra.Command{
	Use:     "accounts",
	Short:   "list the accounts of the coding agents: id, agent, name, folder, sign-in state and what uses them (changes nothing)",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenAgentAccountsRun),
	PreRunE: preRunSetupRpcClient,
}

func init() {
	moltenAgentAccountsCmd.Flags().BoolVar(&moltenJson, "json", false, "print the result as JSON")
	moltenAgentCmd.AddCommand(moltenAgentAccountsCmd)
}

func moltenAgentAccountList() (agentaccounts.ListResult, error) {
	var list agentaccounts.ListResult
	resp, err := RpcClient.SendRpcRequest(agentaccounts.ListCommand, nil, &wshrpc.RpcOpts{Route: agentaccounts.RouteId, Timeout: moltenAgentAccountsTimeoutMs})
	if err != nil {
		return list, err
	}
	err = utilfn.ReUnmarshal(&list, resp)
	return list, err
}

func moltenAgentAccountsRun(cmd *cobra.Command, args []string) error {
	list, err := moltenAgentAccountList()
	if err != nil {
		return err
	}
	if moltenJson {
		return moltenWriteJson(list)
	}
	WriteStdout("%s", formatMoltenAgentAccounts(list))
	return nil
}

func moltenUsedByText(users agentaccounts.UsedBy) string {
	var parts []string
	for _, ws := range users.Workspaces {
		parts = append(parts, "workspace "+moltenDash(ws.Name))
	}
	for _, c := range users.Contexts {
		parts = append(parts, "context "+moltenDash(c.Name))
	}
	if len(parts) == 0 {
		return "-"
	}
	return strings.Join(parts, ", ")
}

func formatMoltenAgentAccounts(list agentaccounts.ListResult) string {
	if list.Unreadable {
		return "The accounts could not be read: the settings file is unreadable.\n"
	}
	var sb strings.Builder
	if len(list.Accounts) == 0 {
		sb.WriteString("No account is set up: every agent runs on its default folder.\n")
	} else {
		tw := tabwriter.NewWriter(&sb, 0, 0, 2, ' ', 0)
		fmt.Fprintf(tw, "ID\tAGENT\tNAME\tSTATE\tFOLDER\tUSED BY\n")
		for _, a := range list.Accounts {
			folder := a.Folder
			if a.DefaultFolder {
				folder = "(default folder)"
			}
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", a.Id, a.Agent, agentcontinuity.StripControl(a.Name), a.State, agentcontinuity.StripControl(folder), moltenUsedByText(a.UsedBy))
		}
		tw.Flush()
	}
	for _, agent := range list.Agents {
		if agent.Accounts == 1 {
			fmt.Fprintf(&sb, "%s has one account: it needs two before a workspace or a terminal can choose one.\n", agent.Name)
		}
	}
	for _, ig := range list.Ignored {
		fmt.Fprintf(&sb, "Ignored entry %d of agent:accounts (%s)\n", ig.Index+1, ig.Code)
	}
	if len(list.CredentialVars) > 0 {
		fmt.Fprintf(&sb, "These variables of MoltenTerm's own environment outrank a folder's sign-in: %s.\n", strings.Join(list.CredentialVars, ", "))
	}
	return sb.String()
}

// moltenAccountFolders lists the folders of an agent's accounts, as wavesrv knows them; none when it cannot be asked (the
// default folder is handled by the command itself).
func moltenAccountFolders(agent agentaccounts.Agent) []string {
	list, err := moltenAgentAccountList()
	if err != nil {
		return nil
	}
	var rtn []string
	for _, a := range list.Accounts {
		if a.Agent == agent.Id && a.Folder != "" {
			rtn = append(rtn, a.Folder)
		}
	}
	return rtn
}
