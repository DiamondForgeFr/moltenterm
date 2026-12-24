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
        expect(cardKeyIntent({ key: "&", code: "Digit1", inWords: true })).toEqual({ kind: "none" });
    });

    // French AZERTY: the number row writes "&", "é", '"', "'", "(", "-", "è", "_", "ç" and its digits need Shift. The physical key
    // is what the developer means, without Shift; with Shift the text is the digit.
    it("picks by the number row's physical key when the layout writes a symbol there", () => {
        const symbols = ["&", "é", '"', "'", "(", "-", "è", "_", "ç"];
        symbols.forEach((key, place) => {
            expect(cardKeyIntent({ key, code: `Digit${place + 1}`, inWords: false })).toEqual({ kind: "place", place });
        });
    });

    it("picks a digit typed with Shift on a layout whose number row needs it", () => {
        for (let n = 1; n <= 9; n++) {
            expect(cardKeyIntent({ key: String(n), code: `Digit${n}`, shiftKey: true, inWords: false })).toEqual({
                kind: "place",
                place: n - 1,
            });
        }
    });

    it("does not take the symbol of Shift and a digit key where the layout's own digits are unshifted", () => {
        for (const [key, n] of [
            ["!", 1],
            ["@", 2],
            ["#", 3],
            ["(", 9],
        ] as const) {
            expect(cardKeyIntent({ key, code: `Digit${n}`, shiftKey: true, inWords: false })).toEqual({ kind: "none" });
        }
    });

    it("picks by the keypad's digit, and not by a keypad key that is not a digit (NumLock off)", () => {
        expect(cardKeyIntent({ key: "3", code: "Numpad3", inWords: false })).toEqual({ kind: "place", place: 2 });
        for (const [key, n] of [
            ["End", 1],
            ["ArrowDown", 2],
            ["PageDown", 3],
            ["Home", 7],
        ] as const) {
            expect(cardKeyIntent({ key, code: `Numpad${n}`, inWords: false })).toEqual({ kind: "none" });
        }
    });

    it("keeps 0 and the keys of no number out of the choices, whatever their physical key", () => {
        expect(cardKeyIntent({ key: "à", code: "Digit0", inWords: false })).toEqual({ kind: "none" });
        expect(cardKeyIntent({ key: "0", code: "Digit0", inWords: false })).toEqual({ kind: "none" });
        expect(cardKeyIntent({ key: "a", code: "KeyA", inWords: false })).toEqual({ kind: "none" });
        expect(cardKeyIntent({ key: "Enter", code: "Enter", inWords: false })).toEqual({ kind: "none" });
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
        expect(cardKeyIntent({ key: "&", code: "Digit1", inWords: false, metaKey: true })).toEqual({ kind: "none" });
        expect(cardKeyIntent({ key: "&", code: "Digit1", inWords: false, ctrlKey: true })).toEqual({ kind: "none" });
        expect(cardKeyIntent({ key: "&", code: "Digit1", inWords: false, altKey: true })).toEqual({ kind: "none" });
        expect(cardKeyIntent({ key: "&", code: "Digit1", inWords: false, isComposing: true })).toEqual({
            kind: "none",
        });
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
