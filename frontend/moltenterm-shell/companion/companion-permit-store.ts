// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The windows' copy of wavesrv's permission gate (FR-SHELL-018, #2474): the requests held for the companion and the agent
// sessions set to approve their own, read at start and again on every molten:agentpermit event, which carries a version
// only (any wsh client can publish an event under any name, so the state is read from the windows-only route). The
// developer's clicks go back the same way: Allow, Deny, Answer in the terminal, and the Permissions control's choice.

import { globalStore } from "@/app/store/jotaiStore";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { atom, PrimitiveAtom, useAtomValue } from "jotai";
import { useEffect } from "react";
import { KeepAwakeRefresh } from "../keepawake-refresh";
import { TabActivity, whileShown } from "../tab-activity";
import {
    applyPermitState,
    EmptyPermitState,
    PermitAnswerCommand,
    PermitAnswerResult,
    PermitConfirmCommand,
    PermitConfirmResult,
    PermitDecision,
    PermitEvent,
    PermitLeaveCommand,
    PermitMode,
    PermitModeCommand,
    PermitModeResult,
    PermitPeriod,
    PermitPick,
    PermitRoute,
    PermitState,
    PermitStateCommand,
    PermitViewWatchEveryMs,
    PermitWatch,
    PermitWatchCommand,
    PermitWatchEveryMs,
} from "./companion-permit-model";

const StateTimeoutMs = 5000;
const CommandTimeoutMs = 10000;
const RefreshDelayMs = 50;

export class PermitModel {
    private static instance: PermitModel = null;

    stateAtom = atom(EmptyPermitState) as PrimitiveAtom<PermitState>;
    // What each watched terminal's agent session can do, as wavesrv last said.
    watchesAtom = atom({}) as PrimitiveAtom<Record<string, PermitWatch>>;
    started = false;
    refreshState = new KeepAwakeRefresh<PermitState>(
        () => this.call(PermitStateCommand, {}, StateTimeoutMs),
        (state) => this.apply(state)
    );

    private constructor() {}

    static getInstance(): PermitModel {
        if (!PermitModel.instance) {
            PermitModel.instance = new PermitModel();
            PermitModel.instance.start();
        }
        return PermitModel.instance;
    }

    static resetInstance(): void {
        PermitModel.instance?.refreshState.stop();
        PermitModel.instance = null;
    }

    apply(next: PermitState): void {
        const current = globalStore.get(this.stateAtom);
        const applied = applyPermitState(current, next);
        if (applied !== current) {
            globalStore.set(this.stateAtom, applied);
        }
    }

    // Subscribes first, so no change is missed during the first read.
    start(): void {
        if (this.started) {
            return;
        }
        this.started = true;
        try {
            const unsubscribe = waveEventSubscribeSingle({
                eventType: PermitEvent as WaveEventName,
                handler: () => this.refresh(),
            });
            if (typeof window !== "undefined") {
                window.addEventListener(
                    "unload",
                    () => {
                        unsubscribe();
                        this.refreshState.stop();
                    },
                    { once: true }
                );
            }
        } catch (e) {
            // The preview server has no event bus.
            console.log("permission gate: no event bus", e);
            return;
        }
        this.refreshState.request();
    }

    // Changes that come close together make one read.
    refresh(): void {
        this.refreshState.request(RefreshDelayMs);
    }

    private async call<T>(command: string, data: any, timeout = CommandTimeoutMs): Promise<T> {
        return (await TabRpcClient.wshRpcCall(command, data, { route: PermitRoute, timeout })) as T;
    }

    // The developer's click on a held request. A request that is gone (answered in the terminal, past its delay) is
    // reported as such, never as an answer.
    // picks: the answers to a held question (decision "answer"); wavesrv builds the agent's answers from them and the
    // questions it holds, never from a copy of the window's.
    // word: what confirm gave, without which a request that is always asked is not allowed.
    async answer(
        request: { id: string; blockid: string },
        decision: PermitDecision,
        picks?: PermitPick[],
        word?: string
    ): Promise<PermitAnswerResult> {
        const result = await this.call<PermitAnswerResult>(PermitAnswerCommand, {
            id: request.id,
            blockid: request.blockid,
            decision,
            picks: decision === "answer" ? picks : undefined,
            confirm: decision === "allow" ? word : undefined,
        });
        this.refresh();
        return result;
    }

    // The first click on "Allow…": opens the second step of one request that is always asked. It allows nothing.
    async confirm(request: { id: string; blockid: string }): Promise<PermitConfirmResult> {
        const result = await this.call<PermitConfirmResult>(PermitConfirmCommand, {
            id: request.id,
            blockid: request.blockid,
        });
        if (result?.status !== "opened") {
            this.refresh();
        }
        return result;
    }

