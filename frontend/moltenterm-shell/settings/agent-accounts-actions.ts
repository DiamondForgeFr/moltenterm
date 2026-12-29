// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a click on an account does outside a form (#2688): a terminal that starts on the account (the + menu, a pane's
// menu), a terminal reopened on another account, and the dialogs those ask for. Each writes through wavesrv's route; a
// failure is a toast, never a silent stop.

import { createBlock } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { atom, PrimitiveAtom } from "jotai";
import { t } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { showToast } from "../toast-store";
import { AccountAgent, AccountInfo } from "./agent-accounts-model";
import { AgentAccounts } from "./agent-accounts-store";

export type AddAccountRequest = {
    agent: string;
    // A workspace that takes the account once it is signed in.
    workspaceId?: string;
};

export type ReopenAsk = {
    agentName: string;
    accountName: string;
    answer: (reopen: boolean) => void;
};

export class AccountsDialogs {
    private static instance: AccountsDialogs = null;

    addAtom = atom(null) as PrimitiveAtom<AddAccountRequest>;
    reopenAtom = atom(null) as PrimitiveAtom<ReopenAsk>;

    private constructor() {}

    static getInstance(): AccountsDialogs {
        if (AccountsDialogs.instance == null) {
            AccountsDialogs.instance = new AccountsDialogs();
        }
        return AccountsDialogs.instance;
    }

    static resetInstance(): void {
        AccountsDialogs.instance = null;
    }
}

// The form to add an account of an agent, as a dialog: from a menu, where no block has room for it.
export function openAddAccount(agent: string, workspaceId?: string): void {
    globalStore.set(AccountsDialogs.getInstance().addAtom, { agent, workspaceId });
}

export function closeAddAccount(): void {
    globalStore.set(AccountsDialogs.getInstance().addAtom, null);
}

// Reopening a terminal while an agent works in it asks first, as closing a pane does (FR-ACCT-003).
function askReopen(agentName: string, accountName: string): Promise<boolean> {
    const model = AccountsDialogs.getInstance();
    return new Promise((resolve) => {
        globalStore.set(model.reopenAtom, {
            agentName,
            accountName,
            answer: (reopen) => {
                globalStore.set(model.reopenAtom, null);
                resolve(reopen);
            },
        });
    });
}

function failed(e: unknown): void {
    console.log("agent accounts:", e);
    showToast({ kind: "error", title: t("accounts.failed", { error: serverErrorText(e) }) });
}

// A terminal that starts on the account and keeps it at each restart. With a command, the agent starts in it, as the + menu's
// agent entries do.
export function openTerminalOnAccount(agent: AccountAgent, account: AccountInfo, command?: string): void {
    fireAndForget(async () => {
        try {
            const meta = await AgentAccounts.getInstance().terminalMeta({ [agent.id]: account.id });
            const blockId = await createBlock({ meta: { view: "term", controller: "shell", ...meta } as MetaType });
            if (command) {
                const { typeCommandWhenReady } = await import("../palette/palette-actions");
                await typeCommandWhenReady(blockId, command);
            }
        } catch (e) {
            failed(e);
        }
    });
}

// The terminal's shell restarts on the account. With an agent at work in it, wavesrv answers first and the window asks. The
// account is an id and a name, so the agent's own folder, when no account names it, can be the target too (AccountDefault).
export function reopenOnAccount(
    blockId: string,
    agent: Pick<AccountAgent, "id" | "name">,
    account: Pick<AccountInfo, "id" | "name">
): void {
    fireAndForget(async () => {
        try {
            const model = AgentAccounts.getInstance();
            const choices = { [agent.id]: account.id };
            const result = await model.reopen(blockId, choices);
            if (result?.needsconfirm) {
                if (!(await askReopen(agent.name, account.name))) {
                    return;
                }
                await model.reopen(blockId, choices, true);
            }
        } catch (e) {
            failed(e);
        }
    });
}
