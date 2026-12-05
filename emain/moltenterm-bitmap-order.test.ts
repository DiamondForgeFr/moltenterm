// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { makeOrderProbe, orderOfProbePng, OrderProbePixel } from "./moltenterm-bitmap-order";

// The one-pixel PNG an Electron image made from OrderProbePixel encodes to, when its bitmap bytes are in this order.
function probePng(order: "bgra" | "rgba", alpha = 255): Buffer {
    const [a, b, c] = Array.from(OrderProbePixel);
    const png = new PNG({ width: 1, height: 1 });
    const [r, g, bl] = order === "bgra" ? [c, b, a] : [a, b, c];
    png.data = Buffer.from([r, g, bl, alpha]);
    return PNG.sync.write(png);
}

describe("the byte order of an Electron bitmap (#2843)", () => {
    it("is read from the PNG a one-pixel image of known bytes encodes to", () => {
        expect(orderOfProbePng(probePng("bgra"))).toBe("bgra");
        expect(orderOfProbePng(probePng("rgba"))).toBe("rgba");
    });

    it("is neither when the pixel is not the probe's", () => {
        const png = new PNG({ width: 1, height: 1 });
        png.data = Buffer.from([9, 2, 9, 255]);
        expect(orderOfProbePng(PNG.sync.write(png))).toBeNull();
        png.data = Buffer.from([3, 5, 1, 255]);
        expect(orderOfProbePng(PNG.sync.write(png))).toBeNull();
    });

    it("is none for bytes that are no PNG, rather than a guess", () => {
        expect(orderOfProbePng(Buffer.from("not a png at all"))).toBeNull();
        expect(orderOfProbePng(Buffer.alloc(0))).toBeNull();
        expect(orderOfProbePng(probePng("bgra").subarray(0, 40))).toBeNull();
    });

    it("asks Electron once and keeps the answer", () => {
        const calls: Buffer[] = [];
        const probe = makeOrderProbe((pixel) => {
            calls.push(pixel);
            return probePng("bgra");
        });
        expect(probe()).toBe("bgra");
        expect(probe()).toBe("bgra");
        expect(calls).toHaveLength(1);
        expect(Array.from(calls[0])).toEqual([1, 2, 3, 255]);
    });

    it("asks again at the next capture when it could not tell", () => {
        let answers = [Buffer.from("broken"), probePng("rgba")];
        const probe = makeOrderProbe(() => answers.shift());
        expect(probe()).toBeNull();
        expect(probe()).toBe("rgba");
        expect(probe()).toBe("rgba");
        answers = [];
    });

    it("is none when Electron throws", () => {
        const probe = makeOrderProbe(() => {
            throw new Error("not ready");
        });
        expect(probe()).toBeNull();
    });
});
