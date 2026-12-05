// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { WSControl, WSPingMs } from "@/app/store/ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollAnchors, PositionPollMs, UnfocusedPositionPollMs } from "../molten/molten-boxes-poll";
import { PagesPollMs, pollPages } from "./agent-info/agent-info-pages-poll";
import { ActivityScheduler, whileShown } from "./tab-activity-model";

// #2849: periodic work that only refreshes a display stops where nobody can see it, and runs at once when the view
// shows again. Each job is started the way its owner starts it, on a scheduler of its own, and the state of the view is
// moved through it: the clock is the fake timers'.

type Probe = { stop: () => void; ran: () => number };

type Job = {
    name: string;
    periodMs: number;
    unfocusedMs?: number;
    start: (scheduler: ActivityScheduler) => Probe;
};

const Jobs: Job[] = [
    {
        name: "the pages an agent shares",
        periodMs: PagesPollMs,
        start: (scheduler) => {
            const load = vi.fn();
            return { stop: pollPages(load, scheduler), ran: () => load.mock.calls.length };
        },
    },
    {
        name: "the anchors of the mods' boxes",
        periodMs: PositionPollMs,
        unfocusedMs: UnfocusedPositionPollMs,
        start: (scheduler) => {
            const update = vi.fn();
            return { stop: pollAnchors(update, scheduler), ran: () => update.mock.calls.length };
        },
    },
    {
        name: "the websocket's ping",
        periodMs: WSPingMs,
        start: (scheduler) => {
            const send = vi.fn();
            const ws = new WSControl("ws://127.0.0.1:1", "route", () => {});
            ws.open = true;
            ws.wsConn = { send } as any;
            ws.pingWhile((ping) => scheduler.every(whileShown(WSPingMs), ping, "ws-ping"));
            return { stop: () => ws.stopPingJob?.(), ran: () => send.mock.calls.length };
        },
    },
];

describe.each(Jobs)("$name (#2849)", (job) => {
    let scheduler: ActivityScheduler;
    let probe: Probe;

    beforeEach(() => {
        vi.useFakeTimers();
        scheduler = new ActivityScheduler("active");
        probe = job.start(scheduler);
    });
    afterEach(() => {
        probe.stop();
        vi.useRealTimers();
    });

    it("runs at its period while the window has the focus", () => {
        vi.advanceTimersByTime(job.periodMs * 4);
        expect(probe.ran()).toBe(4);
    });

    it("keeps going in a window that shows without the focus, at the period it declares for it", () => {
        scheduler.setState("visible");
        vi.advanceTimersByTime(job.unfocusedMs ?? job.periodMs);
        expect(probe.ran()).toBe(1);
        expect(scheduler.armedLabels()).toHaveLength(1);
    });

    it.each(["hidden", "minimized"] as const)("holds no timer and runs nothing while the view is %s", (state) => {
        scheduler.setState(state);
        const before = probe.ran();
        expect(scheduler.armedLabels()).toEqual([]);
        vi.advanceTimersByTime(job.periodMs * 400);
        expect(probe.ran()).toBe(before);
    });

    it("runs at once when the view shows again, then at its period", () => {
        scheduler.setState("hidden");
        vi.advanceTimersByTime(job.periodMs * 50);
        const before = probe.ran();
        scheduler.setState("active");
        expect(probe.ran()).toBe(before + 1);
        vi.advanceTimersByTime(job.periodMs);
        expect(probe.ran()).toBe(before + 2);
    });

    it("stops for good when its owner is done", () => {
        probe.stop();
        const before = probe.ran();
        vi.advanceTimersByTime(job.periodMs * 10);
        expect(probe.ran()).toBe(before);
    });
});
