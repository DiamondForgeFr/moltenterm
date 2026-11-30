// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it, vi } from "vitest";
import { fitBar, fitCount, FitHiddenAttr, fitKey, fitOrder, lineIsShort, startFitBar } from "./fit-bar";

// A line and its bar, as the layout would measure them: no browser here, so each item is a small object that answers the
// few questions fit-bar.ts asks (its parent, its children, its box, its text, whether its content is wider than it). The
// bar's right edge is where its visible items end, so hiding an item moves it in, as it does in the page.
type Item = { width: number; hidden: boolean; attrs: Set<string>; text: string; resets: number };

function item(width: number, text: string): Item {
    return { width, hidden: false, attrs: new Set(), text, resets: 0 };
}

function fakeBar(opts: {
    lineRight: number;
    barLeft: number;
    places: number[];
    labels: number[];
    fixed: number;
    chipCut?: (barWidth: number) => boolean;
}) {
    const places = opts.places.map((w, i) => item(w, `place${i}`));
    const labels = opts.labels.map((w, i) => item(w, `label${i}`));
    const state = { lineRight: opts.lineRight };
    const widthOf = () => opts.fixed + [...places, ...labels].reduce((sum, it) => sum + (it.hidden ? 0 : it.width), 0);
    const elementOf = (it: Item) =>
        ({
            get textContent() {
                return it.text;
            },
            removeAttribute: (name: string) => {
                it.attrs.delete(name);
                it.hidden = it.attrs.has(FitHiddenAttr);
                it.resets++;
            },
            toggleAttribute: (name: string, force: boolean) => {
                if (force) {
                    it.attrs.add(name);
                } else {
                    it.attrs.delete(name);
                }
                it.hidden = it.attrs.has(FitHiddenAttr);
            },
        }) as unknown as HTMLElement;
    const placeEls = places.map(elementOf);
    const labelEls = labels.map(elementOf);
    const chip = {
        get scrollWidth() {
            return opts.chipCut?.(widthOf()) ? 80 : 0;
        },
        clientWidth: 0,
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ width: 90, right: 90 }),
    };
    const bar = {
        parentElement: null as unknown,
        querySelectorAll: (selector: string) =>
            selector.includes("place") && !selector.includes("label")
                ? placeEls
                : selector.includes("label") && selector.includes("place")
                  ? [...placeEls, ...labelEls]
                  : labelEls,
        querySelector: () => placeEls[0] ?? labelEls[0] ?? null,
        getBoundingClientRect: () => ({ width: widthOf(), right: opts.barLeft + widthOf() }),
        scrollWidth: 0,
        clientWidth: 0,
    };
    const line = {
        children: [chip, bar],
        getBoundingClientRect: () => ({ width: state.lineRight, right: state.lineRight }),
    };
    bar.parentElement = line;
    return {
        bar: bar as unknown as HTMLElement,
        line: line as unknown as HTMLElement,
        places,
        labels,
        resets: () => [...places, ...labels].reduce((sum, it) => sum + it.resets, 0),
        setLineRight: (right: number) => {
            state.lineRight = right;
        },
    };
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
        const fake = fakeBar({ ...base, lineRight: 100 });
        expect(fitBar(fake.bar)).toBe(5);
        fake.setLineRight(2000);
        expect(fitBar(fake.bar)).toBe(0);
        expect([...fake.places, ...fake.labels].every((it) => !it.hidden)).toBe(true);
    });

    it("has nothing to give up on a bar of plain tools", () => {
        const none = fakeBar({ ...base, places: [], labels: [] });
        expect(fitBar(none.bar)).toBe(0);
    });
});

describe("fitKey", () => {
    it("is the number of what a bar can give up and their words, so a changed label is a changed key", () => {
        const a = fakeBar({ barLeft: 0, fixed: 0, lineRight: 100, places: [10], labels: [10, 10] });
        const first = fitKey(a.bar);
        expect(first).toBe("3|place0|label0|label1");
        a.labels[1].text = "Nightly";
        expect(fitKey(a.bar)).not.toBe(first);
    });
});

