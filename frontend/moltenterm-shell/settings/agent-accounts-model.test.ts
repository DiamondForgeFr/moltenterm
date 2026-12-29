// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { t, tCount } from "../i18n/i18n";
import {
    AccountAgent,
    accountBindingsText,
    AccountDefault,
    accountFolder,
    accountGroups,
    AccountInfo,
    accountMarkKind,
    accountNeedsSignIn,
    AccountPane,
    accountShownName,
    AccountsList,
    accountUseText,
    agentShortName,
    contextAccountChanges,
    contextChoiceValue,
    defaultAccountOf,
    hasMultiAccount,
    keptPanesParts,
    LikeContext,
    likeContextHint,
    multiAccountAgents,
    normalizeChoice,
    paneAccountView,
    proposedFolder,
    readChoices,
    resolveAccount,
    shortFolder,
    spaceAccountIds,
    workspaceChoiceValue,
    workspaceChoiceView,
} from "./agent-accounts-model";

const Home = "/Users/me";

const agent = (id: string, name: string, accounts: number): AccountAgent => ({
    id,
    name,
    var: id === "claude" ? "CLAUDE_CONFIG_DIR" : id === "codex" ? "CODEX_HOME" : "KIMI_CODE_HOME",
    defaultfolder: `${Home}/.${id === "kimi" ? "kimi-code" : id}`,
    accounts,
    active: accounts >= 2,
});

const account = (
    id: string,
    agentId: string,
    name: string,
    folder: string,
    over: Partial<AccountInfo> = {}
): AccountInfo => ({
    id,
    agent: agentId,
    agentname: agentId === "claude" ? "Claude Code" : agentId === "codex" ? "Codex" : "Kimi Code",
    name,
    folder,
    var: "X",
    defaultfolder: folder === "",
    color: "1",
    label: name.slice(0, 1).toUpperCase(),
    state: "signedin",
    usedby: {},
    ...over,
});

// Claude has three accounts, Codex and Kimi Code one each: the mockup's data.
const perso = account("perso", "claude", "Perso", "");
const pro = account("pro", "claude", "Pro", `${Home}/.claude-pro`);
const orbe = account("orbe", "claude", "Orbe", `${Home}/.claude-orbe`, { state: "notsignedin" });
const principal = account("main", "codex", "Principal", "");

const list: AccountsList = {
    agents: [agent("claude", "Claude Code", 3), agent("codex", "Codex", 1), agent("kimi", "Kimi Code", 0)],
    accounts: [perso, pro, orbe, principal],
};

describe("the groups of Settings (FR-ACCT-001)", () => {
    it("groups the accounts by agent, in the catalog's order, an agent with none included", () => {
        expect(accountGroups(list).map((g) => [g.agent.id, g.accounts.map((a) => a.id)])).toEqual([
            ["claude", ["perso", "pro", "orbe"]],
            ["codex", ["main"]],
            ["kimi", []],
        ]);
    });

    it("keeps the order of the list inside a group", () => {
        const reversed = { ...list, accounts: [orbe, pro, perso] };
        expect(accountGroups(reversed)[0].accounts.map((a) => a.id)).toEqual(["orbe", "pro", "perso"]);
    });

    it("says which groups have a choice to make: two accounts at least", () => {
        expect(accountGroups(list).map((g) => g.multi)).toEqual([true, false, false]);
    });

    it("tolerates a list that is not read yet", () => {
        expect(accountGroups(null)).toEqual([]);
        expect(accountGroups({ agents: [], accounts: [] })).toEqual([]);
    });
});

describe("what shows only with two accounts or more (FR-ACCT-003)", () => {
    it("lists the agents with two accounts or more, and no other", () => {
        expect(multiAccountAgents(list).map((a) => a.id)).toEqual(["claude"]);
        expect(hasMultiAccount(list)).toBe(true);
    });

    it("shows nothing while every agent has one account, or none", () => {
        const single: AccountsList = { agents: list.agents, accounts: [perso, principal] };
        expect(multiAccountAgents(single)).toEqual([]);
        expect(hasMultiAccount(single)).toBe(false);
        expect(hasMultiAccount({ agents: list.agents, accounts: [] })).toBe(false);
        expect(hasMultiAccount(null)).toBe(false);
    });

    it("counts the accounts of the list, not the count an agent reports", () => {
        const stale: AccountsList = { agents: [agent("claude", "Claude Code", 5)], accounts: [perso] };
        expect(hasMultiAccount(stale)).toBe(false);
    });

    it("shows an agent as soon as it has a second account, and hides it again with one left", () => {
        const second: AccountsList = { agents: list.agents, accounts: [principal, account("b", "codex", "Pro", "/x")] };
        expect(multiAccountAgents(second).map((a) => a.id)).toEqual(["codex"]);
        const back: AccountsList = { agents: list.agents, accounts: [principal] };
        expect(multiAccountAgents(back)).toEqual([]);
    });
});

