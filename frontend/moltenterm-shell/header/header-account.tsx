// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account of a pane in its header (FR-ACCT-007, #2688): once an agent has two accounts or more, every pane of that agent
// shows its account after the agent's name, the account of the agent's own folder included, so the developer always knows
// which account is on, as its tag and its name (FR-ACCT-015). A pane that is not on the account its workspace names shows the
// warning mark after the name, and a tip that names both. The tag and the name open the
// pane's account menu: reopen this terminal on another account, open a new terminal on one, change the workspace's account,
// add an account. The rule of what shows is paneAccountView (settings/agent-accounts-model.ts).

import { ContextMenuModel } from "@/app/store/contextmenu";
import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { useT } from "../i18n/i18n";
import { anchoredMenuEvent, buttonMenuAnchor } from "../menu/menu-anchor";
import { currentNewViewChoices } from "../newview/new-view";
import { openAddAccount, openTerminalOnAccount, reopenOnAccount } from "../settings/agent-accounts-actions";
import { accountTagProps, agentOf, PaneAccountView } from "../settings/agent-accounts-model";
import { accountMenuRequestAtom } from "../settings/agent-accounts-pane";
import { paneAccountMenuItems } from "../settings/agent-accounts-pane-menu";
import { AccountSignIn } from "../settings/agent-accounts-signin";
import { useAgentAccounts } from "../settings/agent-accounts-store";
import { agentCommandOf } from "../sidebar/plus-menu-model";
import { AccountOffMark, AccountTag } from "../suite/account-tag";
import { openWorkspaceEditor } from "../workspace-edit";

// onlyOff: the bar of an agent's panel (#3159) names the account only when it is not the one its workspace uses. The menu
// still opens from it when another surface asks (requestAccountMenu), drawn or not.
export function HeaderAccount({
    blockId,
    account,
    onlyOff,
}: {
    blockId: string;
    account: PaneAccountView;
    onlyOff?: boolean;
}) {
    const t = useT();
    const list = useAgentAccounts();
    const ws = useAtomValue(atoms.workspace);
    const [open, setOpen] = useState(false);
    const request = useAtomValue(accountMenuRequestAtom);
    const agent = agentOf(list, account.agent);
    const openMenu = (event: React.MouseEvent) => {
        setOpen(true);
        const items = paneAccountMenuItems({
            list,
            agent,
            paneAccountId: account.accountId,
            spaceAccountId: account.spaceAccountId,
            spaceName: account.spaceName,
            spaceAccount: account.spaceAccount,
            reopen: (target) => reopenOnAccount(blockId, agent, target),
            open: (target) => openTerminalOnAccount(agent, target, agentCommandOf(currentNewViewChoices(), agent.id)),
            changeSpace: () => openWorkspaceEditor(ws?.oid),
            actions: {
                signIn: (target) => fireAndForget(() => AccountSignIn.getInstance().start(target)),
                add: (agentId) => openAddAccount(agentId),
            },
            t,
        });
        ContextMenuModel.getInstance().showContextMenu(items, event, { onClose: () => setOpen(false) });
    };
    const asked = request?.blockId === blockId ? request : null;
    useEffect(() => {
        if (asked == null || agent == null) {
            return;
        }
        globalStore.set(accountMenuRequestAtom, null);
        openMenu(anchoredMenuEvent({ type: "click", detail: 0 } as React.MouseEvent, asked.under));
    }, [asked, agent]);
    if (agent == null || (onlyOff && !account.framed)) {
        return null;
    }
    const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        openMenu(anchoredMenuEvent(e, buttonMenuAnchor(e.currentTarget)));
    };
    return (
        <span className="molten-header-account-run">
            <span className="molten-header-title molten-header-account-dot" aria-hidden>
                ·
            </span>
            <button
                type="button"
                className="molten-header-account"
                data-framed={account.framed ? "" : undefined}
                data-tagged={account.account ? "" : undefined}
                data-tip={account.title}
                aria-label={account.title}
                aria-haspopup="menu"
                aria-expanded={open}
                data-testid="molten-header-account"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={onClick}
            >
                {account.account ? <AccountTag {...accountTagProps(account.account, t)} /> : null}
                <span className="df-acct-name">{account.name}</span>
                {account.framed ? <AccountOffMark aria-label={t("accounts.tag.off")} /> : null}
            </button>
        </span>
    );
}
