// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The merge report's timer (#3122) on a clock of the test's own: time moves only when the test says so, and the timer
// that is set runs when the clock reaches it. Nothing waits, so a loaded machine changes nothing.

import { describe, expect, it } from "vitest";
import type { CalloutDrain } from "../suite/labels";
import { ReportClock, type ClockInputs } from "./reviews-report-clock";
import { HeldMs, SeenMs } from "./reviews-report-countdown";

class FakeEnv {
    time = 1_000;
    private nextId = 1;
    timers = new Map<number, { at: number; run: () => void }>();
    setCalls = 0;

    now = () => this.time;

    setTimer = (run: () => void, ms: number) => {
        const id = this.nextId++;
        this.setCalls++;
        this.timers.set(id, { at: this.time + ms, run });
        return id;
    };

    clearTimer = (timer: unknown) => {
        this.timers.delete(timer as number);
    };

    advance(ms: number) {
        const end = this.time + ms;
        for (;;) {
            const due = [...this.timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (due == null) {
                break;
            }
            this.timers.delete(due[0]);
            this.time = Math.max(this.time, due[1].at);
            due[1].run();
        }
        this.time = end;
    }
}

function open(drawn = true) {
    const env = new FakeEnv();
    const due: number[] = [];
    const drains: CalloutDrain[] = [];
    const clock = new ReportClock(
        env,
        () => due.push(env.time),
        (d) => drains.push(d),
        drawn
    );
    let inputs: ClockInputs = { enabled: true, seq: 1, seen: false, held: false };
    const set = (next: Partial<ClockInputs>) => {
        inputs = { ...inputs, ...next };
        clock.update(inputs);
    };
    return { env, due, drains, clock, set, lastDrain: () => drains[drains.length - 1] };
}

describe("the merge report's timer (#3122)", () => {
    it("never runs while the message is not seen, however long it waits", () => {
        const { env, due, set, lastDrain } = open();
        set({});
        expect(env.timers.size).toBe(0);
        env.advance(10 * SeenMs);
        expect(due).toEqual([]);
        expect(lastDrain()).toMatchObject({ from: 1, ms: SeenMs, held: true });
    });

    it("leaves once it was seen for SeenMs, not a moment before, and once only", () => {
        const { env, due, set } = open();
        set({ seen: true });
        env.advance(SeenMs - 1);
        expect(due).toEqual([]);
        env.advance(1);
        expect(due).toHaveLength(1);
        env.advance(10 * SeenMs);
        set({ seen: true });
        expect(due).toHaveLength(1);
    });

    it("holds the count under the pointer or the focus, and gives HeldMs at least once let go", () => {
        const { env, due, set, lastDrain } = open();
        set({ seen: true });
        env.advance(2_000);
        set({ held: true });
        expect(env.timers.size).toBe(0);
        expect(lastDrain()).toMatchObject({ from: (SeenMs - 2_000) / SeenMs, ms: SeenMs - 2_000, held: true });
        env.advance(60_000);
        expect(due).toEqual([]);
        set({ held: false });
        env.advance(SeenMs - 2_000 - 1);
        expect(due).toEqual([]);
        env.advance(1);
        expect(due).toHaveLength(1);
    });

    it("gives HeldMs when the pointer leaves with less than that left", () => {
        const { env, due, set } = open();
        set({ seen: true });
        env.advance(SeenMs - 500);
        set({ held: true });
        env.advance(5_000);
        set({ held: false });
        env.advance(HeldMs - 1);
        expect(due).toEqual([]);
        env.advance(1);
        expect(due).toHaveLength(1);
    });

    it("waits while it is out of sight, and counts the full SeenMs again when it comes back", () => {
        const { env, due, set } = open();
        set({ seen: true });
        env.advance(5_000);
        set({ seen: false });
        env.advance(60_000);
        expect(due).toEqual([]);
        set({ seen: true });
        env.advance(SeenMs - 1);
        expect(due).toEqual([]);
        env.advance(1);
        expect(due).toHaveLength(1);
    });

    it("starts again from SeenMs when the message gains something, and draws the line from the start", () => {
        const { env, due, set, lastDrain } = open();
        set({ seen: true });
        env.advance(5_000);
        set({ seq: 2 });
        expect(lastDrain()).toMatchObject({ from: 1, ms: SeenMs, held: false });
        env.advance(SeenMs - 1);
        expect(due).toEqual([]);
        env.advance(1);
        expect(due).toHaveLength(1);
    });

    it("lets a message leave again after it gained something once it had gone", () => {
        const { env, due, set } = open();
        set({ seen: true });
        env.advance(SeenMs);
        expect(due).toHaveLength(1);
        set({ seq: 2 });
        env.advance(SeenMs);
        expect(due).toHaveLength(2);
    });

    it("stops for a message that asks something, and starts when it asks nothing any more", () => {
        const { env, due, set, lastDrain } = open();
        set({ seen: true, enabled: false });
        expect(lastDrain()).toBeNull();
        env.advance(10 * SeenMs);
        expect(due).toEqual([]);
        set({ enabled: true });
        env.advance(SeenMs);
        expect(due).toHaveLength(1);
    });

    it("has one timer at most, set again only when what counts changes", () => {
        const { env, set } = open();
        set({ seen: true });
        set({ held: true });
        set({ held: false });
        set({ seq: 2 });
        set({ seen: false });
        set({ seen: true });
        expect(env.timers.size).toBe(1);
        const before = env.setCalls;
        env.advance(SeenMs - 1);
        expect(env.setCalls).toBe(before);
    });

    it("releases its timer when it stops, and runs nothing after", () => {
        const { env, due, clock, set } = open();
        set({ seen: true });
        expect(env.timers.size).toBe(1);
        clock.stop();
        expect(env.timers.size).toBe(0);
        env.advance(10 * SeenMs);
        expect(due).toEqual([]);
    });

    it("draws no line under reduced motion, and still leaves on time", () => {
        const { env, due, drains, set } = open(false);
        set({ seen: true });
        set({ held: true });
        expect(drains.every((d) => d == null)).toBe(true);
        set({ held: false });
        env.advance(SeenMs);
        expect(due).toHaveLength(1);
    });

    it("hands out a new line each time the count changes, so the animation starts from its new numbers", () => {
        const { set, drains } = open();
        set({ seen: true });
        set({ held: true });
        set({ held: false });
        const ids = drains.map((d) => d.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it("waits for the time the clock really gave when the timer ran early", () => {
        const { env, due, set } = open();
        set({ seen: true });
        const [id, timer] = [...env.timers.entries()][0];
        env.timers.delete(id);
        env.time += SeenMs - 1_000;
        timer.run();
        expect(due).toEqual([]);
        expect(env.timers.size).toBe(1);
        env.advance(1_000);
        expect(due).toHaveLength(1);
    });
});
