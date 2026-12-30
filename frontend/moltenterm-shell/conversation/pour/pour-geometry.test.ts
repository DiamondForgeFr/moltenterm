// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The shape and the timing of the pour (FR-CONV-008, #3171, AC-1, AC-2): the lava only goes down, covers the panel from its
// top to its bottom, and its steam rises behind it and goes.

import { describe, expect, it } from "vitest";
import {
    canvasRatio,
    ease,
    edge,
    leavingClip,
    makePuffs,
    makeRandom,
    MaxCanvasPixels,
    PourMs,
    puffAt,
    SteamMs,
    timeOf,
} from "./pour-geometry";

const Panels = [
    { name: "narrow", w: 420, h: 520 },
    { name: "as in the mockup", w: 860, h: 470 },
    { name: "large", w: 1600, h: 1000 },
    { name: "short", w: 900, h: 90 },
];
const Steps = Array.from({ length: 301 }, (_, i) => i / 300);
const puffs = makePuffs(makeRandom());

describe("the pace of the lava", () => {
    it("goes from nothing to all of its way, and never back", () => {
        expect(ease(0)).toBe(0);
        expect(ease(1)).toBeCloseTo(1, 9);
        Steps.slice(1).forEach((t, i) => expect(ease(t)).toBeGreaterThan(ease(Steps[i])));
    });

    it("starts slowly", () => {
        expect(ease(0.1)).toBeLessThan(0.05);
    });

    it("says when the lava had come so far", () => {
        Steps.forEach((t) => expect(timeOf(ease(t))).toBeCloseTo(t, 9));
    });
});

describe.each(Panels)("the edge of the lava in a $name panel", ({ w, h }) => {
    const inside = (y: number) => Math.max(0, Math.min(h, y));

    it("starts above the panel and ends under it, with its whole body", () => {
        edge(0, w, h).forEach(([, y]) => expect(y).toBeLessThan(0));
        // 92 px of lava stand above the edge: they have left too.
        edge(1, w, h).forEach(([, y]) => expect(y - 92).toBeGreaterThan(h));
    });

    it("goes across the whole panel", () => {
        const pts = edge(0.5, w, h);
        expect(pts[0][0]).toBe(0);
        expect(pts[pts.length - 1][0]).toBe(w);
    });

    it("only goes down, in each of its columns", () => {
        let before = edge(0, w, h).map(([, y]) => inside(y));
        for (const p of Steps) {
            const now = edge(p, w, h).map(([, y]) => inside(y));
            now.forEach((y, i) => expect(y).toBeGreaterThanOrEqual(before[i]));
            before = now;
        }
    });

    it("advances in uneven tongues", () => {
        const ys = edge(0.5, w, h).map(([, y]) => y);
        expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(40);
    });
});

describe("what is still to be seen of the view that leaves", () => {
    const corners = (clip: string) =>
        [...clip.matchAll(/(-?[\d.]+)px (-?[\d.]+)px/g)].map((m) => [Number(m[1]), Number(m[2])]);

    it("is all of it at the start and nothing at the end", () => {
        const start = corners(leavingClip(edge(0, 800, 500), 500));
        expect(Math.max(...start.slice(2).map(([, y]) => y))).toBeLessThan(0);
        const end = corners(leavingClip(edge(1, 800, 500), 500));
        expect(Math.min(...end.map(([, y]) => y))).toBeGreaterThan(500);
    });

    it("is what is under the edge", () => {
        const pts = edge(0.5, 800, 500);
        const clip = corners(leavingClip(pts, 500));
        expect(clip.slice(0, 2)).toEqual([
            [0, 740],
            [800, 740],
        ]);
        expect(clip[2][0]).toBe(800);
        expect(clip[2][1]).toBeCloseTo(pts[pts.length - 1][1] - 14, 1);
    });

    it("is cut at the same place of the panel in an element that starts further in", () => {
        const pts = edge(0.5, 800, 500);
        const whole = corners(leavingClip(pts, 500));
        const inner = corners(leavingClip(pts, 500, 4, 5));
        inner.forEach(([x, y], i) => {
            expect(x + 4).toBeCloseTo(whole[i][0], 0);
            expect(y + 5).toBeCloseTo(whole[i][1], 0);
        });
    });
});

describe.each(Panels)("the steam in a $name panel", ({ w, h }) => {
    it("has not started with the lava, and is gone at its end", () => {
        const left = (at: number) => puffs.map((puff) => puffAt(puff, at, w, h)?.opacity ?? 0);
        expect(Math.max(...left(0))).toBe(0);
        expect(Math.max(...left(PourMs / 2))).toBeGreaterThan(0.5);
        expect(Math.max(...left(PourMs + SteamMs))).toBeLessThan(0.08);
    });

    it("is born behind the lava, then rises and spreads", () => {
        for (const puff of puffs) {
            const seen = Steps.map((s) => ({ at: s * (PourMs + SteamMs) }))
                .map(({ at }) => ({ at, now: puffAt(puff, at, w, h) }))
                .filter(({ now }) => now != null);
            expect(seen.length).toBeGreaterThan(0);
            const first = seen[0];
            const reached = edge(ease(Math.min(1, first.at / PourMs)), w, h);
            const column = reached[Math.round(puff.u * (reached.length - 1))][1];
            expect(first.now.y).toBeLessThan(column + 5);
            seen.slice(1).forEach(({ now }, i) => {
                expect(now.y).toBeLessThan(seen[i].now.y);
                expect(now.size).toBeGreaterThan(seen[i].now.size);
            });
        }
    });
});

describe("the canvas", () => {
    it("gives the same steam each time", () => {
        expect(makePuffs(makeRandom())).toEqual(puffs);
    });

    it("has the screen's ratio until the panel is too large for it", () => {
        expect(canvasRatio(800, 500, 2)).toBe(2);
        expect(canvasRatio(800, 500, 0)).toBe(1);
        expect(canvasRatio(0, 0, 2)).toBe(1);
        const ratio = canvasRatio(3000, 1800, 2);
        expect(ratio).toBeLessThan(2);
        expect(3000 * 1800 * ratio * ratio).toBeCloseTo(MaxCanvasPixels, 0);
    });
});
