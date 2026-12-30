// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The marks of the images and of the agents in the text being written (FR-CONV-003, #3159, #842): one character each, which stays
// at its place in the draft, in what wavesrv is given and in what another application is given, and which the keyboard passes,
// picks and deletes as it does a letter. And the blank that carries them: the font file, the copy of the text over the field and
// the field agree on its width, which no unit run can measure on a screen.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";
import {
    AgentMarkChrome,
    AgentMarkMin,
    agentMarkOf,
    AgentMarkSlots,
    agentMarksOf,
    AgentMarkStep,
    AgentMarkWidths,
    blankMarks,
    endsOnAgent,
    FirstAgentMark,
    FirstMark,
    imageMarksOf,
    ImageSlot,
    isAgentMark,
    isImageMark,
    isMark,
    keepMarks,
    markAfter,
    markBefore,
    MarkCount,
    markKeyIntent,
    MarkLength,
    markOf,
    marksOf,
    marksToInsert,
    partsOf,
    placeOfMark,
    textToCopy,
    textToSend,
    withoutMarks,
    wordsSent,
    type PickedMark,
} from "./composer-marks";

const A = markOf(0);
const B = markOf(1);

describe("a mark in a text", () => {
    it("is one character of its own, told from every other one", () => {
        expect(Array.from(A)).toHaveLength(1);
        expect(A).toHaveLength(MarkLength);
        expect(A).not.toBe(B);
        expect(isMark(A)).toBe(true);
        expect(isMark(markOf(MarkCount - 1))).toBe(true);
        for (const other of ["", "a", ImageSlot, "\u{1F600}", "\u{F0000}", A + "a", A + B]) {
            expect(isMark(other), JSON.stringify(other)).toBe(false);
        }
        expect(isMark(undefined)).toBe(false);
        // Long messages come back to the first characters, which the images sent long ago have left.
        expect(markOf(MarkCount)).toBe(A);
    });

    it("cuts the text in words and marks, in their order", () => {
        expect(partsOf(`Look ${A}, then ${B}`)).toEqual([
            { text: "Look " },
            { mark: A },
            { text: ", then " },
            { mark: B },
        ]);
        expect(partsOf(`${A}${B}`)).toEqual([{ mark: A }, { mark: B }]);
        expect(partsOf("words")).toEqual([{ text: "words" }]);
        expect(partsOf("")).toEqual([]);
        expect(marksOf(`${B} and ${A}`)).toEqual([B, A]);
        expect(marksOf("none")).toEqual([]);
    });

    it("goes when nothing stands for it, or when it is there twice", () => {
        expect(keepMarks(`${A} ${B} ${A}`, (mark) => mark === A)).toBe(`${A}  `);
        expect(keepMarks(`${A}${B}`, () => true)).toBe(`${A}${B}`);
        expect(withoutMarks(`Look ${A} here`)).toBe("Look  here");
    });

    it("keeps every place of the text when it is read as a blank", () => {
        const text = `a ${A}@src`;
        expect(blankMarks(text)).toHaveLength(text.length);
        expect(blankMarks(text).indexOf("@")).toBe(text.indexOf("@"));
    });

    it("is one slot in what wavesrv is given, and a slot the writer pasted is not an image", () => {
        expect(textToSend(`Look ${A} and ${B}.`)).toBe(`Look ${ImageSlot} and ${ImageSlot}.`);
        expect(textToSend(`From a page${ImageSlot} ${A}`)).toBe(`From a page ${ImageSlot}`);
        expect(wordsSent(textToSend(`From${ImageSlot} a page ${A}`))).toBe("From a page ");
    });

    it("reads as words in another application", () => {
        expect(textToCopy(`Look ${A} and ${B}`, (mark) => (mark === A ? "[Image 1]" : "[Image 2]"))).toBe(
            "Look [Image 1] and [Image 2]"
        );
    });
});

const Zoe = agentMarkOf(30, 0);
const Marius = agentMarkOf(52, 0);
const names = (mark: string) => (mark === Zoe ? "@Zoé" : "@Marius");