    // The Permissions control's choice for one agent session; "ask" is Stop.
    async setMode(
        blockId: string,
        sessionId: string,
        mode: PermitMode,
        period?: PermitPeriod
    ): Promise<PermitModeResult> {
        const result = await this.call<PermitModeResult>(PermitModeCommand, {
            blockid: blockId,
            sessionid: sessionId,
            mode,
            period: mode === "for" ? period : undefined,
        });
        this.refresh();
        return result;
    }

    // Says that this window shows the terminal's companion (wavesrv holds the requests of an agent whose dialog waits for its
    // hook only then; a Claude Code that draws its dialog meanwhile needs no window, #3203) and reads what the terminal's agent
    // session can do. viewId: the window shows the terminal's conversation, by a view of its own, which
    // answers the agent's questions: only then does wavesrv hold one, and for as long as that view keeps saying so.
    async watch(blockId: string, viewId = ""): Promise<PermitWatch> {
        const result = await this.call<PermitWatch>(
            PermitWatchCommand,
            viewId === "" ? { blockid: blockId } : { blockid: blockId, viewid: viewId },
            StateTimeoutMs
        );
        const current = globalStore.get(this.watchesAtom);
        if (result != null && JSON.stringify(current[blockId]) !== JSON.stringify(result)) {
            globalStore.set(this.watchesAtom, { ...current, [blockId]: result });
        }
        return result;
    }

    // Says that this conversation view no longer shows the terminal: wavesrv gives what it held for nobody else back to the
    // agent's own prompt, at once. Another view of the terminal keeps its own word.
    async leave(blockId: string, viewId: string): Promise<void> {
        await this.call(PermitLeaveCommand, { blockid: blockId, viewid: viewId }, StateTimeoutMs);
        this.refresh();
    }
}

export function usePermitState(): PermitState {
    return useAtomValue(PermitModel.getInstance().stateAtom);
}

const NoWatch: PermitWatch = { blockid: "", available: false, holds: false };

// What the watch reads of the window: its periodic jobs, and (for a conversation view) whether this view shows now and when
// that changes.
type Scheduler = Pick<TabActivity, "every"> & Partial<Pick<TabActivity, "shown" | "onShownChange">>;

// While the companion of a terminal shows in a window that can be seen, the window says so every few seconds: that is
// what makes wavesrv hold for it a request whose agent shows no dialog until its hook answers. The tab activity pauses it
// while another view is on screen or the window is minimised, so no such request waits for a click nobody can make, and says
// it again at once when the view comes back. Returns what ends it.
//
// A conversation view (viewId, its own for each view that shows the terminal) says it every few seconds too, and also says when
// it leaves: when it ends, and when it stops being seen (another tab or workspace, a minimised window). wavesrv then gives what
// it held for nobody else back to the agent's own prompt, instead of holding a question or a permission nobody can see until
// its lease lapses; a request shown in the terminal at the same time stays held (#3203). The calls go one after the other, so that a leave never overtakes the watch before it.
export function startPermitWatch(
    model: PermitModel,
    blockId: string,
    activity: Scheduler = TabActivity.getInstance(),
    viewId = ""
): () => void {
    if (viewId === "") {
        const tell = () => {
            model.watch(blockId).catch((e) => console.log("permission gate: watch failed", e));
        };
        tell();
        return activity.every(whileShown(PermitWatchEveryMs), tell, "permit-watch");
    }
    let ended = false;
    let shown = activity.shown?.() !== false;
    let sent: Promise<unknown> = Promise.resolve();
    const queue = (call: () => Promise<unknown>) => {
        sent = sent.then(call).catch((e) => console.log("permission gate: the call failed", e));
    };
    const tell = () => {
        queue(() => (ended || !shown ? null : model.watch(blockId, viewId)));
    };
    const leave = () => {
        queue(() => model.leave(blockId, viewId));
    };
    tell();
    // The change of what is seen says it again by itself, so that the job's own catch-up on its return says nothing twice.
    const stopJob = activity.every(
        whileShown(PermitViewWatchEveryMs),
        (reason) => {
            if (reason !== "resume" || activity.onShownChange == null) {
                tell();
            }
        },
        "permit-view-watch"
    );
    const stopShown = activity.onShownChange?.((now) => {
        shown = now;
        if (now) {
            tell();
            return;
        }
        leave();
    });
    return () => {
        ended = true;
        stopJob();
        stopShown?.();
        leave();
    };
}

export function usePermitWatch(blockId: string): PermitWatch {
    const model = PermitModel.getInstance();
    const watches = useAtomValue(model.watchesAtom);
    useEffect(() => (blockId ? startPermitWatch(model, blockId) : undefined), [blockId]);
    return watches[blockId] ?? NoWatch;
}

export { useTick } from "./companion-tick";
