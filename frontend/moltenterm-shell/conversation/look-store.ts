// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The look of each terminal in the window (FR-CONV-001, #3068): what the switch shows, what is in front of the terminal and
// why the conversation is not, from the setting, the terminal's meta, the agent it runs and what wavesrv says of its
// session. wavesrv is asked when the terminal's agent run changes, and again only when it said the session may still be
// found (the companion's events, which wavesrv publishes while a companion view holds the terminal): nothing polls.

import { getBlockMetaKeyAtom, getSettingsKeyAtom } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { makeORef } from "@/app/store/wos";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { isLocalConnName } from "@/util/util";
import { atom, Atom, PrimitiveAtom } from "jotai";
import { AgentStates } from "../agent-state-store";
import { CompanionEvent, CompanionRoute } from "../companion/companion-model";
import { unwireError } from "../i18n/server-text";
import { forgetKept } from "./conversation-kept";
import {
    agentOfKey,
    Availability,
    ConversationAvailableCommand,
    EmptyRecord,
    HiddenLook,
    Look,
    LookMetaKey,
    LookReason,
    LookRecord,
    LookState,
    lookState,
    mayBecomeAvailable,
    readsConversation,
    runKey,
    wantedLook,
} from "./look-model";

const RpcTimeoutMs = 5000;

export type LookDeps = {
    call: (command: string, data: unknown) => Promise<unknown>;
    // Calls the handler when the companion's view of the block changes.
    subscribe: (blockId: string, handler: () => void) => () => void;
    write: (blockId: string, look: Look) => Promise<void>;
};

// What the state is made of, as atoms: the real ones in the window, plain ones in a test.
export type LookSources = {
    previewAtom: Atom<boolean>;
    openAsAtom: Atom<string[]>;
    chosenAtom: (blockId: string) => Atom<unknown>;
    connectionAtom: (blockId: string) => Atom<string>;
    // The key of the agent run of the block (look-model's runKey), "" when none.
    runKeyAtom: (blockId: string) => Atom<string>;
};

export const windowLookDeps: LookDeps = {
    call: (command, data) => TabRpcClient.wshRpcCall(command, data, { route: CompanionRoute, timeout: RpcTimeoutMs }),
    subscribe: (blockId, handler) =>
        waveEventSubscribeSingle({
            eventType: CompanionEvent as WaveEventName,
            scope: makeORef("block", blockId),
            handler,
        }),
    write: async (blockId, look) => {
        await RpcApi.SetMetaCommand(TabRpcClient, {
            oref: makeORef("block", blockId),
            meta: { [LookMetaKey]: look } as MetaType,
        });
    },
};

const runKeyAtoms = new Map<string, Atom<string>>();

export const windowLookSources: LookSources = {
    previewAtom: atom((get) => get(getSettingsKeyAtom("conversation:preview")) === true),
    openAsAtom: atom((get) => get(getSettingsKeyAtom("agent:conversation")) ?? []),
    chosenAtom: (blockId) => getBlockMetaKeyAtom(blockId, LookMetaKey as keyof MetaType) as Atom<unknown>,
    connectionAtom: (blockId) => getBlockMetaKeyAtom(blockId, "connection") as Atom<string>,
    runKeyAtom: (blockId) => {
        let rtn = runKeyAtoms.get(blockId);
        if (rtn == null) {
            const agent = AgentStates.getInstance().blockAtom(blockId);
            rtn = atom((get) => runKey(get(agent)));
            runKeyAtoms.set(blockId, rtn);
        }
        return rtn;
    },
};

type Watch = { count: number; stop: () => void };

export class LookStore {
    private static instance: LookStore = null;

    deps: LookDeps;
    sources: LookSources;
    records = new Map<string, PrimitiveAtom<LookRecord>>();
    states = new Map<string, Atom<LookState>>();
    watches = new Map<string, Watch>();
    // Blocks being asked, and whether another question came while one was out.
    asking = new Map<string, boolean>();

    constructor(deps: LookDeps = windowLookDeps, sources: LookSources = windowLookSources) {
        this.deps = deps;
        this.sources = sources;
    }

    static getInstance(): LookStore {
        if (LookStore.instance == null) {
            LookStore.instance = new LookStore();
        }
        return LookStore.instance;
    }

    static resetInstance(): void {
        LookStore.instance = null;
    }

    recordAtom(blockId: string): PrimitiveAtom<LookRecord> {
        let rtn = this.records.get(blockId);
        if (rtn == null) {
            rtn = atom(EmptyRecord) as PrimitiveAtom<LookRecord>;
            this.records.set(blockId, rtn);
        }
        return rtn;
    }

    // The look of a terminal, for the switch, the layer in front of the terminal and the shortcut.
    stateAtom(blockId: string): Atom<LookState> {
        let rtn = this.states.get(blockId);
        if (rtn != null) {
            return rtn;
        }
        const record = this.recordAtom(blockId);
        const key = this.sources.runKeyAtom(blockId);
        const chosen = this.sources.chosenAtom(blockId);
        const connection = this.sources.connectionAtom(blockId);
        rtn = atom((get) => {
            const run = get(key);
            const agent = agentOfKey(run);
            const held = get(record);
            const current = held.key === run;
            const conn = get(connection);
            return lookState({
                preview: get(this.sources.previewAtom),
                agent,
                remote: !!conn && !isLocalConnName(conn),
                wanted: wantedLook(get(chosen), agent, get(this.sources.openAsAtom)),
                availability: current ? held.availability : null,
                refusal: current ? held.refusal : null,
            });
        });
        this.states.set(blockId, rtn);
        return rtn;
    }

    state(blockId: string): LookState {
        return blockId ? globalStore.get(this.stateAtom(blockId)) : HiddenLook;
    }