describe("the names of the agents and the folders", () => {
    it("names the provider without the word Code", () => {
        expect(agentShortName("Claude Code")).toBe("Claude");
        expect(agentShortName("Kimi Code")).toBe("Kimi");
        expect(agentShortName("Codex")).toBe("Codex");
        expect(agentShortName(undefined)).toBe("");
    });

    it("writes a folder under the home folder with a tilde", () => {
        expect(shortFolder(list, `${Home}/.claude-pro`)).toBe("~/.claude-pro");
        expect(shortFolder(list, "/Volumes/ssd/claude")).toBe("/Volumes/ssd/claude");
        expect(shortFolder(list, "")).toBe("");
        expect(accountFolder(list, perso)).toBe("~/.claude");
        expect(accountFolder(list, pro)).toBe("~/.claude-pro");
    });

    it("proposes the folder wavesrv proposes: the agent's folder, a dash and the name as a slug", () => {
        expect(proposedFolder("~/.claude", "Pro")).toBe("~/.claude-pro");
        expect(proposedFolder("~/.claude", "  Atelier du Nord ")).toBe("~/.claude-atelier-du-nord");
        expect(proposedFolder("~/.claude", "***")).toBe("");
        expect(proposedFolder("~/.claude", "")).toBe("");
        expect(proposedFolder("", "Pro")).toBe("");
    });

    it("finds the account that names the agent's own folder", () => {
        expect(defaultAccountOf(list, "claude")?.id).toBe("perso");
        expect(defaultAccountOf(list, "kimi")).toBeUndefined();
    });
});

describe("an account's sign-in (the state marks)", () => {
    it("is ready when signed in, a hollow dot when not, and running while a sign-in runs", () => {
        expect(accountMarkKind(pro)).toBe("ready");
        expect(accountMarkKind(orbe)).toBe("draft");
        expect(accountMarkKind({ ...orbe, state: "checking" })).toBe("running");
        expect(accountMarkKind({ ...perso, state: "unknown" })).toBe("draft");
    });

    it("asks to sign in an account that is not, or whose folder is gone, and not one that runs or is unknown", () => {
        expect(accountNeedsSignIn(orbe)).toBe(true);
        expect(accountNeedsSignIn({ ...orbe, state: "missingfolder" })).toBe(true);
        expect(accountNeedsSignIn({ ...orbe, state: "checking" })).toBe(false);
        expect(accountNeedsSignIn({ ...perso, state: "unknown" })).toBe(false);
        expect(accountNeedsSignIn(pro)).toBe(false);
    });
});

describe("where an account is used (Settings)", () => {
    it("says the agent's own folder is used everywhere else, and an account no space names is used nowhere", () => {
        expect(accountUseText(perso, t, tCount)).toBe("Everywhere else");
        expect(accountUseText(orbe, t, tCount)).toBe("No workspace");
    });

    it("names the context or the workspace that uses an account, and counts several", () => {
        const byContext = { ...pro, usedby: { contexts: [{ id: "c1", name: "Client Orbe" }] } };
        expect(accountUseText(byContext, t, tCount)).toBe("Context Client Orbe");
        const several = {
            ...pro,
            usedby: {
                contexts: [{ id: "c1" }, { id: "c2" }],
                workspaces: [{ id: "w1", name: "Portal" }],
            },
        };
        expect(accountUseText(several, t, tCount)).toBe("2 contexts · Workspace Portal");
        expect(accountBindingsText(several, t, tCount)).toBe("2 contexts · Workspace Portal");
        expect(accountBindingsText(orbe, t, tCount)).toBe("");
    });

    it("adds what binds the agent's own folder to its everywhere else", () => {
        const bound = { ...perso, usedby: { workspaces: [{ id: "w1", name: "Portal" }] } };
        expect(accountUseText(bound, t, tCount)).toBe("Everywhere else · Workspace Portal");
    });
});

