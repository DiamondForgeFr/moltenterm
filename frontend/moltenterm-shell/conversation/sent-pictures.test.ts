// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pictures of the messages this window sent (#3209): what they are known by, and how few are held.

import { afterEach, describe, expect, it } from "vitest";
import { forgetKept } from "./conversation-kept";
import { holdSentPicture, MaxSentPictureChars, MaxSentPictures, sentPicture } from "./sent-pictures";

const picture = (data: string) => ({ mime: "image/png", data });

afterEach(() => {
    forgetKept("a");
    forgetKept("b");
});

describe("the pictures of the messages this window sent", () => {
    it("are known by their terminal, their number and the time of their message", () => {
        expect(holdSentPicture("a", 1, 500, picture("first"))).toBe(true);
        expect(holdSentPicture("a", 1, 900, picture("again"))).toBe(true);
        expect(sentPicture("a", 1, 500).data).toBe("first");
        expect(sentPicture("a", 1, 900).data).toBe("again");
        for (const [block, n, at] of [
            ["a", 1, 501],
            ["a", 2, 500],
            ["b", 1, 500],
            ["a", 1, 0],
        ] as const) {
            expect(sentPicture(block, n, at)).toBeNull();
        }
    });

    it("are held for a message that is dated only, and never changed", () => {
        expect(holdSentPicture("a", 1, 0, picture("x"))).toBe(false);
        expect(holdSentPicture("a", 1, null, picture("x"))).toBe(false);
        expect(holdSentPicture("a", 1, 5, picture(""))).toBe(false);
        expect(holdSentPicture("a", 1, 5, picture("x"))).toBe(true);
        expect(holdSentPicture("a", 1, 5, picture("y"))).toBe(false);
        expect(sentPicture("a", 1, 5).data).toBe("x");
    });

    it("are bounded in number and in size, the oldest going first", () => {
        for (let n = 1; n <= MaxSentPictures + 2; n++) {
            holdSentPicture("a", n, 5, picture("x"));
        }
        expect([2, 3, MaxSentPictures + 2].map((n) => sentPicture("a", n, 5) != null)).toEqual([false, true, true]);
        const big = "x".repeat(MaxSentPictureChars / 2);
        holdSentPicture("b", 1, 5, picture(big));
        holdSentPicture("b", 2, 5, picture(big));
        expect([sentPicture("a", 5, 5), sentPicture("b", 1, 5)?.data.length]).toEqual([null, big.length]);
        holdSentPicture("b", 3, 5, picture(big));
        expect([1, 2, 3].map((n) => sentPicture("b", n, 5) != null)).toEqual([false, true, true]);
    });

    it("go with their terminal", () => {
        holdSentPicture("a", 1, 5, picture("x"));
        holdSentPicture("b", 1, 5, picture("y"));
        forgetKept("a");
        expect(sentPicture("a", 1, 5)).toBeNull();
        expect(sentPicture("b", 1, 5).data).toBe("y");
    });
});