    // Starts keeping the look of a terminal up to date, and returns what ends it. The terminal's view and its switch both
    // watch: the work is done once.
    watch(blockId: string): () => void {
        let w = this.watches.get(blockId);
        if (w == null) {
            w = { count: 0, stop: this.startWatch(blockId) };
            this.watches.set(blockId, w);
        }
        w.count++;
        const watched = w;
        let released = false;
        return () => {
            if (released) {
                return;
            }
            released = true;
            if (--watched.count > 0) {
                return;
            }
            watched.stop();
            this.watches.delete(blockId);
            // The atoms stay: a view that mounts again in the same render pass reads the ones it already holds.
            globalStore.set(this.recordAtom(blockId), EmptyRecord);
            forgetKept(blockId);
        };
    }

    private startWatch(blockId: string): () => void {
        const record = this.recordAtom(blockId);
        const key = this.sources.runKeyAtom(blockId);
        let unsubscribeEvents: () => void = null;
        const syncEvents = () => {
            const wanted = mayBecomeAvailable(globalStore.get(record)) && this.supported(blockId);
            if (wanted && unsubscribeEvents == null) {
                try {
                    unsubscribeEvents = this.deps.subscribe(blockId, () => this.ask(blockId));
                } catch (e) {
                    console.log("conversation look: no event bus", e);
                }
            } else if (!wanted && unsubscribeEvents != null) {
                unsubscribeEvents();
                unsubscribeEvents = null;
            }
        };
        const sync = () => {
            if (!this.supported(blockId)) {
                syncEvents();
                return;
            }
            const run = globalStore.get(key);
            if (globalStore.get(record).key !== run) {
                globalStore.set(record, { key: run, availability: null, refusal: null });
                this.ask(blockId);
            }
            syncEvents();
        };
        const stops = [
            globalStore.sub(this.sources.previewAtom, sync),
            globalStore.sub(key, sync),
            globalStore.sub(record, syncEvents),
        ];
        sync();
        return () => {
            stops.forEach((stop) => stop());
            unsubscribeEvents?.();
            unsubscribeEvents = null;
        };
    }

    // Whether wavesrv has anything to say about this terminal: the preview is on and its agent is one the view reads.
    private supported(blockId: string): boolean {
        return (
            globalStore.get(this.sources.previewAtom) &&
            readsConversation(agentOfKey(globalStore.get(this.sources.runKeyAtom(blockId))))
        );
    }

    // Asks wavesrv whether the terminal's session is the one the view reads. One question at a time: one that arrives
    // while another is out is asked once it is answered.
    ask(blockId: string) {
        if (!blockId || !this.supported(blockId)) {
            return;
        }
        if (this.asking.has(blockId)) {
            this.asking.set(blockId, true);
            return;
        }
        this.asking.set(blockId, false);
        void this.askUntilSettled(blockId);
    }

    private async askUntilSettled(blockId: string) {
        try {
            do {
                this.asking.set(blockId, false);
                const key = globalStore.get(this.sources.runKeyAtom(blockId));
                const availability = await this.answer(blockId);
                this.accept(blockId, key, availability);
            } while (this.asking.get(blockId));
        } finally {
            this.asking.delete(blockId);
        }
    }

    private async answer(blockId: string): Promise<Availability> {
        try {
            const rtn = (await this.deps.call(ConversationAvailableCommand, { blockid: blockId })) as Availability;
            if (rtn?.blockid === blockId && rtn.status != null) {
                return rtn;
            }
            return { blockid: blockId, status: "error", message: "", choose: false };
        } catch (e) {
            const { text, english } = unwireError(
                e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e ?? "")
            );
            return {
                blockid: blockId,
                status: "error",
                message: english,
                messagetext: text ?? undefined,
                choose: false,
            };
        }
    }

    // An answer is kept only for the run it was asked for: the agent may have stopped or started another meanwhile.
    private accept(blockId: string, key: string, availability: Availability) {
        const record = this.recordAtom(blockId);
        const held = globalStore.get(record);
        if (held.key !== key || globalStore.get(this.sources.runKeyAtom(blockId)) !== key) {
            return;
        }
        globalStore.set(record, { ...held, availability });
    }

    // The view found it cannot show the session (a format it does not read, a session that went away): the terminal shows
    // again with the reason, and wavesrv is asked, so that a reason it can word better (choose the session) replaces it.
    refuse(blockId: string, reason: LookReason) {
        const record = this.recordAtom(blockId);
        const held = globalStore.get(record);
        const key = globalStore.get(this.sources.runKeyAtom(blockId));
        if (held.key !== key || key === "") {
            return;
        }
        globalStore.set(record, { ...held, refusal: reason });
        this.ask(blockId);
    }

    // Try again: the view's refusal is forgotten, and wavesrv is asked afresh.
    retry(blockId: string) {
        const record = this.recordAtom(blockId);
        const held = globalStore.get(record);
        globalStore.set(record, { ...held, refusal: null });
        this.ask(blockId);
    }

    // The developer chose a look. A choice the terminal cannot honour yet is kept: the terminal shows with the reason, and
    // the conversation comes once its session is found.
    async choose(blockId: string, look: Look): Promise<void> {
        if (look === "conversation") {
            this.retry(blockId);
        }
        await this.deps.write(blockId, look);
    }

    // The shortcut's choice: the other look than the one the developer wanted, so that it also puts the terminal back when
    // the conversation was wanted and cannot show. Null when the terminal has no switch to press.
    nextLook(blockId: string): Look {
        const state = this.state(blockId);
        const next: Look = state.wanted === "conversation" ? "terminal" : "conversation";
        if (!state.shown || (next === "conversation" && !state.conversationEnabled)) {
            return null;
        }
        return next;
    }
}
