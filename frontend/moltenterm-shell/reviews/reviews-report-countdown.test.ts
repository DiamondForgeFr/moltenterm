// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import {
    counting,
    drainOf,
    dueIn,
    HeldMs,
    leftAt,
    makeCountdown,
    restart,
    SeenMs,
    setHeld,
    setSeen,
} from "./reviews-report-countdown";

describe("the merge report's countdown (#3122)", () => {
    it("does not run until the message is seen, and then leaves after SeenMs", () => {
        let c = makeCountdown(1000);
        expect(counting(c)).toBe(false);
        expect(dueIn(c, 99999)).toBeNull();
        expect(leftAt(c, 99999)).toBe(SeenMs);
        c = setSeen(c, true, 5000);
        expect(counting(c)).toBe(true);
        expect(dueIn(c, 5000)).toBe(SeenMs);
        expect(dueIn(c, 5000 + 2500)).toBe(SeenMs - 2500);
        expect(dueIn(c, 5000 + SeenMs)).toBe(0);
        expect(dueIn(c, 5000 + SeenMs + 10000)).toBe(0);
    });

    it("takes the count back to the full time when the message leaves the view", () => {
        let c = setSeen(makeCountdown(0), true, 0);
        c = setSeen(c, false, 4000);
        expect(leftAt(c, 4000)).toBe(SeenMs);
        expect(dueIn(c, 9000)).toBeNull();
        c = setSeen(c, true, 10000);
        expect(dueIn(c, 10000 + 1000)).toBe(SeenMs - 1000);
    });

    it("holds the count while the pointer or the focus is on the message, and leaves HeldMs at least after", () => {
        let c = setSeen(makeCountdown(0), true, 0);
        c = setHeld(c, true, 2000);
        expect(counting(c)).toBe(false);
        expect(leftAt(c, 2000 + 60000)).toBe(SeenMs - 2000);
        expect(dueIn(c, 2000 + 60000)).toBeNull();
        c = setHeld(c, false, 70000);
        expect(counting(c)).toBe(true);
        expect(dueIn(c, 70000)).toBe(SeenMs - 2000);
    });

    it("never cuts a reader short: with less than HeldMs left, letting go leaves HeldMs", () => {
        let c = setSeen(makeCountdown(0), true, 0);
        c = setHeld(c, true, SeenMs - 500);
        expect(leftAt(c, SeenMs - 500)).toBe(500);
        c = setHeld(c, false, 30000);
        expect(dueIn(c, 30000)).toBe(HeldMs);
        expect(dueIn(c, 30000 + 1000)).toBe(HeldMs - 1000);
    });

    it("starts again from the full time when the message gains something", () => {
        let c = setSeen(makeCountdown(0), true, 0);
        expect(dueIn(c, 5000)).toBe(1000);
        c = restart(c, 5000);
        expect(dueIn(c, 5000)).toBe(SeenMs);
        const held = restart(setHeld(setSeen(makeCountdown(0), true, 0), true, 1000), 2000);
        expect(held.left).toBe(SeenMs);
        expect(counting(held)).toBe(false);
    });

    it("is a no-op to say what is already so", () => {
        const c = setSeen(makeCountdown(0), true, 0);
        expect(setSeen(c, true, 3000)).toBe(c);
        expect(setHeld(c, false, 3000)).toBe(c);
    });

    it("draws the line from what is left, still and dimmed while the count waits", () => {
        let c = makeCountdown(0);
        expect(drainOf(c, 0)).toEqual({ from: 1, ms: SeenMs, held: true });
        c = setSeen(c, true, 0);
        expect(drainOf(c, 3000)).toEqual({ from: 0.5, ms: 3000, held: false });
        c = setHeld(c, true, 3000);
        expect(drainOf(c, 50000)).toEqual({ from: 0.5, ms: 3000, held: true });
    });
});
