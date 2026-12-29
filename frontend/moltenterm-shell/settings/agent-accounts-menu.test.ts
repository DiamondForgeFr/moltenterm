// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";
import { t } from "../i18n/i18n";
import { layoutMenuItems } from "../menu/menu-model";
import {
    accountChoiceItems,
    accountPickItems,
    accountRowHint,
    accountRowItem,
    newTerminalAccountItems,
} from "./agent-accounts-menu";
import { AccountAgent, AccountDefault, AccountInfo, AccountsList, LikeContext } from "./agent-accounts-model";
import { paneAccountMenuItems } from "./agent-accounts-pane-menu";

const Home = "/Users/me";
const claude: AccountAgent = {
    id: "claude",
    name: "Claude Code",
    var: "CLAUDE_CONFIG_DIR",
    defaultfolder: `${Home}/.claude`,
    accounts: 3,
    active: true,
};

const account = (id: string, name: string, folder: string, over: Partial<AccountInfo> = {}): AccountInfo => ({
    id,
    agent: "claude",
    agentname: "Claude Code",
    name,
    folder,
    var: "CLAUDE_CONFIG_DIR",
    defaultfolder: folder === "",
    color: "1",
    label: name.slice(0, 1).toUpperCase(),
    state: "signedin",
    usedby: {},
    ...over,
});

const perso = account("perso", "Perso", "");
const pro = account("pro", "Pro", `${Home}/.claude-pro`);
const orbe = account("orbe", "Orbe", `${Home}/.claude-orbe`, { state: "notsignedin" });
const list: AccountsList = { agents: [claude], accounts: [perso, pro, orbe] };

const actions = () => ({ choose: vi.fn(), signIn: vi.fn(), add: vi.fn() });

describe("the row of an account", () => {
    it("says the usual folder for the agent's own, the folder for another, and the state for one that needs the developer", () => {
        expect(accountRowHint(list, perso, t)).toBe("usual folder");
        expect(accountRowHint(list, pro, t)).toBe("~/.claude-pro");
        expect(accountRowHint(list, orbe, t)).toBe("Not connected");
        expect(accountRowHint(list, { ...orbe, state: "missingfolder" }, t)).toBe("Folder missing");
        expect(accountRowHint(list, { ...pro, state: "checking" }, t)).toBe("Signing in…");
    });

    it("says what the space chose, unless the account needs a sign-in first", () => {
        expect(accountRowHint(list, pro, t, true)).toBe("chosen for this workspace");
        expect(accountRowHint(list, orbe, t, true)).toBe("Not connected");
    });
});

describe("the tag of an account's row (FR-ACCT-015)", () => {
    const rowOf = (account: AccountInfo) => accountRowItem(list, account, t, { signIn: vi.fn() }, { click: vi.fn() });

    it("carries the account's identity and the tag's name for assistive technology, the row's label staying its name", () => {
        const work = { ...pro, color: "5", label: "WK", icon: "briefcase" };
        const row = rowOf(work);
        expect(row.label).toBe("Pro");
        expect(row.account).toEqual({ color: "5", label: "WK", icon: "briefcase", tag: "Account: Pro" });
    });

    it("tags every account of the choice, the one that needs a sign-in too", () => {
        const all = accountChoiceItems({ list, agent: claude, selected: "pro", actions: actions(), t });
        const accounts = all.filter((i) => i.type === "checkbox").map((i) => i.account);
        expect(accounts).toHaveLength(3);
        expect(accounts.every((a) => a != null && a.tag.startsWith("Account: "))).toBe(true);
    });

    it("keeps the sign-in's mark in the icon column beside the tag", () => {
        const row = rowOf(perso);
        expect(row.dot).toBe("ready");
        expect(row.account).toBeDefined();
    });

    it("tags the rows of the + menu's submenu, and leaves the agent's own entry untagged", () => {
        const entries = newTerminalAccountItems({
            list,
            agents: [claude],
            spaceAccounts: {},
            open: vi.fn(),
            actions: actions(),
            t,
        });
        expect(entries[0].account).toBeUndefined();
        expect(entries[0].submenu.filter((i) => i.type === "checkbox").every((i) => i.account != null)).toBe(true);
    });
});