// The observer's life (#2694): one for the bar's whole life, on the line, its other items and the bar; a change is
// fitted on the next animation frame; the bar refits when its items or their words changed, not at each render.
describe("startFitBar", () => {
    class FakeObserver {
        static all: FakeObserver[] = [];
        observed: unknown[] = [];
        disconnected = false;
        constructor(public callback: () => void) {
            FakeObserver.all.push(this);
        }
        observe(el: unknown) {
            this.observed.push(el);
        }
        disconnect() {
            this.disconnected = true;
        }
    }
    let frames: { id: number; run: () => void }[] = [];
    const cancelled: number[] = [];

    function stubBrowser() {
        FakeObserver.all = [];
        frames = [];
        cancelled.length = 0;
        let next = 1;
        vi.stubGlobal("ResizeObserver", FakeObserver);
        vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
            const id = next++;
            frames.push({ id, run });
            return id;
        });
        vi.stubGlobal("cancelAnimationFrame", (id: number) => {
            cancelled.push(id);
            frames = frames.filter((f) => f.id !== id);
        });
    }

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const base = { barLeft: 300, fixed: 40, places: [20, 20], labels: [50, 60, 70], lineRight: 1000 };

    it("fits at once, as the bar mounts, and watches the line, the bar and the line's other items with one observer", () => {
        stubBrowser();
        const fake = fakeBar({ ...base, lineRight: 430 });
        const fit = startFitBar(fake.bar);
        expect(fake.labels.map((it) => it.hidden)).toEqual([false, true, true]);
        expect(FakeObserver.all).toHaveLength(1);
        const children = Array.from((fake.line as unknown as { children: unknown[] }).children);
        expect(FakeObserver.all[0].observed).toEqual(
            [fake.line, fake.bar, ...children].filter((el, i, all) => all.indexOf(el) === i)
        );
        fit.stop();
    });

    it("keeps that observer across renders: update looks again only when the items or their words changed", () => {
        stubBrowser();
        const fake = fakeBar({ ...base, lineRight: 430 });
        const fit = startFitBar(fake.bar);
        const resets = fake.resets();
        fit.update();
        fit.update();
        expect(fake.resets()).toBe(resets);
        expect(FakeObserver.all).toHaveLength(1);
        expect(FakeObserver.all[0].observed).toHaveLength(3);
        fake.labels[0].text = "Local CI (running)";
        fit.update();
        expect(fake.resets()).toBeGreaterThan(resets);
        expect(FakeObserver.all).toHaveLength(1);
        fit.stop();
    });

    it("asks for no frame while nothing it saw moved, and fits once on the next frame when something did", () => {
        stubBrowser();
        const fake = fakeBar({ ...base, lineRight: 430 });
        const fit = startFitBar(fake.bar);
        const resets = fake.resets();
        FakeObserver.all[0].callback();
        expect(frames).toHaveLength(0);
        fake.setLineRight(2000);
        FakeObserver.all[0].callback();
        FakeObserver.all[0].callback();
        expect(frames).toHaveLength(1);
        expect(fake.resets()).toBe(resets);
        frames[0].run();
        expect(fake.resets()).toBeGreaterThan(resets);
        expect(fake.labels.every((it) => !it.hidden)).toBe(true);
        fit.stop();
    });

    it("fits a label that changed size on its own, the bar being watched: its change is seen by the observer too", () => {
        stubBrowser();
        const fake = fakeBar({ ...base, lineRight: 1000 });
        const fit = startFitBar(fake.bar);
        expect(fake.labels.every((it) => !it.hidden)).toBe(true);
        fake.labels[2].width = 900;
        FakeObserver.all[0].callback();
        expect(frames).toHaveLength(1);
        frames[0].run();
        expect(fake.labels.map((it) => it.hidden)).toEqual([false, false, true]);
        fit.stop();
    });

    it("stops with the bar: the observer disconnects, a frame still waiting is cancelled and update does nothing", () => {
        stubBrowser();
        const fake = fakeBar({ ...base, lineRight: 430 });
        const fit = startFitBar(fake.bar);
        fake.setLineRight(2000);
        FakeObserver.all[0].callback();
        const waiting = frames[0].id;
        fit.stop();
        expect(FakeObserver.all[0].disconnected).toBe(true);
        expect(cancelled).toEqual([waiting]);
        const resets = fake.resets();
        fake.labels[0].text = "changed";
        fit.update();
        expect(fake.resets()).toBe(resets);
    });
});
