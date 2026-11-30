// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The windows' side of the agent accounts (#2688): one list, read from wavesrv's route "molten:agentaccounts"
// (pkg/molten/agentaccounts/route.go) when a surface that shows it opens and after each write, and every write as one call
// to that route, which validates it. The windows never touch the setting or the folders themselves, and never see a
// credential: a sign-in is the agent's own, in a terminal.

import { getSettingsKeyAtom } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { atom, PrimitiveAtom, useAtomValue } from "jotai";
import { useEffect } from "react";
import {
    AccountAddCommand,
    AccountAddRequest,
    AccountAddResult,
    AccountBindCommand,
    AccountBindResult,
    AccountPane,
    AccountPaneCommand,
    AccountRemoveCommand,
    AccountRemoveResult,
    AccountRenameCommand,
    AccountReopenCommand,
    AccountReopenResult,
    AccountsList,
    AccountsListCommand,
    AccountsSettingKey,
    AccountTerminalCommand,
    AgentAccountsRoute,
    NoAccounts,
} from "./agent-accounts-model";

const CallTimeoutMs = 20000;

export type AccountsTransport = (command: string, data: Record<string, unknown>) => Promise<any>;

function wavesrvTransport(command: string, data: Record<string, unknown>): Promise<any> {
    return TabRpcClient.wshRpcCall(command, data, { route: AgentAccountsRoute, timeout: CallTimeoutMs });
}

// Where the calls go: wavesrv, or a stand-in in the preview server and in tests, which have no backend.
let transport: AccountsTransport = wavesrvTransport;

export function setAccountsTransport(next: AccountsTransport | null): void {
    transport = next ?? wavesrvTransport;
}

export function callAccounts(command: string, data: Record<string, unknown> = {}): Promise<any> {
    return transport(command, data);
}

export class AgentAccounts {
    private static instance: AgentAccounts = null;

    listAtom = atom(NoAccounts) as PrimitiveAtom<AccountsList>;
    loadedAtom = atom(false) as PrimitiveAtom<boolean>;
    started = false;
    unsubscribe: () => void = null;
    inFlight: Promise<void> = null;
    again = false;

    private constructor() {}

    static getInstance(): AgentAccounts {
        if (AgentAccounts.instance == null) {
            AgentAccounts.instance = new AgentAccounts();
            AgentAccounts.instance.start();
        }
        return AgentAccounts.instance;
    }

    static resetInstance(): void {
        AgentAccounts.instance?.stop();
        AgentAccounts.instance = null;
    }

    // The list changes with the setting, from this window or another, and a hand edit of the file too.
    start(): void {
        if (this.started) {
            return;
        }
        this.started = true;
        try {
            this.unsubscribe = globalStore.sub(getSettingsKeyAtom(AccountsSettingKey), () => this.load());
        } catch (e) {
            console.log("agent accounts: no settings to follow", e);
        }
    }

    stop(): void {
        this.unsubscribe?.();
        this.unsubscribe = null;
        this.started = false;
    }

    list(): AccountsList {
        return globalStore.get(this.listAtom);
    }

    // One read at a time: a read asked while another runs makes the next one start when it ends.
    load(): Promise<void> {
        if (this.inFlight != null) {
            this.again = true;
            return this.inFlight;
        }
        this.inFlight = this.read();
        return this.inFlight;
    }

    private async read(): Promise<void> {
        try {
            const rtn: AccountsList = await callAccounts(AccountsListCommand);
            globalStore.set(this.listAtom, {
                agents: rtn?.agents ?? [],
                accounts: rtn?.accounts ?? [],
                ignored: rtn?.ignored ?? [],
                unreadable: !!rtn?.unreadable,
                credentialvars: rtn?.credentialvars ?? [],
            });
            globalStore.set(this.loadedAtom, true);
        } catch (e) {
            console.log("agent accounts: reading the list failed", e);
        } finally {
            this.inFlight = null;
            if (this.again) {
                this.again = false;
                fireAndForget(() => this.load());
            }
        }
    }

    async ensureLoaded(): Promise<void> {
        if (!globalStore.get(this.loadedAtom)) {
            await this.load();
        }
    }

    // A write is followed by a read, so the lists everywhere show what it did.
    private async written<T>(call: Promise<T>): Promise<T> {
        try {
            return await call;
        } finally {
            await this.load();
        }
    }

    // The first account of an agent comes with the name of its own folder: one account alone changes nothing, so the add
    // names both (FR-ACCT-001).
    add(req: AccountAddRequest): Promise<AccountAddResult> {
        return this.written(callAccounts(AccountAddCommand, req as Record<string, unknown>));
    }

    rename(id: string, name: string): Promise<void> {
        return this.written(callAccounts(AccountRenameCommand, { id, name }));
    }

    // Removed is false while something uses the account and no replacement is named; inuse then says what, and nothing
    // changed. The folder is never deleted.
    remove(id: string, replacement?: string): Promise<AccountRemoveResult> {
        return this.written(callAccounts(AccountRemoveCommand, replacement ? { id, replacement } : { id }));
    }

    bindWorkspace(workspaceId: string, agent: string, value: string): Promise<AccountBindResult> {
        return this.written(callAccounts(AccountBindCommand, { workspaceid: workspaceId, agent, value }));
    }

    bindContext(contextId: string, agent: string, value: string): Promise<AccountBindResult> {
        return this.written(callAccounts(AccountBindCommand, { contextid: contextId, agent, value }));
    }

    // The meta to add to the block definition of a terminal that starts on accounts of its own.
    async terminalMeta(choices: Record<string, string>): Promise<Record<string, any>> {
        const rtn = await callAccounts(AccountTerminalCommand, { choices });
        return rtn?.meta ?? {};
    }

    reopen(blockId: string, choices: Record<string, string>, confirmed?: boolean): Promise<AccountReopenResult> {
        return callAccounts(AccountReopenCommand, { blockid: blockId, choices, confirmed: !!confirmed });
    }

    pane(blockId: string): Promise<AccountPane> {
        return callAccounts(AccountPaneCommand, { blockid: blockId });
    }
}

// The list, read once when the first surface that shows it opens; each surface asks for a fresh one when it opens, as
// accounts may have changed in another window.
export function useAgentAccounts(opts?: { refresh?: boolean }): AccountsList {
    const model = AgentAccounts.getInstance();
    const list = useAtomValue(model.listAtom);
    const refresh = !!opts?.refresh;
    useEffect(() => {
        fireAndForget(() => (refresh ? model.load() : model.ensureLoaded()));
    }, [model, refresh]);
    return list;
}

export function currentAccounts(): AccountsList {
    return AgentAccounts.getInstance().list();
}
