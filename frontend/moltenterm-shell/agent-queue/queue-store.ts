// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The windows' copy of wavesrv's queue manager (FR-MC-055, #2986): a snapshot when the Queue view opens, then the
// molten:queue events (one, debounced, per change), read again after a reconnect and when the window comes back to the
// front. It starts with the Agents panel, which loads the first time Brokk's group opens, so nothing of it is on the startup
// path (NFR-PERF-003). The priorities are written here and nowhere else: the window is the developer's hand, and an agent's
// terminal cannot do it (the route refuses it).

import { globalStore } from "@/app/store/jotaiStore";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { atom, Atom, PrimitiveAtom } from "jotai";
import { selectAtom } from "jotai/utils";
import { onEventsResubscribed } from "../ws-resubscribe";
import {
    applyManager,
    EmptyManager,
    Priorities,
    PriorityEntry,
    questionOf,
    QueueDismissCommand,
    QueueDraftCommand,
    QueueEvent,
    QueueListCommand,
    QueueManagerSnapshot,
    QueuePinCommand,
    QueueProposal,
    QueueProposeCommand,
    QueueQuestion,
    QueueRoute,
    QueueSetCommand,
    sameQuestion,
    SetAnswer,
    ShownProposal,
    type PinAnswer,
} from "./queue-model";

const CallTimeoutMs = 5000;
// The draft asks GitHub for the open milestones (wavesrv bounds it at 20 s).
const DraftTimeoutMs = 30_000;
const SnapshotRetryMs = 2000;
const SnapshotMaxTries = 10;

export class QueueManager {
    private static instance: QueueManager = null;

    snapshotAtom = atom(EmptyManager) as PrimitiveAtom<QueueManagerSnapshot>;
    // True once the first snapshot is in.
    loadedAtom = atom(false) as PrimitiveAtom<boolean>;
    // True while wavesrv does not answer: the last known order stays on screen, and the view says so.
    unreachableAtom = atom(false) as PrimitiveAtom<boolean>;
    // What Brokk has to ask and the proposal before the developer: derived, so that a surface that reads only these runs
    // again only when one of them changes (Brokk's tips watch the first from the startup path).
    questionAtom: Atom<QueueQuestion>;
    proposedAtom: Atom<ShownProposal>;
    started = false;

    private constructor() {
        this.questionAtom = selectAtom(this.snapshotAtom, questionOf, sameQuestion);
        this.proposedAtom = selectAtom(this.snapshotAtom, (snap) => snap.proposed ?? null);
    }

    static getInstance(): QueueManager {
        if (!QueueManager.instance) {
            QueueManager.instance = new QueueManager();
            QueueManager.instance.start();
        }
        return QueueManager.instance;
    }

    apply(next: QueueManagerSnapshot): void {
        const current = globalStore.get(this.snapshotAtom);
        const merged = applyManager(current, next);
        if (merged === current) {
            return;
        }
        globalStore.set(this.snapshotAtom, merged);
    }

    // Subscribes first, so nothing published while the snapshot travels is lost (the time of the look orders the two).
    start(): void {
        if (this.started) {
            return;
        }
        this.started = true;
        try {
            waveEventSubscribeSingle({
                eventType: QueueEvent as WaveEventName,
                handler: (event) => this.apply(event.data as QueueManagerSnapshot),
            });
        } catch (e) {
            // The preview server has no event bus.
            console.log("queue manager: no event bus", e);
            return;
        }
        this.load();
        onEventsResubscribed(() => this.load());
        if (typeof document !== "undefined") {
            document.addEventListener("visibilitychange", () => {
                if (document.visibilityState === "visible") {
                    this.load();
                }
            });
        }
    }

    // Reads the queue, trying again while wavesrv comes up; the snapshot read, or null when it never answered.
    load(): Promise<QueueManagerSnapshot> {
        return new Promise((resolve) => {
            let tries = 0;
            const attempt = () => {
                fireAndForget(async () => {
                    try {
                        const snapshot: QueueManagerSnapshot = await this.call(QueueListCommand, {});
                        this.apply(snapshot);
                        globalStore.set(this.loadedAtom, true);
                        globalStore.set(this.unreachableAtom, false);
                        resolve(globalStore.get(this.snapshotAtom));
                    } catch {
                        // wavesrv still starting: the route comes up with it.
                        if (++tries < SnapshotMaxTries) {
                            setTimeout(attempt, SnapshotRetryMs);
                            return;
                        }
                        globalStore.set(this.unreachableAtom, true);
                        resolve(null);
                    }
                });
            };
            attempt();
        });
    }

    private async call<T>(command: string, data: unknown, timeout: number = CallTimeoutMs): Promise<T> {
        return TabRpcClient.wshRpcCall(command, data, { route: QueueRoute, timeout });
    }

    // Writes the developer's priorities; base is the list the window edited (the time it was written), so a list changed
    // meanwhile is refused ("conflict") rather than overwritten. Undo hands the list of before with the base of now. The
    // answer says what the list is now, and the queue is read again either way.
    async setPriorities(prio: Priorities, base: number = prio.updatedat): Promise<SetAnswer> {
        try {
            const answer = await this.call<SetAnswer>(QueueSetCommand, { priorities: prio, base });
            await this.load();
            return answer;
        } catch (e) {
            console.log("queue manager: the priorities were not written", e);
            globalStore.set(this.unreachableAtom, true);
            return null;
        }
    }

    // The developer's Confirm of the proposal that stands before him: written by the window with the stamp the proposal was
    // worked out against, never by Brokk's agent. The answer says what happened; the proposal is gone from the queue either way
    // once it is written, and a refused one stays so that he sees why.
    async confirmProposal(proposed: ShownProposal): Promise<SetAnswer> {
        return this.setPriorities(proposed.priorities, proposed.base);
    }

    // The developer's Cancel: the proposal goes and the queue keeps the order it had.
    async dismissProposal(): Promise<void> {
        try {
            await this.call(QueueDismissCommand, {});
            await this.load();
        } catch (e) {
            console.log("queue manager: the proposal was not cancelled", e);
            globalStore.set(this.unreachableAtom, true);
        }
    }

    // Places the tasks of one priority in the order given; the number placed, or -1 when wavesrv did not answer.
    async pin(ids: string[]): Promise<number> {
        try {
            const answer = await this.call<PinAnswer>(QueuePinCommand, { ids });
            await this.load();
            return answer?.pinned ?? 0;
        } catch (e) {
            console.log("queue manager: the order was not kept", e);
            globalStore.set(this.unreachableAtom, true);
            return -1;
        }
    }

    // What a list of priorities would change, written nowhere: the preview of Brokk's proposal and of an edit.
    async propose(entries: PriorityEntry[]): Promise<QueueProposal> {
        const current = globalStore.get(this.snapshotAtom).priorities;
        try {
            return await this.call<QueueProposal>(QueueProposeCommand, {
                priorities: { ...current, entries },
            });
        } catch (e) {
            console.log("queue manager: the proposal was not worked out", e);
            return null;
        }
    }

    // Brokk's first list: the milestones with a due date, then the projects by waiting work.
    async draft(): Promise<QueueProposal> {
        try {
            return await this.call<QueueProposal>(QueueDraftCommand, {}, DraftTimeoutMs);
        } catch (e) {
            console.log("queue manager: the draft was not worked out", e);
            return null;
        }
    }
}
