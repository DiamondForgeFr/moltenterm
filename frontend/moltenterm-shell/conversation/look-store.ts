// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The look of each terminal in the window (FR-CONV-001, #3068): what the switch shows, what is in front of the terminal and
// why the conversation is not, from the setting, the terminal's meta, the agent it runs and what wavesrv says of its
// session. wavesrv is asked when the terminal's agent run changes, and again only when it said the session may still be
// found: then at each change of the agent's state (a prompt sent is what writes the session) and on the companion's events,
// which wavesrv publishes while a companion view holds the terminal. Nothing polls.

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
    reasonSignature,
    runKey,
    wantedLook,
} from "./look-model";

const RpcTimeoutMs = 5000;

export type LookDeps = {
    call: (command: string, data: unknown) => Promise<unknown>;
    // Calls the handler when the companion's view of the block changes.
    subscribe: (blockId: string, handler: () => void) => () => void;
    write: (blockId: string, look: Look) => Promise<void>;
    // Calls the handler with the block that closed, in any window.
    subscribeClose: (handler: (blockId: string) => void) => () => void;
};

// What the state is made of, as atoms: the real ones in the window, plain ones in a test.
export type LookSources = {
    previewAtom: Atom<boolean>;
    openAsAtom: Atom<string[]>;
    chosenAtom: (blockId: string) => Atom<unknown>;
    connectionAtom: (blockId: string) => Atom<string>;
    // The key of the agent run of the block (look-model's runKey), "" when none.
    runKeyAtom: (blockId: string) => Atom<string>;
    // Changes each time the block's agent changes state, and only then.
    activityAtom: (blockId: string) => Atom<string>;
    // The block closed: what the sources hold for it goes.
    forget?: (blockId: string) => void;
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
    subscribeClose: (handler) =>
        waveEventSubscribeSingle({
            eventType: "blockclose",
            handler: (event) => {
                if (typeof event.data === "string" && event.data !== "") {
                    handler(event.data);
                }
            },
        }),
};

const runKeyAtoms = new Map<string, Atom<string>>();
const activityAtoms = new Map<string, Atom<string>>();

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
    activityAtom: (blockId) => {
        let rtn = activityAtoms.get(blockId);
        if (rtn == null) {
            const agent = AgentStates.getInstance().blockAtom(blockId);
            rtn = atom((get) => {
                const info = get(agent);
                return info == null ? "" : `${info.state ?? ""}|${info.since ?? 0}`;
            });
            activityAtoms.set(blockId, rtn);
        }
        return rtn;
    },
    forget: (blockId) => {
        runKeyAtoms.delete(blockId);
        activityAtoms.delete(blockId);
    },
};

type Watch = { count: number; stop: () => void };

export class LookStore {
    private static instance: LookStore = null;

    deps: LookDeps;
    sources: LookSources;
    records = new Map<string, PrimitiveAtom<LookRecord>>();
    states = new Map<string, Atom<LookState>>();
    readies = new Map<string, Atom<LookState>>();
    keyboards = new Map<string, PrimitiveAtom<boolean>>();
    covers = new Map<string, PrimitiveAtom<boolean>>();
    // The reason of the line the developer closed, "" when none is closed.
    dismissals = new Map<string, PrimitiveAtom<string>>();
    // Blocks whose developer just chose the conversation: the choice covers the terminal even though it has the keyboard.
    chosenNow = new Set<string>();
    watches = new Map<string, Watch>();
    // Blocks being asked, and whether another question came while one was out.
    asking = new Map<string, boolean>();
    // Blocks whose refusal a fresh answer already cleared, since something other than the refusal made the window ask.
    cleared = new Set<string>();
    closeStop: () => void = null;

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

    // Whether the terminal has the keyboard, which the terminal's view tells.
    keyboardAtom(blockId: string): PrimitiveAtom<boolean> {
        let rtn = this.keyboards.get(blockId);
        if (rtn == null) {
            rtn = atom(false) as PrimitiveAtom<boolean>;
            this.keyboards.set(blockId, rtn);
        }
        return rtn;
    }

    setKeyboard(blockId: string, held: boolean) {
        if (!held && !this.keyboards.has(blockId)) {
            return;
        }
        globalStore.set(this.keyboardAtom(blockId), held);
    }

    private coverAtom(blockId: string): PrimitiveAtom<boolean> {
        let rtn = this.covers.get(blockId);
        if (rtn == null) {
            rtn = atom(false) as PrimitiveAtom<boolean>;
            this.covers.set(blockId, rtn);
        }
        return rtn;
    }

    // What the look would be if nothing kept the terminal in front: the conversation as soon as it is wanted and wavesrv
    // reads the terminal's own session.
    private readyAtom(blockId: string): Atom<LookState> {
        let rtn = this.readies.get(blockId);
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
        this.readies.set(blockId, rtn);
        return rtn;
    }

