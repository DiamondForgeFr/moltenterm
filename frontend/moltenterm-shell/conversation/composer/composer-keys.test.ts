// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a key does in the message field (FR-CONV-003, #3070).

import { describe, expect, it } from "vitest";
import { cardKeyIntent, keyIntent, wordsKeyIntent } from "./composer-keys";

describe("keyIntent", () => {
    it("sends with Enter", () => {
        expect(keyIntent({ key: "Enter" })).toBe("send");
        expect(keyIntent({ key: "Enter", ctrlKey: true })).toBe("send");
        expect(keyIntent({ key: "Enter", metaKey: true })).toBe("send");
    });

    it("starts a line with Shift+Enter, which the field does by itself", () => {
        expect(keyIntent({ key: "Enter", shiftKey: true })).toBe("none");
        expect(keyIntent({ key: "Enter", altKey: true })).toBe("none");
    });

    it("sends nothing for the Enter that belongs to an input method's composition", () => {
        expect(keyIntent({ key: "Enter", isComposing: true })).toBe("none");
        expect(keyIntent({ key: "Enter", keyCode: 229 })).toBe("none");
        expect(keyIntent({ key: "Enter", isComposing: false, keyCode: 13 })).toBe("send");
    });

    it("never stops the agent with Escape, and no other key sends", () => {
        expect(keyIntent({ key: "Escape" })).toBe("none");
        for (const key of ["a", " ", "Tab", "ArrowUp", "Backspace", "Delete", "c", "Control"]) {
            expect(keyIntent({ key })).toBe("none");
        }
    });
});

describe("cardKeyIntent", () => {
    it("declines the question with Escape, from the card and from the row of the developer's own words", () => {
        expect(cardKeyIntent({ key: "Escape", inWords: false })).toEqual({ kind: "decline" });
        expect(cardKeyIntent({ key: "Escape", inWords: true })).toEqual({ kind: "decline" });
    });

    it("picks the choice of a number from 1 to 9, as its place in the list", () => {
        expect(cardKeyIntent({ key: "1", inWords: false })).toEqual({ kind: "place", place: 0 });
        expect(cardKeyIntent({ key: "9", inWords: false })).toEqual({ kind: "place", place: 8 });
    });

    it("takes a digit typed in the row of the developer's own words as a digit", () => {
        expect(cardKeyIntent({ key: "2", inWords: true })).toEqual({ kind: "none" });
    });

    it("answers nothing for 0, a letter, Enter or Space, which the field and its controls keep for themselves", () => {
        for (const key of ["0", "a", "Enter", " ", "ArrowDown", "10", "Tab"]) {
            expect(cardKeyIntent({ key, inWords: false })).toEqual({ kind: "none" });
        }
    });

    it("leaves a key that belongs to a composition, or holds a modifier, to others", () => {
        expect(cardKeyIntent({ key: "1", inWords: false, isComposing: true })).toEqual({ kind: "none" });
        expect(cardKeyIntent({ key: "Escape", inWords: false, keyCode: 229 })).toEqual({ kind: "none" });
        expect(cardKeyIntent({ key: "1", inWords: false, metaKey: true })).toEqual({ kind: "none" });
        expect(cardKeyIntent({ key: "1", inWords: false, ctrlKey: true })).toEqual({ kind: "none" });
        expect(cardKeyIntent({ key: "Escape", inWords: false, altKey: true })).toEqual({ kind: "none" });
    });
});

describe("wordsKeyIntent", () => {
    it("ends the answer with Enter, and nothing else does", () => {
        expect(wordsKeyIntent({ key: "Enter" })).toBe("confirm");
        expect(wordsKeyIntent({ key: "Enter", shiftKey: true })).toBe("none");
        expect(wordsKeyIntent({ key: "Enter", isComposing: true })).toBe("none");
        expect(wordsKeyIntent({ key: "Enter", keyCode: 229 })).toBe("none");
        for (const key of ["a", "1", " ", "Escape", "Tab"]) {
            expect(wordsKeyIntent({ key })).toBe("none");
        }
    });
});
