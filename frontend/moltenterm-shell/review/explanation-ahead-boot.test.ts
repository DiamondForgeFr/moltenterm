// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The start of the explanations written ahead (FR-REV-039, #3140): once the window is up and never with the startup, and
// stopped for good by the one function it hands back.

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ started: 0, stopped: 0 }));

vi.mock("./explanation-ahead", () => ({
    startExplanationAhead: () => {
        h.started++;
        return () => {
            h.stopped++;
        };
    },
}));

import { ExplanationAheadDelayMs, startExplanationAheadWhenUp } from "./explanation-ahead-boot";

beforeEach(() => {
    h.started = 0;
    h.stopped = 0;
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("the start of the explanations written ahead", () => {
    it("waits for the window to be up before it loads anything", async () => {
        const stop = startExplanationAheadWhenUp();
        await vi.advanceTimersByTimeAsync(ExplanationAheadDelayMs - 1);
        expect(h.started).toBe(0);
        await vi.advanceTimersByTimeAsync(1);
        await vi.dynamicImportSettled();
        expect(h.started).toBe(1);
        stop();
        expect(h.stopped).toBe(1);
    });

    it("starts once, whatever happens after", async () => {
        const stop = startExplanationAheadWhenUp();
        await vi.advanceTimersByTimeAsync(ExplanationAheadDelayMs * 5);
        await vi.dynamicImportSettled();
        stop();
        stop();
        expect(h.started).toBe(1);
        expect(h.stopped).toBe(1);
    });

    // Whether or not the Integration panel is open, and whatever the switch of Brokk's face: the host is the one that
    // follows the projects of every workspace already (FR-BOSS-013), and the explanations hang on what it follows.
    it("is started by the host that is always there, in the effect that no switch conditions", () => {
        const host = fs.readFileSync(path.resolve(__dirname, "../boss/brokk-hub-host.tsx"), "utf8");
        expect(host).toContain("useEffect(() => startExplanationAheadWhenUp(), []);");
        expect(host).toContain("useEffect(() => followProjectReviews(), []);");
        expect(host).toContain("<BrokkHostLayer show={show} />");
    });

    it("never starts when it was stopped before the window was up", async () => {
        const stop = startExplanationAheadWhenUp();
        stop();
        await vi.advanceTimersByTimeAsync(ExplanationAheadDelayMs * 5);
        await vi.dynamicImportSettled();
        expect(h.started).toBe(0);
        expect(h.stopped).toBe(0);
    });
});
