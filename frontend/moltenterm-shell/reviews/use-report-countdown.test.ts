// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the window tells the merge report's clock (#3122): whether the message is in view, and whether the focus left it.
// The observer is a fake of the test's own: it says what it sees when the test says so.

import { describe, expect, it } from "vitest";
import { focusLeft, observeSeen, SeenRatio } from "./use-report-countdown";

class FakeObserver {
    static all: FakeObserver[] = [];
    watched: unknown[] = [];
    disconnected = false;

    constructor(
        public callback: (entries: { isIntersecting: boolean; intersectionRatio: number }[]) => void,
        public options: { threshold: number[] }
    ) {
        FakeObserver.all.push(this);
    }

    observe(el: unknown) {
        this.watched.push(el);
    }

    disconnect() {
        this.disconnected = true;
    }

    see(isIntersecting: boolean, intersectionRatio: number) {
        this.callback([{ isIntersecting, intersectionRatio }]);
    }
}

describe("the message in view (#3122)", () => {
    it("is seen once half of it at least is in the visible part, and not before", () => {
        FakeObserver.all = [];
        const told: boolean[] = [];
        const el = {} as Element;
        observeSeen(el, (v) => told.push(v), FakeObserver);
        const observer = FakeObserver.all[0];
        expect(observer.watched).toEqual([el]);
        expect(observer.options.threshold).toEqual([SeenRatio]);
        observer.see(true, 0.3);
        observer.see(true, 0.5);
        observer.see(false, 0);
        observer.see(true, 1);
        expect(told).toEqual([false, true, false, true]);
    });

    it("releases its observer when the message goes", () => {
        FakeObserver.all = [];
        const stop = observeSeen({} as Element, () => {}, FakeObserver);
        expect(FakeObserver.all[0].disconnected).toBe(false);
        stop();
        expect(FakeObserver.all[0].disconnected).toBe(true);
    });

    it("is not seen without an element, and is never kept for ever by a window with no observer", () => {
        const told: boolean[] = [];
        observeSeen(null, (v) => told.push(v), FakeObserver);
        expect(told).toEqual([false]);
        const after: boolean[] = [];
        observeSeen({} as Element, (v) => after.push(v), null);
        expect(after).toEqual([true]);
    });
});

describe("the focus in the message (#3122)", () => {
    it("is lost only when it goes outside the message, not between its buttons", () => {
        const inside = {};
        const message = { contains: (node: unknown) => node === inside };
        expect(focusLeft(message, inside)).toBe(false);
        expect(focusLeft(message, {})).toBe(true);
        expect(focusLeft(message, null)).toBe(true);
    });
});
