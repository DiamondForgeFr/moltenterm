// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { blockMaskUrl, Box, Frame, holeOf, holePath, ruleMaskOf, snapEdge } from "./line-geometry";

// The gutter's geometry (#2629), checked without a browser: a hole is the item's box plus its clearance, its edges on the
// device-pixel grid, and a corner beyond the block's edge stays square, so the side border is cut straight through.

const frame: Frame = { left: 0, top: 0, sx: 1, sy: 1, w: 400, h: 80 };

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

describe("the surface's mask and the line's gaps (#2629)", () => {
    it("cuts the holes out of the block's own rectangle, evenodd", () => {
        const d = holePath(frame, [holeOf({ x: 60, y: 20, w: 80, h: 24, r: 4, clear: 4 }, frame, 1)]);
        expect(d.startsWith("M0 0H400V80H0Z")).toBe(true);
        expect(blockMaskUrl(frame, [])).toContain(encodeURIComponent('fill-rule="evenodd"'));
    });

    it("builds the line's gaps from the item boxes, the tile's 3 px and the others' 4 px, merged where they meet", () => {
        const boxes: Box[] = [
            { x: 0, y: 12, w: 18, h: 30, r: 7, clear: 3 },
            { x: 30, y: 16, w: 100, h: 24, r: 4, clear: 4 },
        ];
        const mask = ruleMaskOf(frame, boxes, 1);
        expect(mask).toContain("transparent 0px 21px");
        expect(mask).toContain("#000 21px 26px");
        expect(mask).toContain("transparent 26px 134px");
        expect(mask.endsWith("#000 134px 400px)")).toBe(true);
    });
});
