// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pixel stage of the sidebar snapshot (#2843), on a retina sidebar's capture (256 x 900 CSS pixels at 2x, so
// 512 x 1800 pixels, 3.7 MB): from Electron's raw bitmap to the straight pixels the material is taken out of. Run it
// with `npx vitest bench --run frontend/moltenterm-shell/sidebar/sidebar-snapshot.bench.ts`. The stage before it, what
// Electron main spends reading a capture back (toBitmap against toPNG), and the stage after it, the canvas that encodes
// the result, need Electron's own capture and a page, which vitest does not have: they were measured with a bare
// Electron and one window that never shows (the numbers and the method are in the pull request of #2843). Nothing here
// is asserted: a benchmark is read, never a test (AGENTS.md, "Load-proof tests").

import { bench, describe } from "vitest";
import { straightPixels, uncomposite } from "./sidebar-material";

const Width = 512;
const Height = 1800;

// A sidebar-like capture, premultiplied BGRA: a see-through material under rows of text-like bars, tiles and dots.
function sidebarBitmap(): CapturedBitmap {
    let seed = 2843;
    const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    const data = new Uint8Array(Width * Height * 4);
    const put = (x: number, y: number, r: number, g: number, b: number, a: number) => {
        const i = (y * Width + x) * 4;
        const k = a / 255;
        data[i] = Math.round(b * k);
        data[i + 1] = Math.round(g * k);
        data[i + 2] = Math.round(r * k);
        data[i + 3] = a;
    };
    for (let y = 0; y < Height; y++) {
        for (let x = 0; x < Width; x++) {
            put(x, y, 32, 30, 28, 184);
        }
    }
    for (let y = 40; y + 56 < Height; y += 38) {
        const tone = 150 + Math.floor(rand() * 90);
        const len = 120 + Math.floor(rand() * 260);
        for (let yy = y + 8; yy < y + 20; yy++) {
            for (let xx = 40; xx < 40 + len && xx < Width - 16; xx++) {
                if (rand() < 0.62) {
                    put(xx, yy, tone, tone, tone, 255);
                }
            }
        }
    }
    return { width: Width, height: Height, order: "bgra", data };
}

const bitmap = sidebarBitmap();
const material = new Uint8ClampedArray(Width * Height * 4);
for (let i = 0; i < material.length; i += 4) {
    material[i] = 32;
    material[i + 1] = 30;
    material[i + 2] = 28;
    material[i + 3] = 184;
}

describe("the sidebar snapshot's pixel stage, 512 x 1800", () => {
    bench("raw bitmap to straight pixels (straightPixels)", () => {
        straightPixels(bitmap);
    });

    bench("the window's material taken out (uncomposite)", () => {
        uncomposite(straightPixels(bitmap), material);
    });
});
