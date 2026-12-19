// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The windows' copy of wavesrv's agent queue (FR-MC-056, #2995): a snapshot at start, then the molten:agentqueue events,
// read again after a reconnect and when the window comes back to the front. The queue's own commands (move, remove,
// start now) are the engine's (FR-MC-054): this store only calls them, so the order, the budget and the answers stay
// in one place.

import { globalStore } from "@/app/store/jotaiStore";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { atom, PrimitiveAtom } from "jotai";
import { onEventsResubscribed } from "../ws-resubscribe";
import {
    AgentQueueEvent,
    AgentQueueListCommand,
    AgentQueueMoveCommand,
    AgentQueueRemoveCommand,
    AgentQueueRoute,
    AgentQueueStartNowCommand,
    applyQueue,
    EmptyQueue,
    isInLine,
    QueueSnapshot,
    StartNowAnswer,
} from "./agent-queue-model";

const CallTimeoutMs = 5000;
// The start of an agent opens a worktree and a terminal: its call may take a while.
const StartTimeoutMs = 120_000;
const SnapshotRetryMs = 2000;
const SnapshotMaxTries = 10;
// A launch's agent comes in with the transition when it shows within this time of the start.
const ArrivalFreshMs = 15_000;

export class AgentQueue {
    private static instance: AgentQueue = null;

    snapshotAtom = atom(EmptyQueue) as PrimitiveAtom<QueueSnapshot>;
    // True once the first snapshot is in.
    loadedAtom = atom(false) as PrimitiveAtom<boolean>;
    started = false;
    // The launches this window saw in line: only these turn into an agent with the transition, a window that opens on
    // an agent already at work shows it as it is.
    private seen = new Set<string>();
    private arrivals = new Map<string, number>();

    private constructor() {}

    static getInstance(): AgentQueue {
        if (!AgentQueue.instance) {
            AgentQueue.instance = new AgentQueue();
            AgentQueue.instance.start();
        }
        return AgentQueue.instance;
    }

    apply(next: QueueSnapshot): void {
        const current = globalStore.get(this.snapshotAtom);
        const merged = applyQueue(current, next);
        if (merged === current) {
            return;
        }
        for (const launch of merged.launches) {
            if (isInLine(launch)) {
                this.seen.add(launch.id);
            } else if (launch.state === "started" && this.seen.has(launch.id) && !this.arrivals.has(launch.id)) {
                this.arrivals.set(launch.id, Date.now());
            }
        }
        globalStore.set(this.snapshotAtom, merged);
    }

    // The launch's row turns into its agent's with the transition: only while the start is fresh, so a row drawn again
    // later (a view that comes back) shows the agent as it is. Reading it twice (a render run twice) gives the same answer.
    takeArrival(launchId: string): boolean {
        const at = this.arrivals.get(launchId);
        return at != null && Date.now() - at < ArrivalFreshMs;
    }

    // Subscribes first, so nothing published while the snapshot travels is lost (the time of the look orders the two).
    start(): void {
        if (this.started) {
            return;
        }
        this.started = true;
        try {
            waveEventSubscribeSingle({
                eventType: AgentQueueEvent as WaveEventName,
                handler: (event) => this.apply(event.data as QueueSnapshot),
            });
        } catch (e) {
            // The preview server has no event bus.
            console.log("agent queue: no event bus", e);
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

    load(): void {
        let tries = 0;
        const attempt = () => {
            fireAndForget(async () => {
                try {
                    const snapshot: QueueSnapshot = await TabRpcClient.wshRpcCall(
                        AgentQueueListCommand,
                        {},
                        { route: AgentQueueRoute, timeout: CallTimeoutMs }
                    );
                    this.apply(snapshot);
                    globalStore.set(this.loadedAtom, true);
                } catch {
                    // wavesrv still starting: the route comes up with it.
                    if (++tries < SnapshotMaxTries) {
                        setTimeout(attempt, SnapshotRetryMs);
                    }
                }
            });
        };
        attempt();
    }

    private async call<T>(command: string, data: unknown, timeout: number = CallTimeoutMs): Promise<T> {
        return TabRpcClient.wshRpcCall(command, data, { route: AgentQueueRoute, timeout });
    }

    // A move, a removal or a start that the engine refuses (the launch started meanwhile) is told by the next look, which
    // the event brings: the caller reads the queue again either way.
    async move(id: string, where: "up" | "down"): Promise<boolean> {
        return this.settled(() => this.call(AgentQueueMoveCommand, { id, where }));
    }

    async remove(id: string): Promise<boolean> {
        return this.settled(() => this.call(AgentQueueRemoveCommand, { id }));
    }

    // The answer of the engine, or null when it did not answer (the queue is unreachable).
    async startNow(id: string, confirmed: boolean): Promise<StartNowAnswer> {
        try {
            const answer = await this.call<StartNowAnswer>(
                AgentQueueStartNowCommand,
                { id, confirmed },
                StartTimeoutMs
            );
            if (answer?.launch != null) {
                this.load();
            }
            return answer ?? null;
        } catch (e) {
            console.log("agent queue: start now failed", e);
            this.load();
            return null;
        }
    }

    private async settled(run: () => Promise<unknown>): Promise<boolean> {
        try {
            await run();
            return true;
        } catch (e) {
            console.log("agent queue: the engine refused", e);
            this.load();
            return false;
        }
    }
}
