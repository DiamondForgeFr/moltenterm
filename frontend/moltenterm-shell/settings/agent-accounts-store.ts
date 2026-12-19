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
import { Atom, atom, PrimitiveAtom, useAtomValue } from "jotai";
import { useEffect } from "react";
import {
    AccountAddCommand,
    AccountAddRequest,
    AccountAddResult,
    AccountBindCommand,
    AccountBindResult,
    AccountIdentityCommand,
    AccountIdentityRequest,
    AccountInfo,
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
    MinAccounts,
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

// The setting as the window holds it, with no read of wavesrv (#2702): some agent has two entries or more. The list's own
// rule (Validate, the folders) may still drop one, so this only says whether the list is worth asking for.
export function settingHasMultiAccount(setting: unknown): boolean {
    if (!Array.isArray(setting)) {
        return false;
    }
    const counts = new Map<string, number>();
    for (const entry of setting) {
        const agent = (entry as { agent?: unknown })?.agent;
        if (typeof agent !== "string" || agent === "") {
            continue;
        }
        const count = (counts.get(agent) ?? 0) + 1;
        if (count >= MinAccounts) {
            return true;
        }
        counts.set(agent, count);
    }
    return false;
}

function serialized(value: unknown): string {
    try {
        return JSON.stringify(value ?? null);
    } catch {
        return null;
    }
}

function settingAtom(): Atom<unknown> {
    try {
        return getSettingsKeyAtom(AccountsSettingKey);
    } catch (e) {
        console.log("agent accounts: no settings to follow", e);
        return null;
    }
}

// After a failed read, the surfaces that only need the list loaded wait before they ask again: each pane that mounts would
// otherwise send its own read to a route that is down.
const RetryFirstMs = 2000;
const RetryMaxMs = 60000;

export class AgentAccounts {
    private static instance: AgentAccounts = null;

    listAtom = atom(NoAccounts) as PrimitiveAtom<AccountsList>;
    loadedAtom = atom(false) as PrimitiveAtom<boolean>;
    // Some agent has two accounts or more in the setting the window holds: the pane headers and the + menu ask for the list
    // only then.
    activeAtom: Atom<boolean>;
    started = false;
    unsubscribe: () => void = null;
    inFlight: Promise<void> = null;
    again = false;
    // The setting as last seen, serialized: a settings reload hands a new array for the same accounts.
    lastSetting: string = null;
    retryAt = 0;
    retryDelay = 0;
    now: () => number = Date.now;

    private constructor() {
        const setting = settingAtom();
        this.activeAtom = setting == null ? atom(false) : atom((get) => settingHasMultiAccount(get(setting)));
    }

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

    // The list changes with the setting, from this window or another, and a hand edit of the file too. Only a list the
    // window holds or is reading is read again, and only when the accounts themselves changed: a reload of the settings
    // for another key hands a new array with the same entries (#2702).
    start(): void {
        if (this.started) {
            return;
        }
        this.started = true;
        const setting = settingAtom();
        if (setting == null) {
            return;
        }
        this.lastSetting = serialized(globalStore.get(setting));
        this.unsubscribe = globalStore.sub(setting, () => {
            const next = serialized(globalStore.get(setting));
            if (next != null && next === this.lastSetting) {
                return;
            }
            this.lastSetting = next;
            if (globalStore.get(this.loadedAtom) || this.inFlight != null) {
                fireAndForget(() => this.load());
            }
        });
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
            this.retryAt = 0;
            this.retryDelay = 0;
        } catch (e) {
            console.log("agent accounts: reading the list failed", e);
            this.retryDelay = Math.min(this.retryDelay === 0 ? RetryFirstMs : this.retryDelay * 2, RetryMaxMs);
            this.retryAt = this.now() + this.retryDelay;
        } finally {
            this.inFlight = null;
            if (this.again) {
                this.again = false;
                fireAndForget(() => this.load());
            }
        }
    }

    // For the surfaces that only need the list loaded: they share the read in flight rather than queue another, and after a
    // failed read they wait for its delay (an explicit load() does not).
    ensureLoaded(): Promise<void> {
        if (globalStore.get(this.loadedAtom)) {
            return Promise.resolve();
        }
        if (this.inFlight != null) {
            return this.inFlight;
        }
        if (this.now() < this.retryAt) {
            return Promise.resolve();
        }
        return this.load();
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

    // The colour, the label and the icon of an account (FR-ACCT-015): wavesrv keeps them with the account, on this computer
    // only, and refuses a colour off the palette, a label of another length than 1 to 3 characters and an unknown icon.
    setIdentity(req: AccountIdentityRequest): Promise<AccountInfo> {
        return this.written(callAccounts(AccountIdentityCommand, { ...req, icon: req.icon ?? "" }));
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

// The list. An accounts screen (refresh) asks for a fresh one when it opens, as accounts may have changed in another
// window. The other surfaces (pane headers, the + menu) ask for it only once the setting the window holds gives some agent
// two accounts: with fewer, a window opens with no read at all (#2702).
export function useAgentAccounts(opts?: { refresh?: boolean }): AccountsList {
    const model = AgentAccounts.getInstance();
    const list = useAtomValue(model.listAtom);
    const active = useAtomValue(model.activeAtom);
    const refresh = !!opts?.refresh;
    useEffect(() => {
        if (refresh) {
            fireAndForget(() => model.load());
            return;
        }
        if (active) {
            fireAndForget(() => model.ensureLoaded());
        }
    }, [model, refresh, active]);
    return list;
}

// Some agent has two accounts or more in the setting the window holds: whether a pane header has an account part at all.
export function useAccountsActive(): boolean {
    return useAtomValue(AgentAccounts.getInstance().activeAtom);
}

export function currentAccounts(): AccountsList {
    return AgentAccounts.getInstance().list();
}