describe("the mark of an agent", () => {
    it("is one character, told from an image's, and from another agent's of the same width", () => {
        expect(Array.from(Zoe)).toHaveLength(1);
        expect(Zoe).toHaveLength(MarkLength);
        expect([isMark(Zoe), isAgentMark(Zoe), isImageMark(Zoe)]).toEqual([true, true, false]);
        expect([isMark(A), isAgentMark(A), isImageMark(A)]).toEqual([true, false, true]);
        expect(isAgentMark(String.fromCodePoint(FirstAgentMark + AgentMarkWidths * AgentMarkSlots))).toBe(false);
        expect(agentMarkOf(30, 1)).not.toBe(Zoe);
        const text = `${A} ask ${Zoe} and ${B} to ${Marius}`;
        expect(marksOf(text)).toEqual([A, Zoe, B, Marius]);
        expect(imageMarksOf(text)).toEqual([A, B]);
        expect(agentMarksOf(text)).toEqual([Zoe, Marius]);
        expect(blankMarks(text)).toHaveLength(text.length);
    });

    it("is as wide as the name asks for, and as wide as a mark can be for a longer one", () => {
        const widthOf = (mark: string) =>
            AgentMarkMin + AgentMarkStep * ((mark.codePointAt(0) - FirstAgentMark) % AgentMarkWidths);
        for (const label of [0, 14, 15.5, 16, 40.2, 171, 172.9, 173]) {
            const spare = widthOf(agentMarkOf(label, 3)) - (label + AgentMarkChrome);
            expect(spare, `${label}`).toBeGreaterThanOrEqual(0);
            expect(spare < AgentMarkStep || label + AgentMarkChrome < AgentMarkMin, `${label}`).toBe(true);
        }
        expect(widthOf(agentMarkOf(900, 3))).toBe(AgentMarkMin + AgentMarkStep * (AgentMarkWidths - 1));
    });

    it("may be in a message as often as the writer names the agent, unlike an image", () => {
        expect(keepMarks(`${Zoe} ${A} ${Zoe} ${A}`, () => true)).toBe(`${Zoe} ${A} ${Zoe} `);
        expect(keepMarks(`${Zoe} ${Marius}`, (mark) => mark === Zoe)).toBe(`${Zoe} `);
    });

    it("is the agent's name in what wavesrv and another application are given", () => {
        expect(textToSend(`Ask ${Zoe}, then ${Marius}: ${A}`, names)).toBe(`Ask @Zoé, then @Marius: ${ImageSlot}`);
        expect(textToCopy(`${Zoe} and ${A}`, (mark) => (mark === A ? "[Image 1]" : names(mark)))).toBe(
            "@Zoé and [Image 1]"
        );
    });

    it("is parted from what it touches, which would read as more of the name", () => {
        expect(textToSend(`${Zoe}${Marius}`, names)).toBe("@Zoé @Marius");
        expect(textToSend(`avec${Zoe}et ${A}${Zoe}${B}`, names)).toBe(`avec @Zoé et ${ImageSlot} @Zoé ${ImageSlot}`);
        // What ends a name in words too stays where it is.
        expect(textToSend(`(${Zoe}), ${Zoe}.\n${Zoe}?`, names)).toBe("(@Zoé), @Zoé.\n@Zoé?");
    });

    it("tells whether it ends the message, whatever punctuation follows it", () => {
        for (const text of [Zoe, `Ask ${Zoe}`, `Ask ${Zoe} \n`, `Ask ${Zoe}.`, `${Zoe} or ${Zoe}`]) {
            expect(endsOnAgent(text), JSON.stringify(text)).toBe(true);
        }
        for (const text of ["", "Ask", A, `Ask ${Zoe} now`, `${Zoe} ${A}`, `${Zoe} or ${Zoe} now`]) {
            expect(endsOnAgent(text), JSON.stringify(text)).toBe(false);
        }
    });

    it("leaves Enter to the field when the arrows stopped on it: an agent has nothing to open", () => {
        const picked: PickedMark = { mark: Zoe, from: 1, to: 3, back: 3 };
        const onMark = { start: 1, end: 3 };
        expect(markKeyIntent({ key: "ArrowLeft" }, `a${Zoe}b`, { start: 3, end: 3 }, null)).toEqual({
            kind: "pick",
            picked,
        });
        expect(markKeyIntent({ key: "Enter" }, `a${Zoe}b`, onMark, picked)).toEqual({ kind: "leave", pos: 3 });
        expect(markKeyIntent({ key: "Backspace" }, `a${Zoe}b`, onMark, picked)).toEqual({ kind: "none" });
    });
});