describe('"like the context" resolves workspace, then context, then nothing (FR-ACCT-003, FR-ACCT-014)', () => {
    it("takes the workspace's own choice first", () => {
        const r = resolveAccount(list, "claude", "orbe", "pro");
        expect(r).toMatchObject({ source: "workspace", value: "orbe", missing: false });
        expect(r.account?.name).toBe("Orbe");
    });

    it("takes the context's account when the workspace names none", () => {
        const r = resolveAccount(list, "claude", "", "pro");
        expect(r).toMatchObject({ source: "context", value: "pro" });
        expect(r.account?.name).toBe("Pro");
    });

    it("names nothing when no level does: the developer's own environment", () => {
        expect(resolveAccount(list, "claude", "", "")).toMatchObject({ source: "none", value: "", account: undefined });
    });

    it("resolves the word for the agent's own folder to the account that names it", () => {
        const r = resolveAccount(list, "claude", AccountDefault, "pro");
        expect(r).toMatchObject({ source: "workspace", unnamedDefault: false });
        expect(r.account?.id).toBe("perso");
        const unnamed: AccountsList = {
            agents: list.agents,
            accounts: [pro, orbe],
        };
        expect(resolveAccount(unnamed, "claude", AccountDefault, "")).toMatchObject({
            unnamedDefault: true,
            account: undefined,
        });
    });

    it("marks an account that is gone, and never falls back to another", () => {
        const r = resolveAccount(list, "claude", "ghost", "pro");
        expect(r).toMatchObject({ source: "workspace", value: "ghost", missing: true, account: undefined });
    });

    it("resolves nothing for an agent with fewer than two accounts, whatever is bound", () => {
        expect(resolveAccount(list, "codex", "main", "main").source).toBe("none");
        expect(resolveAccount(list, "kimi", "x", "y").source).toBe("none");
    });

    it("does not take an account of another agent", () => {
        expect(resolveAccount(list, "claude", "main", "").missing).toBe(true);
    });
});

describe("the workspace sheet's menu", () => {
    it("selects 'like the context' when the workspace names nothing, and says what the context names", () => {
        const view = workspaceChoiceView(list, "claude", "", "pro", "Client Orbe");
        expect(view.selected).toBe(LikeContext);
        expect(view.resolved.account?.id).toBe("pro");
        expect(likeContextHint(view, t)).toBe("Client Orbe · Pro");
        expect(workspaceChoiceValue(view, t)).toMatchObject({ text: "Pro", suffix: "· like the context" });
    });

    it("selects the workspace's own account, and drops the suffix", () => {
        const view = workspaceChoiceView(list, "claude", "perso", "pro", "Client Orbe");
        expect(view.selected).toBe("perso");
        expect(workspaceChoiceValue(view, t)).toMatchObject({ text: "Perso", suffix: "" });
    });

    it("selects the account that names the agent's own folder when the workspace binds the word for it", () => {
        const view = workspaceChoiceView(list, "claude", AccountDefault, "pro", "Client Orbe");
        expect(view.selected).toBe("perso");
    });

    it("says the context names none, and shows 'like the context' alone as the value", () => {
        const view = workspaceChoiceView(list, "claude", "", "", "Client Orbe");
        expect(likeContextHint(view, t)).toBe("Client Orbe · none chosen");
        expect(workspaceChoiceValue(view, t)).toMatchObject({
            text: "Like the context",
            suffix: "",
            account: undefined,
        });
    });

    it("says an account that is gone, never another", () => {
        const view = workspaceChoiceView(list, "claude", "", "ghost", "Client Orbe");
        expect(likeContextHint(view, t)).toBe("Client Orbe · Removed account");
        expect(workspaceChoiceValue(view, t).text).toBe("Removed account");
    });

    it("says the usual folder where no account names it, and never the word default", () => {
        const unnamed: AccountsList = { agents: list.agents, accounts: [pro, orbe] };
        const view = workspaceChoiceView(unnamed, "claude", AccountDefault, "", "Client Orbe");
        expect(view.selected).toBe(AccountDefault);
        expect(workspaceChoiceValue(view, t).text).toBe("Usual folder");
    });

    it("leaves the context's name out when it has none", () => {
        const view = workspaceChoiceView(list, "claude", "", "pro", "");
        expect(likeContextHint(view, t)).toBe("Pro");
    });
});

