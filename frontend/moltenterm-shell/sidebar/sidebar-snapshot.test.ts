// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";
import { materialOffset, straightPixels, uncomposite } from "./sidebar-material";
import { sidebarAtRest, snapshotFits } from "./sidebar-snapshot";
import { parseRecord, SnapshotMaxBytes, staleSnapshotIds } from "./sidebar-snapshot-store";

vi.mock("../switch-layout/layout-frames", () => ({ switchLayoutOn: () => true }));

describe("the neighbour's captured sidebar (#1261, TC-SHELL-218)", () => {
    it("reads back only a well-formed image capture (#2843)", () => {
        const record = { bytes: new ArrayBuffer(8), mime: "image/png", width: 256, height: 1041, at: 5 };
        expect(parseRecord(record)).toEqual(record);
        expect(parseRecord({ ...record, mime: "text/html" })).toBeNull();
        expect(parseRecord({ ...record, bytes: "data:image/png;base64,AAA" })).toBeNull();
        expect(parseRecord({ ...record, bytes: new ArrayBuffer(0) })).toBeNull();
        expect(parseRecord({ ...record, bytes: new ArrayBuffer(SnapshotMaxBytes + 1) })).toBeNull();
        expect(parseRecord({ ...record, width: 0 })).toBeNull();
        expect(parseRecord({ ...record, at: NaN })).toBeNull();
        expect(parseRecord(undefined)).toBeNull();
    });

    it("is shown only when the sidebar kept its size, so the swipe lands on the same pixels", () => {
        const snap = { url: "blob:a", width: 256, height: 1041, at: 0 };
        expect(snapshotFits(snap, 256, 1041)).toBe(true);
        expect(snapshotFits(snap, 256.5, 1040.4)).toBe(true);
        expect(snapshotFits(snap, 300, 1041)).toBe(false);
        expect(snapshotFits(null, 256, 1041)).toBe(false);
    });

    it("drops the captures of workspaces that no longer exist, and nothing else", () => {
        expect(staleSnapshotIds(["a", "b", "c"], ["a", "c"])).toEqual(["b"]);
        expect(staleSnapshotIds(["a"], ["a"])).toEqual([]);
    });

    it("never captures while the library covers the sidebar (#1392)", () => {
        const rest = { hidden: false, pageOver: false, libraryOpen: false, swiping: false, animating: false };
        expect(sidebarAtRest(rest)).toBe(true);
        expect(sidebarAtRest({ ...rest, libraryOpen: true })).toBe(false);
        expect(sidebarAtRest({ ...rest, pageOver: true })).toBe(false);
        expect(sidebarAtRest({ ...rest, swiping: true })).toBe(false);
    });
});

// Straight-alpha "source over", in 8-bit channels, as the compositor draws one layer over another.
function over(src: number[], dst: number[]): number[] {
    const as = src[3] / 255;
    const ad = dst[3] / 255;
    const a = as + ad * (1 - as);
    if (a <= 0) {
        return [0, 0, 0, 0];
    }
    const rgb = [0, 1, 2].map((c) => Math.round((((src[c] / 255) * as + (dst[c] / 255) * ad * (1 - as)) / a) * 255));
    return [...rgb, Math.round(a * 255)];
}

