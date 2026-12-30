// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The marks in the text of a message being written (FR-CONV-003, #3159): an image is one character of the text, a private one
// that is its own, so that the field stays a plain text field. Typing, undo, a selection, an input method, a cut and a delete
// treat a mark as they treat a letter, and the draft that is kept, sent or given back is a string that holds the places of its
// images. The character is drawn as a blank as wide as a mark (composer-mark.ttf, scripts/moltenterm-mark-font.mjs) and the
// picture stands over it (composer-field.tsx). Pure: what a text holds, what a key does beside a mark, and the texts that
// leave the field.

// must match scripts/moltenterm-mark-font.mjs. The end of the last private plane: no icon font of a terminal goes there.
export const FirstMark = 0x10f000;
export const MarkCount = 256;

// What stands for an image in the text wavesrv is given, one per image, in their order. must match imageMark in
// pkg/molten/termupdate/conversationimages.go
export const ImageSlot = "\uFFFC";

const Marks = /[\u{10F000}-\u{10F0FF}]/gu;
const Slots = /\uFFFC/g;
// Every mark is outside the first plane: two units of a string.
export const MarkLength = 2;

export type MarkRange = { mark: string; from: number; to: number };

export type TextPart = { text: string } | { mark: string };

export function markOf(sequence: number): string {
    return String.fromCodePoint(FirstMark + (sequence % MarkCount));
}

export function isMark(ch: string): boolean {
    if (ch?.length !== MarkLength) {
        return false;
    }
    const code = ch?.codePointAt(0) ?? 0;
    return code >= FirstMark && code < FirstMark + MarkCount;
}

export function marksOf(text: string): string[] {
    return text.match(Marks) ?? [];
}

export function partsOf(text: string): TextPart[] {
    const parts: TextPart[] = [];
    let from = 0;
    for (const match of text.matchAll(Marks)) {
        if (match.index > from) {
            parts.push({ text: text.slice(from, match.index) });
        }
        parts.push({ mark: match[0] });
        from = match.index + MarkLength;
    }
    if (from < text.length) {
        parts.push({ text: text.slice(from) });
    }
    return parts;
}

// The text with only the marks that stand for something, once each: a mark that came from another field, or one whose image is
// gone, is a blank that means nothing.
export function keepMarks(text: string, known: (mark: string) => boolean): string {
    const seen = new Set<string>();
    return text.replace(Marks, (mark) => {
        if (seen.has(mark) || !known(mark)) {
            return "";
        }
        seen.add(mark);
        return mark;
    });
}

export function withoutMarks(text: string): string {
    return text.replace(Marks, "");
}

// The text with a space for each unit of a mark, so that every place in it stays the same: what the words beside a mark are
// read in.
export function blankMarks(text: string): string {
    return text.replace(Marks, (mark) => " ".repeat(mark.length));
}

// The text as wavesrv is given it. A slot the writer pasted from a document is not one of an image: it goes first.
export function textToSend(text: string): string {
    return text.replace(Slots, "").replace(Marks, ImageSlot);
}

// The words of a text that was sent (textToSend), its images out: what the session's record of it is compared with.
export function wordsSent(sent: string): string {
    return sent.replace(Slots, "");
}

// The text as another application is given it: a mark reads as words there, never as a blank.
export function textToCopy(text: string, words: (mark: string) => string): string {
    return text.replace(Marks, (mark) => words(mark));
}

export function markBefore(text: string, pos: number): MarkRange {
    const from = pos - MarkLength;
    const mark = from >= 0 ? text.slice(from, pos) : "";
    return isMark(mark) ? { mark, from, to: pos } : null;
}

export function markAfter(text: string, pos: number): MarkRange {
    const to = pos + MarkLength;
    const mark = text.slice(pos, to);
    return isMark(mark) ? { mark, from: pos, to } : null;
}

// What is typed where marks go in: a space after each, unless one follows already, so that the writer goes on with a word.
export function marksToInsert(marks: string[], after: string): string {
    return marks.length === 0 ? "" : marks.join(" ") + (/^\s/.test(after) ? "" : " ");
}

// Where a mark stands in the text, with the space that was typed after it: what goes when its image could not be kept.
export function placeOfMark(text: string, mark: string): MarkRange {
    const from = text.indexOf(mark);
    if (from < 0) {
        return null;
    }
    const to = from + MarkLength;
    return { mark, from, to: text[to] === " " ? to + 1 : to };
}

// A mark the arrows stopped on: it is the selection of the field, and `back` is where the caret came from.
export type PickedMark = MarkRange & { back: number };

// The selection of the field is still the mark the arrows stopped on.
export function isPickedMark(selection: { start: number; end: number }, picked: PickedMark): boolean {
    return picked != null && selection.start === picked.from && selection.end === picked.to;
}

export type MarkKeyFacts = {
    key: string;
    shiftKey?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
};

export type MarkKeyIntent =
    | { kind: "pick"; picked: PickedMark }
    | { kind: "leave"; pos: number }
    | { kind: "open"; mark: string }
    | { kind: "none" };

const NoIntent: MarkKeyIntent = { kind: "none" };
const ComposingKeyCode = 229;

// What a key does beside a mark, before the field does what it does with every key. An arrow stops on the mark (pick), and the
// next one passes it, which the field does by itself: it leaves a selection by the side of the arrow. Enter shows the image it
// stopped on full size, as a click does, and sends nothing. A key that writes leaves the mark first, since it would replace the
// selection, and so the image. A delete takes the selection, as it takes a letter.
export function markKeyIntent(
    e: MarkKeyFacts,
    text: string,
    selection: { start: number; end: number },
    picked: PickedMark
): MarkKeyIntent {
    const composing = e.isComposing === true || e.keyCode === ComposingKeyCode;
    if (isPickedMark(selection, picked)) {
        if (e.key === "Enter" && !composing && e.shiftKey !== true && e.altKey !== true) {
            return { kind: "open", mark: picked.mark };
        }
        const writes =
            composing ||
            e.key === "Dead" ||
            e.key === "Enter" ||
            (Array.from(e.key).length === 1 && e.ctrlKey !== true && e.metaKey !== true);
        return writes ? { kind: "leave", pos: picked.back } : NoIntent;
    }
    if (selection.start !== selection.end || composing) {
        return NoIntent;
    }
    if (e.shiftKey === true || e.altKey === true || e.ctrlKey === true || e.metaKey === true) {
        return NoIntent;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") {
        return NoIntent;
    }
    const pos = selection.start;
    const beside = e.key === "ArrowLeft" ? markBefore(text, pos) : markAfter(text, pos);
    return beside == null ? NoIntent : { kind: "pick", picked: { ...beside, back: pos } };
}
