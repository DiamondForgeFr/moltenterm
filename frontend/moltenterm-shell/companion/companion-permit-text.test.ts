// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// When a request's text counts as read (#3221): once the page showed its beginning and its end, and its end again after the box
// changed size.
// The page's two observers are the test's.

import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchEnds } from "./companion-permit-text";

type Entry = { target: unknown; isIntersecting: boolean; intersectionRatio: number };

const start = { mark: "start" } as unknown as HTMLElement;
const end = { mark: "end" } as unknown as HTMLElement;
const nameOf = (part: unknown) => (part === start ? "start" : part === end ? "end" : "box");

class FakeEnds {
    static last: FakeEnds;
    calls: string[] = [];
    waiting: Entry[] = [];
    constructor(private heard: (entries: Entry[]) => void) {
        FakeEnds.last = this;
    }
    observe(part: unknown) {
        this.calls.push(`observe ${nameOf(part)}`);
    }
    unobserve(part: unknown) {
        this.calls.push(`unobserve ${nameOf(part)}`);
    }
    takeRecords() {
        const rtn = this.waiting;
        this.waiting = [];
        return rtn;
    }
    disconnect() {
        this.calls.push("disconnect");
    }
    say(shown: { start?: number; end?: number; box?: number }) {
        const entry = (target: unknown, r: number) => ({ target, isIntersecting: r > 0, intersectionRatio: r });
        this.heard([
            ...(shown.start == null ? [] : [entry(start, shown.start)]),
            ...(shown.end == null ? [] : [entry(end, shown.end)]),
            ...(shown.box == null ? [] : [entry(box, shown.box)]),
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

const Long = {
    offsetWidth: 700,
    offsetHeight: 190,
    clientWidth: 700,
    clientHeight: 190,
    scrollWidth: 700,
    scrollHeight: 900,
};
const box = { ...Long };

describe("the beginning and the end of a text", () => {
    let told: boolean[] = [];
    const watch = () => watchEnds(box as HTMLElement, start, end, (seen) => told.push(seen));

    beforeEach(() => {
        told = [];
        Object.assign(box, Long);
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
        expect(FakeEnds.last.calls.slice(-6)).toEqual([
            "unobserve start",
            "unobserve end",
            "unobserve box",
            "observe start",
            "observe end",
            "observe box",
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

    it("are not needed of a box that holds its whole text and is whole on screen", () => {
        watch();
        box.scrollHeight = box.clientHeight;
        FakeSizes.last.resize();
        FakeEnds.last.say({ start: 0, end: 0, box: 0.6 });
        expect(told.at(-1)).toBe(false);
        FakeEnds.last.say({ box: 1 });
        expect(told.at(-1)).toBe(true);
        // Another size, another look.
        box.offsetWidth = 360;
        FakeSizes.last.resize();
        expect(told.at(-1)).toBe(null);
        FakeEnds.last.say({ start: 0, end: 0, box: 0 });
        expect(told.at(-1)).toBe(false);
    });

    it("are needed of a box with something to scroll, or that is not drawn, however much of it shows", () => {
        for (const over of [{ scrollHeight: 191 }, { scrollWidth: 701 }, { clientHeight: 0, scrollHeight: 0 }]) {
            Object.assign(box, Long, { scrollHeight: 190 }, over);
            watch();
            FakeSizes.last.resize();
            FakeEnds.last.say({ start: 1, end: 0, box: 1 });
            expect(told.at(-1), JSON.stringify(over)).toBe(false);
        }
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
    // Read while the file is collected: a slow disk must not count in a test's time.
    const styled = readdirSync(new URL("../", import.meta.url), { recursive: true, encoding: "utf8" })
        .map((file) => file.replace(/\\/g, "/"))
        .filter((file) => file.endsWith(".css") && sheet(`../${file}`).includes("mt-perm-mark"));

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

    // As high as a line, which an edge of the box cannot show by itself, and as wide as the room they take in it: a margin,
    // an offset or a move could put one past the edge that cuts the box, and the request could never be allowed.
    it("has marks that stand in the line like a letter, and nothing that could put one out of the box", () => {
        const mark = rule(sheet("./companion-permit.css"), ".mt-perm-mark");
        const said = mark.split(";").map((line) => line.trim().replace(/\s+/g, " "));
        expect(said.filter((line) => line !== "").sort()).toEqual([
            "display: inline-block",
            "height: 1em",
            "vertical-align: text-bottom",
            "width: 1px",
        ]);
        expect(styled).toEqual(["companion/companion-permit.css"]);
        expect(sheet("./companion-permit.css").match(/mt-perm-mark/g)).toHaveLength(1);
    });
});