describe("the places beside a mark", () => {
    const text = `a${A}b`;

    it("are found on both of its sides, and nowhere else", () => {
        expect(markAfter(text, 1)).toEqual({ mark: A, from: 1, to: 3 });
        expect(markBefore(text, 3)).toEqual({ mark: A, from: 1, to: 3 });
        expect(markAfter(text, 0)).toBeNull();
        expect(markBefore(text, 1)).toBeNull();
        expect(markBefore(text, 0)).toBeNull();
        expect(markAfter(text, text.length)).toBeNull();
    });

    it("give a space after what goes in, unless one is there", () => {
        expect(marksToInsert([A], "")).toBe(`${A} `);
        expect(marksToInsert([A, B], "words")).toBe(`${A} ${B} `);
        expect(marksToInsert([A], " words")).toBe(A);
        expect(marksToInsert([A], "\nwords")).toBe(A);
        expect(marksToInsert([], "words")).toBe("");
    });

    it("take the space along when the image could not be kept", () => {
        expect(placeOfMark(`Look ${A} here`, A)).toEqual({ mark: A, from: 5, to: 8 });
        expect(placeOfMark(`Look ${A}.`, A)).toEqual({ mark: A, from: 5, to: 7 });
        expect(placeOfMark("Look", A)).toBeNull();
    });
});

describe("the keyboard beside a mark", () => {
    const text = `a${A}b`;
    const at = (pos: number) => ({ start: pos, end: pos });
    const picked: PickedMark = { mark: A, from: 1, to: 3, back: 3 };
    const onMark = { start: 1, end: 3 };

    it("stops on it with an arrow, from both sides, and passes it with the next one", () => {
        expect(markKeyIntent({ key: "ArrowLeft" }, text, at(3), null)).toEqual({ kind: "pick", picked });
        expect(markKeyIntent({ key: "ArrowRight" }, text, at(1), null)).toEqual({
            kind: "pick",
            picked: { ...picked, back: 1 },
        });
        expect(markKeyIntent({ key: "ArrowLeft" }, text, onMark, picked)).toEqual({ kind: "none" });
        expect(markKeyIntent({ key: "ArrowRight" }, text, onMark, picked)).toEqual({ kind: "none" });
    });

    it("leaves the field its own keys: another place, a selection, a word jump, a selection by the keyboard", () => {
        expect(markKeyIntent({ key: "ArrowLeft" }, text, at(1), null)).toEqual({ kind: "none" });
        expect(markKeyIntent({ key: "ArrowLeft" }, text, { start: 1, end: 4 }, null)).toEqual({ kind: "none" });
        expect(markKeyIntent({ key: "Backspace" }, text, at(3), null)).toEqual({ kind: "none" });
        for (const modifier of ["shiftKey", "altKey", "ctrlKey", "metaKey"]) {
            expect(markKeyIntent({ key: "ArrowLeft", [modifier]: true }, text, at(3), null), modifier).toEqual({
                kind: "none",
            });
        }
    });

    it("never replaces a picked mark by what is typed: the caret goes back beside it first", () => {
        const leave = { kind: "leave", pos: 3 };
        for (const e of [
            { key: "x" },
            { key: " " },
            { key: "é" },
            { key: "Dead" },
            { key: "Process", keyCode: 229 },
            { key: "a", isComposing: true },
            { key: "Enter", shiftKey: true },
            { key: "Enter", altKey: true },
            { key: "Enter", isComposing: true },
        ]) {
            expect(markKeyIntent(e, text, onMark, picked), JSON.stringify(e)).toEqual(leave);
        }
        // A delete takes it, and a shortcut is the field's.
        for (const e of [
            { key: "Backspace" },
            { key: "Delete" },
            { key: "c", metaKey: true },
            { key: "x", ctrlKey: true },
        ]) {
            expect(markKeyIntent(e, text, onMark, picked), JSON.stringify(e)).toEqual({ kind: "none" });
        }
    });

    it("opens the picked mark with Enter, whatever else sends, and only that one", () => {
        for (const e of [{ key: "Enter" }, { key: "Enter", metaKey: true }, { key: "Enter", ctrlKey: true }]) {
            expect(markKeyIntent(e, text, onMark, picked), JSON.stringify(e)).toEqual({ kind: "open", mark: A });
        }
        // The caret beside a mark, or a mark the pointer selected: Enter is the field's.
        expect(markKeyIntent({ key: "Enter" }, text, at(3), null)).toEqual({ kind: "none" });
        expect(markKeyIntent({ key: "Enter" }, text, onMark, null)).toEqual({ kind: "none" });
        expect(markKeyIntent({ key: "Enter" }, text, at(3), picked)).toEqual({ kind: "none" });
    });

    it("lets a composition go on beside a mark", () => {
        expect(markKeyIntent({ key: "ArrowLeft", isComposing: true }, text, at(3), null)).toEqual({ kind: "none" });
        expect(markKeyIntent({ key: "ArrowLeft", keyCode: 229 }, text, at(3), null)).toEqual({ kind: "none" });
    });

    it("takes a mark the pointer selected as any selection: typing replaces it, as it replaces a word", () => {
        expect(markKeyIntent({ key: "x" }, text, onMark, null)).toEqual({ kind: "none" });
    });
});

