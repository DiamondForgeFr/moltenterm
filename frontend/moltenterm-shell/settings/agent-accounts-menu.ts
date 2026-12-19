// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The menus of the agent accounts (#2688), one builder for every surface: the choice of the workspace sheet and of Manage
// contexts, the + menu's "New terminal with the account…", and the menu of a pane's header. Each is a list of context
// menu items, shown by the app's menu like every MoltenTerm menu. A row is an account: its sign-in as a mark, its folder or
// its state as a hint, and "Sign in" at its end when it is not signed in (a click on the row does it). Every label names
// the agent, and no account is called default.

import type { TFunction } from "../i18n/i18n";
import {
    AccountAgent,
    AccountDefault,
    accountFolder,
    AccountInfo,
    accountMarkKind,
    accountNeedsSignIn,
    AccountsList,
    accountsOf,
    accountTagProps,
    agentOf,
    agentShortName,
    defaultAccountOf,
    LikeContext,
    shortFolder,
} from "./agent-accounts-model";

export type AccountMenuActions = {
    // An account was picked: its id, or AccountDefault for the agent's own folder when no account names it, or "" for
    // "like the context".
    choose: (value: string) => void;
    signIn: (account: AccountInfo) => void;
    add: (agentId: string) => void;
};

// What an account's row says after its name (the plain word wins over the folder): a state that needs the developer, what
// the space chose, the agent's own folder, or the folder.
export function accountRowHint(
    list: AccountsList,
    account: AccountInfo,
    t: TFunction,
    chosenForSpace?: boolean
): string {
    if (account.state === "checking" || accountNeedsSignIn(account)) {
        return t(`accounts.state.${account.state}`);
    }
    if (chosenForSpace) {
        return t("accounts.hint.space");
    }
    return account.defaultfolder ? t("accounts.hint.usual") : accountFolder(list, account);
}

// The tag of an account in a menu row (FR-ACCT-015): the identity the menu surface draws, and the tag's accessible name.
function menuTag(account: AccountInfo, t: TFunction): ContextMenuItem["account"] {
    const props = accountTagProps(account, t);
    return { color: props.color, label: props.label, icon: props.icon, tag: props["aria-label"] };
}

type RowOptions = {
    checked?: boolean;
    chosenForSpace?: boolean;
    // Overrides the click of a signed-in account.
    click: () => void;
};

export function accountRowItem(
    list: AccountsList,
    account: AccountInfo,
    t: TFunction,
    actions: Pick<AccountMenuActions, "signIn">,
    opts: RowOptions
): ContextMenuItem {
    const needsSignIn = accountNeedsSignIn(account);
    return {
        label: account.name,
        type: "checkbox",
        checked: !!opts.checked,
        account: menuTag(account, t),
        dot: account.state === "checking" ? undefined : accountMarkKind(account),
        hint: accountRowHint(list, account, t, opts.chosenForSpace),
        trail: needsSignIn ? t("accounts.signIn.action") : undefined,
        enabled: account.state !== "checking",
        click: needsSignIn ? () => actions.signIn(account) : opts.click,
    };
}

function addItem(agent: AccountAgent, t: TFunction, actions: Pick<AccountMenuActions, "add">): ContextMenuItem {
    return {
        label: t("accounts.add.menu", { agent: agentShortName(agent.name) }),
        icon: "plus",
        click: () => actions.add(agent.id),
    };
}

// The agent's own folder, when no account names it: a row of its own, so the choice still has it.
function unnamedDefaultRow(
    list: AccountsList,
    agentId: string,
    t: TFunction,
    checked: boolean,
    choose: (value: string) => void
): ContextMenuItem[] {
    if (defaultAccountOf(list, agentId) != null) {
        return [];
    }
    return [
        {
            label: t("accounts.usualFolder"),
            type: "checkbox",
            checked,
            hint: shortFolder(list, agentOf(list, agentId)?.defaultfolder ?? ""),
            click: () => choose(AccountDefault),
        },
    ];
}

// The menu of the choice: "Like the context" first when the surface has a context above it (the workspace sheet), then the
// accounts, then the way to add one. selected is LikeContext, an account id or AccountDefault.
export function accountChoiceItems(input: {
    list: AccountsList;
    agent: AccountAgent;
    selected: string;
    // The words after "Like the context", or undefined when there is no context above (Manage contexts).
    likeHint?: string;
    actions: AccountMenuActions;
    t: TFunction;
}): ContextMenuItem[] {
    const { list, agent, selected, actions, t } = input;
    const items: ContextMenuItem[] = [];
    if (input.likeHint != null) {
        items.push({
            label: t("accounts.like.context"),
            type: "checkbox",
            checked: selected === LikeContext,
            hint: input.likeHint,
            click: () => actions.choose(""),
        });
    }
    for (const account of accountsOf(list, agent.id)) {
        items.push(
            accountRowItem(list, account, t, actions, {
                checked: selected === account.id,
                click: () => actions.choose(account.id),
            })
        );
    }
    items.push(...unnamedDefaultRow(list, agent.id, t, selected === AccountDefault, actions.choose));
    items.push({ type: "separator" }, addItem(agent, t, actions));
    return items;
}

