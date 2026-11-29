// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { Box, chainHoles, Frame, Hole, holeOf, ruleClip, snapEdge, surfaceClip, unionPath } from "./line-geometry";

// The gutter's geometry (#2629), checked without a browser: a hole is the item's box plus its clearance, its edges on the
// device-pixel grid, and a corner beyond the block's edge stays square, so the side border is cut straight through.

const frame: Frame = { left: 0, top: 0, sx: 1, sy: 1, w: 400, h: 80 };

const holeAt = (x0: number, x1: number, y0 = -15.5, y1 = 16.5, r = 8): Hole => ({
    x0,
    y0,
    x1,
    y1,
    tl: y0 > 0 ? r : 0,
    tr: y0 > 0 ? r : 0,
    br: r,
    bl: r,
});

describe("the gutter's edges sit on the device-pixel grid (#2629)", () => {
    it("moves a low edge down and a high edge up, to whole pixels at 1x", () => {
        expect(snapEdge(10.4, true, 0, 1, 1)).toBe(10);
        expect(snapEdge(10.4, false, 0, 1, 1)).toBe(11);
    });

    it("snaps to half pixels at 2x, always outward", () => {
        expect(snapEdge(10.3, true, 0, 1, 2)).toBe(10);
        expect(snapEdge(10.3, false, 0, 1, 2)).toBe(10.5);
    });

    it("takes the frame's origin and scale into account", () => {
        // Screen 0.3 px in, at a 0.5 scale: the grid is taken on the screen (0.3 + 20.6 * 0.5 = 10.6 floors to 10), then
        // brought back to layout pixels ((10 - 0.3) / 0.5 = 19.4).
        expect(snapEdge(20.6, true, 0.3, 0.5, 1)).toBeCloseTo(19.4, 9);
    });

    it("keeps an edge that is on the grid where it is, however the sum rounds", () => {
        // 174.5 + 4 + 31.5 is 210 to the last digit in layout, and 210.00000000000003 after the sums of an origin and a scale.
        expect(snapEdge(35.5 + 0.00000000000003, false, 174.5, 1, 2)).toBe(35.5);
        expect(snapEdge(35.5 - 0.00000000000003, true, 174.5, 1, 2)).toBe(35.5);
    });
});

describe("the hole round an item (#2629)", () => {
    it("clears the tile by 3 px and the other items by 4 px", () => {
        const tile: Box = { x: 10, y: 20, w: 30, h: 30, r: 7, clear: 3 };
        const chip: Box = { x: 60, y: 20, w: 80, h: 24, r: 4, clear: 4 };
        const t = holeOf(tile, frame, 1);
        const c = holeOf(chip, frame, 1);
        expect([t.x0, t.x1]).toEqual([7, 43]);
        expect([c.x0, c.x1]).toEqual([56, 144]);
    });

    it("keeps the corners of a hole inside the block rounded, with the item's radius plus the clearance", () => {
        const chip: Box = { x: 60, y: 20, w: 80, h: 24, r: 4, clear: 4 };
        const c = holeOf(chip, frame, 1);
        expect([c.tl, c.tr, c.br, c.bl]).toEqual([8, 8, 8, 8]);
    });

    it("keeps the corners beyond the block's left edge square, so the side border is cut through", () => {
        // The tile overhangs the block's top-left corner: its hole reaches past the left edge and the top edge.
        const tile: Box = { x: -12, y: -12, w: 30, h: 30, r: 7, clear: 3 };
        const h = holeOf(tile, frame, 1);
        expect(h.x0).toBeLessThanOrEqual(0);
        expect(h.y0).toBeLessThanOrEqual(0);
        expect(h.tl).toBe(0);
        expect(h.bl).toBe(0);
        expect(h.tr).toBe(0);
        expect(h.br).toBeGreaterThan(0);
    });

    it("keeps the corners beyond the block's right edge square, so a bar on the right border cuts it through", () => {
        // The bar sits on the right border: its clearance reaches past the block's right edge.
        const bar: Box = { x: 344, y: 28, w: 56, h: 20, r: 5, clear: 4 };
        const h = holeOf(bar, frame, 1);
        expect(h.x1).toBeGreaterThanOrEqual(frame.w);
        expect(h.tr).toBe(0);
        expect(h.br).toBe(0);
        expect(h.tl).toBeGreaterThan(0);
        expect(h.bl).toBeGreaterThan(0);
    });

    it("never rounds a corner wider than half the hole", () => {
        const dot: Box = { x: 100, y: 30, w: 4, h: 4, r: 50, clear: 4 };
        const h = holeOf(dot, frame, 1);
        const half = (h.x1 - h.x0) / 2;
        expect(h.tl).toBeLessThanOrEqual(half);
    });
});

