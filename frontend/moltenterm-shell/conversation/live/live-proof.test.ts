// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the window tells wavesrv of the agent's prompt (#3221), with a wavesrv, a terminal and a clock of the test.

import type { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import {
    LongRounds,
    MostAfterMs,
    NotNowMs,
    PromptProof,
    type PromptSeenAnswer,
    ProofAfterMs,
    ShortAfterMs,
} from "./live-proof";
import { type LiveTerm, onceDrawn } from "./live-term";

function make() {
    const asked: string[] = [];
    const answers: ((answer: PromptSeenAnswer) => void)[] = [];
    const fails: (() => void)[] = [];
    let timers: (() => void)[] = [];
    let draws: ((whole: boolean) => void)[] = [];
    const screen = { stands: true };
    const waited: number[] = [];
    const proof = new PromptProof({
        ask: (mark) => {
            asked.push(mark);
            return new Promise((resolve, reject) => {
                answers.push(resolve);
                fails.push(() => reject(new Error("no wavesrv")));
            });
        },
        stands: () => screen.stands,
        drawn: (run) => draws.push(run),
        after: (ms, run) => {
            waited.push(ms);
            timers.push(run);
            return () => (timers = timers.filter((t) => t !== run));
        },
    });
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    return {
        proof,
        asked,
        waited,
        screen,
        answer: async (answer: PromptSeenAnswer) => {
            answers.shift()(answer);
            fails.shift();
            await settle();
        },
        fail: async () => {
            answers.shift();
            fails.shift()();
            await settle();
        },
        pass: () => {
            const due = timers;
            timers = [];
            due.forEach((run) => run());
        },
        drawn: (whole = true) => {
            const due = draws;
            draws = [];
            due.forEach((run) => run(whole));
        },
        waits: () => timers.length,
        pending: () => answers.length,
    };
}

describe("the prompt that is back", () => {
    it("is told once where no menu counts as open, and again when it comes back or the agent's state changes", async () => {
        const t = make();
        t.proof.see("r1|rest");
        t.proof.see("r1|rest");
        await t.answer({});
        t.proof.see("r1|rest");
        expect(t.asked).toEqual([""]);
        t.proof.see("r1|works");
        await t.answer({});
        t.proof.see("r1|works");
        expect(t.asked).toEqual(["", ""]);
        t.proof.see("");
        t.proof.see("r1|works");
        expect(t.asked).toEqual(["", "", ""]);
    });

    it("is told again after an answer with no mark, without waiting for a refused message or another state", async () => {
        const t = make();
        t.proof.see("r1");
        await t.answer({ open: true });
        t.proof.see("r1");
        expect(t.asked).toEqual([""]);
        expect(t.waited).toEqual([NotNowMs]);
        t.pass();
        await t.answer({ open: true, mark: "m1" });
        t.pass();
        t.drawn();
        await t.answer({});
        expect(t.asked).toEqual(["", "", "m1"]);
        expect(t.waits()).toBe(0);
        // The prompt that left is not told of any more.
        t.proof.see("r2");
        await t.answer({ open: true });
        t.proof.see("");
        expect(t.waits()).toBe(0);
    });

    it("gives the mark back only once the terminal drew all it was given and the prompt still stands", async () => {
        const t = make();
        t.proof.see("r1");
        await t.answer({ open: true, mark: "m1" });
        t.pass();
        expect(t.asked).toEqual([""]);
        t.drawn();
        expect(t.asked).toEqual(["", "m1"]);
        // Something was printed meanwhile: another mark, and the screen read again.
        await t.answer({ open: true, mark: "m2" });
        t.pass();
        t.drawn();
        await t.answer({});
        expect(t.asked).toEqual(["", "m1", "m2"]);
        expect(t.waits()).toBe(0);
    });

    it("never gives a mark back from a screen read in part, nor from one whose prompt left", async () => {
        for (const [whole, stands] of [
            [false, true],
            [true, false],
        ]) {
            const t = make();
            t.proof.see("r1");
            await t.answer({ open: true, mark: "m1" });
            t.screen.stands = stands;
            t.pass();
            t.drawn(whole);
            expect(t.asked).toEqual(["", ""]);
        }
    });

    it("says nothing more of a prompt that left while wavesrv or the terminal answered", async () => {
        const waiting = make();
        waiting.proof.see("r1");
        waiting.proof.see("");
        await waiting.answer({ open: true, mark: "m1" });
        expect(waiting.waits()).toBe(0);
        const drawing = make();
        drawing.proof.see("r1");
        await drawing.answer({ open: true, mark: "m1" });
        drawing.pass();
        drawing.proof.see("");
        drawing.drawn();
        expect(drawing.asked).toEqual([""]);
    });

    it("is asked of less and less often while the terminal prints without end, and at once after a refused message", async () => {
        for (const whole of [true, false]) {
            const t = make();
            t.proof.see("r1");
            for (let i = 0; i < 40; i++) {
                await t.answer({ open: true, mark: `m${i}` });
                t.pass();
                t.drawn(whole);
                if (t.pending() === 0) {
                    t.pass();
                }
            }
            expect(t.waited.slice(0, LongRounds)).toEqual(Array(LongRounds).fill(ProofAfterMs));
            const pauses = t.waited.filter((ms) => ms !== ProofAfterMs && ms !== ShortAfterMs);
            expect(pauses.length).toBeGreaterThan(5);
            expect(pauses).toEqual([...pauses].sort((a, b) => a - b));
            expect(pauses.at(-1)).toBe(MostAfterMs);
            const { length } = t.asked;
            t.proof.again();
            expect(t.asked.length).toBe(length + 1);
            // The answer to the round before, which nobody waits for any more.
            await t.answer({ open: true, mark: "old" });
            await t.answer({ open: true, mark: "last" });
            expect(t.waited.at(-1)).toBe(ProofAfterMs);
            t.pass();
            t.drawn();
            await t.answer({});
            expect(t.waits()).toBe(0);
        }
    });

    // Even if the mark changed at each count of the background agents, which it does not: one tick for all, or one for each, evenly spread, which leaves the smallest gaps.
    it.each([1, 3, 7])("is proved within seconds between the ticks of %i clocks of a second", async (clocks) => {
        for (const offset of [0, 40, 90, 130]) {
            let now = 0;
            let moves = 0;
            let timers: { at: number; run: () => void }[] = [];
            let proved = -1;
            const proof = new PromptProof({
                ask: async (mark) => {
                    if (mark === `m${moves}`) {
                        proved = now;
                        return {};
                    }
                    return { open: true, mark: `m${moves}` };
                },
                stands: () => true,
                drawn: (run) => run(true),
                after: (ms, run) => {
                    const timer = { at: now + ms, run };
                    timers.push(timer);
                    return () => (timers = timers.filter((t) => t !== timer));
                },
            });
            proof.see("r1");
            for (; now < 10_000 && proved < 0; now += 5) {
                if (
                    Array.from({ length: clocks }, (_, i) => offset + Math.round((i * 200) / clocks) * 5).includes(
                        now % 1000
                    )
                ) {
                    moves++;
                }
                const due = timers.filter((t) => t.at <= now);
                timers = timers.filter((t) => t.at > now);
                due.forEach((t) => t.run());
                await new Promise<void>((resolve) => setImmediate(resolve));
            }
            expect(proved).toBeGreaterThan(0);
            expect(proved).toBeLessThan(5000);
        }
    });

    it("is told again after a message refused for a menu, and after a wavesrv that did not answer", async () => {
        const t = make();
        t.proof.again();
        expect(t.asked).toEqual([]);
        t.proof.see("r1");
        await t.answer({ open: true });
        t.proof.again();
        expect(t.asked).toEqual(["", ""]);
        await t.fail();
        t.pass();
        expect(t.asked).toEqual(["", "", ""]);
    });
});

describe("a terminal that drew all it was given", () => {
    it("is one that was loaded and holds nothing back, before and after its last words are drawn", () => {
        const writes: (() => void)[] = [];
        const terminal = { write: (_: string, run: () => void) => writes.push(run) } as unknown as Terminal;
        const term = (patch: Partial<LiveTerm>): LiveTerm => ({ terminal, connectElem: null, ...patch });
        const told: boolean[] = [];
        const tell = (whole: boolean) => told.push(whole);
        onceDrawn(null, tell);
        onceDrawn(term({ loaded: false }), tell);
        onceDrawn(term({ loaded: true, feed: { parked: true, catchingUp: false } }), tell);
        onceDrawn(term({ loaded: true, feed: { parked: false, catchingUp: true } }), tell);
        expect(told).toEqual([false, false, false, false]);
        const good = term({ loaded: true, feed: { parked: false, catchingUp: false } });
        onceDrawn(good, tell);
        expect(told.length).toBe(4);
        writes.shift()();
        onceDrawn(good, tell);
        good.feed.parked = true;
        writes.shift()();
        expect(told.slice(4)).toEqual([true, false]);
    });
});
