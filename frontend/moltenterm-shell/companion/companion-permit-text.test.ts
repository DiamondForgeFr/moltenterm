// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// When the end of a request's text counts as reached (#3221): once the page showed it, and again after the box changed size.
// The page's two observers are the test's.

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchEnd } from "./companion-permit-text";

type Entry = { isIntersecting: boolean; intersectionRatio: number };

class FakeEnds {
    static last: FakeEnds;
    calls: string[] = [];
    waiting: Entry[] = [];
    constructor(private heard: (entries: Entry[]) => void) {
        FakeEnds.last = this;
    }
    observe() {
        this.calls.push("observe");
    }
    unobserve() {
        this.calls.push("unobserve");
    }
    takeRecords() {
        const rtn = this.waiting;
        this.waiting = [];
        return rtn;
    }
    disconnect() {
        this.calls.push("disconnect");
    }
    say(...ratios: number[]) {
        this.heard(ratios.map((r) => ({ isIntersecting: r > 0, intersectionRatio: r })));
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

describe("the end of a text", () => {
    const box = { offsetWidth: 700, offsetHeight: 190 };
    let told: boolean[] = [];
    const start = () => watchEnd(box as HTMLElement, {} as HTMLElement, (seen) => told.push(seen));

    beforeEach(() => {
        told = [];
        box.offsetWidth = 700;
        vi.stubGlobal("IntersectionObserver", FakeEnds);
        vi.stubGlobal("ResizeObserver", FakeSizes);
    });
    afterEach(() => vi.unstubAllGlobals());

    it("is not known before the page drew it, then told once it was on screen, and kept when it scrolls away", () => {
        start();
        FakeSizes.last.resize();
        expect(told).not.toContain(true);
        FakeEnds.last.say(0);
        expect(told.at(-1)).toBe(false);
        FakeEnds.last.say(1);
        expect(told.at(-1)).toBe(true);
        const before = told.length;
        FakeEnds.last.say(0);
        expect(told).toHaveLength(before);
    });

    it("is not reached by an edge of it", () => {
        start();
        FakeSizes.last.resize();
        FakeEnds.last.say(0.2);
        expect(told.at(-1)).toBe(false);
    });

    it("has to be seen again once the box changed size, and what was noted of the box before counts for nothing", () => {
        start();
        FakeSizes.last.resize();
        FakeEnds.last.say(1);
        expect(told.at(-1)).toBe(true);
        FakeEnds.last.waiting = [{ isIntersecting: true, intersectionRatio: 1 }];
        box.offsetWidth = 360;
        FakeSizes.last.resize();
        FakeEnds.last.deliver();
        expect(told.at(-1)).toBe(null);
        expect(FakeEnds.last.calls.slice(-2)).toEqual(["unobserve", "observe"]);
        FakeEnds.last.say(0);
        expect(told.at(-1)).toBe(false);
        FakeEnds.last.say(1);
        expect(told.at(-1)).toBe(true);
        // The same size again changes nothing.
        const before = told.length;
        FakeSizes.last.resize();
        expect(told).toHaveLength(before);
    });

    it("is never reached where the page cannot tell", () => {
        vi.stubGlobal("IntersectionObserver", undefined);
        start();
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

    it("has an end as high as a line, which an edge of the box cannot show by itself", () => {
        const end = rule(sheet("./companion-permit.css"), ".mt-perm-end");
        expect(end).toMatch(/display:\s*inline-block;/);
        expect(end).toMatch(/height:\s*1em;/);
    });
});
