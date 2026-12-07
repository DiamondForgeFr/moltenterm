// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    captureSidebarBitmap,
    MaxBitmapBytes,
    MaxRectCssPx,
    validRect,
    type CapturableView,
    type CapturedImage,
} from "./moltenterm-sidebar-bitmap";

const Rect = { x: 8, y: 80, width: 256, height: 900 };

// An image that cannot be encoded: reading it back as a PNG, a JPEG or a data URL fails the test, as it would block main.
function image(width: number, height: number, bytes = width * height * 4): CapturedImage & Record<string, unknown> {
    const forbidden = (name: string) => () => {
        throw new Error(`${name} encodes on the main thread`);
    };
    return {
        isEmpty: () => width === 0 || height === 0,
        getSize: () => ({ width, height }),
        toBitmap: () => new Uint8Array(bytes).fill(9),
        toPNG: forbidden("toPNG"),
        toJPEG: forbidden("toJPEG"),
        toDataURL: forbidden("toDataURL"),
        resize: forbidden("resize"),
    };
}

function view(shown: boolean, img: CapturedImage, taken: unknown[] = []): CapturableView {
    return {
        getVisible: () => shown,
        webContents: {
            isDestroyed: () => false,
            capturePage: async (rect, opts) => {
                taken.push({ rect, opts });
                return img;
            },
        },
    };
}

describe("the sidebar snapshot's capture on main (#2843)", () => {
    it("hands out the raw pixels of the rectangle, without encoding anything", async () => {
        const taken: unknown[] = [];
        const bitmap = await captureSidebarBitmap(view(true, image(512, 1800), taken), Rect, () => "bgra");
        expect(taken).toEqual([{ rect: Rect, opts: { stayHidden: false } }]);
        expect(bitmap.width).toBe(512);
        expect(bitmap.height).toBe(1800);
        expect(bitmap.order).toBe("bgra");
        expect(bitmap.data).toHaveLength(512 * 1800 * 4);
        expect(bitmap.data[0]).toBe(9);
    });

    it("hands out the pixels of a hidden view too, painted for the capture without showing it to its page (#2438)", async () => {
        const taken: unknown[] = [];
        const bitmap = await captureSidebarBitmap(view(false, image(512, 1800), taken), Rect, () => "bgra");
        expect(taken).toEqual([{ rect: Rect, opts: { stayHidden: true } }]);
        expect(bitmap.width).toBe(512);
        expect(bitmap.data).toHaveLength(512 * 1800 * 4);
    });

    it("never captures a view that is gone", async () => {
        const gone = view(true, image(2, 2));
        gone.webContents.isDestroyed = () => true;
        expect(await captureSidebarBitmap(gone, Rect, () => "bgra")).toBeNull();
        expect(await captureSidebarBitmap(null, Rect, () => "bgra")).toBeNull();
    });

    it("hands out nothing when the byte order is not known, rather than red and blue swapped", async () => {
        const taken: unknown[] = [];
        expect(await captureSidebarBitmap(view(true, image(512, 1800), taken), Rect, () => null)).toBeNull();
        expect(taken).toEqual([]);
    });

    it("hands out nothing for an empty capture or one whose size does not match its bytes", async () => {
        expect(await captureSidebarBitmap(view(true, image(0, 0)), Rect, () => "bgra")).toBeNull();
        expect(await captureSidebarBitmap(view(true, image(512, 1800, 100)), Rect, () => "bgra")).toBeNull();
    });

    it("hands out nothing beyond what a page is sent in one answer", async () => {
        const side = Math.ceil(Math.sqrt(MaxBitmapBytes / 4)) + 1;
        expect(await captureSidebarBitmap(view(true, image(side, side)), Rect, () => "bgra")).toBeNull();
    });

    it("copies a view onto a larger buffer out before it is sent, since a message carries the whole buffer", async () => {
        // A Node Buffer, as Electron answers: one of a pool, whose own slice() is a view and not a copy.
        const pool = Buffer.alloc(64, 5);
        const shared = Buffer.from(pool.buffer, 16, 8);
        const img = image(2, 1);
        img.toBitmap = () => shared;
        const bitmap = await captureSidebarBitmap(view(true, img), { ...Rect, width: 2, height: 1 }, () => "rgba");
        expect(bitmap.data.buffer.byteLength).toBe(8);
        expect(bitmap.data.byteOffset).toBe(0);
        expect(Array.from(bitmap.data)).toEqual(Array.from(shared));
    });
});

describe("the rectangle the page asks for", () => {
    it("is a whole, positive size no larger than a screen can hold", () => {
        expect(validRect(Rect)).toBe(true);
        expect(validRect({ ...Rect, width: 0 })).toBe(false);
        expect(validRect({ ...Rect, height: -1 })).toBe(false);
        expect(validRect({ ...Rect, width: MaxRectCssPx + 1 })).toBe(false);
        expect(validRect({ ...Rect, x: 1.5 })).toBe(false);
        expect(validRect({ ...Rect, y: "80" })).toBe(false);
        expect(validRect(null)).toBe(false);
        expect(validRect(undefined)).toBe(false);
    });
});

describe("no encode on Electron main for the sidebar snapshot (#2843)", () => {
    const source = (file: string) => readFileSync(file, "utf8");
    // Comments may name what they say is not done; only code counts.
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

    it("never calls an encoder in the module that reads the capture back", () => {
        const text = code(source("emain/moltenterm-sidebar-bitmap.ts"));
        expect(text).not.toMatch(/\.(toPNG|toJPEG|toDataURL|resize)\s*\(/);
        expect(text).toMatch(/\.toBitmap\s*\(/);
    });

    it("answers the snapshot's request before the handler's own encoding path", () => {
        const text = code(source("emain/emain-ipc.ts"));
        const handler = text.indexOf('handleAppIpc("capture-screenshot"');
        const bitmapBranch = text.indexOf("opts?.bitmap === true", handler);
        const png = text.indexOf(".toPNG()", handler);
        const thumb = text.indexOf(".toJPEG(", handler);
        expect(handler).toBeGreaterThan(-1);
        expect(bitmapBranch).toBeGreaterThan(handler);
        expect(bitmapBranch).toBeLessThan(png);
        expect(bitmapBranch).toBeLessThan(thumb);
        const branch = text.slice(bitmapBranch, text.indexOf("}", bitmapBranch));
        expect(branch).toContain("return await captureSidebarBitmap(tabView, rect,");
        expect(branch).not.toMatch(/toPNG|toJPEG|toDataURL/);
    });

    it("is asked for by the page through the one preload call, which names the bitmap", () => {
        const preload = code(source("emain/preload.ts"));
        expect(preload).toMatch(
            /captureBitmap:\s*\(rect: Rectangle\) =>\s*ipcRenderer\.invoke\("capture-screenshot", rect, \{ bitmap: true \}\)/
        );
    });
});