describe("the holes that meet are one hole (#2629)", () => {
    it("keeps holes apart that leave room between them", () => {
        const chains = chainHoles([holeAt(200, 260), holeAt(30, 160)]);
        expect(chains.map((c) => c.length)).toEqual([1, 1]);
        expect(chains[0][0].x0).toBe(30);
    });

    it("joins holes that overlap, so the part they share is not filled again", () => {
        // A chip and its count pill sit 8 px apart: their 4 px gutters meet, and the grid makes them overlap by half a pixel.
        const [chain, ...rest] = chainHoles([holeAt(30, 166), holeAt(165.5, 200.5)]);
        expect(rest).toEqual([]);
        expect(chain.length).toBe(2);
    });

    it("closes a sliver of surface left between two holes", () => {
        // A 1 px strip of the border between two gutters would read as a stray line.
        const [chain, ...rest] = chainHoles([holeAt(30, 100), holeAt(101, 160)]);
        expect(rest).toEqual([]);
        expect(Math.max(...chain.map((h) => h.x1))).toBe(160);
        expect(chain.find((h) => h.x0 === 30)?.x1).toBe(101);
    });

    it("does not join holes of two lines that share a column", () => {
        const top = holeAt(30, 160, -15.5, 16.5);
        const bottom = holeAt(100, 200, 60, 96);
        expect(chainHoles([top, bottom]).length).toBe(2);
    });

    it("draws one hole as the rounded box it was", () => {
        const d = unionPath([holeAt(30, 160, 20, 44)]);
        expect(d).toBe("M38 20H152A8 8 0 0 1 160 28V36A8 8 0 0 1 152 44H38A8 8 0 0 1 30 36V28A8 8 0 0 1 38 20Z");
    });

    it("steps the outline where two holes of different heights meet, and rounds the two ends only", () => {
        // A chip (24 tall) then a bar (28 tall): the union's bottom steps down by 2 px at the bar's left edge.
        const chip = holeAt(30, 166, 20, 52, 8);
        const bar = holeAt(166, 300, 18, 56, 4);
        const d = unionPath([chip, bar]);
        expect(d).toContain("H166V18");
        expect(d).toContain("H166V52");
        expect(d.startsWith("M38 20")).toBe(true);
        expect(d.match(/Z/g)?.length).toBe(1);
        expect(d.match(/A/g)?.length).toBe(4);
    });
});

describe("the surface's clip and the line's gaps (#2629)", () => {
    it("cuts the holes out of the block's own rectangle, which the clip reaches past, evenodd", () => {
        const clip = surfaceClip(frame, [holeOf({ x: 60, y: 20, w: 80, h: 24, r: 4, clear: 4 }, frame, 1)]);
        expect(clip.startsWith('path(evenodd, "M-2 -2H402V82H-2Z')).toBe(true);
        expect(clip).toContain("M64 16H136");
        expect(surfaceClip(frame, [])).toBe('path(evenodd, "M-2 -2H402V82H-2Z")');
    });

    it("builds the line's gaps from the item boxes, the tile's 3 px and the others' 4 px, kept apart where there is room", () => {
        const boxes: Box[] = [
            { x: 0, y: 12, w: 18, h: 30, r: 7, clear: 3 },
            { x: 30, y: 16, w: 100, h: 24, r: 4, clear: 4 },
        ];
        expect(ruleClip(frame, boxes, 1)).toBe('path("M21 -1H26V2H21ZM134 -1H402V2H134Z")');
    });

    it("merges the gaps that meet, and leaves the line whole where nothing sits on it", () => {
        const boxes: Box[] = [
            { x: 30, y: 16, w: 100, h: 24, r: 4, clear: 4 },
            { x: 138, y: 16, w: 30, h: 24, r: 12, clear: 4 },
        ];
        expect(ruleClip(frame, boxes, 1)).toBe('path("M-2 -1H26V2H-2ZM172 -1H402V2H172Z")');
        expect(ruleClip(frame, [], 1)).toBe('path("M-2 -1H402V2H-2Z")');
    });

    it("draws a gap on the half-pixel grid at 2x, outward", () => {
        const boxes: Box[] = [{ x: 30.3, y: 16, w: 100.2, h: 24, r: 4, clear: 4 }];
        expect(ruleClip(frame, boxes, 2)).toBe('path("M-2 -1H26V2H-2ZM134.5 -1H402V2H134.5Z")');
    });
});
