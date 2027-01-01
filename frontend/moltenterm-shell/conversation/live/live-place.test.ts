// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the terminal is put for the agent's live screen, and when the keyboard goes to it (FR-CONV-011, #3221).

import { describe, expect, it } from "vitest";
import { KeyClock, SettleMs } from "../composer/composer-fresh";
import { type Cells, cutOf, frameWidth, padOf, PadX, PadY, placeHeight, scrollFor, slimHead } from "./live-place";
import { whenRested } from "./live-rest";

const cells: Cells = { left: 2, top: 1, width: 800, height: 600, cellWidth: 8, cellHeight: 15 };
const element = { left: 4, top: 5, width: 815, height: 610 };
const place = { left: 90, top: 400, width: 720, height: 174 };

it("has a head of one line in a low or a narrow panel alone", () => {
    expect(slimHead(900, 640)).toBe(false);
    expect(slimHead(480, 560)).toBe(false);
    expect(slimHead(270, 560)).toBe(true);
    expect(slimHead(900, 300)).toBe(true);
});

describe("the terminal in the place", () => {
    it("has its first shown cell at the place's margins, and is cut to the rows that show", () => {
        const cut = cutOf(place, 0, element, cells, { first: 20, count: 10 }, PadX, 1);
        expect(element.left + cells.left + cut.x).toBe(place.left + PadX);
        expect(element.top + cells.top + 20 * 15 + cut.y).toBe(place.top + PadY);
        expect(cut.top).toBe(1 + 20 * 15);
        expect(element.height - cut.bottom).toBe(1 + 30 * 15);
        expect(element.width - cut.right - cut.left).toBe(place.width - PadX);
    });

    it("never shows out of the place, however far it is scrolled", () => {
        for (const scrollTop of [0, 5, PadY, 100, 300]) {
            const cut = cutOf(place, scrollTop, element, cells, { first: 2, count: 30 }, PadX, 1);
            const top = element.top + cut.y + cut.top;
            const bottom = element.top + cut.y + element.height - cut.bottom;
            expect(top).toBeGreaterThanOrEqual(place.top);
            expect(bottom).toBeLessThanOrEqual(place.top + place.height);
        }
    });

    it("stands on whole pixels of the screen", () => {
        const cut = cutOf({ ...place, top: 400.3 }, 0, element, cells, { first: 1, count: 3 }, 13.4, 2);
        expect(Number.isInteger(cut.x * 2)).toBe(true);
        expect(Number.isInteger(cut.y * 2)).toBe(true);
    });
});

describe("the frame", () => {
    it("has the column's width, and more when the words need it, up to the stage", () => {
        expect(frameWidth(720, 820, cells, 40)).toBe(720);
        expect(frameWidth(720, 1200, cells, 95)).toBe(95 * 8 + 2 * PadX + 2);
        expect(frameWidth(360, 400, { ...cells, width: 390 }, 48)).toBe(400);
        expect(padOf(398, { ...cells, width: 390 }, 48)).toBeGreaterThanOrEqual(0);
        expect(padOf(398, { ...cells, width: 390 }, 48) + 48 * 8).toBeLessThanOrEqual(398);
    });

    it("is as high as the screen, within what the panel leaves, and lower where its start is not known", () => {
        expect(placeHeight(700, cells, 10, true)).toBe(174);
        expect(placeHeight(500, cells, 60, true)).toBe(404);
        expect(placeHeight(700, cells, 60, false)).toBe(300);
        expect(placeHeight(50, cells, 60, true)).toBe(4 * 15 + 2 * PadY);
    });

    it("scrolls the least that brings the choice in view", () => {
        expect(scrollFor(3, 0, 300, 15)).toBe(0);
        const down = scrollFor(30, 0, 300, 15);
        expect(PadY + 31 * 15 - down).toBeLessThanOrEqual(300);
        expect(scrollFor(30, down, 300, 15)).toBe(down);
        expect(scrollFor(5, down, 300, 15)).toBeLessThanOrEqual(PadY + 5 * 15);
    });
});

describe("the keyboard", () => {
    it("changes hands once it rested, and not for one who left", () => {
        let now = 1000;
        let timer: { at: number; run: () => void } = null;
        const clock = {
            now: () => now,
            after: (ms: number, run: () => void) => {
                const mine = { at: now + ms, run };
                timer = mine;
                return () => (timer = timer === mine ? null : timer);
            },
        };
        const pass = () => {
            const { at, run } = timer;
            timer = null;
            now = at;
            run();
        };
        const keyboard = new KeyClock();
        keyboard.keyDown(900, "a");
        let given = 0;
        let ready = false;
        const give = () => {
            given += Number(ready);
            return ready;
        };
        whenRested(give, clock, keyboard);
        expect(given).toBe(0);
        pass();
        expect(given).toBe(0);
        keyboard.keyDown(1200, "b");
        pass();
        expect(given).toBe(0);
        // Rested, but what takes it is still covered: it is tried again.
        pass();
        expect(now).toBe(1200 + SettleMs);
        expect(given).toBe(0);
        ready = true;
        pass();
        expect(given).toBe(1);
        expect(timer).toBeNull();
        keyboard.keyDown(now - 1, "c");
        whenRested(give, clock, keyboard)();
        expect(timer).toBeNull();
        expect(given).toBe(1);
    });
});