    // The look of a terminal, for the switch, the layer in front of the terminal and the shortcut. The conversation covers
    // a terminal only with the developer's choice, or once the terminal no longer has the keyboard: a conversation that
    // comes by itself (the agent's default look, a session found late) never takes a terminal from the hands typing in it.
    stateAtom(blockId: string): Atom<LookState> {
        let rtn = this.states.get(blockId);
        if (rtn != null) {
            return rtn;
        }
        const ready = this.readyAtom(blockId);
        const cover = this.coverAtom(blockId);
        const dismissal = this.dismissalAtom(blockId);
        rtn = atom((get) => {
            const state = get(ready);
            const dismissed = get(dismissal);
            const closed = state.banner != null && dismissed !== "" && dismissed === reasonSignature(state.banner);
            const banner = closed ? null : state.banner;
            if (state.displayed !== "conversation" || get(cover)) {
                return closed ? { ...state, banner } : state;
            }
            return { ...state, banner, displayed: "terminal" as Look, waiting: true };
        });
        this.states.set(blockId, rtn);
        return rtn;
    }

    private dismissalAtom(blockId: string): PrimitiveAtom<string> {
        let rtn = this.dismissals.get(blockId);
        if (rtn == null) {
            rtn = atom("") as PrimitiveAtom<string>;
            this.dismissals.set(blockId, rtn);
        }
        return rtn;
    }

    // The developer closed the line that says why the terminal is in front. It sets nothing else: the look, the question to
    // wavesrv and the keyboard are what they were. The line comes back for another reason, or once the developer chooses the
    // conversation again or the conversation has been in front since.
    dismissBanner(blockId: string) {
        const banner = globalStore.get(this.readyAtom(blockId)).banner;
        if (banner != null) {
            globalStore.set(this.dismissalAtom(blockId), reasonSignature(banner));
        }
    }

    private reopenBanner(blockId: string) {
        const dismissal = this.dismissals.get(blockId);
        if (dismissal != null && globalStore.get(dismissal) !== "") {
            globalStore.set(dismissal, "");
        }
    }

    // Lets the conversation cover the terminal once it is ready and nothing holds it back, and takes the cover off when it
    // is no longer ready, so that its next coming is asked again.
    private settleCover(blockId: string) {
        const ready = globalStore.get(this.readyAtom(blockId));
        const cover = this.coverAtom(blockId);
        if (ready.displayed === "conversation") {
            this.reopenBanner(blockId);
        }
        if (ready.displayed !== "conversation") {
            // No reason: wavesrv has not answered yet, and the choice is the developer's still (#3221).
            const unanswered = ready.shown && ready.banner == null;
            if (ready.wanted === "conversation" && !unanswered) {
                this.chosenNow.delete(blockId);
            }
            if (globalStore.get(cover)) {
                globalStore.set(cover, false);
            }
            return;
        }
        if (globalStore.get(cover)) {
            return;
        }
        if (this.chosenNow.has(blockId) || !globalStore.get(this.keyboardAtom(blockId))) {
            this.chosenNow.delete(blockId);
            globalStore.set(cover, true);
            // The covered terminal is inert: the page takes the focus from it, and not every browser says so.
            globalStore.set(this.keyboardAtom(blockId), false);
        }
    }

    // A terminal that nobody watches has no look: asking for it creates nothing.
    state(blockId: string): LookState {
        const rtn = blockId ? this.states.get(blockId) : null;
        return rtn == null ? HiddenLook : globalStore.get(rtn);
    }