describe("the neighbour's sidebar without the window's material (#2407)", () => {
    // The frame's tint at a see-through look's alpha, and some of the sidebar's own pixels: text, a tile, nothing.
    const Material = [32, 30, 28, Math.round(0.72 * 255)];
    const Content = [
        [240, 238, 232, 255],
        [255, 255, 255, 23],
        [0, 0, 0, 0],
        [200, 90, 40, 180],
    ];

    it("gives back the content alone, which drawn over the same material is the pixel the view showed", () => {
        for (const c of Content) {
            const shown = over(c, Material);
            const pixels = new Uint8ClampedArray(shown);
            uncomposite(pixels, new Uint8ClampedArray(Material));
            const again = over(Array.from(pixels), Material);
            for (let ch = 0; ch < 4; ch++) {
                expect(Math.abs(again[ch] - shown[ch])).toBeLessThanOrEqual(2);
            }
        }
    });

    it("is why the incoming sidebar no longer comes in darker: the capture over the material counted it twice", () => {
        const shown = over(Content[2], Material);
        const twice = over(shown, Material);
        expect(twice[3]).toBeGreaterThan(shown[3]);
        const pixels = new Uint8ClampedArray(shown);
        uncomposite(pixels, new Uint8ClampedArray(Material));
        expect(over(Array.from(pixels), Material)).toEqual(shown);
    });

    it("on an opaque textured look, takes out the pixels that are the material and keeps the content's", () => {
        // Two pixels of an opaque frame with a grain: the empty sidebar (the material itself, give or take the rounding)
        // and a line of text over it.
        const material = new Uint8ClampedArray([40, 38, 36, 255, 52, 50, 47, 255]);
        const pixels = new Uint8ClampedArray([41, 37, 36, 255, 236, 234, 230, 255]);
        uncomposite(pixels, material);
        expect(Array.from(pixels)).toEqual([0, 0, 0, 0, 236, 234, 230, 255]);
    });

    it("handles a frame whose material mixes both, pixel by pixel", () => {
        const material = new Uint8ClampedArray([32, 30, 28, 179, 40, 38, 36, 255]);
        const empty = over([0, 0, 0, 0], [32, 30, 28, 179]);
        const pixels = new Uint8ClampedArray([...empty, 40, 38, 36, 255]);
        uncomposite(pixels, material);
        expect(pixels[3]).toBe(0);
        expect(pixels[7]).toBe(0);
    });

    it("finds the frame's corner where the capture, whose rectangle is rounded, has it", () => {
        expect(materialOffset({ left: 0, top: 0 }, { left: 8.4, top: 81.6 })).toEqual({ x: -8, y: -82 });
    });
});

// The straight pixel a premultiplied one stands for, the way an image encoder writes it.
function unpremultiplied(r: number, g: number, b: number, a: number): number[] {
    return a === 0 ? [0, 0, 0, 0] : [r, g, b].map((c) => Math.min(255, Math.round((c * 255) / a))).concat(a);
}

describe("the raw capture's pixels (#2843)", () => {
    it("puts red and blue where a canvas holds them, from either byte order", () => {
        // One opaque pixel: red 10, green 20, blue 30.
        const bgra = { width: 1, height: 1, order: "bgra" as const, data: new Uint8Array([30, 20, 10, 255]) };
        const rgba = { width: 1, height: 1, order: "rgba" as const, data: new Uint8Array([10, 20, 30, 255]) };
        expect(Array.from(straightPixels(bgra))).toEqual([10, 20, 30, 255]);
        expect(Array.from(straightPixels(rgba))).toEqual([10, 20, 30, 255]);
    });

    it("undoes the premultiplication of the see-through pixels, as the PNG the capture used to be encoded as did", () => {
        // Bytes from a real Electron capture's bitmap: B, G, R, A of a pixel at half alpha, and of nothing at all.
        const data = new Uint8Array([40, 20, 10, 128, 0, 0, 0, 0, 3, 2, 1, 255]);
        const pixels = straightPixels({ width: 3, height: 1, order: "bgra", data });
        expect(Array.from(pixels)).toEqual([...unpremultiplied(10, 20, 40, 128), 0, 0, 0, 0, 1, 2, 3, 255]);
        expect(Array.from(pixels.slice(0, 4))).toEqual([20, 40, 80, 128]);
    });

    it("never overflows a channel that is more than its alpha (a rounding of the compositor)", () => {
        const pixels = straightPixels({
            width: 1,
            height: 1,
            order: "bgra",
            data: new Uint8Array([200, 200, 200, 100]),
        });
        expect(Array.from(pixels)).toEqual([255, 255, 255, 100]);
    });

    it("keeps the size of the capture, one pixel for four bytes", () => {
        const data = new Uint8Array(4 * 6 * 5).fill(255);
        expect(straightPixels({ width: 6, height: 5, order: "bgra", data })).toHaveLength(data.length);
    });
});