// The accounts to open or reopen a terminal on: a pick that opens it, the account the space chose said so, and the way to
// add one when the menu is a submenu of its own.
export function accountPickItems(input: {
    list: AccountsList;
    agent: AccountAgent;
    // The account a new terminal of the space gets, said on its row.
    spaceAccountId?: string;
    // An account left out (the one a reopened terminal already runs on).
    except?: string;
    withAdd?: boolean;
    pick: (account: AccountInfo) => void;
    actions: Pick<AccountMenuActions, "signIn" | "add">;
    t: TFunction;
}): ContextMenuItem[] {
    const { list, agent, actions, t } = input;
    const items = accountsOf(list, agent.id)
        .filter((a) => a.id !== input.except)
        .map((account) =>
            accountRowItem(list, account, t, actions, {
                chosenForSpace: account.id === input.spaceAccountId,
                click: () => input.pick(account),
            })
        );
    if (input.withAdd) {
        items.push({ type: "separator" }, addItem(agent, t, actions));
    }
    return items;
}

// The + menu's entries (FR-ACCT-003): one per agent that has two accounts or more, "New terminal Claude Code with the
// account…", opening a terminal that starts on the account picked and keeps it at each restart.
export function newTerminalAccountItems(input: {
    list: AccountsList;
    agents: AccountAgent[];
    spaceAccounts: Record<string, string>;
    open: (agent: AccountAgent, account: AccountInfo) => void;
    actions: Pick<AccountMenuActions, "signIn" | "add">;
    section?: string;
    t: TFunction;
}): ContextMenuItem[] {
    const { list, t } = input;
    return input.agents.map((agent) => ({
        label: t("accounts.plus.newTerminal", { agent: agent.name }),
        icon: "key",
        type: "submenu" as const,
        section: input.section,
        submenu: accountPickItems({
            list,
            agent,
            spaceAccountId: input.spaceAccounts[agent.id],
            withAdd: true,
            pick: (account) => input.open(agent, account),
            actions: input.actions,
            t,
        }),
    }));
}

// The menu of a pane's header: what its space chose, the pane reopened on another account, a new terminal on an account,
// the space's own choice, and a new account.
export function paneAccountMenuItems(input: {
    list: AccountsList;
    agent: AccountAgent;
    // The pane's account id ("" when its folder matches none) and the one its space names.
    paneAccountId: string;
    spaceAccountId: string;
    spaceName: string;
    // The account the space names, for its tag: undefined when no account names the agent's own folder.
    spaceAccount?: AccountInfo;
    reopen: (account: AccountInfo) => void;
    open: (account: AccountInfo) => void;
    changeSpace: () => void;
    actions: Pick<AccountMenuActions, "signIn" | "add">;
    t: TFunction;
}): ContextMenuItem[] {
    const { list, agent, actions, t } = input;
    const note: ContextMenuItem = input.spaceAccount
        ? {
              label: t("accounts.header.infoLead", { agent: agent.name }),
              icon: "circle-info",
              enabled: false,
              note: true,
              account: { ...menuTag(input.spaceAccount, t), name: input.spaceName },
          }
        : {
              label: t("accounts.header.info", { agent: agent.name, name: input.spaceName }),
              icon: "circle-info",
              enabled: false,
              note: true,
          };
    return [
        note,
        { type: "separator" },
        {
            label: t("accounts.header.reopen"),
            icon: "rotate-left",
            type: "submenu",
            submenu: accountPickItems({
                list,
                agent,
                spaceAccountId: input.spaceAccountId,
                except: input.paneAccountId,
                pick: input.reopen,
                actions,
                t,
            }),
        },
        {
            label: t("accounts.plus.newTerminal", { agent: agent.name }),
            icon: "terminal",
            type: "submenu",
            submenu: accountPickItems({
                list,
                agent,
                spaceAccountId: input.spaceAccountId,
                pick: input.open,
                actions,
                t,
            }),
        },
        {
            label: t("accounts.header.changeSpace", { agent: agent.name }),
            icon: "layer-group",
            click: input.changeSpace,
        },
        { type: "separator" },
        addItem(agent, t, actions),
    ];
}