    // Starts keeping the look of a terminal up to date, and returns what ends it. The terminal's view and its switch both
    // watch: the work is done once. What the window knows of the terminal outlives its view, which unmounts when the
    // workspace or the tab changes and mounts again with the conversation already in front: it goes with the block.
    watch(blockId: string): () => void {
        this.listenForClose();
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
            if (--watched.count > 0 || this.watches.get(blockId) !== watched) {
                return;
            }
            watched.stop();
            this.watches.delete(blockId);
        };
    }

    private listenForClose() {
        if (this.closeStop != null) {
            return;
        }
        try {
            this.closeStop = this.deps.subscribeClose((blockId) => this.forget(blockId));
        } catch (e) {
            console.log("conversation look: no event bus", e);
            this.closeStop = () => {};
        }
    }

    // The block closed, in this window or another: nothing of it stays.
    forget(blockId: string) {
        const w = this.watches.get(blockId);
        if (w != null) {
            this.watches.delete(blockId);
            w.stop();
        }
        this.records.delete(blockId);
        this.states.delete(blockId);
        this.readies.delete(blockId);
        this.keyboards.delete(blockId);
        this.covers.delete(blockId);
        this.dismissals.delete(blockId);
        this.chosenNow.delete(blockId);
        this.asking.delete(blockId);
        this.cleared.delete(blockId);
        this.sources.forget?.(blockId);
        forgetKept(blockId);
    }

    private startWatch(blockId: string): () => void {
        this.stateAtom(blockId);
        const record = this.recordAtom(blockId);
        const key = this.sources.runKeyAtom(blockId);
        const activity = this.sources.activityAtom(blockId);
        let unsubscribeEvents: () => void = null;
        let unsubscribeActivity: () => void = null;
        const syncEvents = () => {
            const wanted = mayBecomeAvailable(globalStore.get(record)) && this.supported(blockId);
            if (wanted && unsubscribeEvents == null) {
                unsubscribeActivity = globalStore.sub(activity, () => this.ask(blockId));
                try {
                    unsubscribeEvents = this.deps.subscribe(blockId, () => this.ask(blockId));
                } catch (e) {
                    console.log("conversation look: no event bus", e);
                    unsubscribeEvents = () => {};
                }
            } else if (!wanted && unsubscribeEvents != null) {
                unsubscribeEvents();
                unsubscribeEvents = null;
                unsubscribeActivity?.();
                unsubscribeActivity = null;
            }
        };
        // first: the terminal's view mounted again with what the window knew of the run: it shows at once, and what it
        // shows is checked.
        const sync = (first = false) => {
            if (!this.supported(blockId)) {
                syncEvents();
                return;
            }
            const run = globalStore.get(key);
            if (globalStore.get(record).key !== run) {
                globalStore.set(record, { key: run, availability: null, refusal: null });
                this.reopenBanner(blockId);
                this.ask(blockId);
            } else if (first) {
                this.ask(blockId);
            }
            syncEvents();
        };
        const ready = this.readyAtom(blockId);
        const keyboard = this.keyboardAtom(blockId);
        const stops = [
            globalStore.sub(this.sources.previewAtom, () => sync(true)),
            globalStore.sub(key, () => sync()),
            globalStore.sub(record, syncEvents),
            globalStore.sub(ready, () => this.settleCover(blockId)),
            globalStore.sub(keyboard, () => this.settleCover(blockId)),
        ];
        sync(true);
        this.settleCover(blockId);
        return () => {
            stops.forEach((stop) => stop());
            unsubscribeEvents?.();
            unsubscribeEvents = null;
            unsubscribeActivity?.();
            unsubscribeActivity = null;
        };
    }

    // Whether wavesrv has anything to say about this terminal: the preview is on and its agent is one the view reads.
    private supported(blockId: string): boolean {
        return (
            globalStore.get(this.sources.previewAtom) &&
            readsConversation(agentOfKey(globalStore.get(this.sources.runKeyAtom(blockId))))
        );
    }

    // Asks wavesrv whether the terminal's session is the one the view reads, because something changed (the agent, the
    // companion, the developer's choice): its answer may then clear a refusal of the view, once.
    ask(blockId: string) {
        this.cleared.delete(blockId);
        this.question(blockId);
    }

    // One question at a time: one that arrives while another is out is asked once it is answered.
    private question(blockId: string) {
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
    //
    // A refusal of the view is a moment: the session was being searched for, or a new one had not written yet. wavesrv
    // answering that the session is there clears it, unless only the view can see why it refused (a format it cannot read).
    // It clears it once for what made the window ask: a view that refuses again right after is not asked in a loop, and
    // the terminal stays until the agent, the companion or the developer changes something.
    private accept(blockId: string, key: string, availability: Availability) {
        const record = this.records.get(blockId);
        if (record == null) {
            return;
        }
        const held = globalStore.get(record);
        if (held.key !== key || globalStore.get(this.sources.runKeyAtom(blockId)) !== key) {
            return;
        }
        const passing = held.refusal != null && !held.refusal.unseen;
        const clears = availability.status === "available" && passing && !this.cleared.has(blockId);
        if (clears) {
            this.cleared.add(blockId);
        }
        globalStore.set(record, { ...held, availability, refusal: clears ? null : held.refusal });
    }

    // The view found it cannot show the session (a format it does not read, a session that went away): the terminal shows
    // again with the reason, and wavesrv is asked, so that a reason it can word better (choose the session) replaces it.
    refuse(blockId: string, reason: LookReason) {
        const record = this.records.get(blockId);
        if (record == null) {
            return;
        }
        const held = globalStore.get(record);
        const key = globalStore.get(this.sources.runKeyAtom(blockId));
        if (held.key !== key || key === "") {
            return;
        }
        globalStore.set(record, { ...held, refusal: reason });
        this.question(blockId);
    }

    // Try again: the view's refusal is forgotten, and wavesrv is asked afresh.
    retry(blockId: string) {
        const record = this.records.get(blockId);
        if (record == null) {
            return;
        }
        const held = globalStore.get(record);
        globalStore.set(record, { ...held, refusal: null });
        this.reopenBanner(blockId);
        this.ask(blockId);
    }

    // The developer chose a look. A choice the terminal cannot honour yet is kept: the terminal shows with the reason, and
    // the conversation comes once its session is found.
    async choose(blockId: string, look: Look): Promise<void> {
        if (look === "conversation") {
            this.retry(blockId);
            this.chosenNow.add(blockId);
            this.settleCover(blockId);
        } else {
            this.chosenNow.delete(blockId);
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