// The font and the stylesheets are read while the file is collected: collection has no timeout (#2274).
const Here = resolve(__dirname);
const Font = readFileSync(join(Here, "composer-mark.ttf"));
const Tables = Object.fromEntries(
    Array.from({ length: Font.readUInt16BE(4) }, (_, i) => {
        const at = 12 + 16 * i;
        return [Font.toString("ascii", at, at + 4), Font.readUInt32BE(at + 8)];
    })
);
const unitsPerEm = Font.readUInt16BE(Tables.head + 18);

function glyphOf(code: number): number {
    const table = Tables.cmap + Font.readUInt32BE(Tables.cmap + 8);
    const groups = Font.readUInt32BE(table + 12);
    for (let i = 0; i < groups; i++) {
        const [first, last, glyph] = [0, 4, 8].map((n) => Font.readUInt32BE(table + 16 + 12 * i + n));
        if (code >= first && code <= last) {
            return glyph + (code - first);
        }
    }
    return 0;
}

function advanceOf(glyph: number): number {
    const metrics = Font.readUInt16BE(Tables.hhea + 34);
    return Font.readUInt16BE(Tables.hmtx + 4 * Math.min(glyph, metrics - 1));
}

const Sheet = postcss.parse(readFileSync(join(Here, "composer.css"), "utf8"));
const MarkSheet = postcss.parse(readFileSync(join(Here, "agent-mark.css"), "utf8"));
function valueIn(sheets: postcss.Root[], selector: string, prop: string): string {
    const found: string[] = [];
    for (const sheet of sheets) {
        sheet.walkRules((rule) => {
            if (rule.selectors.includes(selector)) {
                rule.walkDecls(prop, (decl) => {
                    found.push(decl.value);
                });
            }
        });
    }
    return found.join(" / ");
}
const valueOf = (selector: string, prop: string) => valueIn([Sheet], selector, prop);
const AgentSheet = (selector: string, prop: string) => valueIn([Sheet, MarkSheet], selector, prop);
const Faces: Record<string, string>[] = [];
Sheet.walkAtRules("font-face", (rule) => {
    Faces.push(Object.fromEntries((rule.nodes ?? []).flatMap((n) => (n.type === "decl" ? [[n.prop, n.value]] : []))));
});
const Tokens = readFileSync(resolve(Here, "../../tokens.css"), "utf8");