describe("the context's menu value (Manage contexts)", () => {
    it("shows the account the context names, or that it names none", () => {
        expect(contextChoiceValue(list, "claude", "pro", t)).toMatchObject({ text: "Pro", none: false });
        expect(contextChoiceValue(list, "claude", "", t)).toMatchObject({ text: "None chosen", none: true });
        expect(contextChoiceValue(list, "claude", "ghost", t)).toMatchObject({ text: "Removed account", none: false });
    });

    it("only sends the agents whose choice changed in the form", () => {
        expect(contextAccountChanges({ claude: "pro" }, {})).toEqual([]);
        expect(contextAccountChanges({ claude: "pro" }, { claude: "pro" })).toEqual([]);
        expect(contextAccountChanges({ claude: "pro" }, { claude: "perso" })).toEqual([["claude", "perso"]]);
        expect(contextAccountChanges(undefined, { claude: "pro" })).toEqual([["claude", "pro"]]);
        expect(contextAccountChanges(undefined, { claude: "" })).toEqual([]);
    });
});

describe("the account a new terminal of a space gets", () => {
    it("names, per agent with a choice, the account the space chose: its own, else its context's", () => {
        expect(spaceAccountIds(list, { "molten:accounts": { claude: "orbe" } }, { claude: "pro" })).toEqual({
            claude: "orbe",
        });
        expect(spaceAccountIds(list, {}, { claude: "pro" })).toEqual({ claude: "pro" });
        expect(spaceAccountIds(list, {}, {})).toEqual({});
        expect(spaceAccountIds(list, { "molten:accounts": { claude: AccountDefault } }, { claude: "pro" })).toEqual({
            claude: "perso",
        });
    });

    it("leaves out an account that is gone and an agent that has no choice", () => {
        expect(spaceAccountIds(list, { "molten:accounts": { claude: "ghost", codex: "main" } }, {})).toEqual({});
    });
});

describe("the open terminals that keep their account (the sheet's callout)", () => {
    it("says how many, and on what account", () => {
        expect(keptPanesParts(2, "Perso", tCount)).toEqual({ lead: "2 open terminals", rest: "stay on Perso." });
        expect(keptPanesParts(1, "Perso", tCount)).toEqual({ lead: "1 open terminal", rest: "stays on Perso." });
    });

    it("says it plainly when no account was named before, and nothing when none is kept", () => {
        expect(keptPanesParts(3, "", tCount)).toEqual({
            lead: "3 open terminals",
            rest: "keep their account until they restart.",
        });
        expect(keptPanesParts(0, "Perso", tCount)).toBeNull();
    });
});

describe("the choices a pane carries in its meta", () => {
    it("reads agent to account id, and drops what is not text", () => {
        expect(readChoices({ "molten:account": { claude: " pro ", codex: 3, kimi: "" } }, "molten:account")).toEqual({
            claude: "pro",
        });
        expect(readChoices({ "molten:account": ["x"] }, "molten:account")).toEqual({});
        expect(readChoices(null, "molten:account")).toEqual({});
    });

    it("turns the word for the agent's own folder into the account that names it", () => {
        expect(normalizeChoice(list, "claude", AccountDefault)).toBe("perso");
        expect(normalizeChoice(list, "kimi", AccountDefault)).toBe(AccountDefault);
        expect(normalizeChoice(list, "claude", "pro")).toBe("pro");
        expect(normalizeChoice(list, "claude", "")).toBe("");
    });

    it("never calls an account default", () => {
        expect(accountShownName(list, "claude", AccountDefault, t)).toBe("Perso");
        expect(accountShownName({ agents: list.agents, accounts: [pro, orbe] }, "claude", AccountDefault, t)).toBe(
            "Usual folder"
        );
        expect(accountShownName(list, "claude", "ghost", t)).toBe("Removed account");
    });
});

