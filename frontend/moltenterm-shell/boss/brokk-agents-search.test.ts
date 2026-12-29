// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { fold, highlight, matches } from "./brokk-agents-search";

describe("the Agents panel's search reads letters, not accents or case", () => {
    it("finds a first name whatever the accent and the case", () => {
        expect(matches("Inès", "ines")).toBe(true);
        expect(matches("Billing", "BIL")).toBe(true);
        expect(matches("Zoë Ménard", "menard")).toBe(true);
        expect(matches("Inès", "inés")).toBe(true);
    });

    it("finds nothing for an empty search, and nothing that is not there", () => {
        expect(matches("Inès", "")).toBe(false);
        expect(matches("Inès", "   ")).toBe(false);
        expect(matches("Inès", "gemini")).toBe(false);
    });

    it("folds a decomposed letter like its composed form", () => {
        expect(fold("é")).toBe("e");
        expect(fold("é")).toBe("e");
        expect(matches("café", "café")).toBe(true);
    });
});

describe("highlight", () => {
    const text = (pieces: ReturnType<typeof highlight>) => pieces.map((p) => `${p.hit ? "*" : ""}${p.text}`).join("|");

    it("marks the found words in the text as it is written", () => {
        expect(text(highlight("Inès Ménard", "ines"))).toBe("*Inès| Ménard");
        expect(text(highlight("Billing", "ill"))).toBe("B|*ill|ing");
    });

    it("marks every occurrence", () => {
        expect(text(highlight("banana", "an"))).toBe("b|*an|*an|a");
    });

    it("never cuts a letter from its accent", () => {
        expect(text(highlight("café noir", "cafe"))).toBe("*café| noir");
        expect(text(highlight("Zoë", "zoe"))).toBe("*Zoë");
    });

    it("returns the text whole when nothing is searched or found", () => {
        expect(highlight("Inès", "")).toEqual([{ text: "Inès", hit: false }]);
        expect(highlight("Inès", "xyz")).toEqual([{ text: "Inès", hit: false }]);
        expect(highlight("", "ines")).toEqual([{ text: "", hit: false }]);
    });
});
