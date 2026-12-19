// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent accounts on invented data for the preview server (#2688): the answers wavesrv's route "molten:agentaccounts"
// would give, so every surface that shows the accounts can be looked at without an app instance. The scenarios are the
// validated mockup's: "none" (no account named yet), "single" (one account per agent, the line that offers a second one),
// "multi" (Claude Code has three, Codex and Kimi Code one each), "signing" (multi, a sign-in runs for Orbe), "work" (Claude
// Code has Perso and Work, and a sign-in runs for Work: the sign-in sheet's, #2904), "workdone" (the same, signed in). Nothing is
// written anywhere: a write answers and changes only this page's copy.

import { atom } from "jotai";
import {
    defaultAccountColor,
    defaultAccountLabel,
} from "../../moltenterm-shell/settings/agent-accounts-identity-model";
import {
    AccountAddCommand,
    AccountBindCommand,
    AccountIdentityCommand,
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
        color: "",
        label: "",
        state: "signedin",
        usedby: {},
        ...over,
    };
}

// What wavesrv does when it serves the list (ResolveIdentities in pkg/molten/agentaccounts/identity.go): an account with no
// colour or label of its own takes the first colour its agent's earlier accounts do not use and its name's initial.
function withIdentities(accounts: AccountInfo[]): AccountInfo[] {
    const taken = new Map<string, string[]>();
    for (const a of accounts) {
        if (a.color) {
            taken.set(a.agent, [...(taken.get(a.agent) ?? []), a.color]);
        }
    }
    return accounts.map((a) => {
        if (!a.color) {
            const color = defaultAccountColor(taken.get(a.agent) ?? []);
            taken.set(a.agent, [...(taken.get(a.agent) ?? []), color]);
            a = { ...a, color };
        }
        return { ...a, label: a.label || defaultAccountLabel(a.name) };
    });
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
        accounts: withIdentities(accounts),
    };
}

// The accounts the agents of some panes really run on, as wavesrv reads them from the folder their launcher reported: a
// pane that is not named answers with no account, as an agent whose folder is not known yet does.
export type PaneAccounts = Record<string, { agent: string; accountid: string }>;

// The answers of the route, over a copy of the scenario's list that a write changes.
export function installAgentAccountsMock(scenario: AccountsScenario, panes: PaneAccounts = {}): void {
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
                        color: data.color,
                        label: data.label,
                        icon: data.icon,
                    }
                );
                list = { ...list, accounts: withIdentities([...list.accounts, added]) };
                return { account: list.accounts.find((a) => a.id === added.id) };
            }
            case AccountRenameCommand:
                list = {
                    ...list,
                    accounts: list.accounts.map((a) => (a.id === data.id ? { ...a, name: data.name } : a)),
                };
                return null;
            case AccountIdentityCommand: {
                list = {
                    ...list,
                    accounts: list.accounts.map((a) =>
                        a.id === data.id
                            ? { ...a, color: data.color, label: data.label, icon: data.icon || undefined }
                            : a
                    ),
                };
                return list.accounts.find((a) => a.id === data.id);
            }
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
                return { blockid: data.blockid, ...panes[data.blockid], source: "launcher" };
            case AccountSignInCommand:
                return { meta: {} };
            case AccountSignInDoneCommand:
                return { ended: false, exitcode: 0, signedin: false };
        }
        return null;
    });
    AgentAccounts.resetInstance();
    // The cards and the companion mount their account view only while the setting the window holds gives an agent two
    // accounts, and the preview window follows no settings: the scenario's list says it instead.
    AgentAccounts.getInstance().activeAtom = atom(list.agents.some((agent) => agent.active));
}