describe("the menu of the workspace sheet's choice (FR-ACCT-003)", () => {
    const items = (selected: string) =>
        accountChoiceItems({ list, agent: claude, selected, likeHint: "Client Orbe · Pro", actions: actions(), t });

    it("lists 'like the context' naming what the context names, then each account, then the way to add one", () => {
        const all = items(LikeContext);
        expect(all.map((i) => i.label ?? i.type)).toEqual([
            "Like the context",
            "Perso",
            "Pro",
            "Orbe",
            "separator",
            "Add a Claude account…",
        ]);
        expect(all[0].hint).toBe("Client Orbe · Pro");
    });

    it("marks the chosen row and gives the others the mark of their sign-in", () => {
        const all = items("pro");
        expect(all.map((i) => i.checked)).toEqual([false, false, true, false, undefined, undefined]);
        expect(all[1].dot).toBe("ready");
        expect(all[3].dot).toBe("draft");
        expect(items(LikeContext)[0].checked).toBe(true);
    });

    it("has no 'like the context' row where no context is above (Manage contexts)", () => {
        const all = accountChoiceItems({ list, agent: claude, selected: "", actions: actions(), t });
        expect(all.map((i) => i.label ?? i.type)).toEqual([
            "Perso",
            "Pro",
            "Orbe",
            "separator",
            "Add a Claude account…",
        ]);
    });

    it("chooses the account, 'like the context' as the empty choice", () => {
        const a = actions();
        const all = accountChoiceItems({ list, agent: claude, selected: "pro", likeHint: "x", actions: a, t });
        all[0].click();
        all[2].click();
        expect(a.choose.mock.calls).toEqual([[""], ["pro"]]);
    });

    it("signs in an account that is not signed in instead of choosing it, and offers 'Sign in' at its end", () => {
        const a = actions();
        const all = accountChoiceItems({ list, agent: claude, selected: "pro", likeHint: "x", actions: a, t });
        expect(all[3].trail).toBe("Sign in");
        expect(all[2].trail).toBeUndefined();
        all[3].click();
        expect(a.signIn).toHaveBeenCalledExactlyOnceWith(orbe);
        expect(a.choose).not.toHaveBeenCalled();
    });

    it("opens the form of a new account of the agent", () => {
        const a = actions();
        const all = accountChoiceItems({ list, agent: claude, selected: "pro", likeHint: "x", actions: a, t });
        all[all.length - 1].click();
        expect(a.add).toHaveBeenCalledExactlyOnceWith("claude");
    });

    it("leaves a sign-in that runs alone: its row cannot be clicked", () => {
        const running: AccountsList = { agents: [claude], accounts: [perso, { ...pro, state: "checking" }] };
        const all = accountChoiceItems({ list: running, agent: claude, selected: "perso", actions: actions(), t });
        expect(all[1]).toMatchObject({ enabled: false, hint: "Signing in…" });
        expect(all[1].dot).toBeUndefined();
    });

    it("offers the agent's own folder as a row of its own when no account names it", () => {
        const unnamed: AccountsList = { agents: [claude], accounts: [pro, orbe] };
        const all = accountChoiceItems({
            list: unnamed,
            agent: claude,
            selected: AccountDefault,
            actions: actions(),
            t,
        });
        const usual = all.find((i) => i.label === "Usual folder");
        expect(usual).toMatchObject({ checked: true, hint: "~/.claude" });
        const a = actions();
        accountChoiceItems({ list: unnamed, agent: claude, selected: "pro", actions: a, t })
            .find((i) => i.label === "Usual folder")
            .click();
        expect(a.choose).toHaveBeenCalledExactlyOnceWith(AccountDefault);
    });

    it("names the provider on every label and calls no account default", () => {
        for (const i of items(LikeContext)) {
            expect(`${i.label ?? ""} ${i.hint ?? ""}`.toLowerCase()).not.toMatch(/\bdefault\b/);
        }
    });

    it("lays out as one group with a separator before the way to add one", () => {
        const laid = layoutMenuItems(items(LikeContext));
        expect(laid.map((i) => i.type ?? "normal").filter((ty) => ty === "separator")).toHaveLength(1);
        expect(laid.at(-2).type).toBe("separator");
    });
});

describe("the + menu's new terminal with an account (FR-ACCT-003)", () => {
    const build = (agents: AccountAgent[], spaceAccounts: Record<string, string> = { claude: "pro" }) => {
        const open = vi.fn();
        const a = actions();
        const entries = newTerminalAccountItems({
            list,
            agents,
            spaceAccounts,
            open,
            actions: a,
            section: "In this view",
            t,
        });
        return { entries, open, a };
    };

    it("offers one entry per agent that has a choice, naming the agent, and none otherwise", () => {
        expect(build([claude]).entries.map((e) => e.label)).toEqual(["New Claude Code terminal with the account…"]);
        expect(build([]).entries).toEqual([]);
    });

    it("lists the accounts, says which the space chose, and ends on the way to add one", () => {
        const sub = build([claude]).entries[0].submenu;
        expect(sub.map((i) => i.label ?? i.type)).toEqual([
            "Perso",
            "Pro",
            "Orbe",
            "separator",
            "Add a Claude account…",
        ]);
        expect(sub.map((i) => i.hint)).toEqual([
            "usual folder",
            "chosen for this workspace",
            "Not connected",
            undefined,
            undefined,
        ]);
    });

    it("opens a terminal on the account picked, and signs in one that is not signed in", () => {
        const { entries, open, a } = build([claude]);
        entries[0].submenu[1].click();
        expect(open).toHaveBeenCalledExactlyOnceWith(claude, pro);
        entries[0].submenu[2].click();
        expect(a.signIn).toHaveBeenCalledExactlyOnceWith(orbe);
        expect(open).toHaveBeenCalledTimes(1);
        entries[0].submenu.at(-1).click();
        expect(a.add).toHaveBeenCalledExactlyOnceWith("claude");
    });
});