describe("the account a pane's header names (the developer's rule, #2688)", () => {
    const runAs = (over: Partial<Parameters<typeof paneAccountView>[0]>) =>
        paneAccountView({
            list,
            runningAgent: "claude",
            pane: null,
            blockMeta: {},
            workspaceMeta: {},
            contextAccounts: {},
            t,
            ...over,
        });
    const pane = (over: Partial<AccountPane>): AccountPane => ({ blockid: "b1", agent: "claude", ...over });

    it("shows nothing while no agent has two accounts", () => {
        const single: AccountsList = { agents: list.agents, accounts: [perso, principal] };
        expect(runAs({ list: single, pane: pane({ accountid: "perso" }) })).toBeNull();
        expect(runAs({ list: { agents: [], accounts: [] } })).toBeNull();
    });

    it("shows nothing for an agent that has one account, whatever the others have", () => {
        expect(runAs({ runningAgent: "codex", pane: pane({ agent: "codex", accountid: "main" }) })).toBeNull();
    });

    it("names the account of the agent's own folder as well, so the developer always knows", () => {
        const view = runAs({
            pane: pane({ accountid: "perso" }),
            workspaceMeta: { "molten:accounts": { claude: "perso" } },
        });
        expect(view).toMatchObject({ agent: "claude", name: "Perso", accountId: "perso", framed: false });
    });

    it("is not framed on the account its space names, and is framed on another", () => {
        const space = { "molten:accounts": { claude: "pro" } };
        expect(runAs({ pane: pane({ accountid: "pro" }), workspaceMeta: space })).toMatchObject({
            name: "Pro",
            framed: false,
        });
        const other = runAs({ pane: pane({ accountid: "perso" }), workspaceMeta: space });
        expect(other).toMatchObject({ name: "Perso", framed: true, spaceName: "Pro", spaceAccountId: "pro" });
        expect(other.title).toBe("This terminal uses Perso; the Claude Code account of this workspace is Pro");
    });

    it("compares with the account the context names when the workspace names none", () => {
        expect(runAs({ pane: pane({ accountid: "pro" }), contextAccounts: { claude: "pro" } }).framed).toBe(false);
        expect(runAs({ pane: pane({ accountid: "orbe" }), contextAccounts: { claude: "pro" } }).framed).toBe(true);
    });

    it("compares with the agent's own folder when nothing names an account", () => {
        expect(runAs({ pane: pane({ accountid: "perso" }) }).framed).toBe(false);
        const other = runAs({ pane: pane({ accountid: "pro" }) });
        expect(other).toMatchObject({ framed: true, spaceName: "Perso" });
    });

    it("takes the account the launcher reported, the word for the agent's own folder included", () => {
        expect(runAs({ pane: pane({ accountid: AccountDefault }) })).toMatchObject({
            name: "Perso",
            accountId: "perso",
        });
    });

    it("falls back to the account the shell started on, then to the agent's own folder", () => {
        const started = runAs({ blockMeta: { "molten:startaccounts": { claude: "pro" } } });
        expect(started).toMatchObject({ name: "Pro", framed: true });
        const own = runAs({ blockMeta: { "molten:account": { claude: "orbe" } } });
        expect(own.name).toBe("Orbe");
        expect(runAs({})).toMatchObject({ name: "Perso", framed: false });
    });

    it("hands the accounts themselves, for their tags: the pane's own and its space's (FR-ACCT-015)", () => {
        const view = runAs({
            pane: pane({ accountid: "perso" }),
            workspaceMeta: { "molten:accounts": { claude: "pro" } },
        });
        expect(view.account).toBe(perso);
        expect(view.spaceAccount).toBe(pro);
        const same = runAs({
            pane: pane({ accountid: "pro" }),
            workspaceMeta: { "molten:accounts": { claude: "pro" } },
        });
        expect(same.account).toBe(pro);
        expect(same.spaceAccount).toBe(pro);
    });

    it("has no account to tag for a folder that matches none, and still names it", () => {
        const view = runAs({ pane: pane({ unknown: true, configdir: "/tmp/test-claude/" }) });
        expect(view.account).toBeUndefined();
        expect(view.name).toBe("test-claude");
        expect(view.spaceAccount).toBe(perso);
    });

    it("names a folder that matches no account by its own name, framed", () => {
        const view = runAs({ pane: pane({ unknown: true, configdir: "/tmp/test-claude/" }) });
        expect(view).toMatchObject({ name: "test-claude", accountId: "", framed: true });
    });

    it("ignores the report of another agent", () => {
        const view = runAs({
            pane: pane({ agent: "codex", accountid: "main" }),
            blockMeta: { "molten:startaccounts": { claude: "orbe" } },
        });
        expect(view.name).toBe("Orbe");
    });

    it("shows a plain terminal the account it was opened on, and nothing when it was opened on none", () => {
        const opened = runAs({ runningAgent: "", blockMeta: { "molten:account": { claude: "pro" } } });
        expect(opened).toMatchObject({ agent: "claude", name: "Pro", framed: true });
        expect(runAs({ runningAgent: "", blockMeta: {} })).toBeNull();
        expect(runAs({ runningAgent: "", blockMeta: { "molten:account": { codex: "main" } } })).toBeNull();
    });

    it("shows a plain terminal what it started on rather than what it was asked for, after a reopening", () => {
        const view = runAs({
            runningAgent: "",
            blockMeta: { "molten:account": { claude: "pro" }, "molten:startaccounts": { claude: "orbe" } },
        });
        expect(view.name).toBe("Orbe");
    });

    it("says an account that is gone", () => {
        expect(runAs({ pane: pane({ accountid: "ghost" }) })).toMatchObject({ name: "Removed account", framed: true });
    });
});
