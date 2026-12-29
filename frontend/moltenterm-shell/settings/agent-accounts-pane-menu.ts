// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The menu of a pane's header (#2688, FR-ACCT-003, FR-ACCT-007): what its space chose, the pane reopened on another account,
// a new terminal on an account, the space's own choice, and a new account. Only the header's account part opens it, and that
// part loads on demand (agent-accounts-lazy.tsx), so the builder lives apart from the menus the startup JavaScript carries.

import type { TFunction } from "../i18n/i18n";
import { accountPickItems, addItem, menuTag, type AccountMenuActions } from "./agent-accounts-menu";
import type { AccountAgent, AccountInfo, AccountsList } from "./agent-accounts-model";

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
