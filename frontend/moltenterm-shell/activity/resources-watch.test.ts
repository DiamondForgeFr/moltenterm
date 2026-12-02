// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What this computer takes is asked only while what shows it is on screen (#2769): nothing before it shows or while it is
// hidden, never twice at once, and nothing after it stops, even for an answer still on its way. The beat is the real
// scheduler of the tab activity, on a clock of the test's own, so nothing waits for time.

import { describe, expect, it, vi } from "vitest";
import type { ResourcesView } from "../agent-state-model";
import { ActivityScheduler, SchedulerClock, whileShown } from "../tab-activity-model";
import { ResourcesPollMs, watchResources } from "./resources-watch";

const reading = (inuse: number) => ({ slots: { inuse, ceiling: 2, max: 2 } }) as ResourcesView;

// A clock whose time moves when the test says so: advance() runs the timers that fall due, in order.
class FakeClock implements SchedulerClock {
    t = 0;
    seq = 0;
    timers = new Map<number, { at: number; fn: () => void }>();
    now = () => this.t;
    setTimeout = (fn: () => void, ms: number) => {
        const id = ++this.seq;
        this.timers.set(id, { at: this.t + ms, fn });
        return id;
    };
    clearTimeout = (id: number) => {
        this.timers.delete(id);
    };
    advance(ms: number) {
        const end = this.t + ms;
        for (;;) {
            const next = [...this.timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (next == null) {
                break;
            }
            this.timers.delete(next[0]);
            this.t = next[1].at;
            next[1].fn();
        }
        this.t = end;
    }
}

async function settle() {
    for (let i = 0; i < 6; i++) {
        await Promise.resolve();
    }
}

// The block's beat: its panel's activity, here a scheduler the test sets the state of.
function beat(state: "active" | "hidden") {
    const clock = new FakeClock();
    const scheduler = new ActivityScheduler(state, clock);
    return {
        clock,
        scheduler,
        schedule: (ask: () => void) => scheduler.every(whileShown(ResourcesPollMs), ask, "companion-resources"),
    };
}

describe("asking while the block shows (#2769)", () => {
    it("asks nothing while the block is hidden, and nothing holds a timer for it", async () => {
        const b = beat("hidden");
        let asks = 0;
        const stop = watchResources({
            read: async () => {
                asks++;
                return reading(0);
            },
            onView: () => {},
            shown: () => false,
            schedule: b.schedule,
        });
        await settle();
        b.clock.advance(10 * ResourcesPollMs);
        await settle();
        expect(asks).toBe(0);
        expect(b.scheduler.armedLabels()).toEqual([]);
        stop();
    });

    it("asks at once when shown, then on the beat, and once more as soon as it comes back from being hidden", async () => {
        const b = beat("active");
        const got: number[] = [];
        let asks = 0;
        const stop = watchResources({
            read: async () => reading(++asks),
            onView: (view) => got.push(view.slots.inuse),
            shown: () => b.scheduler.state === "active",
            schedule: b.schedule,
        });
        await settle();
        expect(got).toEqual([1]);
        b.clock.advance(ResourcesPollMs);
        await settle();
        expect(got).toEqual([1, 2]);
        b.scheduler.setState("hidden");
        b.clock.advance(5 * ResourcesPollMs);
        await settle();
        expect(got).toEqual([1, 2]);
        expect(b.scheduler.armedLabels()).toEqual([]);
        b.scheduler.setState("active");
        await settle();
        expect(got).toEqual([1, 2, 3]);
        stop();
    });

    it("never asks twice at once: a beat that falls while an answer is awaited is let go", async () => {
        const b = beat("active");
        let asks = 0;
        let answer: (view: ResourcesView) => void = () => {};
        const stop = watchResources({
            read: () => {
                asks++;
                return new Promise<ResourcesView>((resolve) => (answer = resolve));
            },
            onView: () => {},
            schedule: b.schedule,
        });
        b.clock.advance(3 * ResourcesPollMs);
        await settle();
        expect(asks).toBe(1);
        answer(reading(1));
        await settle();
        b.clock.advance(ResourcesPollMs);
        await settle();
        expect(asks).toBe(2);
        stop();
    });

    it("asks nothing once stopped, and drops an answer still on its way", async () => {
        const b = beat("active");
        const got: ResourcesView[] = [];
        let answer: (view: ResourcesView) => void = () => {};
        const stop = watchResources({
            read: () => new Promise<ResourcesView>((resolve) => (answer = resolve)),
            onView: (view) => got.push(view),
            schedule: b.schedule,
        });
        stop();
        answer(reading(1));
        await settle();
        expect(got).toEqual([]);
        expect(b.scheduler.armedLabels()).toEqual([]);
    });

    it("tells of a failed ask and asks again on the beat", async () => {
        const b = beat("active");
        const errors: unknown[] = [];
        const got: number[] = [];
        let asks = 0;
        const stop = watchResources({
            read: async () => {
                if (++asks === 1) {
                    throw new Error("the route did not answer");
                }
                return reading(asks);
            },
            onView: (view) => got.push(view.slots.inuse),
            onError: (e) => errors.push(e),
            schedule: b.schedule,
        });
        await settle();
        expect(errors).toHaveLength(1);
        expect(got).toEqual([]);
        b.clock.advance(ResourcesPollMs);
        await settle();
        expect(got).toEqual([2]);
        stop();
    });

    it("does not tell of a failure that comes after it stopped", async () => {
        const b = beat("active");
        const onError = vi.fn();
        let fail: (e: Error) => void = () => {};
        const stop = watchResources({
            read: () => new Promise<ResourcesView>((_resolve, reject) => (fail = reject)),
            onView: () => {},
            onError,
            schedule: b.schedule,
        });
        stop();
        fail(new Error("late"));
        await settle();
        expect(onError).not.toHaveBeenCalled();
    });
});
