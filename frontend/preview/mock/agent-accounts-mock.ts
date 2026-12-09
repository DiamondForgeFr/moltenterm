// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent accounts on invented data for the preview server (#2688): the answers wavesrv's route "molten:agentaccounts"
// would give, so every surface that shows the accounts can be looked at without an app instance. The scenarios are the
// validated mockup's: "none" (no account named yet), "single" (one account per agent, the line that offers a second one),
// "multi" (Claude Code has three, Codex and Kimi Code one each), "signing" (multi, a sign-in runs for Orbe), "work" (Claude
// Code has Perso and Work, and a sign-in runs for Work: the sign-in sheet's, #2904), "workdone" (the same, signed in). Nothing is
// written anywhere: a write answers and changes only this page's copy.

import {
    AccountAddCommand,
    AccountBindCommand,
    AccountPaneCommand,
    AccountRemoveCommand,
    AccountRenameCommand,
    AccountReopenCommand,
    AccountSignInCommand,
    AccountSignInDoneCommand,
    AccountsList,
    AccountsListCommand,
    AccountTerminalCommand,
    type AccountInfo,
} from "../../moltenterm-shell/settings/agent-accounts-model";
import { AgentAccounts, setAccountsTransport } from "../../moltenterm-shell/settings/agent-accounts-store";

export type AccountsScenario = "none" | "single" | "multi" | "signing" | "work" | "workdone";

const Home = "/Users/example";

const Agents = [
    { id: "claude", name: "Claude Code", var: "CLAUDE_CONFIG_DIR", defaultfolder: `${Home}/.claude` },
    { id: "codex", name: "Codex", var: "CODEX_HOME", defaultfolder: `${Home}/.codex` },
    { id: "kimi", name: "Kimi Code", var: "KIMI_CODE_HOME", defaultfolder: `${Home}/.kimi-code` },
];

function account(
    id: string,
    agent: string,
    name: string,
    folder: string,
    over: Partial<AccountInfo> = {}
): AccountInfo {
    const found = Agents.find((a) => a.id === agent);
    return {
        id,
        agent,
        agentname: found.name,
        name,
        folder,
        var: found.var,
        defaultfolder: folder === "",
        state: "signedin",
        usedby: {},
        ...over,
    };
}

export function accountsFor(scenario: AccountsScenario): AccountsList {
    const accounts: AccountInfo[] = [];
    if (scenario !== "none") {
        accounts.push(account("perso", "claude", "Perso", ""));
    }
    if (scenario === "work" || scenario === "workdone") {
        accounts.push(
            account("work", "claude", "Work", `${Home}/.claude-work`, {
                state: scenario === "work" ? "checking" : "signedin",
            })
        );
    }
    if (scenario === "multi" || scenario === "signing") {
        accounts.push(
            account("pro", "claude", "Pro", `${Home}/.claude-pro`, {
                usedby: { contexts: [{ id: "orbe", name: "Client Orbe" }] },
            }),
            account("orbe", "claude", "Orbe", `${Home}/.claude-orbe`, {
                state: scenario === "signing" ? "checking" : "notsignedin",
            })
        );
    }
    if (scenario !== "none") {
        accounts.push(account("main", "codex", "Principal", ""), account("kimi-main", "kimi", "Perso", ""));
    }
    return {
        agents: Agents.map((agent) => {
            const count = accounts.filter((a) => a.agent === agent.id).length;
            return { ...agent, accounts: count, active: count >= 2 };
        }),
        accounts,
    };
}

// The answers of the route, over a copy of the scenario's list that a write changes.
export function installAgentAccountsMock(scenario: AccountsScenario): void {
    let list = accountsFor(scenario);
    let created = 0;
    setAccountsTransport(async (command, data: any) => {
        switch (command) {
            case AccountsListCommand:
                return structuredClone(list);
            case AccountAddCommand: {
                created++;
                const added = account(
                    `new${created}`,
                    data.agent,
                    data.name,
                    data.folder || `${Home}/.${data.agent}-${data.name.toLowerCase()}`,
                    {
                        state: "notsignedin",
                    }
                );
                list = { ...list, accounts: [...list.accounts, added] };
                return { account: added };
            }
            case AccountRenameCommand:
                list = {
                    ...list,
                    accounts: list.accounts.map((a) => (a.id === data.id ? { ...a, name: data.name } : a)),
                };
                return null;
            case AccountRemoveCommand:
                list = { ...list, accounts: list.accounts.filter((a) => a.id !== data.id) };
                return { removed: true };
            case AccountBindCommand:
                return { paneskept: 2 };
            case AccountTerminalCommand:
                return { meta: { "molten:account": data.choices } };
            case AccountReopenCommand:
                return { reopened: true };
            case AccountPaneCommand:
                return { blockid: data.blockid };
            case AccountSignInCommand:
                return { meta: {} };
            case AccountSignInDoneCommand:
                return { ended: false, exitcode: 0, signedin: false };
        }
        return null;
    });
    AgentAccounts.resetInstance();
}
