// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { fitBar, fitCount, FitHiddenAttr, fitOrder, lineIsShort, watchFitBar } from "./fit-bar";

// A line and its bar, as the layout would measure them: no browser here, so each item is a small object that answers the
// few questions fit-bar.ts asks (its parent, its children, its box, whether its content is wider than it). The bar's right
// edge is where its visible items end, so hiding an item moves it in, as it does in the page.
type Item = { width: number; hidden: boolean; attrs: Set<string> };
type Fake = HTMLElement & { __attrs: Set<string> };

function item(width: number): Item {
    return { width, hidden: false, attrs: new Set() };
}

function fakeBar(opts: {
    lineRight: number;
    barLeft: number;
    places: number[];
    labels: number[];
    fixed: number;
    chipCut?: (barWidth: number) => boolean;
}) {
    const places = opts.places.map(item);
    const labels = opts.labels.map(item);
    const widthOf = () => opts.fixed + [...places, ...labels].reduce((sum, it) => sum + (it.hidden ? 0 : it.width), 0);
    const elementOf = (it: Item): Fake =>
        ({
            __attrs: it.attrs,
            removeAttribute: (name: string) => {
                it.attrs.delete(name);
                it.hidden = it.attrs.has(FitHiddenAttr);
            },
            toggleAttribute: (name: string, force: boolean) => {
                if (force) {
                    it.attrs.add(name);
                } else {
                    it.attrs.delete(name);
                }
                it.hidden = it.attrs.has(FitHiddenAttr);
            },
        }) as unknown as Fake;
    const placeEls = places.map(elementOf);
    const labelEls = labels.map(elementOf);
    const chip = {
        get scrollWidth() {
            return opts.chipCut?.(widthOf()) ? 80 : 0;
        },
        clientWidth: 0,
        querySelectorAll: () => [],
    };
    const bar = {
        parentElement: null as unknown,
        querySelectorAll: (selector: string) => (selector.includes("place") ? placeEls : labelEls),
        querySelector: () => placeEls[0] ?? labelEls[0] ?? null,
        getBoundingClientRect: () => ({ right: opts.barLeft + widthOf() }),
        scrollWidth: 0,
        clientWidth: 0,
    };
    const line = {
        children: [chip, bar],
        getBoundingClientRect: () => ({ right: opts.lineRight }),
    };
    bar.parentElement = line;
    return { bar: bar as unknown as HTMLElement, line: line as unknown as HTMLElement, places, labels };
}

describe("fitOrder (#2694)", () => {
    it("gives the place icons up first, then the labels from the last to the first", () => {
        expect(fitOrder(["p1", "p2"], ["a", "b", "c"])).toEqual(["p1", "p2", "c", "b", "a"]);
        expect(fitOrder([], ["a", "b"])).toEqual(["b", "a"]);
    });
});

describe("fitCount", () => {
    it("is the fewest items to give up for the line not to be short, asking in order", () => {
        const asked: number[] = [];
        const count = fitCount(5, (hidden) => {
            asked.push(hidden);
            return hidden < 3;
        });
        expect(count).toBe(3);
        expect(asked).toEqual([0, 1, 2, 3]);
    });

    it("is zero when the bar fits as it is, and everything when nothing is enough", () => {
        expect(fitCount(4, () => false)).toBe(0);
        expect(fitCount(4, () => true)).toBe(4);
        expect(fitCount(0, () => true)).toBe(0);
    });
});

describe("fitBar", () => {
    const base = { barLeft: 300, fixed: 40, places: [20, 20], labels: [50, 60, 70], lineRight: 1000 };

    it("keeps everything while the bar ends inside its line", () => {
        const { bar, places, labels } = fakeBar(base);
        expect(fitBar(bar)).toBe(0);
        expect([...places, ...labels].every((it) => !it.hidden)).toBe(true);
    });

    it("gives the place icons up first when the bar runs past the end of its line", () => {
        // The bar ends at 300 + 40 + 40 + 180 = 560. With the line's end at 520, the two place icons (20 each) are enough.
        const { bar, places, labels } = fakeBar({ ...base, lineRight: 520 });
        expect(fitBar(bar)).toBe(2);
        expect(places.map((it) => it.hidden)).toEqual([true, true]);
        expect(labels.map((it) => it.hidden)).toEqual([false, false, false]);
    });

    it("then gives the labels up from the right, the last one first, and only then is icons only", () => {
        // With the line's end at 430: the places leave 520, the last label (70) 450, the one before it (60) 390.
        const { bar, places, labels } = fakeBar({ ...base, lineRight: 430 });
        expect(fitBar(bar)).toBe(4);
        expect(places.map((it) => it.hidden)).toEqual([true, true]);
        expect(labels.map((it) => it.hidden)).toEqual([false, true, true]);
        const all = fakeBar({ ...base, lineRight: 100 });
        expect(fitBar(all.bar)).toBe(5);
        expect(all.labels.map((it) => it.hidden)).toEqual([true, true, true]);
    });

    it("counts an item of the line's start that is cut as the line being short, though the bar ends inside it", () => {
        // The chip is cut while the bar is wider than 150: the places (40) and the last label (70) bring it from 260 to 150.
        const cut = fakeBar({ ...base, lineRight: 2000, chipCut: (barWidth) => barWidth > 150 });
        expect(lineIsShort(cut.line, cut.bar)).toBe(true);
        expect(fitBar(cut.bar)).toBe(3);
        expect(cut.labels.map((it) => it.hidden)).toEqual([false, false, true]);
    });

    it("shows again what it gave up when the room comes back", () => {
        const { bar, places, labels, line } = fakeBar({ ...base, lineRight: 100 });
        expect(fitBar(bar)).toBe(5);
        (line as unknown as { getBoundingClientRect: () => { right: number } }).getBoundingClientRect = () => ({
            right: 2000,
        });
        expect(fitBar(bar)).toBe(0);
        expect([...places, ...labels].every((it) => !it.hidden)).toBe(true);
    });

    it("has nothing to give up on a bar of plain tools: it measures nothing and watches nothing", () => {
        const none = fakeBar({ ...base, places: [], labels: [] });
        expect(fitBar(none.bar)).toBe(0);
        (none.bar as unknown as { querySelector: () => null }).querySelector = () => null;
        const stop = watchFitBar(none.bar);
        expect(typeof stop).toBe("function");
        expect(stop()).toBeUndefined();
    });
});