describe("the blank that carries a mark", () => {
    it("is as wide as the drawing that stands over it, for each of the marks", () => {
        const fontSize = Number(/--mt-text-15:\s*(\d+)px/.exec(Tokens)?.[1]);
        expect(valueOf(".mt-composer-field", "font-size")).toBe("var(--mt-text-15)");
        const drawn = parseFloat(valueOf(".mt-composer-slot > .mt-image-mark", "width"));
        const beside = parseFloat(valueOf(".mt-composer-slot > .mt-image-mark", "left"));
        for (const code of [FirstMark, FirstMark + 1, FirstMark + MarkCount - 1]) {
            expect(glyphOf(code), code.toString(16)).toBeGreaterThan(0);
            expect((advanceOf(glyphOf(code)) / unitsPerEm) * fontSize).toBe(drawn + 2 * beside);
        }
        expect(glyphOf(FirstMark - 1)).toBe(0);
    });

    it("is as wide as an agent's mark says, for each of its characters", () => {
        const fontSize = Number(/--mt-text-15:\s*(\d+)px/.exec(Tokens)?.[1]);
        const wrong = Array.from({ length: AgentMarkWidths * AgentMarkSlots }, (_, i) => i).filter((i) => {
            const width = AgentMarkMin + AgentMarkStep * (i % AgentMarkWidths);
            const glyph = glyphOf(FirstAgentMark + i);
            return glyph === 0 || advanceOf(glyph) * fontSize !== width * unitsPerEm;
        });
        expect(wrong).toEqual([]);
        expect(glyphOf(FirstAgentMark + AgentMarkWidths * AgentMarkSlots)).toBe(0);
        expect(FirstAgentMark).toBe(FirstMark + MarkCount);
    });

    it("leaves an agent's name the room it was measured for", () => {
        const px = (selector: string, prop: string) =>
            AgentSheet(selector, prop)
                .split(" ")
                .map((value) => parseFloat(value));
        const [, right, , left] = px(".mt-agent-mark", "padding");
        const beside = ["left", "right"].map((side) => px(".mt-composer-slot > .mt-agent-mark", side)[0]);
        const chrome =
            left +
            right +
            px(".mt-agent-mark", "gap")[0] +
            px(".mt-agent-mark-tile", "width")[0] +
            beside[0] +
            beside[1];
        expect(chrome).toBe(AgentMarkChrome);
        // The probe that measures the name has the class that draws it, and nothing else sets its font.
        for (const prop of ["font-family", "font-size", "font-weight", "letter-spacing"]) {
            expect(AgentSheet(".mt-agent-mark-label", prop), prop).not.toBe("");
        }
    });

    it("is drawn by that font alone, which is held back rather than replaced while it loads", () => {
        expect(Faces).toHaveLength(1);
        const last = (FirstAgentMark + AgentMarkWidths * AgentMarkSlots - 1).toString(16).toUpperCase();
        expect(Faces[0]["unicode-range"]).toBe(`U+${FirstMark.toString(16).toUpperCase()}-${last}`);
        expect(Faces[0]["font-display"]).toBe("block");
        expect(valueOf(".mt-composer-field", "font-family")).toMatch(/^"mt-mark", /);
    });

    it("stands at the same place in the field and in what lies over it: one cell, one font, one way to break a line", () => {
        for (const prop of ["font-size", "font-weight", "line-height", "letter-spacing", "white-space", "padding"]) {
            const field = valueOf(".mt-composer-field", prop);
            expect(field, prop).not.toBe("");
            expect(valueOf(".mt-composer-marks", prop), prop).toBe(field);
        }
        expect(valueOf(".mt-composer-field", "grid-area")).toBe("1 / 1");
        expect(valueOf(".mt-composer-marks", "grid-area")).toBe("1 / 1");
        // Both scroll with the box around them, never on their own.
        expect(valueOf(".mt-composer-text", "overflow-y")).toBe("auto");
        expect(valueOf(".mt-composer-field", "overflow")).toBe("hidden");
    });
});
