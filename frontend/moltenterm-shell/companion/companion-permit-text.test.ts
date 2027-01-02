// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// When a request's text counts as read (#3221): once the page showed its beginning and its end, and its end again after the box
// changed size.
// The page's two observers are the test's.

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchEnds } from "./companion-permit-text";

type Entry = { target: unknown; isIntersecting: boolean; intersectionRatio: number };

const start = { mark: "start" } as unknown as HTMLElement;
const end = { mark: "end" } as unknown as HTMLElement;

class FakeEnds {
    static last: FakeEnds;
    calls: string[] = [];
    waiting: Entry[] = [];
    constructor(private heard: (entries: Entry[]) => void) {
        FakeEnds.last = this;
    }
    observe(mark: unknown) {
        this.calls.push(mark === start ? "observe start" : "observe end");
    }
    unobserve(mark: unknown) {
        this.calls.push(mark === start ? "unobserve start" : "unobserve end");
    }
    takeRecords() {
        const rtn = this.waiting;
        this.waiting = [];
        return rtn;
    }
    disconnect() {
        this.calls.push("disconnect");
    }
    say(shown: { start?: number; end?: number }) {
        const entry = (target: unknown, r: number) => ({ target, isIntersecting: r > 0, intersectionRatio: r });
        this.heard([
            ...(shown.start == null ? [] : [entry(start, shown.start)]),
            ...(shown.end == null ? [] : [entry(end, shown.end)]),
        ]);
    }
    deliver() {
        const entries = this.takeRecords();
        if (entries.length > 0) {
            this.heard(entries);
        }
    }
}

class FakeSizes {
    static last: FakeSizes;
    constructor(private heard: () => void) {
        FakeSizes.last = this;
    }
    observe() {}
    disconnect() {}
    resize() {
        this.heard();
    }
}

describe("the beginning and the end of a text", () => {
    const box = { offsetWidth: 700, offsetHeight: 190 };
    let told: boolean[] = [];
    const watch = () => watchEnds(box as HTMLElement, start, end, (seen) => told.push(seen));

    beforeEach(() => {
        told = [];
        box.offsetWidth = 700;
        vi.stubGlobal("IntersectionObserver", FakeEnds);
        vi.stubGlobal("ResizeObserver", FakeSizes);
    });
    afterEach(() => vi.unstubAllGlobals());

    it("are not known before the page drew them, then told once both were on screen, and kept when they scroll away", () => {
        watch();
        FakeSizes.last.resize();
        expect(told).not.toContain(true);
        FakeEnds.last.say({ start: 1, end: 0 });
        expect(told.at(-1)).toBe(false);
        FakeEnds.last.say({ start: 0, end: 1 });
        expect(told.at(-1)).toBe(true);
        const before = told.length;
        FakeEnds.last.say({ end: 0 });
        expect(told).toHaveLength(before);
    });

    it("are both needed: an end whose beginning never showed is not enough", () => {
        watch();
        FakeSizes.last.resize();
        FakeEnds.last.say({ start: 0, end: 1 });
        expect(told.at(-1)).toBe(false);
        FakeEnds.last.say({ start: 1 });
        expect(told.at(-1)).toBe(true);
    });

    it("are not reached by an edge of them", () => {
        watch();
        FakeSizes.last.resize();
        FakeEnds.last.say({ start: 1, end: 0.2 });
        expect(told.at(-1)).toBe(false);
    });

    it("say nothing more once the box is gone", () => {
        const stop = watch();
        FakeSizes.last.resize();
        FakeEnds.last.say({ start: 1, end: 0 });
        stop();
        const before = told.length;
        FakeEnds.last.say({ end: 1 });
        FakeSizes.last.resize();
        expect(told).toHaveLength(before);
    });

    it("need the end again once the box changed size, and what was noted of the box before counts for nothing", () => {
        watch();
        FakeSizes.last.resize();
        FakeEnds.last.say({ start: 1, end: 1 });
        expect(told.at(-1)).toBe(true);
        FakeEnds.last.waiting = [{ target: end, isIntersecting: true, intersectionRatio: 1 }];
        box.offsetWidth = 360;
        FakeSizes.last.resize();
        FakeEnds.last.deliver();
        expect(told.at(-1)).toBe(null);
        expect(FakeEnds.last.calls.slice(-4)).toEqual([
            "unobserve start",
            "unobserve end",
            "observe start",
            "observe end",
        ]);
        FakeEnds.last.say({ start: 0, end: 0 });
        expect(told.at(-1)).toBe(false);
        FakeEnds.last.say({ end: 1 });
        expect(told.at(-1)).toBe(true);
        // The same size again changes nothing.
        const before = told.length;
        FakeSizes.last.resize();
        expect(told).toHaveLength(before);
    });

    it("are never reached where the page cannot tell", () => {
        vi.stubGlobal("IntersectionObserver", undefined);
        watch();
        expect(told.at(-1)).toBe(false);
    });
});

describe("the box of a text", () => {
    const sheet = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    const rule = (css: string, selector: string) =>
        [...css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "g"))]
            .map((m) => m[1])
            .join("\n");

    it("wraps its lines and scrolls, so that nothing of a long line is out at its side", () => {
        const args = rule(sheet("./companion-dashboard.css"), ".mt-cdash-perm-args");
        expect(args).toMatch(/white-space:\s*pre-wrap;/);
        expect(args).toMatch(/word-break:\s*break-all;/);
        expect(args).toMatch(/overflow:\s*auto;/);
        const option = rule(sheet("./companion-permit.css"), ".mt-perm-fact code");
        expect(option).toMatch(/white-space:\s*pre-wrap;/);
        expect(option).toMatch(/word-break:\s*break-all;/);
        for (const css of [
            rule(sheet("../conversation/composer/composer-ask.css"), ".mt-ask-permission .mt-cdash-perm-args"),
            rule(sheet("./companion-permit.css"), ".mt-cdash-perm-text"),
        ]) {
            expect(css).toMatch(/max-height/);
            expect(css).not.toMatch(/white-space|word-break|overflow/);
        }
    });

    it("has marks as high as a line, which an edge of the box cannot show by itself", () => {
        const mark = rule(sheet("./companion-permit.css"), ".mt-perm-mark");
        expect(mark).toMatch(/display:\s*inline-block;/);
        expect(mark).toMatch(/height:\s*1em;/);
    });
});