describe("the menu of a pane's header (FR-ACCT-003, FR-ACCT-007)", () => {
    const build = () => {
        const reopen = vi.fn();
        const open = vi.fn();
        const changeSpace = vi.fn();
        const a = actions();
        const entries = paneAccountMenuItems({
            list,
            agent: claude,
            paneAccountId: "pro",
            spaceAccountId: "pro",
            spaceName: "Pro",
            reopen,
            open,
            changeSpace,
            actions: a,
            t,
        });
        return { entries, reopen, open, changeSpace, a };
    };

    it("says the space's account, then offers reopen, a new terminal, the space's account and a new account", () => {
        const { entries } = build();
        expect(entries.map((i) => i.label ?? i.type)).toEqual([
            "Default Claude Code account of this workspace: Pro",
            "separator",
            "Reopen this terminal with the account…",
            "New Claude Code terminal with the account…",
            "Change the Claude Code account of this workspace…",
            "separator",
            "Add a Claude account…",
        ]);
        expect(entries[0]).toMatchObject({ enabled: false, note: true });
    });

    it("tags the space's account in the note, after its words, when an account names it (FR-ACCT-015)", () => {
        const entries = paneAccountMenuItems({
            list,
            agent: claude,
            paneAccountId: "pro",
            spaceAccountId: "pro",
            spaceName: "Pro",
            spaceAccount: { ...pro, color: "4", label: "PR" },
            reopen: vi.fn(),
            open: vi.fn(),
            changeSpace: vi.fn(),
            actions: actions(),
            t,
        });
        expect(entries[0]).toMatchObject({
            label: "Default Claude Code account of this workspace:",
            enabled: false,
            note: true,
            account: { color: "4", label: "PR", tag: "Account: Pro", name: "Pro" },
        });
    });

    it("keeps the note as one sentence, with no tag, while no account names the space's account", () => {
        expect(build().entries[0].account).toBeUndefined();
    });

    it("reopens on another account than the one the pane runs on", () => {
        const { entries, reopen } = build();
        const sub = entries[2].submenu;
        expect(sub.map((i) => i.label)).toEqual(["Perso", "Orbe"]);
        sub[0].click();
        expect(reopen).toHaveBeenCalledExactlyOnceWith(perso);
    });

    it("offers every account for a pane whose folder matches none", () => {
        const entries = paneAccountMenuItems({
            list,
            agent: claude,
            paneAccountId: "",
            spaceAccountId: "pro",
            spaceName: "Pro",
            reopen: vi.fn(),
            open: vi.fn(),
            changeSpace: vi.fn(),
            actions: actions(),
            t,
        });
        expect(entries[2].submenu.map((i) => i.label)).toEqual(["Perso", "Pro", "Orbe"]);
    });

    it("opens a terminal on an account, goes to the space's choice and adds an account", () => {
        const { entries, open, changeSpace, a } = build();
        entries[3].submenu[1].click();
        expect(open).toHaveBeenCalledExactlyOnceWith(pro);
        entries[4].click();
        expect(changeSpace).toHaveBeenCalledTimes(1);
        entries[6].click();
        expect(a.add).toHaveBeenCalledExactlyOnceWith("claude");
    });
});

describe("accountPickItems", () => {
    it("leaves out the account excepted and adds the way to add one only when asked", () => {
        const pick = vi.fn();
        const withAdd = accountPickItems({
            list,
            agent: claude,
            except: "perso",
            withAdd: true,
            pick,
            actions: actions(),
            t,
        });
        expect(withAdd.map((i) => i.label ?? i.type)).toEqual(["Pro", "Orbe", "separator", "Add a Claude account…"]);
        const plain = accountPickItems({ list, agent: claude, pick, actions: actions(), t });
        expect(plain.map((i) => i.label)).toEqual(["Perso", "Pro", "Orbe"]);
    });
});
