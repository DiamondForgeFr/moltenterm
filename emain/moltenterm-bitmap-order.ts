// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The byte order of the bitmaps Electron hands out (#2843). `NativeImage.toBitmap()` answers the platform's native
// 32-bit order, which Electron's documentation leaves open ("platform-dependent"). The sidebar snapshot sends those raw
// bytes to the page, which must put red and blue where they belong, so the order is read once from Electron itself: a
// one-pixel image of known bytes is written to a PNG, which has a fixed order, and the pixel is read back from it.

import { inflateSync } from "node:zlib";

export type BitmapOrder = "bgra" | "rgba";

// Bytes 1, 2, 3 and an opaque alpha: whichever of the first and the third comes out red is the order.
export const OrderProbePixel = Buffer.from([1, 2, 3, 255]);

const PngSignatureBytes = 8;
const PngChunkOverheadBytes = 12;

// The red, green and blue of a one-pixel PNG. A single pixel has no left and no upper neighbour, so every row filter
// leaves its bytes as they are.
function probeChannels(png: Buffer): number[] {
    const idat: Buffer[] = [];
    let offset = PngSignatureBytes;
    while (offset + PngChunkOverheadBytes <= png.length) {
        const length = png.readUInt32BE(offset);
        const type = png.toString("latin1", offset + 4, offset + 8);
        if (offset + PngChunkOverheadBytes + length > png.length) {
            return null;
        }
        if (type === "IDAT") {
            idat.push(png.subarray(offset + 8, offset + 8 + length));
        }
        offset += PngChunkOverheadBytes + length;
    }
    if (idat.length === 0) {
        return null;
    }
    const row = inflateSync(Buffer.concat(idat));
    return row.length >= 4 ? [row[1], row[2], row[3]] : null;
}

// The order the one-pixel PNG of OrderProbePixel shows, null when it shows neither (then nothing is guessed).
export function orderOfProbePng(png: Buffer): BitmapOrder {
    try {
        const channels = probeChannels(png);
        if (channels == null || channels[1] !== 2) {
            return null;
        }
        if (channels[0] === 3 && channels[2] === 1) {
            return "bgra";
        }
        if (channels[0] === 1 && channels[2] === 3) {
            return "rgba";
        }
        return null;
    } catch {
        return null;
    }
}

// The probe, run once: `pngOf` writes OrderProbePixel as a one-pixel bitmap image and encodes it. An answer is kept; a
// failed probe is tried again at the next capture.
export function makeOrderProbe(pngOf: (pixel: Buffer) => Buffer): () => BitmapOrder {
    let known: BitmapOrder = null;
    return () => {
        if (known != null) {
            return known;
        }
        try {
            known = orderOfProbePng(pngOf(OrderProbePixel));
        } catch {
            known = null;
        }
        return known;
    };
}
