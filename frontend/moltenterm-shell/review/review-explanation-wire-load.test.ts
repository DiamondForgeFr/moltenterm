// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-039: a client that cannot be loaded (a chunk that did not arrive) is a state the window can try again, never an
// error that stops a button.

import { describe, expect, it, vi } from "vitest";

vi.mock("./explanation-client", () => {
    throw new Error("Failed to fetch dynamically imported module: secret/path/chunk.js");
});

import type { ReviewPrInfo } from "./review-client";
import { WiredExplanationSource } from "./review-explanation-wire";

const Pr: ReviewPrInfo = { dir: "/p", repo: "o/r", number: 7, headref: "fix/7-x", baseref: "develop" };

describe("a client that did not load", () => {
    it("is a failed state that can be tried again, with no word of the error", async () => {
        const read = await WiredExplanationSource.read(Pr);
        expect(read).toEqual({ state: "failed", lang: "en", reason: "unavailable", retry: true });
        const asked = await WiredExplanationSource.ask(Pr, "fr");
        expect(asked).toEqual({ state: "failed", lang: "fr", reason: "unavailable", retry: true });
        expect(JSON.stringify([read, asked])).not.toContain("secret");
    });

    it("leaves the window with what it shows when its events cannot be followed", async () => {
        const listener = vi.fn();
        const stop = WiredExplanationSource.subscribe(Pr, listener);
        await WiredExplanationSource.read(Pr);
        stop();
        expect(listener).not.toHaveBeenCalled();
    });
});
