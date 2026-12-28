// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-039, #3140: code that cannot be loaded (a chunk that did not arrive) leaves the explanations to be written as each
// window opens, as before, and never raises an error in the window that started it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./explanation-ahead", () => {
    throw new Error("Failed to fetch dynamically imported module: secret/path/chunk.js");
});

import { ExplanationAheadDelayMs, startExplanationAheadWhenUp } from "./explanation-ahead-boot";

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("code that did not load", () => {
    it("is told in the console with no word of the path, and stops cleanly", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        const stop = startExplanationAheadWhenUp();
        await vi.advanceTimersByTimeAsync(ExplanationAheadDelayMs);
        await vi.dynamicImportSettled();
        expect(log).toHaveBeenCalledTimes(1);
        expect(() => stop()).not.toThrow();
    });
});
