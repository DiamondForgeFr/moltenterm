// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a row of the Integration panel says of its ticket and its agent, and what stays out of the app's first JavaScript
// (NFR-PERF-003): the explanation's model, which holds the words and the place, loads with its window.

import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { panelOf } from "./review-explanation-panel";

const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

// Read while the file is collected: a scan of a folder is not a test's to pay for on a loaded computer.
const ReviewsDir = new URL("../reviews/", import.meta.url);
const Sources = readdirSync(ReviewsDir)
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => ({ file: f, text: readFileSync(new URL(f, ReviewsDir), "utf8") }));

describe("what a row of the Integration panel says of the ticket and the agent", () => {
    it("carries the ticket's words and the agent that signed the PR, last agent first", () => {
        expect(
            panelOf({
                ticket: 414,
                tickettitle: "PDF logo",
                ticketurl: "https://x/414",
                ticketcloses: "no",
                agents: [{ firstname: "" }, { firstname: "Augustin" }, { firstname: "Marion" }],
            })
        ).toEqual({
            agent: "Augustin",
            ticket: { number: 414, title: "PDF logo", url: "https://x/414", closes: false },
        });
    });

    it("keeps the doubt when the panel did not read whether the PR closes the ticket", () => {
        expect(panelOf({ ticket: 414 }).ticket?.closes).toBeUndefined();
        expect(panelOf({ ticket: 414, ticketcloses: "yes" }).ticket?.closes).toBe(true);
    });

    it("has no ticket for a PR with none, and none at all for no row", () => {
        expect(panelOf({ agents: [{ firstname: "Marion" }] })).toEqual({ agent: "Marion" });
        expect(panelOf({ ticket: 0 })).toEqual({ agent: "" });
        expect(panelOf(undefined)).toEqual({ agent: "" });
    });
});

describe("the place and the words of the explanation load with its window (NFR-PERF-003)", () => {
    const value = (file: string, module: string) =>
        new RegExp(`^import (?!type )[^;]*from "[^"]*${module}";`, "m").test(source(file));

    it("is read by the store of the panel through the panel's own module, not through the model", () => {
        const store = readFileSync(new URL("../reviews/reviews-store.ts", import.meta.url), "utf8");
        expect(store).toMatch(/import \{ panelOf \} from "\.\.\/review\/review-explanation-panel";/);
        expect(store).not.toMatch(/^import (?!type )[^;]*from "[^"]*review-explanation-model";/m);
        expect(store).not.toMatch(/^import (?!type )[^;]*from "[^"]*review-place-model";/m);
    });

    it("keeps the model's module out of the panel's own module", () => {
        expect(value("./review-explanation-panel.ts", "review-explanation-model")).toBe(false);
        expect(value("./review-explanation-panel.ts", "review-place-model")).toBe(false);
    });

    it("is imported, in the panel's folder, by the window that loads on demand and by nothing that loads at start", () => {
        const importers = Sources.filter((s) =>
            /^import (?!type )[^;]*from "[^"]*(review-explanation-model|review-place-model)";/m.test(s.text)
        ).map((s) => s.file);
        expect(importers).toEqual(["reviews-explanation-window.tsx"]);
    });
});
