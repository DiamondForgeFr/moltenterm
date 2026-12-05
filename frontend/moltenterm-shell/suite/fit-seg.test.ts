// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it, vi } from "vitest";
import { FitSegIconsAttr, fitSeg, segFits, segKey, startFitSeg } from "./fit-seg";

// A compact control and its host, as the layout would measure them: no browser here, so each is a small object that answers
// the few questions fit-seg.ts asks (its box, its attributes, its text). The control is as wide as its words need while it
// shows them and as wide as its icons while it is icons only, which is what the page does.
function fake(opts: { words: number; icons: number; room: number; text?: string }) {
    const state = {
        room: opts.room,
        text: opts.text ?? "En direct Jobs Historique",
        attrs: new Set<string>(),
        fits: 0,
    };
    const control = {
        getBoundingClientRect: () => ({ width: state.attrs.has(FitSegIconsAttr) ? opts.icons : opts.words }),
        removeAttribute: (name: string) => void state.attrs.delete(name),
        toggleAttribute: (name: string, force: boolean) => {
            state.fits++;
            if (force) {
                state.attrs.add(name);
            } else {
                state.attrs.delete(name);
            }
        },
        get textContent() {
            return state.text;
        },
    };
    const host = { getBoundingClientRect: () => ({ width: state.room }) };
    return {
        control: control as unknown as HTMLElement,
        host: host as unknown as HTMLElement,
        icons: () => state.attrs.has(FitSegIconsAttr),
        setRoom: (room: number) => void (state.room = room),
        setText: (text: string) => void (state.text = text),
        fits: () => state.fits,
    };
}

describe("segFits (#2699)", () => {
    it("fits when the words are no wider than the room, with a pixel of slack for the rounding", () => {
        expect(segFits(375, 542)).toBe(true);
        expect(segFits(375, 375)).toBe(true);
        expect(segFits(375.6, 375)).toBe(true);
        expect(segFits(377, 375)).toBe(false);
        expect(segFits(375, 309)).toBe(false);
    });

    it("leaves the words to a control that cannot be measured: it has no box, or the host has none", () => {
        expect(segFits(0, 0)).toBe(true);
        expect(segFits(0, 300)).toBe(true);
        expect(segFits(Number.NaN, 300)).toBe(true);
    });
});

describe("fitSeg (#2699)", () => {
    it("keeps the words in the 900 px panel's room and the icons in the 560 px one: four French tab names need 375 px", () => {
        const wide = fake({ words: 375, icons: 126, room: 542 });
        expect(fitSeg(wide.control, wide.host)).toBe(false);
        expect(wide.icons()).toBe(false);
        const narrow = fake({ words: 375, icons: 126, room: 309 });
        expect(fitSeg(narrow.control, narrow.host)).toBe(true);
        expect(narrow.icons()).toBe(true);
    });

    it("measures the words, not the icons, when the control is icons only already, and gives the words back when they fit", () => {
        const f = fake({ words: 375, icons: 126, room: 309 });
        fitSeg(f.control, f.host);
        expect(f.icons()).toBe(true);
        f.setRoom(420);
        expect(fitSeg(f.control, f.host)).toBe(false);
        expect(f.icons()).toBe(false);
    });

    it("follows the words: a longer language that needs more room goes to icons where a shorter one fits", () => {
        const short = fake({ words: 375, icons: 126, room: 400 });
        const long = fake({ words: 470, icons: 126, room: 400 });
        expect(fitSeg(short.control, short.host)).toBe(false);
        expect(fitSeg(long.control, long.host)).toBe(true);
    });
});

describe("startFitSeg (#2699)", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function stubObserver() {
        const observers: { callback: () => void; observed: unknown[]; disconnected: boolean }[] = [];
        class FakeObserver {
            entry: (typeof observers)[number];
            constructor(callback: () => void) {
                this.entry = { callback, observed: [], disconnected: false };
                observers.push(this.entry);
            }
            observe(el: unknown) {
                this.entry.observed.push(el);
            }
            disconnect() {
                this.entry.disconnected = true;
            }
        }
        vi.stubGlobal("ResizeObserver", FakeObserver);
        return observers;
    }

    it("fits as it starts, before paint, and watches the host alone", () => {
        const observers = stubObserver();
        const f = fake({ words: 375, icons: 126, room: 309 });
        startFitSeg(f.control, f.host);
        expect(f.icons()).toBe(true);
        expect(observers).toHaveLength(1);
        expect(observers[0].observed).toEqual([f.host]);
    });

    it("fits again when the host's room moves, and not when it does not", () => {
        const observers = stubObserver();
        const f = fake({ words: 375, icons: 126, room: 309 });
        startFitSeg(f.control, f.host);
        const before = f.fits();
        observers[0].callback();
        expect(f.fits()).toBe(before);
        f.setRoom(542);
        observers[0].callback();
        expect(f.icons()).toBe(false);
        f.setRoom(300);
        observers[0].callback();
        expect(f.icons()).toBe(true);
    });

    it("fits again after a render only when the words changed (the language, a label)", () => {
        stubObserver();
        const f = fake({ words: 375, icons: 126, room: 400, text: "En direct Jobs" });
        const fit = startFitSeg(f.control, f.host);
        const before = f.fits();
        fit.update();
        expect(f.fits()).toBe(before);
        f.setText("Live Jobs History Builds and releases");
        fit.update();
        expect(f.fits()).toBeGreaterThan(before);
        expect(segKey(f.control)).toBe("Live Jobs History Builds and releases");
    });

    it("stops watching and fits no more once stopped", () => {
        const observers = stubObserver();
        const f = fake({ words: 375, icons: 126, room: 309 });
        const fit = startFitSeg(f.control, f.host);
        fit.stop();
        expect(observers[0].disconnected).toBe(true);
        const before = f.fits();
        f.setRoom(542);
        observers[0].callback();
        f.setText("changed");
        fit.update();
        expect(f.fits()).toBe(before);
    });

    it("works without a ResizeObserver: it fits as it starts and after a render that changed the words", () => {
        vi.stubGlobal("ResizeObserver", undefined);
        const f = fake({ words: 375, icons: 126, room: 309, text: "a" });
        const fit = startFitSeg(f.control, f.host);
        expect(f.icons()).toBe(true);
        f.setRoom(542);
        f.setText("b");
        fit.update();
        expect(f.icons()).toBe(false);
    });
});
